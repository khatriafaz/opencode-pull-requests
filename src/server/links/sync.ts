/**
 * Snapshot sync: keeps each linked pull request's stored snapshot close to the host without spending
 * a request every minute. Only the session's due links are read, one batched request per session.
 *
 * The cadence constants and the due rule are ported from T3 Code's sync reactor:
 * t3code/apps/server/src/orchestration-v2/PullRequestSyncReactor.ts (isDue, lines 520-545).
 */
import { keyString } from "../../key"
import type { LinkSnapshot, PrKey, PrLink, PrSummary } from "../../types"
import { isPrError } from "../ports"
import type { Clock, LinkStore, PrReads } from "../ports"
import { applySnapshot, sameSnapshot, snapshotFromSummary } from "./model"

/** A pull request the host changed this recently is read every minute. */
const ACTIVE_CHANGE_MS = 60 * 60 * 1_000
const ACTIVE_INTERVAL_MS = 60 * 1_000
/** Everything else is read every five minutes, as T3 does. */
const QUIET_INTERVAL_MS = 5 * 60 * 1_000
/** A pull request untouched for a week is read every half hour. */
const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1_000
const SLOW_INTERVAL_MS = 30 * 60 * 1_000
/** A link whose last read returned nothing (missing or unreadable) is retried slowly. */
const MISSING_INTERVAL_MS = 15 * 60 * 1_000
/** A pull request closed this long ago is rarely reopened. */
const CLOSED_FINAL_AFTER_MS = 24 * 60 * 60 * 1_000
/** Rewrite an unchanged snapshot at least this often, so `syncedAt` still says "we looked". */
const REWRITE_INTERVAL_MS = 10 * 60 * 1_000
const DEFAULT_INTERVAL_MS = 60_000
/** A rate-limited host pauses every session until the host says otherwise. */
const RATE_LIMIT_PAUSE_MS = 5 * 60 * 1_000
/** A failed read backs off 60 s, doubling up to 15 min, and resets on the next success. */
const FAILED_READ_BACKOFF_MS = 60 * 1_000
const FAILED_READ_MAX_BACKOFF_MS = 15 * 60 * 1_000
/** Sessions read in parallel in one sweep. */
const SWEEP_CONCURRENCY = 4

const TOMBSTONE = "stack-dismissed"

