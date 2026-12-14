/**
 * Where the GitHub token comes from: the environment first, then the GitHub CLI's login.
 *
 * Ported from T3 Code's credential lookup, minus the settings-app tokens this plugin does not have.
 */
import type { Clock, Credential, Exec, TokenProvider } from "../ports"

/** A token read from `gh` is good for half an hour; a 401 drops it sooner. */
const TOKEN_TTL_MS = 30 * 60_000
/** A signed-out `gh` is asked again after this long, so a fresh `gh auth login` is noticed quickly. */
const MISSING_TTL_MS = 10_000
/** `gh auth token` reads a keyring or hits the network on some hosts; it may not take forever. */
const GH_TIMEOUT_MS = 10_000

/** Environment for the `gh` subprocess: never a debug log (it would hold the token), never a prompt. */
const GH_ENV: Record<string, string> = {
  GH_DEBUG: "",
  GH_PROMPT_DISABLED: "1",
  // gh answers any host but github.com with these, which would defeat the host split in `environmentToken`.
  GH_ENTERPRISE_TOKEN: "",
  GITHUB_ENTERPRISE_TOKEN: "",
}

/** The host GitHub lives on under the name everybody uses; the one host that needs no `GH_HOST`. */
const GITHUB_DOT_COM = "github.com"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/server/GitHubCredentials.ts:157-170
/** A bare hostname with an optional port. An API URL is built from this text, so nothing else may enter. */
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/

interface CacheEntry {
  credential: Credential | null
  at: number
}

export interface TokenProviderDeps {
  exec: Exec
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>
  clock?: Clock
}

/**
 * Creates the token provider. Tokens come from `GH_TOKEN`/`GITHUB_TOKEN` on github.com, from the enterprise pair on
 * the host `GH_HOST` names, then from `gh auth token --hostname <host>`. Every other host gets null without a lookup,
 * so no remote URL can send a token anywhere. A result is cached per host; `invalidate` forgets it after a rejection.
 */
export function createTokenProvider(deps: TokenProviderDeps): TokenProvider {
  const clock = deps.clock ?? { now: () => Date.now() }
  const environment = deps.env ?? process.env
  const cached = new Map<string, CacheEntry>()
  // Two readers of the same host share one `gh` run; a signed-out answer is cached just as well.
  const pending = new Map<string, Promise<Credential | null>>()

  const lookup = async (host: string): Promise<Credential | null> => {
    // Nothing is sent to a host the user did not point the plugin at: a remote URL cannot choose where a token goes.
    if (!isTrustedHost(host, environment)) return null
    const fromEnv = environmentToken(host, environment)
    if (fromEnv !== null) return { token: fromEnv, source: "env" }
    const result = await deps.exec("gh", ["auth", "token", "--hostname", host], {
      timeoutMs: GH_TIMEOUT_MS,
      env: GH_ENV,
    })
    const token = result.ok ? result.stdout.trim() : ""
    // Never surface the token: a failed run is simply "no credential".
    return token ? { token, source: "gh" } : null
  }

  const read = (host: string): Promise<Credential | null> => {
    const running = pending.get(host)
    if (running) return running
    const promise = lookup(host).then(
      (credential) => {
        // An `invalidate` while the lookup ran dropped the entry, so this answer must not be stored.
        if (pending.get(host) === promise) {
          pending.delete(host)
          cached.set(host, { credential, at: clock.now() })
        }
        return credential
      },
      () => {
        if (pending.get(host) === promise) pending.delete(host)
        return null
      },
    )
    pending.set(host, promise)
    return promise
  }

  return {
    async get(rawHost) {
      const host = normalizeHost(rawHost)
      const entry = cached.get(host)
      if (entry !== undefined) {
        const ttl = entry.credential === null ? MISSING_TTL_MS : TOKEN_TTL_MS
        if (clock.now() - entry.at < ttl) return entry.credential
      }
      return read(host)
    },
    invalidate(rawHost) {
      const host = normalizeHost(rawHost)
      cached.delete(host)
      pending.delete(host)
    },
  }
}

/** Hosts are compared case-insensitively, like GitHub treats them. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase()
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/server/GitHubCredentials.ts:157-170
/** Whether the text is a bare hostname, the only shape an API URL may be built from. */
export function isGitHubHost(host: string): boolean {
  return HOSTNAME.test(normalizeHost(host))
}

/**
 * Whether a token may be sent to this host at all: github.com, or the one enterprise host `GH_HOST` names. Everything
 * else — a lookalike, a typosquat, a remote a setup script added — gets no token and no `gh` call.
 */
export function isTrustedHost(host: string, env: Readonly<Record<string, string | undefined>>): boolean {
  const normal = normalizeHost(host)
  if (!isGitHubHost(normal)) return false
  if (normal === GITHUB_DOT_COM) return true
  return normalizeHost(env.GH_HOST ?? "") === normal
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/server/GitHubCredentials.ts:172-187
/**
 * The token the environment names for a host. github.com reads the personal variables; the enterprise ones belong to
 * the host `GH_HOST` names and to nothing else, so a repository's remote cannot redirect them.
 */
export function environmentToken(host: string, env: Readonly<Record<string, string | undefined>>): string | null {
  if (!isTrustedHost(host, env)) return null
  const names =
    normalizeHost(host) === GITHUB_DOT_COM
      ? ["GH_TOKEN", "GITHUB_TOKEN"]
      : ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]
  for (const name of names) {
    const value = env[name]?.trim()
    if (value) return value
  }
  return null
}
