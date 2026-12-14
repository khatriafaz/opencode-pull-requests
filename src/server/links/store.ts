/**
 * The link store: one storage entry per session, a reverse index for "which sessions link this pull
 * request", and a mirror of the visible links into the session's metadata so the session list can
 * badge a session without reading this store.
 *
 * Storage is the source of truth. Every write to one session is serialised; the reverse index and
 * the metadata mirror follow a write, and listeners hear about it last.
 */
import { keyString, normalizeKey } from "../../key"
import type { Actor, LinkSource, LinkSnapshot, PrKey, PrLink, Watch, WatchFingerprint } from "../../types"
import type { Clock, KeyValue, LinkInput, LinkStore, SessionPort } from "../ports"
import { addLink, findLink, removeLink, sameJsonValue, visibleLinks } from "./model"

const SESSION_PREFIX = "links/session/"
const PR_PREFIX = "links/pr/"
/** The hidden-link source, as in `links/model.ts`. */
const TOMBSTONE = "stack-dismissed"
const SCAN_LIMIT = 1000
/** A scan paging loop needs a bound in case a host keeps answering with a cursor. */
const SCAN_MAX_PAGES = 100

const PR_STATES = ["open", "closed", "merged"] as const
const CHECKS_STATES = ["pending", "passing", "failing", "none"] as const
const REVIEW_DECISIONS = ["approved", "changes_requested", "review_required"] as const
const MERGEABILITIES = ["mergeable", "conflicting", "unknown"] as const
const LINK_SOURCES: readonly LinkSource[] = ["manual", "created", "agent", "stack", "stack-dismissed"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null)

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined

/** A stored snapshot, rebuilt field by field so a garbage entry cannot reach the model. */
function parseSnapshot(value: unknown): LinkSnapshot | null {
  if (!isRecord(value)) return null
  const state = oneOf(PR_STATES, value.state)
  if (state === undefined) return null
  if (typeof value.title !== "string" || typeof value.headBranch !== "string") return null
  if (typeof value.baseBranch !== "string" || typeof value.isDraft !== "boolean") return null
  if (typeof value.syncedAt !== "string") return null
  const snapshot: LinkSnapshot = {
    state,
    title: value.title,
    headBranch: value.headBranch,
    baseBranch: value.baseBranch,
    isDraft: value.isDraft,
    updatedAt: stringOrNull(value.updatedAt),
    syncedAt: value.syncedAt,
  }
  if (value.closedAt !== undefined) snapshot.closedAt = stringOrNull(value.closedAt)
  if (value.mergedAt !== undefined) snapshot.mergedAt = stringOrNull(value.mergedAt)
  if (value.author !== undefined) snapshot.author = parseActor(value.author)
  const checks = oneOf(CHECKS_STATES, value.checks)
  if (checks !== undefined) snapshot.checks = checks
  if (value.reviewDecision === null) snapshot.reviewDecision = null
  else if (value.reviewDecision !== undefined) {
    const decision = oneOf(REVIEW_DECISIONS, value.reviewDecision)
    if (decision !== undefined) snapshot.reviewDecision = decision
  }
  const mergeability = oneOf(MERGEABILITIES, value.mergeability)
  if (mergeability !== undefined) snapshot.mergeability = mergeability
  if (typeof value.additions === "number") snapshot.additions = value.additions
  if (typeof value.deletions === "number") snapshot.deletions = value.deletions
  if (typeof value.headSha === "string") snapshot.headSha = value.headSha
  return snapshot
}

function parseActor(value: unknown): Actor | null {
  if (!isRecord(value) || typeof value.login !== "string") return null
  return {
    login: value.login,
    name: stringOrNull(value.name),
    avatarUrl: stringOrNull(value.avatarUrl),
    ...(typeof value.isBot === "boolean" ? { isBot: value.isBot } : {}),
  }
}

