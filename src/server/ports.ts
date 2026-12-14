/**
 * Interfaces between the server modules. Every module depends on these, never on another module's file, so each can
 * be built and unit-tested alone with fakes.
 */
import type { FailureType } from "../rpc"
import type {
  Candidate,
  ChecksSummary,
  LinkSource,
  PrActivity,
  PrDetail,
  PrDiff,
  PrKey,
  PrLink,
  PrListPage,
  PrListQuery,
  PrSummary,
  ReactionContent,
  RepoRef,
  RunActionInput,
  RunActionResult,
  SubmitReviewInput,
} from "../types"

// --- errors ----------------------------------------------------------------------------------------------------------

/** The one error type server modules throw. `message` is safe to show to the user. */
export class PrError extends Error {
  constructor(
    readonly type: FailureType,
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = "PrError"
  }
}

export function isPrError(error: unknown): error is PrError {
  return error instanceof PrError
}

// --- processes -------------------------------------------------------------------------------------------------------

export interface ExecResult {
  /** Exit code 0. */
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
}

export interface ExecOptions {
  cwd?: string
  /** Default 15 000. */
  timeoutMs?: number
  env?: Record<string, string>
}

/** Runs a program without a shell. Never rejects: a spawn failure or timeout is `ok: false`. */
export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number
}

// --- credentials -----------------------------------------------------------------------------------------------------

export interface Credential {
  token: string
  source: "env" | "gh"
}

export interface TokenProvider {
  /** `GH_TOKEN` / `GITHUB_TOKEN`, then `gh auth token --hostname <host>`. Null when neither gives one. Cached. */
  get(host: string): Promise<Credential | null>
  /** Forget the cached token, e.g. after a 401. */
  invalidate(host: string): void
}

// --- GitHub transport ------------------------------------------------------------------------------------------------

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}>

export interface RestRequest {
  /** Default GET. */
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  /** Path under the API root, starting with `/`, e.g. `/repos/o/n/pulls/1`. */
  path: string
  query?: Record<string, string | number | boolean | undefined>
  /** JSON body. */
  body?: unknown
  /** `Accept` header. Default `application/vnd.github+json`. */
  accept?: string
  /** Reuse the last body when the host answers 304 (GET only). */
  etag?: boolean
  /** Fail with `failed` when the body is larger. */
  maxBytes?: number
  timeoutMs?: number
}

export interface RestResponse<T> {
  status: number
  data: T
  /** Lower-case header names. */
  headers: Record<string, string>
}

/**
 * Authenticated HTTPS to GitHub. Throws `PrError`: `not_authenticated` (no token, or 401 after one retry with a fresh
 * token), `rate_limited` (403/429 with rate-limit headers; `data.retryAt` is an ISO time), `not_found` (404),
 * `refused` (other 4xx; message is the host's), `failed` (5xx, network, timeout, oversized body).
 */
export interface GitHubClient {
  rest<T = unknown>(host: string, request: RestRequest): Promise<RestResponse<T>>
  /** Like `rest`, but returns the raw body text (diffs, logs). */
  restText(host: string, request: RestRequest): Promise<string>
  /**
   * Throws `refused` with the first GraphQL error message when the response has `errors` and no usable data.
   * With `strict` (every mutation uses it) ANY `errors` entry throws, even beside partial data: GitHub reports a
   * refused mutation as `{ data: { <mutation>: null }, errors: [...] }`.
   */
  graphql<T = unknown>(
    host: string,
    query: string,
    variables?: Record<string, unknown>,
    options?: { strict?: boolean },
  ): Promise<T>
  /** Login of the token's user, cached. Null when signed out. */
  viewer(host: string): Promise<string | null>
}

// --- pull request reads and writes -----------------------------------------------------------------------------------

export interface ReadOptions {
  /** Skip the read cache. */
  fresh?: boolean
}

export interface PrReads {
  summary(key: PrKey, options?: ReadOptions): Promise<PrSummary>
  /** One batched request for many pull requests. A missing or unreadable one maps to null. Keyed by `keyString`. */
  summaries(keys: readonly PrKey[], options?: ReadOptions): Promise<Map<string, PrSummary | null>>
  detail(key: PrKey, options?: ReadOptions): Promise<PrDetail>
  activity(key: PrKey, options?: ReadOptions): Promise<PrActivity>
  checks(key: PrKey, options?: ReadOptions): Promise<ChecksSummary>
  diff(key: PrKey, commit: string | null, options?: ReadOptions): Promise<PrDiff>
  list(repo: RepoRef, query: PrListQuery, options?: ReadOptions): Promise<PrListPage>
  /** Pull requests whose head is `branch` in `repo` (forks excluded), open first, then newest. */
  forBranch(repo: RepoRef, branch: string): Promise<PrSummary[]>
  labelCandidates(key: PrKey, search?: string): Promise<Candidate[]>
  reviewerCandidates(key: PrKey, search?: string): Promise<Candidate[]>
  /** Drop cached reads of one pull request, and the cached list pages of its repository. */
  invalidate(key: PrKey): void
}

