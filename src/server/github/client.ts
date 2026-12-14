/**
 * The one way this plugin talks to GitHub: authenticated HTTPS with the token the provider hands out.
 *
 * Every expected failure becomes a `PrError` whose message is safe to show. The transport is deliberately dumb about
 * GitHub's shapes: callers pass a path or a GraphQL query and get the host's JSON back.
 */
import { PrError, isPrError } from "../ports"
import type { Clock, FetchLike, GitHubClient, RestRequest, RestResponse, TokenProvider } from "../ports"
import { isGitHubHost, normalizeHost } from "./auth"

/** A read that takes longer than this has stalled. */
const DEFAULT_TIMEOUT_MS = 30_000
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/server/GitHubRequestPolicy.ts:23
/**
 * GitHub's secondary limits punish concurrency bursts. At most this many requests are in flight; the rest queue.
 */
const CONCURRENCY = 8
/** Enough polled reads to save; the oldest is dropped beyond this. */
const ETAG_CACHE_MAX = 500
/** The signed-in login changes rarely. */
const VIEWER_TTL_MS = 10 * 60_000

const DEFAULT_ACCEPT = "application/vnd.github+json"
const USER_AGENT = "opencode-pull-requests"
const API_VERSION = "2022-11-28"

const NOT_AUTHENTICATED = "Sign in to GitHub: run `gh auth login`, or set GH_TOKEN."
const NOT_FOUND = "GitHub could not find that. It may be private, or the number is wrong."
const UNREACHABLE = "Could not reach GitHub."
const UNREADABLE = "GitHub's answer could not be read."
const EMPTY = "GitHub's answer was empty."
const BAD_HOST = "That repository's host is not a GitHub hostname."

/** Headers a caller may need, copied under lower-case names. */
const HEADER_NAMES = ["etag", "link", "x-ratelimit-remaining", "x-ratelimit-reset", "retry-after"] as const

interface Answer {
  status: number
  headers: Record<string, string>
  text: string
}

interface EtagEntry {
  etag: string
  body: string
  headers: Record<string, string>
}

interface GraphqlError {
  type: string | null
  message: string | null
}

export interface GitHubClientDeps {
  tokens: TokenProvider
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchLike
  clock?: Clock
}