/** `undefined` means the stored fingerprint is garbage; `null` is the valid "not read yet". */
function parseFingerprint(value: unknown): WatchFingerprint | null | undefined {
  if (value === null) return null
  if (!isRecord(value)) return undefined
  const state = oneOf(PR_STATES, value.state)
  const checks = oneOf(CHECKS_STATES, value.checks)
  const mergeability = oneOf(MERGEABILITIES, value.mergeability)
  if (state === undefined || checks === undefined || mergeability === undefined) return undefined
  if (typeof value.headSha !== "string" || typeof value.remarks !== "number") return undefined
  if (value.newestRemarkAt !== null && typeof value.newestRemarkAt !== "string") return undefined
  return {
    state,
    headSha: value.headSha,
    checks,
    mergeability,
    remarks: value.remarks,
    newestRemarkAt: value.newestRemarkAt,
  }
}

/** A stored watch, dropped as a whole when it is not readable. */
function parseWatch(value: unknown): Watch | undefined {
  if (!isRecord(value)) return undefined
  if (value.until !== "checks" && value.until !== "merged") return undefined
  if (typeof value.startedAt !== "string") return undefined
  if (typeof value.commentWakes !== "number" || typeof value.failures !== "number") return undefined
  const fingerprint = parseFingerprint(value.fingerprint)
  if (fingerprint === undefined) return undefined
  if (value.checksAwaitedSince !== undefined && value.checksAwaitedSince !== null) {
    if (typeof value.checksAwaitedSince !== "string") return undefined
  }
  return {
    until: value.until,
    startedAt: value.startedAt,
    fingerprint,
    commentWakes: value.commentWakes,
    failures: value.failures,
    ...(value.checksAwaitedSince === undefined
      ? {}
      : { checksAwaitedSince: value.checksAwaitedSince as string | null }),
  }
}

/** A stored link, rebuilt so a garbage entry is skipped instead of failing the whole read. */
function parseLink(value: unknown): PrLink | null {
  if (!isRecord(value)) return null
  if (typeof value.host !== "string" || typeof value.repository !== "string") return null
  if (typeof value.number !== "number" || !Number.isSafeInteger(value.number) || value.number <= 0) {
    return null
  }
  if (typeof value.url !== "string" || typeof value.linkedAt !== "string") return null
  const source = oneOf(LINK_SOURCES, value.source)
  if (source === undefined) return null
  const link: PrLink = {
    ...normalizeKey({ host: value.host, repository: value.repository, number: value.number }),
    url: value.url,
    source,
    linkedAt: value.linkedAt,
    snapshot: parseSnapshot(value.snapshot),
  }
  const watch = parseWatch(value.watch)
  if (watch !== undefined) link.watch = watch
  return link
}

/** One entry of the session metadata mirror. */
interface MirroredLink {
  host: string
  repository: string
  number: number
  url: string
  state: LinkSnapshot["state"] | null
  isDraft: boolean
  title: string | null
}

const mirrorOf = (link: PrLink): MirroredLink => {
  const key = normalizeKey(link)
  return {
    host: key.host,
    repository: key.repository,
    number: key.number,
    url: link.url,
    state: link.snapshot?.state ?? null,
    isDraft: link.snapshot?.isDraft ?? false,
    title: link.snapshot?.title ?? null,
  }
}

/** The default clock, so a store created without one still stamps times. */
const systemClock: Clock = { now: () => Date.now() }

/**
 * Creates the link store.
 * `isBranchPr` tells `unlink` whether the pull request is the session branch's own, which must leave
 * a tombstone so branch discovery does not bring it back. It is asked only when the answer can matter
 * (the link exists, is visible and is not a stack member), and a lookup that fails is taken as "yes".
 */
