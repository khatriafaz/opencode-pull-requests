/**
 * Watches: a session asks to be woken when a pull request changes.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/orchestration-v2/pullRequestWatch.ts
 * and apps/server/src/orchestration-v2/PullRequestWatchReactor.ts. T3 evaluates a watch against a pull request
 * detail plus a remark list; here the summary carries everything a GitHub summary can say, so a sweep is one read.
 */
import { sameKey, prUrl } from "../key"
import type { PrKey, PrLink, PrSummary, Watch, WatchFingerprint, WatchUntil } from "../types"
import { PrError, isPrError, type Clock, type LinkStore, type PrReads, type SessionPort } from "./ports"

/** Checks take minutes; faster sweeps waste the account's shared GitHub quota. */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/orchestration-v2/PullRequestWatchReactor.ts
export const WATCH_SWEEP_MS = 120_000
/** Consecutive reads that failed before the watch is dropped. */
export const WATCH_READ_FAILURE_LIMIT = 8
/** Bounds consecutive comment-only wakes to stop bot reply loops; check, conflict or push news resets it. */
export const WATCH_COMMENT_WAKE_LIMIT = 10
/** How long a head may go without any check before the agent is told none reported. */
export const WATCH_NO_CHECKS_MS = 15 * 60_000

interface WatcherDeps {
  store: LinkStore
  reads: PrReads
  sessions: SessionPort
  clock?: Clock
}

/** What a summary looks like to a watch. Only what a summary changes can be told apart here. */
export function fingerprintOf(summary: PrSummary): WatchFingerprint {
  return {
    state: summary.state,
    headSha: summary.headSha,
    checks: summary.checks,
    mergeability: summary.mergeability,
    remarks: summary.commentCount,
    newestRemarkAt: summary.updatedAt,
  }
}

const shortSha = (sha: string) => sha.slice(0, 7)
const iso = (ms: number) => new Date(ms).toISOString()

/**
 * What changed between two reads, as message lines, and whether the watch is over.
 * `commentOnly` marks a wake caused by comments alone, which the wake budget counts.
 */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/orchestration-v2/pullRequestWatch.ts
export function compareFingerprints(input: {
  previous: WatchFingerprint
  next: WatchFingerprint
  watch: Watch
  summary: PrSummary
  now: number
}): { lines: string[]; commentOnly: boolean; end: boolean; watch: Watch } {
  const { previous, next, summary, now } = input
  const lines: string[] = []

  // An ended pull request says nothing else that matters.
  if (next.state === "merged" || next.state === "closed") {
    lines.push(next.state === "merged" ? "- It was merged." : "- It was closed without merging.")
    return { lines, commentOnly: false, end: true, watch: { ...input.watch, fingerprint: next } }
  }

  const headMoved = previous.headSha !== next.headSha
  let checksAwaitedSince = input.watch.checksAwaitedSince ?? null

  if (next.checks === "passing" && previous.checks !== "passing") {
    lines.push(`- All checks passed on ${shortSha(next.headSha)}.`)
  } else if (next.checks === "failing" && previous.checks !== "failing") {
    lines.push(`- Checks failed on ${shortSha(next.headSha)}.`)
  }

  if (headMoved) {
    lines.push(`- New commits were pushed (${shortSha(previous.headSha)} → ${shortSha(next.headSha)}).`)
    checksAwaitedSince = iso(now)
  }

  // A conflict is news once per head: a host still computing after a push answers "unknown", which is not a change.
  if (next.mergeability === "conflicting" && (headMoved || previous.mergeability !== "conflicting")) {
    lines.push(`- The branch now conflicts with ${summary.baseBranch}.`)
  }

  const added = next.remarks - previous.remarks
  const remarkLine =
    added > 0 ? `- ${added} new comment${added === 1 ? "" : "s"} or review${added === 1 ? "" : "s"}.` : undefined
  if (remarkLine !== undefined) lines.push(remarkLine)

  // The clock runs while a head reports no checks, and is told once: it restarts only on a push or on the first read
  // that finds none where there was a rollup before, never by arming itself again after the warning.
  if (next.checks !== "none") checksAwaitedSince = null
  else if (checksAwaitedSince === null && previous.checks !== "none") checksAwaitedSince = iso(now)

  let noChecksTold = false
  if (next.checks === "none" && checksAwaitedSince !== null) {
    if (now - Date.parse(checksAwaitedSince) >= WATCH_NO_CHECKS_MS) {
      lines.push(`- No checks have reported on ${shortSha(next.headSha)} after 15 minutes.`)
      checksAwaitedSince = null
      noChecksTold = true
    }
  }

  const commentOnly = lines.length === 1 && lines[0] === remarkLine
  let commentWakes = input.watch.commentWakes
  if (lines.length > 0) commentWakes = commentOnly ? commentWakes + 1 : 0

  // A checks watch ends on the checks *event* for the current head, never on a wake that merely happens while the
  // rollup stands at passing or failing: a comment or a push must not end it in place of the checks news.
  const checksLine =
    (next.checks === "passing" && previous.checks !== "passing") ||
    (next.checks === "failing" && previous.checks !== "failing")
  const checksDone = checksLine || noChecksTold
  let end = input.watch.until === "checks" && checksDone && lines.length > 0
  if (commentOnly && commentWakes >= WATCH_COMMENT_WAKE_LIMIT) {
    lines.push(`- Stopped watching after ${WATCH_COMMENT_WAKE_LIMIT} comment-only updates.`)
    end = true
  }

  return {
    lines,
    commentOnly,
    end,
    watch: { ...input.watch, fingerprint: next, commentWakes, checksAwaitedSince },
  }
}