/** Epoch milliseconds for an ISO time, or null when it is missing or unreadable. */
function timeOf(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/** The default clock, so a sync created without one still schedules. */
const systemClock: Clock = { now: () => Date.now() }

/**
 * Creates the snapshot sync.
 * `onPrChanged` fires only for a change a reader cares about (state, head, checks, review decision
 * or mergeability), not for a title tweak or a rewritten `syncedAt`.
 */
export function createSync(deps: {
  store: LinkStore
  reads: PrReads
  clock?: Clock
  /** Called when a pull request's state, head, checks, review decision or mergeability changed. */
  onPrChanged?: (key: PrKey) => void
}): {
  /** Refreshes the due links of one session (all of them with `force`). */
  syncSession(sessionID: string, options?: { force?: boolean }): Promise<void>
  /** One pass over every session with links. */
  sweep(): Promise<void>
  /** Starts the timer (default every 60 000 ms). Returns a stop function. */
  start(intervalMs?: number): () => void
  /** Exported for tests. */
  isDue(link: PrLink, now: number): boolean
} {
  const { store, reads } = deps
  const clock = deps.clock ?? systemClock
  const onPrChanged = deps.onPrChanged

  /** Per-link time of the last read attempt, in memory: the snapshot only says when it was stored. */
  const lastReads = new Map<string, number>()
  /** Keys whose last read returned nothing. */
  const missing = new Set<string>()
  /** Consecutive failed reads per session. */
  const failures = new Map<string, number>()
  /** Earliest time that session may be read again after a failure. */
  const retryAt = new Map<string, number>()
  /** No session is read before this time after a rate limit. */
  let pausedUntil = 0
  let sweeping = false

  /** The host-changed cadence. A missing read has its own, slower interval (see `isDue`). */
  const intervalOf = (link: PrLink, now: number): number => {
    const updatedAt = timeOf(link.snapshot?.updatedAt)
    if (updatedAt !== null) {
      if (now - updatedAt < ACTIVE_CHANGE_MS) return ACTIVE_INTERVAL_MS
      if (now - updatedAt >= QUIET_AFTER_MS) return SLOW_INTERVAL_MS
    }
    return QUIET_INTERVAL_MS
  }

  const isDue = (link: PrLink, now: number): boolean => {
    // A tombstone is hidden: nothing shows its snapshot, so nothing reads it.
    if (link.source === TOMBSTONE) return false
    // Merged (with its merge time) and long-closed pull requests are final for the sweep.
    if (link.snapshot?.state === "merged" && link.snapshot.mergedAt != null) return false
    if (link.snapshot?.state === "closed") {
      const closedAt = timeOf(link.snapshot.closedAt)
      if (closedAt !== null && now - closedAt >= CLOSED_FINAL_AFTER_MS) return false
    }
    const id = keyString(link)
    const readAt = lastReads.get(id) ?? timeOf(link.snapshot?.syncedAt) ?? 0
    // Checked before the "no snapshot is due at once" rule: a link that could never be read is retried
    // slowly instead of on every sweep. A never-read link is not in `missing`, so it is still due now.
    if (missing.has(id)) return now - readAt >= MISSING_INTERVAL_MS
    if (link.snapshot === null) return true
    return now - readAt >= intervalOf(link, now)
  }

  /** A change the UI must hear about: the fields a row and its badge draw from live host state. */
  const fieldsChanged = (before: LinkSnapshot | null, after: LinkSnapshot): boolean =>
    before === null ||
    before.state !== after.state ||
    before.headSha !== after.headSha ||
    before.checks !== after.checks ||
    before.reviewDecision !== after.reviewDecision ||
    before.mergeability !== after.mergeability

  const recordFailure = (sessionID: string, error: unknown, now: number): void => {
    if (isPrError(error) && error.type === "rate_limited") {
      const retry = typeof error.data.retryAt === "string" ? timeOf(error.data.retryAt) : null
      pausedUntil = retry ?? now + RATE_LIMIT_PAUSE_MS
      return
    }
    const count = (failures.get(sessionID) ?? 0) + 1
    failures.set(sessionID, count)
    const backoff = Math.min(FAILED_READ_BACKOFF_MS * 2 ** (count - 1), FAILED_READ_MAX_BACKOFF_MS)
    retryAt.set(sessionID, now + backoff)
  }

  const recordSuccess = (sessionID: string): void => {
    failures.delete(sessionID)
    retryAt.delete(sessionID)
  }

  const syncSession = async (sessionID: string, options?: { force?: boolean }): Promise<void> => {
    try {
      const now = clock.now()
      if (pausedUntil > now) return
      // A forced refresh (the user asked) ignores the failure backoff, never the host's rate-limit pause.
      if (options?.force !== true && (retryAt.get(sessionID) ?? 0) > now) return
      const links = await store.all(sessionID)
      const due = links.filter(
        (link) => link.source !== TOMBSTONE && (options?.force === true || isDue(link, now)),
      )
      if (due.length === 0) return
      const keys: PrKey[] = due.map((link) => ({
        host: link.host,
        repository: link.repository,
        number: link.number,
      }))
      let summaries: Map<string, PrSummary | null>
      try {
        summaries = await reads.summaries(keys, { fresh: true })
      } catch (error) {
        recordFailure(sessionID, error, now)
        return
      }
      recordSuccess(sessionID)
      const writes = new Map<string, LinkSnapshot>()
      const changed: PrKey[] = []
      for (const link of due) {
        const id = keyString(link)
        // Recorded even for a null result: this is when we last asked.
        lastReads.set(id, now)
        const summary = summaries.get(id) ?? null
        if (summary === null) {
          missing.add(id)
          continue
        }
        missing.delete(id)
        const snapshot = snapshotFromSummary(summary, nowIso(now))
        const same = sameSnapshot(link.snapshot, snapshot)
        const storedAt = link.snapshot === null ? null : timeOf(link.snapshot.syncedAt)
        if (same && storedAt !== null && now - storedAt < REWRITE_INTERVAL_MS) continue
        writes.set(id, snapshot)
        if (fieldsChanged(link.snapshot, snapshot)) {
          changed.push({ host: link.host, repository: link.repository, number: link.number })
        }
      }
      if (writes.size > 0) {
        await store.update(sessionID, (current) => {
          let next = current
          for (const [id, snapshot] of writes) {
            const link = next.find((entry) => keyString(entry) === id)
            // A link unlinked while the read was in flight is left alone.
            if (link === undefined) continue
            next = applySnapshot(next, link, snapshot)
          }
          return next
        })
      }
      // One listener must not stop the others or hide the rest of the changed pull requests.
      for (const key of changed) {
        try {
          onPrChanged?.(key)
        } catch {
          // A broken listener is not the sync's failure.
        }
      }
    } catch {
      // Sync is background work: a failure must never reach the caller.
    }
  }

  const sweep = async (): Promise<void> => {
    if (sweeping) return
    sweeping = true
    try {
      const sessionIDs = await store.sessions()
      let cursor = 0
      const take = (): string | undefined => {
        const sessionID = sessionIDs[cursor]
        cursor += 1
        return sessionID
      }
      const workers = Array.from(
        { length: Math.min(SWEEP_CONCURRENCY, sessionIDs.length) },
        async () => {
          for (let sessionID = take(); sessionID !== undefined; sessionID = take()) {
            await syncSession(sessionID)
          }
        },
      )
      await Promise.all(workers)
    } catch {
      // A failing scan or session read is retried by the next sweep.
    } finally {
      sweeping = false
    }
  }

  const start = (intervalMs = DEFAULT_INTERVAL_MS): (() => void) => {
    const timer = setInterval(() => {
      void sweep()
    }, intervalMs)
    // Timers must not keep the server process alive on their own.
    ;(timer as unknown as { unref?: () => void }).unref?.()
    return () => clearInterval(timer)
  }

  return { syncSession, sweep, start, isDue }
}

/** The ISO stamp of a read taken at epoch milliseconds. */
function nowIso(ms: number): string {
  return new Date(ms).toISOString()
}