export function createLinkStore(deps: {
  storage: KeyValue
  sessions: SessionPort
  clock?: Clock
  isBranchPr?: (sessionID: string, key: PrKey) => Promise<boolean>
}): LinkStore {
  const { storage, sessions } = deps
  const clock = deps.clock ?? systemClock
  const locks = new Map<string, Promise<unknown>>()
  const listeners = new Set<(sessionID: string) => void>()

  const nowIso = (): string => new Date(clock.now()).toISOString()

  /** Runs one task at a time per id; a failure does not block the queue behind it. */
  const withLock = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const previous = locks.get(id) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled: Promise<unknown> = run.then(
      () => undefined,
      () => undefined,
    )
    locks.set(id, settled)
    void settled.then(() => {
      if (locks.get(id) === settled) locks.delete(id)
    })
    return run
  }

  const readSession = async (sessionID: string): Promise<PrLink[]> => {
    const value = await storage.get(SESSION_PREFIX + sessionID)
    if (!isRecord(value) || !Array.isArray(value.links)) return []
    const links: PrLink[] = []
    for (const entry of value.links) {
      const link = parseLink(entry)
      if (link !== null) links.push(link)
    }
    return links
  }

  const writeSession = async (sessionID: string, links: readonly PrLink[]): Promise<void> => {
    await storage.set(SESSION_PREFIX + sessionID, { version: 1, links: [...links] })
  }

  const readIndex = async (key: string): Promise<string[]> => {
    const value = await storage.get(PR_PREFIX + key)
    if (!isRecord(value) || !Array.isArray(value.sessions)) return []
    return value.sessions.filter((entry): entry is string => typeof entry === "string")
  }

  const writeIndex = async (key: string, sessionIDs: readonly string[]): Promise<void> => {
    // An entry with no sessions is noise; remove it instead of growing the store forever.
    if (sessionIDs.length === 0) await storage.remove(PR_PREFIX + key)
    else await storage.set(PR_PREFIX + key, { sessions: [...sessionIDs] })
  }

  const addToIndex = (key: string, sessionID: string): Promise<void> =>
    withLock(`${PR_PREFIX}${key}`, async () => {
      const current = await readIndex(key)
      if (current.includes(sessionID)) return
      await writeIndex(key, [...current, sessionID])
    })

  const removeFromIndex = (key: string, sessionID: string): Promise<void> =>
    withLock(`${PR_PREFIX}${key}`, async () => {
      const current = await readIndex(key)
      if (!current.includes(sessionID)) return
      await writeIndex(
        key,
        current.filter((entry) => entry !== sessionID),
      )
    })

  /** Indexes keys that became visible and unindexes keys that became hidden or deleted. */
  const syncIndex = async (
    sessionID: string,
    before: readonly PrLink[],
    after: readonly PrLink[],
  ): Promise<void> => {
    const beforeKeys = new Set(visibleLinks(before).map((link) => keyString(link)))
    const afterKeys = new Set(visibleLinks(after).map((link) => keyString(link)))
    for (const key of afterKeys) if (!beforeKeys.has(key)) await addToIndex(key, sessionID)
    for (const key of beforeKeys) if (!afterKeys.has(key)) await removeFromIndex(key, sessionID)
  }

  /** Read-modify-writes the session record; only when the mirrored array actually changed. */
  const mirrorMetadata = async (sessionID: string, links: readonly PrLink[]): Promise<void> => {
    try {
      const info = await sessions.get(sessionID)
      if (info === null) return
      const metadata = isRecord(info.metadata) ? info.metadata : {}
      const next = visibleLinks(links).map(mirrorOf)
      if (next.length === 0) {
        if (!("pullRequests" in metadata)) return
        const { pullRequests: _removed, ...rest } = metadata
        await sessions.setMetadata(sessionID, rest)
        return
      }
      if (sameJsonValue(metadata.pullRequests, next)) return
      await sessions.setMetadata(sessionID, { ...metadata, pullRequests: next })
    } catch {
      // Storage is the source of truth; a metadata mirror failure must not fail the write.
    }
  }

  const notify = (sessionID: string): void => {
    for (const listener of [...listeners]) {
      try {
        listener(sessionID)
      } catch {
        // A listener that throws must not break the store or the other listeners.
      }
    }
  }

  /** Persists a changed array, then the index, the mirror and finally the listeners. */
  const commit = async (
    sessionID: string,
    before: readonly PrLink[],
    after: readonly PrLink[],
  ): Promise<void> => {
    // An empty record is noise: `sessions()` would keep listing a session with no links forever.
    if (after.length === 0) await storage.remove(SESSION_PREFIX + sessionID)
    else await writeSession(sessionID, after)
    await syncIndex(sessionID, before, after)
    await mirrorMetadata(sessionID, after)
    notify(sessionID)
  }

  /**
   * Whether a removal must leave a tombstone, i.e. whether the pull request is the session branch's
   * own. A lookup that fails answers "yes": a dismissed branch pull request must not be re-added by
   * branch discovery just because the host could not be asked, and a tombstone is recoverable while
   * a delete is not.
   */
  const branchPr = async (sessionID: string, key: PrKey): Promise<boolean> => {
    if (deps.isBranchPr === undefined) return false
    try {
      return await deps.isBranchPr(sessionID, key)
    } catch {
      return true
    }
  }

  return {
    all: (sessionID) => readSession(sessionID),

    link: (sessionID: string, input: LinkInput) =>
      withLock(sessionID, async () => {
        const before = await readSession(sessionID)
        const result = addLink(before, input, nowIso())
        if (!result.added) return { links: before, added: false }
        await commit(sessionID, before, result.links)
        return { links: result.links, added: true }
      }),

    unlink: async (sessionID: string, key: PrKey) => {
      // Look first: a key the session does not hold, an existing tombstone, or a stack member needs no
      // branch lookup at all (`removeLink` keeps the tombstone for a stack member unconditionally).
      const known = findLink(await readSession(sessionID), key)
      const keepTombstone =
        known === undefined || known.source === TOMBSTONE || known.source === "stack"
          ? false
          : // Asked outside the session lock: the lookup may read the store itself.
            await branchPr(sessionID, key)
      return withLock(sessionID, async () => {
        const before = await readSession(sessionID)
        const result = removeLink(before, key, { keepTombstone })
        if (!result.removed) return { links: before, removed: false }
        await commit(sessionID, before, result.links)
        return { links: result.links, removed: true }
      })
    },

    update: (sessionID: string, change: (links: PrLink[]) => PrLink[]) =>
      withLock(sessionID, async () => {
        const before = await readSession(sessionID)
        const after = change(before)
        // The same array means "nothing to change": no write, no index churn, no event.
        if (after === before) return before
        await commit(sessionID, before, after)
        return after
      }),

    sessionsFor: async (key: PrKey) => {
      const normal = normalizeKey(key)
      const sessionIDs = await readIndex(keyString(normal))
      const sessions: { sessionID: string; source: LinkSource }[] = []
      for (const sessionID of sessionIDs) {
        const links = await readSession(sessionID)
        const link = findLink(visibleLinks(links), normal)
        // A stale index entry is skipped, not reported.
        if (link !== undefined) sessions.push({ sessionID, source: link.source })
      }
      return sessions
    },

    sessions: async () => {
      const ids: string[] = []
      const seen = new Set<string>()
      let after: string | undefined
      for (let page = 0; page < SCAN_MAX_PAGES; page += 1) {
        const result = await storage.scan({ prefix: SESSION_PREFIX, after, limit: SCAN_LIMIT })
        for (const entry of result.entries) {
          if (!entry.key.startsWith(SESSION_PREFIX)) continue
          const sessionID = entry.key.slice(SESSION_PREFIX.length)
          if (sessionID.length === 0 || seen.has(sessionID)) continue
          seen.add(sessionID)
          ids.push(sessionID)
        }
        if (result.next === undefined || result.next === after) break
        after = result.next
      }
      return ids
    },

    forget: (sessionID: string) =>
      withLock(sessionID, async () => {
        const links = await readSession(sessionID)
        await storage.remove(SESSION_PREFIX + sessionID)
        const keys = new Set(links.map((link) => keyString(link)))
        for (const key of keys) await removeFromIndex(key, sessionID)
      }),

    onChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