/** Creates the GitHub client. Requests are queued above eight in flight; identical reads revalidate with their ETag. */
export function createGitHubClient(deps: GitHubClientDeps): GitHubClient {
  const clock = deps.clock ?? { now: () => Date.now() }
  const fetchLike: FetchLike = deps.fetch ?? ((url, init) => globalThis.fetch(url, init))
  const etags = new Map<string, EtagEntry>()
  const viewers = new Map<string, { login: string | null; at: number }>()

  // --- concurrency ---------------------------------------------------------------------------------------------------

  let active = 0
  const waiting: (() => void)[] = []

  /** Runs one HTTP exchange, holding one of the eight slots and handing it straight to the next waiter. */
  const withSlot = async <T>(work: () => Promise<T>): Promise<T> => {
    if (active < CONCURRENCY) active += 1
    else await new Promise<void>((release) => waiting.push(release))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next !== undefined) next()
      else active -= 1
    }
  }

  // --- sending -------------------------------------------------------------------------------------------------------

  interface Exchange {
    host: string
    url: string
    method: string
    accept: string
    body?: string
    ifNoneMatch?: string
    timeoutMs: number
    /** The ETag entry this exchange revalidates, dropped when the host rejects the credential. */
    etagKey?: string
  }

  const credential = async (host: string): Promise<string> => {
    const found = await deps.tokens.get(host)
    if (found === null) throw new PrError("not_authenticated", NOT_AUTHENTICATED)
    return found.token
  }

  const send = async (input: Exchange): Promise<Answer> => {
    const token = await credential(input.host)
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: input.accept,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": USER_AGENT,
    }
    if (input.body !== undefined) headers["Content-Type"] = "application/json"
    if (input.ifNoneMatch !== undefined) headers["If-None-Match"] = input.ifNoneMatch

    return withSlot(async () => {
      // The timeout covers the exchange, not the time spent queued behind other requests.
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS)
      try {
        const response = await fetchLike(input.url, {
          method: input.method,
          headers,
          body: input.body,
          signal: controller.signal,
        })
        return { status: response.status, headers: readHeaders(response), text: await response.text() }
      } catch {
        // A thrown fetch, an aborted timeout and an unreadable body are all "no answer".
        throw new PrError("failed", UNREACHABLE)
      } finally {
        clearTimeout(timer)
      }
    })
  }

  /** Sends, and on a 401 drops the credential and sends once more with a fresh one. */
  const exchange = async (input: Exchange): Promise<Answer> => {
    const answer = await send(input)
    if (answer.status !== 401) return answer
    deps.tokens.invalidate(input.host)
    // The remembered body and the remembered login may both belong to the credential the host just refused.
    if (input.etagKey !== undefined) etags.delete(input.etagKey)
    viewers.delete(input.host)
    const retried = await send(input)
    if (retried.status === 401) throw new PrError("not_authenticated", NOT_AUTHENTICATED)
    return retried
  }

  // --- status handling -----------------------------------------------------------------------------------------------

  const rateLimited = (headers: Record<string, string>): PrError => {
    const at = retryAt(headers, clock.now())
    if (at === null) return new PrError("rate_limited", "GitHub rate limit reached. Try again in a moment.")
    const when = new Date(at)
    return new PrError("rate_limited", `GitHub rate limit reached. Try again at ${when.toLocaleTimeString()}.`, {
      retryAt: when.toISOString(),
    })
  }

  const checkStatus = (answer: Answer): void => {
    if (answer.status === 401) throw new PrError("not_authenticated", NOT_AUTHENTICATED)
    if (isRateLimited(answer)) throw rateLimited(answer.headers)
    if (answer.status === 404) throw new PrError("not_found", NOT_FOUND)
    if (answer.status >= 200 && answer.status < 300) return
    if (answer.status >= 500) {
      throw new PrError("failed", `GitHub had a problem answering (HTTP ${answer.status}).`, {
        status: answer.status,
      })
    }
    throw new PrError("refused", refusalMessage(answer), { status: answer.status })
  }

  // --- REST ----------------------------------------------------------------------------------------------------------

  const fetchRest = async (rawHost: string, request: RestRequest): Promise<Answer> => {
    const host = normalizeHost(rawHost)
    const path = request.path.startsWith("/") ? request.path : `/${request.path}`
    const query = queryString(request.query)
    const url = `${apiUrls(host).rest}${path}${query}`
    const method = request.method ?? "GET"
    const accept = request.accept ?? DEFAULT_ACCEPT
    const key = `${host}\0${path}\0${query}\0${accept}`
    const revalidate = request.etag === true && method === "GET"
    const previous = revalidate ? etags.get(key) : undefined

    const answer = await exchange({
      host,
      url,
      method,
      accept,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      ifNoneMatch: previous?.etag,
      timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      etagKey: key,
    })

    if (answer.status === 304) {
      if (previous === undefined) throw new PrError("failed", "GitHub answered 304 without a remembered body.")
      // Keep the newest rate-limit headers, and keep the entry: the next poll revalidates it again.
      const kept: EtagEntry = { ...previous, headers: { ...previous.headers, ...answer.headers } }
      remember(key, kept)
      return { status: 200, headers: kept.headers, text: kept.body }
    }

    checkStatus(answer)
    if (revalidate) {
      const etag = answer.headers.etag
      if (etag !== undefined && etag !== "") remember(key, { etag, body: answer.text, headers: answer.headers })
    }
    return answer
  }

  const remember = (key: string, entry: EtagEntry): void => {
    // Re-inserting keeps the entry at the young end of the map.
    etags.delete(key)
    etags.set(key, entry)
    while (etags.size > ETAG_CACHE_MAX) {
      const oldest = etags.keys().next()
      if (oldest.done === true) break
      etags.delete(oldest.value)
    }
  }

  const checkSize = (text: string, maxBytes: number | undefined): void => {
    if (maxBytes !== undefined && Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new PrError("failed", "The response is too large.", { tooLarge: true })
    }
  }

  // --- GraphQL -------------------------------------------------------------------------------------------------------

  const graphql = async <T>(
    rawHost: string,
    query: string,
    variables?: Record<string, unknown>,
    options?: { strict?: boolean },
  ): Promise<T> => {
    const host = normalizeHost(rawHost)
    const answer = await exchange({
      host,
      url: apiUrls(host).graphql,
      method: "POST",
      accept: DEFAULT_ACCEPT,
      body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
      timeoutMs: DEFAULT_TIMEOUT_MS,
    })
    checkStatus(answer)

    const parsed = parseJson(answer.text)
    if (!isRecord(parsed)) throw new PrError("failed", UNREADABLE)
    const errors = graphqlErrors(parsed.errors)
    const data = parsed.data

    // A mutation GitHub refuses answers `{ data: { <mutation>: null }, errors: [...] }`, so with `strict` every error
    // counts; without it, errors beside usable data are one failed field of a batched query.
    if (errors.length > 0 && (options?.strict === true || data === undefined || data === null)) {
      throw graphqlFailure(errors, answer.headers)
    }
    if (data === undefined || data === null) throw new PrError("failed", EMPTY)
    return data as T
  }

  /** The `PrError` a GraphQL answer's errors mean, keeping the host's own words for a refusal. */
  const graphqlFailure = (errors: readonly GraphqlError[], headers: Record<string, string>): PrError => {
    const types = errors.map((error) => error.type)
    if (types.includes("NOT_FOUND")) return new PrError("not_found", NOT_FOUND)
    if (types.includes("RATE_LIMITED")) return rateLimited(headers)
    // FORBIDDEN, INSUFFICIENT_SCOPES, UNPROCESSABLE and the rest carry the host's own explanation.
    return new PrError("refused", errors[0]?.message ?? "GitHub refused the request.")
  }

  // --- public --------------------------------------------------------------------------------------------------------

  return {
    async rest<T = unknown>(host: string, request: RestRequest): Promise<RestResponse<T>> {
      const answer = await fetchRest(host, request)
      checkSize(answer.text, request.maxBytes)
      if (answer.text.trim() === "") return { status: answer.status, data: null as T, headers: answer.headers }
      let data: unknown
      try {
        data = JSON.parse(answer.text)
      } catch {
        throw new PrError("failed", UNREADABLE)
      }
      return { status: answer.status, data: data as T, headers: answer.headers }
    },
    async restText(host: string, request: RestRequest): Promise<string> {
      const answer = await fetchRest(host, request)
      checkSize(answer.text, request.maxBytes)
      return answer.text
    },
    graphql,
    async viewer(rawHost: string): Promise<string | null> {
      const host = normalizeHost(rawHost)
      const known = viewers.get(host)
      if (known !== undefined && clock.now() - known.at < VIEWER_TTL_MS) return known.login
      try {
        const data = await graphql<{ viewer?: { login?: string | null } | null }>(host, "query { viewer { login } }")
        const login = typeof data.viewer?.login === "string" ? data.viewer.login : null
        viewers.set(host, { login, at: clock.now() })
        return login
      } catch (error) {
        if (isPrError(error) && error.type === "not_authenticated") {
          // Being signed out is not remembered: the user may sign in and ask again straight away.
          viewers.delete(host)
          return null
        }
        throw error
      }
    },
  }
}

