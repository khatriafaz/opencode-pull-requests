/**
 * The RPC surface: every method of `rpc.ts` implemented on the server modules, plus the three helpers the agent tools
 * and the plugin entry share. Pure composition — no `@opencode/plugin` import, no module state, every dependency
 * injected — so the whole surface is unit-tested with fakes.
 */
import { normalizeKey, prUrl } from "../key"
import type { MethodInput, MethodName, MethodOutput } from "../rpc"
import type {
  CheckoutMode,
  CheckoutResult,
  HandoffInput,
  HandoffResult,
  LinkedSession,
  MergeMethod,
  PrAction,
  PrKey,
  PrListQuery,
  PrSummary,
  ReactionContent,
  RepoRef,
  RunActionInput,
  RunActionResult,
  SessionLinks,
  Status,
  SubmitReviewInput,
  UpdateMethod,
  WatchUntil,
} from "../types"
import { applySnapshot, snapshotFromSummary, toSessionLinks } from "./links/model"
import { parsePrReference } from "./parse"
import { PrError, isPrError } from "./ports"
import type {
  Clock,
  DirectoryRepo,
  GitHubClient,
  LinkStore,
  PrReads,
  PrWrites,
  RepoResolver,
  SessionInfo,
  SessionPort,
  TokenProvider,
} from "./ports"

/** Everything the RPC handlers use. Every field is a port, so a test can replace it. */
export interface ServiceDeps {
  store: LinkStore
  reads: PrReads
  writes: PrWrites
  repos: RepoResolver
  sessions: SessionPort
  client: GitHubClient
  tokens: TokenProvider
  sync: { syncSession(sessionID: string, options?: { force?: boolean }): Promise<void> }
  watcher: {
    start(sessionID: string, key: PrKey, until?: WatchUntil): Promise<void>
    stop(sessionID: string, key: PrKey): Promise<void>
  }
  autolink: { onBranch(sessionID: string): Promise<PrKey[]> }
  checkout: { checkout(directory: string, key: PrKey, mode: CheckoutMode): Promise<CheckoutResult> }
  handoff: { build(input: HandoffInput): Promise<HandoffResult> }
  /** Tells windows a pull request changed. */
  emitPr(key: PrKey): void
  /** Stamps link snapshots; defaults to the system clock. */
  clock?: Clock
}

/** Every RPC method, implemented on the modules. Throws PrError. */
export type Handlers = { [K in MethodName]: (input: MethodInput<K>) => Promise<MethodOutput<K>> }

/** The eleven actions of T3 Code's `PullRequestAction`. */
const ACTIONS: readonly PrAction[] = [
  "merge",
  "ready",
  "draft",
  "close",
  "reopen",
  "delete-branch",
  "update-branch",
  "enable-auto-merge",
  "disable-auto-merge",
  "revert",
  "approve-workflows",
]

/** Actions that make the host resnapshot every session linking the pull request. */
const RESYNC_ACTIONS: ReadonlySet<PrAction> = new Set<PrAction>(["merge", "close", "reopen", "ready", "draft"])

const MERGE_METHODS: readonly MergeMethod[] = ["merge", "squash", "rebase"]
const UPDATE_METHODS: readonly UpdateMethod[] = ["merge", "rebase"]
const LIST_STATES = ["open", "closed", "merged", "all"] as const
const LIST_INVOLVEMENTS = ["authored", "reviewing", "all"] as const
const WATCH_UNTIL: readonly WatchUntil[] = ["checks", "merged"]
const SUBMIT_VERDICTS = ["approve", "request_changes", "comment"] as const
/** The diff side a review comment attaches to. */
const SIDES = ["LEFT", "RIGHT"] as const
const COMMENT_KINDS = ["issue", "review", "review-comment"] as const
const CHECKOUT_MODES: readonly CheckoutMode[] = ["local", "worktree"]
const HANDOFF_KINDS = [
  "ask",
  "explain",
  "fix-findings",
  "fix-finding",
  "fix-check",
  "resolve-conflicts",
] as const
const REVIEWER_KINDS = ["user", "team"] as const
const REACTION_CONTENTS: readonly ReactionContent[] = [
  "THUMBS_UP",
  "THUMBS_DOWN",
  "LAUGH",
  "HOORAY",
  "CONFUSED",
  "HEART",
  "ROCKET",
  "EYES",
]

/** A session chain deeper than this is broken, not followed forever. */
const MAX_PARENT_DEPTH = 16

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