export interface CreatePrInput {
  repo: RepoRef
  /** Head branch name, or `owner:branch` for a fork. */
  head: string
  base: string
  title: string
  body: string
  draft?: boolean
}

export interface PrWrites {
  runAction(input: RunActionInput): Promise<RunActionResult>
  update(input: { key: PrKey; title?: string; body?: string; maintainerCanModify?: boolean }): Promise<void>
  comment(input: { key: PrKey; body: string }): Promise<void>
  updateComment(input: { key: PrKey; commentId: string; kind: "issue" | "review" | "review-comment"; body: string }): Promise<void>
  replyToThread(input: { key: PrKey; threadId: string; body: string }): Promise<void>
  resolveThread(input: { key: PrKey; threadId: string; resolved: boolean }): Promise<void>
  submitReview(input: SubmitReviewInput): Promise<void>
  setReaction(input: { key: PrKey; subjectId: string; content: ReactionContent; on: boolean }): Promise<void>
  setLabels(input: { key: PrKey; labels: string[] }): Promise<void>
  requestReviewers(input: {
    key: PrKey
    add: { id: string; kind: "user" | "team" }[]
    remove: { id: string; kind: "user" | "team" }[]
  }): Promise<void>
  setViewed(input: { key: PrKey; paths: string[]; viewed: boolean }): Promise<void>
  create(input: CreatePrInput): Promise<PrSummary>
}

// --- host ports ------------------------------------------------------------------------------------------------------

/** The plugin storage API (`ctx.storage`). */
export interface KeyValue {
  get(key: string): Promise<unknown | undefined>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    entries: readonly { key: string; value: unknown }[]
    next?: string
  }>
}

export interface SessionInfo {
  id: string
  title: string | null
  directory: string
  parentID: string | null
  metadata: Record<string, unknown>
}

/** The slice of `ctx.session` the modules need. */
export interface SessionPort {
  /** Null when the session does not exist. */
  get(sessionID: string): Promise<SessionInfo | null>
  /** Replaces the session's whole metadata record. */
  setMetadata(sessionID: string, metadata: Record<string, unknown>): Promise<void>
  /** Queues a user-visible message for the agent in that session and lets it run. */
  prompt(sessionID: string, text: string): Promise<void>
}

// --- repositories ----------------------------------------------------------------------------------------------------

export interface DirectoryRepo {
  /** Top of the working tree, or null outside git. */
  root: string | null
  /** GitHub repository of the preferred remote (`origin`, else `upstream`, else the first GitHub one). */
  repo: RepoRef | null
  /** Current branch, or null when detached or outside git. */
  branch: string | null
}

export interface RepoResolver {
  forDirectory(directory: string): Promise<DirectoryRepo>
}

// --- link store ------------------------------------------------------------------------------------------------------

export interface LinkInput {
  key: PrKey
  url: string
  source: LinkSource
  /** Found automatically (branch discovery). An automatic link never revives a `stack-dismissed` tombstone. */
  auto?: boolean
}

export interface LinkStore {
  /** Every stored link of a session, tombstones included, in stored order. */
  all(sessionID: string): Promise<PrLink[]>
  /** Adds a link, or returns the existing one. See `links/model.ts` for the rules. */
  link(sessionID: string, input: LinkInput): Promise<{ links: PrLink[]; added: boolean }>
  /** Removes a link, or leaves a `stack-dismissed` tombstone. */
  unlink(sessionID: string, key: PrKey): Promise<{ links: PrLink[]; removed: boolean }>
  /** Read-modify-write of one session's links under that session's lock. Return the same array to write nothing. */
  update(sessionID: string, change: (links: PrLink[]) => PrLink[]): Promise<PrLink[]>
  /** Sessions that link a pull request (tombstones excluded). */
  sessionsFor(key: PrKey): Promise<{ sessionID: string; source: LinkSource }[]>
  /** Ids of every session with stored links. */
  sessions(): Promise<string[]>
  /** Drops everything stored for a deleted session. */
  forget(sessionID: string): Promise<void>
  /** Called after any change to a session's links. Returns an unsubscribe. */
  onChange(listener: (sessionID: string) => void): () => void
}

// --- worktrees -------------------------------------------------------------------------------------------------------

/** Creates a detached worktree of the repository at `directory` through the OpenCode server. */
export interface WorktreePort {
  create(directory: string, name?: string): Promise<{ directory: string }>
}