/** The line for checks that had already finished when the watch started, so the first sweep can answer at once. */
export function finishedChecksLine(summary: PrSummary): string {
  const verdict = summary.checks === "passing" ? "passed" : "failed"
  return `- Checks already finished on ${shortSha(summary.headSha)}: ${verdict}.`
}

/** The message sent to the agent, standing instructions included so a wake needs no other context. */
export function wakeMessage(summary: PrSummary, lines: string[], ended: boolean): string {
  return [
    `Pull request ${summary.repository}#${summary.number} "${summary.title}" changed:`,
    ...lines,
    "",
    summary.url,
    "",
    ended
      ? "No longer watching this pull request."
      : "Still watching. End your turn when there is nothing to do; you will be woken again.",
  ].join("\n")
}

const sameWatch = (a: Watch, b: Watch) => JSON.stringify(a) === JSON.stringify(b)

const replaceAt = (links: PrLink[], index: number, link: PrLink): PrLink[] => [
  ...links.slice(0, index),
  link,
  ...links.slice(index + 1),
]

interface SweepTarget {
  sessionID: string
  key: PrKey
  watch: Watch
}

const keyOf = (link: PrLink): PrKey => ({ host: link.host, repository: link.repository, number: link.number })

/**
 * Starts, stops and sweeps watches. A watch lives on the session's link, so the pull request stays linked and the
 * watch survives a restart of the plugin.
 */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/orchestration-v2/PullRequestWatchReactor.ts