const UNPARSABLE = "Enter a pull request URL or number."
const NO_REPOSITORY = "This session's folder is not a GitHub repository."
const NOT_AUTHENTICATED = "Sign in to GitHub: run `gh auth login`, or set GH_TOKEN."

// --- input validation ------------------------------------------------------------------------------------------------

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PrError("invalid_input", `The ${what} must be an object.`)
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PrError("invalid_input", `\`${name}\` is required.`)
  }
  return value
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new PrError("invalid_input", `\`${name}\` must be text.`)
  return value
}

function optionalNullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return optionalString(value, name)
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") throw new PrError("invalid_input", `\`${name}\` must be true or false.`)
  return value
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined
}

function requireOneOf<T extends string>(values: readonly T[], value: unknown, name: string): T {
  const found = oneOf(values, value)
  if (found === undefined) throw new PrError("invalid_input", `\`${name}\` must be one of: ${values.join(", ")}.`)
  return found
}

function stringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new PrError("invalid_input", `\`${name}\` must be a list.`)
  for (const entry of value) {
    if (typeof entry !== "string") throw new PrError("invalid_input", `\`${name}\` must hold text.`)
  }
  return value as string[]
}

/**
 * One half of a key: trimmed, with no whitespace and no `..` segment, so the URL built from it names a real
 * repository instead of a path that never syncs.
 */
function keyPart(value: unknown, name: string): string {
  const text = requireString(value, name).trim()
  if (/\s/u.test(text) || text.includes("..")) {
    throw new PrError("invalid_input", `\`${name}\` must not contain spaces or "..".`)
  }
  return text
}

function keyOf(value: unknown, name = "key"): PrKey {
  const record = asRecord(value, name)
  const host = keyPart(record.host, `${name}.host`)
  if (host.includes("/")) {
    throw new PrError("invalid_input", `\`${name}.host\` must be a host name, like github.com.`)
  }
  const repository = keyPart(record.repository, `${name}.repository`)
  if (!/^[^/]+\/[^/]+$/u.test(repository)) {
    throw new PrError("invalid_input", `\`${name}.repository\` must be owner/name.`)
  }
  const number = record.number
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
    throw new PrError("invalid_input", `\`${name}.number\` must be a positive whole number.`)
  }
  return normalizeKey({ host, repository, number })
}

/** The finding of a hand-off, rebuilt field by field: `handoff.ts` reads `body` without guarding it. */
function findingOf(value: unknown, name: string): NonNullable<HandoffInput["finding"]> {
  const record = asRecord(value, name)
  const finding: NonNullable<HandoffInput["finding"]> = { body: requireString(record.body, `${name}.body`) }
  const path = optionalNullableString(record.path, `${name}.path`)
  if (path !== undefined) finding.path = path
  const author = optionalNullableString(record.author, `${name}.author`)
  if (author !== undefined) finding.author = author
  const url = optionalNullableString(record.url, `${name}.url`)
  if (url !== undefined) finding.url = url
  // A line only locates the finding in the prompt: a value that names no line is dropped, not a failure.
  if (typeof record.line === "number" && Number.isSafeInteger(record.line)) finding.line = record.line
  return finding
}

function reviewerList(value: unknown, name: string): { id: string; kind: "user" | "team" }[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new PrError("invalid_input", `\`${name}\` must be a list.`)
  const reviewers: { id: string; kind: "user" | "team" }[] = []
  for (const entry of value) {
    const record = asRecord(entry, `${name} entry`)
    const id = requireString(record.id, `${name}.id`).replace(/^@/u, "")
    const kind =
      record.kind === undefined
        ? id.includes("/")
          ? "team"
          : "user"
        : requireOneOf(REVIEWER_KINDS, record.kind, `${name}.kind`)
    reviewers.push({ id, kind })
  }
  return reviewers
}

// --- the service -----------------------------------------------------------------------------------------------------

/**
 * Builds the RPC handlers and the helpers around them: the owning session of a session, what the user typed resolved
 * for a session, and the links view. Every expected failure is a `PrError`.
 */