/**
 * REST and GraphQL roots of a host. github.com has its own; any other host is GitHub Enterprise Server.
 *
 * Throws `refused` when the host is not a bare hostname: the URL is built from this text, so anything with a path,
 * userinfo or whitespace in it could point the request — and its `Authorization` header — somewhere else.
 */
export function apiUrls(host: string): { rest: string; graphql: string } {
  const normal = normalizeHost(host)
  if (!isGitHubHost(normal)) throw new PrError("refused", BAD_HOST)
  if (normal === "github.com") return { rest: "https://api.github.com", graphql: "https://api.github.com/graphql" }
  return { rest: `https://${normal}/api/v3`, graphql: `https://${normal}/api/graphql` }
}

/** Builds `?a=1&b=2` from the request, skipping values the caller left undefined. */
function queryString(query: RestRequest["query"]): string {
  if (query === undefined) return ""
  const parts: string[] = []
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue
    parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`
}

/** Copies the headers a caller may read, under lower-case names, and drops the rest. */
function readHeaders(response: { headers: { get(name: string): string | null } }): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of HEADER_NAMES) {
    const value = response.headers.get(name)
    if (value !== null) headers[name] = value
  }
  return headers
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/server/GitHubRequestPolicy.ts:192-218
/**
 * Whether the host is saying "slow down": a 403 (primary or secondary limit) or a 429 (action limits), named in
 * `retry-after` or in the primary limit's remaining count.
 */
function isRateLimited(answer: Answer): boolean {
  if (answer.status !== 403 && answer.status !== 429) return false
  return answer.headers["x-ratelimit-remaining"] === "0" || answer.headers["retry-after"] !== undefined
}

/** When the host says to come back, in epoch milliseconds, or null when it did not say. */
function retryAt(headers: Record<string, string>, now: number): number | null {
  const after = headers["retry-after"]
  if (after !== undefined) {
    const seconds = Number(after.trim())
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000
  }
  const reset = headers["x-ratelimit-reset"]
  if (reset !== undefined) {
    const epoch = Number(reset.trim())
    if (Number.isFinite(epoch) && epoch > 0) return epoch * 1000
  }
  return null
}

/** The host's own words for a refused request, with its first detail appended when it gave one. */
function refusalMessage(answer: Answer): string {
  const body = parseJson(answer.text)
  if (isRecord(body)) {
    const message = typeof body.message === "string" ? body.message.trim() : ""
    const details = Array.isArray(body.errors) ? body.errors : []
    for (const detail of details) {
      const text = typeof detail === "string" ? detail : isRecord(detail) ? detail.message : undefined
      if (typeof text === "string" && text.trim() !== "") {
        return message === "" ? text.trim() : `${message}: ${text.trim()}`
      }
    }
    if (message !== "") return message
  }
  return `GitHub refused the request (HTTP ${answer.status}).`
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The `type` and `message` of each GraphQL error, which is all this client needs to map them. */
function graphqlErrors(value: unknown): GraphqlError[] {
  if (!Array.isArray(value)) return []
  const errors: GraphqlError[] = []
  for (const entry of value) {
    if (typeof entry === "string") {
      errors.push({ type: null, message: entry })
      continue
    }
    if (!isRecord(entry)) continue
    const type = typeof entry.type === "string" ? entry.type : null
    const message = typeof entry.message === "string" ? entry.message : null
    if (type !== null || message !== null) errors.push({ type, message })
  }
  return errors
}