export function createWatcher(deps: WatcherDeps) {
  const clock: Clock = deps.clock ?? { now: () => Date.now() }
  let sweeping = false

  const writeWatch = async (sessionID: string, key: PrKey, watch: Watch | null): Promise<void> => {
    await deps.store.update(sessionID, (links) => {
      const index = links.findIndex((link) => sameKey(link, key))
      if (index < 0) return links
      const link = links[index]!
      const next: PrLink = { ...link }
      if (watch === null) delete next.watch
      else next.watch = watch
      return replaceAt(links, index, next)
    })
  }

  /** Starts (or restarts) a watch. Links the pull request with source "agent" first when it is not linked. */
  const start = async (sessionID: string, key: PrKey, until: WatchUntil = "checks"): Promise<void> => {
    const links = await deps.store.all(sessionID)
    // A `stack-dismissed` tombstone is hidden, so watching the pull request links it again.
    const existing = links.find((link) => sameKey(link, key) && link.source !== "stack-dismissed")
    const state = existing?.snapshot?.state
    if (state === "merged") throw new PrError("refused", "This pull request is merged.")
    if (state === "closed") throw new PrError("refused", "This pull request is closed.")
    if (existing === undefined) await deps.store.link(sessionID, { key, url: prUrl(key), source: "agent" })
    await writeWatch(sessionID, key, {
      until,
      startedAt: iso(clock.now()),
      fingerprint: null,
      commentWakes: 0,
      failures: 0,
      checksAwaitedSince: null,
    })
  }

  /** Stops a watch. The pull request stays linked. */
  const stop = async (sessionID: string, key: PrKey): Promise<void> => {
    await writeWatch(sessionID, key, null)
  }

  const targets = async (): Promise<SweepTarget[]> => {
    const found: SweepTarget[] = []
    for (const sessionID of await deps.store.sessions()) {
      for (const link of await deps.store.all(sessionID)) {
        // A `stack-dismissed` tombstone is hidden from the UI and must not wake anyone.
        if (link.watch !== undefined && link.source !== "stack-dismissed") {
          found.push({ sessionID, key: keyOf(link), watch: link.watch })
        }
      }
    }
    return found
  }

  /**
   * Applies a successful read. The prompt goes out before the new fingerprint is stored: when the session refuses it,
   * the old fingerprint stays and the read counts as failed, so the next sweep reports the same change again instead of
   * losing the wake.
   */
  const recordRead = async (target: SweepTarget, summary: PrSummary, now: number): Promise<void> => {
    const fingerprint = fingerprintOf(summary)
    const pending: { message?: string; end: boolean; watch: Watch } = { end: false, watch: target.watch }

    // Compute only, so no session prompt runs under the link lock.
    await deps.store.update(target.sessionID, (links) => {
      const index = links.findIndex((link) => sameKey(link, target.key))
      if (index < 0) return links
      const watch = links[index]!.watch
      // A stop or restart during the read wins over what this read saw.
      if (watch === undefined || watch.startedAt !== target.watch.startedAt) return links
      if (watch.fingerprint === null) {
        const finished = summary.checks === "passing" || summary.checks === "failing"
        if (watch.until === "checks" && summary.state === "open" && finished) {
          // The common "watch an already green pull request" case: answer at once and end, rather than arming a watch
          // that no later sweep could ever satisfy.
          pending.message = wakeMessage(summary, [finishedChecksLine(summary)], true)
          pending.end = true
          return links
        }
        pending.watch = {
          ...watch,
          fingerprint,
          failures: 0,
          checksAwaitedSince: summary.checks === "none" ? iso(now) : null,
        }
        return links
      }
      const result = compareFingerprints({ previous: watch.fingerprint, next: fingerprint, watch, summary, now })
      if (result.lines.length > 0) pending.message = wakeMessage(summary, result.lines, result.end)
      pending.end = result.end
      pending.watch = { ...result.watch, failures: 0 }
      return links
    })

    if (pending.message !== undefined) {
      try {
        await deps.sessions.prompt(target.sessionID, pending.message)
      } catch {
        // The wake never reached the agent: keep the old fingerprint and count the read as failed.
        await recordFailure(target)
        return
      }
    }

    await deps.store.update(target.sessionID, (links) => {
      const index = links.findIndex((link) => sameKey(link, target.key))
      if (index < 0) return links
      const link = links[index]!
      const watch = link.watch
      if (watch === undefined || watch.startedAt !== target.watch.startedAt) return links
      if (pending.end) {
        const next: PrLink = { ...link }
        delete next.watch
        return replaceAt(links, index, next)
      }
      return sameWatch(watch, pending.watch) ? links : replaceAt(links, index, { ...link, watch: pending.watch })
    })
  }

  /** Applies a failed read. At the limit the watch is dropped and the agent is told why. */
  const recordFailure = async (target: SweepTarget): Promise<void> => {
    const out: { message?: string } = {}
    await deps.store.update(target.sessionID, (links) => {
      const index = links.findIndex((link) => sameKey(link, target.key))
      if (index < 0) return links
      const link = links[index]!
      const watch = link.watch
      if (watch === undefined || watch.startedAt !== target.watch.startedAt) return links
      const failures = watch.failures + 1
      if (failures < WATCH_READ_FAILURE_LIMIT) {
        return replaceAt(links, index, { ...link, watch: { ...watch, failures } })
      }
      const next: PrLink = { ...link }
      delete next.watch
      out.message =
        `Stopped watching ${target.key.repository}#${target.key.number}: ` +
        `GitHub could not be read ${WATCH_READ_FAILURE_LIMIT} times in a row.`
      return replaceAt(links, index, next)
    })
    if (out.message !== undefined) {
      try {
        await deps.sessions.prompt(target.sessionID, out.message)
      } catch {
        // The watch is dropped either way; a refused prompt cannot bring it back.
      }
    }
  }

  /** One pass over every watched link. Never throws, and skips while a previous pass is still running. */
  const sweep = async (): Promise<void> => {
    if (sweeping) return
    sweeping = true
    try {
      for (const target of await targets()) {
        let summary: PrSummary
        try {
          summary = await deps.reads.summary(target.key, { fresh: true })
        } catch (error) {
          // A rate limit pauses the whole sweep; nothing else would succeed either.
          if (isPrError(error) && error.type === "rate_limited") return
          await recordFailure(target)
          continue
        }
        await recordRead(target, summary, clock.now())
      }
    } catch {
      // A broken store must not stop the timer; the next pass tries again.
    } finally {
      sweeping = false
    }
  }

  /** Starts the timer (default WATCH_SWEEP_MS). Returns a stop function. */
  const run = (intervalMs: number = WATCH_SWEEP_MS): (() => void) => {
    void sweep()
    const timer = setInterval(() => void sweep(), intervalMs)
    return () => clearInterval(timer)
  }

  return { start, stop, sweep, run }
}