export function createService(deps: ServiceDeps): Handlers & {
  /** The session that owns a session's links: the root of its parent chain (max 16 hops). */
  rootSession(sessionID: string): Promise<string>
  /** Resolves a typed reference for a session: URL as is; a bare number against the session directory's repository. */
  resolveForSession(sessionID: string, text: string): Promise<{ key: PrKey; url: string }>
  /** The session's links as the UI sees them (toSessionLinks with repo and branch). */
  view(sessionID: string): Promise<SessionLinks>
} {
  const { store, reads, writes, repos, sessions, client, tokens } = deps
  const clock = deps.clock ?? SYSTEM_CLOCK
  const nowIso = (): string => new Date(clock.now()).toISOString()

  /** A session lookup that treats a failed or missing session alike: there is no session. */
  const sessionOf = async (sessionID: string): Promise<SessionInfo | null> => {
    try {
      return await sessions.get(sessionID)
    } catch {
      return null
    }
  }

  const rootSession = async (sessionID: string): Promise<string> => {
    let current = sessionID
    const visited = new Set<string>()
    for (let depth = 0; depth < MAX_PARENT_DEPTH; depth += 1) {
      if (visited.has(current)) break
      visited.add(current)
      const info = await sessionOf(current)
      if (info === null || info.parentID === null || info.parentID.length === 0) return current
      current = info.parentID
    }
    return current
  }

  /** The repository and branch of a session's directory; empty when the session or its checkout is gone. */
  const directoryOf = async (sessionID: string): Promise<DirectoryRepo & { session: SessionInfo | null }> => {
    const session = await sessionOf(sessionID)
    if (session === null) return { root: null, repo: null, branch: null, session: null }
    try {
      return { ...(await repos.forDirectory(session.directory)), session }
    } catch {
      return { root: null, repo: null, branch: null, session }
    }
  }

  const view = async (sessionID: string): Promise<SessionLinks> => {
    const links = await store.all(sessionID)
    const { repo, branch } = await directoryOf(sessionID)
    return toSessionLinks(sessionID, links, { repo, branch })
  }

  /** A bare number needs the session's own GitHub repository; a missing session has none either. */
  const repoOfSession = async (sessionID: string): Promise<RepoRef> => {
    const { repo } = await directoryOf(sessionID)
    if (repo === null) throw new PrError("no_repository", NO_REPOSITORY)
    return repo
  }

  const resolveForSession = async (sessionID: string, text: string): Promise<{ key: PrKey; url: string }> => {
    const reference = parsePrReference(typeof text === "string" ? text : "")
    if (reference === null) throw new PrError("invalid_input", UNPARSABLE)
    if (reference.kind === "url") return { key: reference.key, url: reference.url }
    const repo = await repoOfSession(sessionID)
    const key = normalizeKey({ host: repo.host, repository: repo.repository, number: reference.number })
    return { key, url: prUrl(key) }
  }

  /** Fire-and-forget background work: failures are the timer's problem, never the caller's. */
  /** When each session's background discovery last started (see `linksGet`). */
  const lastBackground = new Map<string, number>()
  const BACKGROUND_INTERVAL_MS = 60_000

  const background = (work: Promise<unknown>): void => {
    void work.catch(() => undefined)
  }

  /** Emits links and pr events; the store emits its own links event through `onChange`. */
  const emitPr = (key: PrKey): void => {
    try {
      deps.emitPr(normalizeKey(key))
    } catch {
      // A listener that throws must not fail the write that already succeeded.
    }
  }

  /** Emits `pr` for a write, then resnapshots every session linking it after a state change. */
  const afterWrite = async (key: PrKey, action?: PrAction): Promise<void> => {
    emitPr(key)
    if (action === undefined || !RESYNC_ACTIONS.has(action)) return
    try {
      for (const session of await store.sessionsFor(key)) {
        background(deps.sync.syncSession(session.sessionID, { force: true }))
      }
    } catch {
      // The write already succeeded; a failed resync is repaired by the next sweep.
    }
  }

  /** Links a known pull request for a session and applies the snapshot of the read that verified it. */
  const link = async (
    sessionID: string,
    key: PrKey,
    url: string,
    summary: PrSummary,
    source: "manual" | "agent",
  ): Promise<void> => {
    await store.link(sessionID, { key, url, source })
    const snapshot = snapshotFromSummary(summary, nowIso())
    await store.update(sessionID, (links) => applySnapshot(links, key, snapshot))
  }

  /** The availability of one directory, in the shape `status` returns. */
  const statusOf = async (directory: string): Promise<Status> => {
    const resolved = await repos.forDirectory(directory)
    const base: Status = {
      repo: resolved.repo,
      branch: resolved.branch,
      authenticated: false,
      credential: null,
      viewer: null,
      unavailable: null,
      message: null,
    }
    if (resolved.repo === null) {
      return { ...base, unavailable: "no-repository", message: "This folder is not a GitHub repository." }
    }
    const credential = await tokens.get(resolved.repo.host)
    if (credential === null) {
      return { ...base, unavailable: "not-authenticated", message: NOT_AUTHENTICATED }
    }
    const signedIn: Status = { ...base, authenticated: true, credential: credential.source }
    let viewer: string | null
    try {
      viewer = await client.viewer(resolved.repo.host)
    } catch (error) {
      if (isPrError(error)) {
        // A rejected token is the one failure the user can fix, so it must not read as a network outage.
        if (error.type === "not_authenticated") {
          return { ...base, unavailable: "not-authenticated", message: NOT_AUTHENTICATED }
        }
        // The host answered, but with a limit or a failure: the account is fine, the network is not.
        const unavailable = error.type === "rate_limited" ? "rate-limited" : "network"
        return { ...signedIn, viewer: null, unavailable, message: error.message }
      }
      return { ...signedIn, viewer: null, unavailable: "network", message: "Could not reach GitHub." }
    }
    if (viewer === null) {
      return { ...base, unavailable: "not-authenticated", message: NOT_AUTHENTICATED }
    }
    return { ...signedIn, viewer }
  }

  /** The list query, narrowed to the values the UI may send. */
  const listQueryOf = (value: unknown): PrListQuery => {
    const record = asRecord(value, "query")
    const state = oneOf(LIST_STATES, record.state) ?? "open"
    const involvement = oneOf(LIST_INVOLVEMENTS, record.involvement) ?? "all"
    return {
      state,
      involvement,
      text: optionalString(record.text, "query.text"),
      cursor: record.cursor === null ? null : optionalString(record.cursor, "query.cursor"),
      limit: typeof record.limit === "number" && Number.isFinite(record.limit) ? record.limit : undefined,
    }
  }

  /** The read options of one method: `fresh` skips the read cache. */
  const readOptions = (fresh: unknown): { fresh?: boolean } => ({ fresh: optionalBoolean(fresh, "fresh") })

  /** The review input of `submitReview`, rebuilt so a hostile value cannot reach the host. */
  const submitReviewOf = (input: unknown): SubmitReviewInput => {
    const record = asRecord(input, "review")
    const key = keyOf(record.key)
    const verdict = requireOneOf(SUBMIT_VERDICTS, record.verdict, "verdict")
    const body = optionalString(record.body, "body") ?? ""
    const expectedHeadSha = requireString(record.expectedHeadSha, "expectedHeadSha")
    const rawComments = Array.isArray(record.comments) ? record.comments : []
    const comments = rawComments.map((entry, index) => {
      const comment = asRecord(entry, "comment")
      const line = comment.line
      if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1) {
        throw new PrError("invalid_input", `Comment ${index + 1} needs a positive whole \`line\`.`)
      }
      const startLine = comment.startLine
      if (startLine !== undefined && startLine !== null) {
        if (typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1) {
          throw new PrError("invalid_input", `Comment ${index + 1} needs a positive whole \`startLine\`.`)
        }
        if (startLine > line) {
          throw new PrError("invalid_input", `Comment ${index + 1} starts after the line it ends on.`)
        }
      }
      return {
        id: optionalString(comment.id, "comment.id") ?? `comment-${index + 1}`,
        path: requireString(comment.path, "comment.path"),
        line,
        startLine: startLine ?? null,
        side: requireOneOf(SIDES, comment.side ?? "RIGHT", "comment.side"),
        body: optionalString(comment.body, "comment.body") ?? "",
      }
    })
    return { key, verdict, body, comments, expectedHeadSha }
  }

  const handlers: Handlers = {
    // --- availability ------------------------------------------------------------------------------------------------
    status: async (input) => {
      const directory = typeof input?.directory === "string" ? input.directory : ""
      try {
        return await statusOf(directory)
      } catch (error) {
        // `status` never fails: a broken checkout is a state the panel draws like any other.
        const message = isPrError(error) || error instanceof Error ? error.message : "Could not read this folder."
        return {
          repo: null,
          branch: null,
          authenticated: false,
          credential: null,
          viewer: null,
          unavailable: "network",
          message,
        }
      }
    },

    // --- session links -----------------------------------------------------------------------------------------------
    linksGet: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const root = await rootSession(sessionID)
      // Opening the panel is the moment branch discovery and a snapshot refresh are worth starting, but the panel
      // also polls this method: at most one background pass a minute per session, so polling spawns nothing.
      const now = Date.now()
      if (now - (lastBackground.get(root) ?? 0) >= BACKGROUND_INTERVAL_MS) {
        if (lastBackground.size >= 500) lastBackground.clear()
        lastBackground.set(root, now)
        background(deps.autolink.onBranch(root))
        background(deps.sync.syncSession(root))
      }
      return view(root)
    },
    linksAdd: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const text = typeof input.text === "string" ? input.text : ""
      const root = await rootSession(sessionID)
      const resolved = await resolveForSession(root, text)
      // Reading first is what makes a wrong number fail with not_found instead of a link to nothing.
      const summary = await reads.summary(resolved.key)
      await link(root, resolved.key, resolved.url, summary, "manual")
      return view(root)
    },
    linksLink: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const key = keyOf(input.key)
      const root = await rootSession(sessionID)
      const url = optionalString(input.url, "url")?.trim() || prUrl(key)
      const summary = await reads.summary(key)
      await link(root, key, url, summary, "manual")
      return view(root)
    },
    linksUnlink: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const key = keyOf(input.key)
      const root = await rootSession(sessionID)
      await store.unlink(root, key)
      return view(root)
    },
    linksRefresh: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const root = await rootSession(sessionID)
      await deps.sync.syncSession(root, { force: true })
      return view(root)
    },
    linksSessions: async (input) => {
      const key = keyOf(input.key)
      const found = await store.sessionsFor(key)
      const linked: LinkedSession[] = []
      for (const entry of found) {
        const info = await sessionOf(entry.sessionID)
        if (info === null) continue
        linked.push({ sessionID: entry.sessionID, title: info.title, source: entry.source })
      }
      return { sessions: linked }
    },
    watchStart: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const key = keyOf(input.key)
      const until = input.until === undefined ? undefined : requireOneOf(WATCH_UNTIL, input.until, "until")
      const root = await rootSession(sessionID)
      await deps.watcher.start(root, key, until)
      return view(root)
    },
    watchStop: async (input) => {
      const sessionID = requireString(input.sessionID, "sessionID")
      const key = keyOf(input.key)
      const root = await rootSession(sessionID)
      await deps.watcher.stop(root, key)
      return view(root)
    },

    // --- reads -------------------------------------------------------------------------------------------------------
    prResolve: async (input) => {
      const directory = requireString(input.directory, "directory")
      const reference = parsePrReference(typeof input.text === "string" ? input.text : "")
      if (reference === null) throw new PrError("invalid_input", UNPARSABLE)
      if (reference.kind === "url") return reads.summary(reference.key)
      const resolved = await repos.forDirectory(directory)
      if (resolved.repo === null) throw new PrError("no_repository", NO_REPOSITORY)
      return reads.summary({
        host: resolved.repo.host,
        repository: resolved.repo.repository,
        number: reference.number,
      })
    },
    prDetail: async (input) => reads.detail(keyOf(input.key), readOptions(input.fresh)),
    prActivity: async (input) => reads.activity(keyOf(input.key), readOptions(input.fresh)),
    prChecks: async (input) => reads.checks(keyOf(input.key), readOptions(input.fresh)),
    prDiff: async (input) => {
      const key = keyOf(input.key)
      const commit = input.commit === undefined || input.commit === null ? null : requireString(input.commit, "commit")
      return reads.diff(key, commit, readOptions(input.fresh))
    },
    prList: async (input) => {
      const directory = requireString(input.directory, "directory")
      const query = listQueryOf(input.query)
      const resolved = await repos.forDirectory(directory)
      if (resolved.repo === null) throw new PrError("no_repository", NO_REPOSITORY)
      return reads.list(resolved.repo, query, readOptions(input.fresh))
    },
    labelCandidates: async (input) => {
      const key = keyOf(input.key)
      const search = optionalString(input.search, "search")
      return { candidates: await reads.labelCandidates(key, search) }
    },
    reviewerCandidates: async (input) => {
      const key = keyOf(input.key)
      const search = optionalString(input.search, "search")
      return { candidates: await reads.reviewerCandidates(key, search) }
    },

    // --- writes ------------------------------------------------------------------------------------------------------
    prRunAction: async (input) => {
      const key = keyOf(input.key)
      const action = requireOneOf(ACTIONS, input.action, "action")
      const run: RunActionInput = { key, action }
      const mergeMethod =
        input.mergeMethod === undefined
          ? undefined
          : requireOneOf(MERGE_METHODS, input.mergeMethod, "mergeMethod")
      if (mergeMethod !== undefined) run.mergeMethod = mergeMethod
      const updateMethod =
        input.updateMethod === undefined ? undefined : requireOneOf(UPDATE_METHODS, input.updateMethod, "updateMethod")
      if (updateMethod !== undefined) run.updateMethod = updateMethod
      if (input.expectedHeadSha !== undefined) {
        run.expectedHeadSha = requireString(input.expectedHeadSha, "expectedHeadSha")
      }
      const result: RunActionResult = await writes.runAction(run)
      await afterWrite(key, action)
      return result
    },
    prUpdate: async (input) => {
      const key = keyOf(input.key)
      await writes.update({
        key,
        title: optionalString(input.title, "title"),
        body: optionalString(input.body, "body"),
        maintainerCanModify: optionalBoolean(input.maintainerCanModify, "maintainerCanModify"),
      })
      await afterWrite(key)
      return { ok: true }
    },
    prComment: async (input) => {
      const key = keyOf(input.key)
      await writes.comment({ key, body: requireString(input.body, "body") })
      await afterWrite(key)
      return { ok: true }
    },
    prUpdateComment: async (input) => {
      const key = keyOf(input.key)
      const commentId = requireString(input.commentId, "commentId")
      const kind = requireOneOf(COMMENT_KINDS, input.kind, "kind")
      await writes.updateComment({ key, commentId, kind, body: requireString(input.body, "body") })
      await afterWrite(key)
      return { ok: true }
    },
    prReplyToThread: async (input) => {
      const key = keyOf(input.key)
      await writes.replyToThread({
        key,
        threadId: requireString(input.threadId, "threadId"),
        body: requireString(input.body, "body"),
      })
      await afterWrite(key)
      return { ok: true }
    },
    prResolveThread: async (input) => {
      const key = keyOf(input.key)
      if (typeof input.resolved !== "boolean") throw new PrError("invalid_input", "`resolved` must be true or false.")
      await writes.resolveThread({
        key,
        threadId: requireString(input.threadId, "threadId"),
        resolved: input.resolved,
      })
      await afterWrite(key)
      return { ok: true }
    },
    prSubmitReview: async (input) => {
      const review = submitReviewOf(input)
      await writes.submitReview(review)
      await afterWrite(review.key)
      return { ok: true }
    },
    prSetReaction: async (input) => {
      const key = keyOf(input.key)
      const content = requireOneOf(REACTION_CONTENTS, input.content, "content")
      if (typeof input.on !== "boolean") throw new PrError("invalid_input", "`on` must be true or false.")
      await writes.setReaction({ key, subjectId: requireString(input.subjectId, "subjectId"), content, on: input.on })
      await afterWrite(key)
      return { ok: true }
    },
    prSetLabels: async (input) => {
      const key = keyOf(input.key)
      await writes.setLabels({ key, labels: stringArray(input.labels, "labels") })
      await afterWrite(key)
      return { ok: true }
    },
    prRequestReviewers: async (input) => {
      const key = keyOf(input.key)
      await writes.requestReviewers({
        key,
        add: reviewerList(input.add, "add"),
        remove: reviewerList(input.remove, "remove"),
      })
      await afterWrite(key)
      return { ok: true }
    },
    prSetViewed: async (input) => {
      const key = keyOf(input.key)
      if (typeof input.viewed !== "boolean") throw new PrError("invalid_input", "`viewed` must be true or false.")
      // No `pr` event: a viewed flag is per window, and announcing it would make every window refetch the diff.
      await writes.setViewed({ key, paths: stringArray(input.paths, "paths"), viewed: input.viewed })
      return { ok: true }
    },

    // --- local work --------------------------------------------------------------------------------------------------
    prCheckout: async (input) => {
      const directory = requireString(input.directory, "directory")
      const key = keyOf(input.key)
      const mode = requireOneOf(CHECKOUT_MODES, input.mode, "mode")
      return deps.checkout.checkout(directory, key, mode)
    },
    prHandoff: async (input) => {
      const record = asRecord(input, "hand-off")
      const key = keyOf(record.key)
      const kind = requireOneOf(HANDOFF_KINDS, record.kind, "kind")
      const handoff: HandoffInput = { key, kind }
      if (record.finding !== undefined && record.finding !== null) {
        handoff.finding = findingOf(record.finding, "finding")
      }
      const checkName = optionalString(record.checkName, "checkName")
      if (checkName !== undefined) handoff.checkName = checkName
      return deps.handoff.build(handoff)
    },
  }

  // `link` and `view` are handed to the agent tools, which need the same rules as the RPC methods.
  return Object.assign(handlers, { rootSession, resolveForSession, view })
}
