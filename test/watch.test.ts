import { describe, expect, test } from "bun:test"
import { isPrError, PrError } from "../src/server/ports"
import type { LinkStore, PrReads, SessionPort } from "../src/server/ports"
import {
  compareFingerprints,
  createWatcher,
  fingerprintOf,
  WATCH_COMMENT_WAKE_LIMIT,
  WATCH_NO_CHECKS_MS,
  WATCH_READ_FAILURE_LIMIT,
  wakeMessage,
} from "../src/server/watch"
import { sameKey } from "../src/key"
import type { LinkSnapshot, PrKey, PrLink, PrSummary, Watch, WatchFingerprint } from "../src/types"

const AT = "2026-01-05T10:00:00.000Z"
const KEY: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }

const summaryOf = (overrides: Partial<PrSummary> = {}): PrSummary => ({
  host: "github.com",
  repository: "octo/widgets",
  number: 12,
  url: "https://github.com/octo/widgets/pull/12",
  title: "Fix the widget",
  state: "open",
  isDraft: false,
  author: null,
  headBranch: "fix/widget",
  baseBranch: "main",
  headSha: "1234567890abcdef",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  closedAt: null,
  mergedAt: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  commentCount: 0,
  labels: [],
  checks: "pending",
  reviewDecision: null,
  mergeability: "mergeable",
  ...overrides,
})

const snapshotOf = (overrides: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  state: "open",
  title: "Fix the widget",
  headBranch: "fix/widget",
  baseBranch: "main",
  isDraft: false,
  updatedAt: null,
  syncedAt: AT,
  ...overrides,
})

const linkOf = (overrides: Partial<PrLink> = {}): PrLink => ({
  host: KEY.host,
  repository: KEY.repository,
  number: KEY.number,
  url: "https://github.com/octo/widgets/pull/12",
  source: "manual",
  linkedAt: AT,
  snapshot: snapshotOf(),
  ...overrides,
})

const watchOf = (overrides: Partial<Watch> = {}): Watch => ({
  until: "checks",
  startedAt: AT,
  fingerprint: null,
  commentWakes: 0,
  failures: 0,
  checksAwaitedSince: null,
  ...overrides,
})

const createStore = (initial: { sessionID: string; links: PrLink[] }[]) => {
  const sessions = new Map<string, PrLink[]>(initial.map((entry) => [entry.sessionID, entry.links]))
  const store: LinkStore = {
    async all(sessionID) {
      return [...(sessions.get(sessionID) ?? [])]
    },
    async link(sessionID, input) {
      const current = sessions.get(sessionID) ?? []
      if (current.some((link) => sameKey(link, input.key))) return { links: current, added: false }
      const next = [
        ...current,
        { ...input.key, url: input.url, source: input.source, linkedAt: AT, snapshot: null } satisfies PrLink,
      ]
      sessions.set(sessionID, next)
      return { links: next, added: true }
    },
    async unlink(sessionID, key) {
      const current = sessions.get(sessionID) ?? []
      const next = current.filter((link) => !sameKey(link, key))
      sessions.set(sessionID, next)
      return { links: next, removed: next.length !== current.length }
    },
    async update(sessionID, change) {
      const next = change([...(sessions.get(sessionID) ?? [])])
      sessions.set(sessionID, [...next])
      return next
    },
    async sessionsFor() {
      return []
    },
    async sessions() {
      return [...sessions.entries()].filter(([, links]) => links.length > 0).map(([id]) => id)
    },
    async forget(sessionID) {
      sessions.delete(sessionID)
    },
    onChange() {
      return () => {}
    },
  }
  return { store, sessions }
}

const unimplemented = () => Promise.reject(new Error("not used by this test"))

const createReads = () => {
  const queue: Array<() => Promise<PrSummary>> = []
  const calls: string[] = []
  const reads: PrReads = {
    async summary(key) {
      calls.push(`${key.repository}#${key.number}`)
      const next = queue.shift()
      if (next === undefined) throw new Error("no summary queued")
      return next()
    },
    summaries: unimplemented,
    detail: unimplemented,
    activity: unimplemented,
    checks: unimplemented,
    diff: unimplemented,
    list: unimplemented,
    forBranch: unimplemented,
    labelCandidates: unimplemented,
    reviewerCandidates: unimplemented,
    invalidate: () => {},
  }
  return { reads, queue, calls }
}

const createSessions = (options: { fail?: () => boolean } = {}) => {
  const prompts: { sessionID: string; text: string }[] = []
  const sessions: SessionPort = {
    async get(sessionID) {
      return { id: sessionID, title: null, directory: "/tmp/repo", parentID: null, metadata: {} }
    },
    async setMetadata() {},
    async prompt(sessionID, text) {
      if (options.fail?.() === true) throw new Error("the session refused the message")
      prompts.push({ sessionID, text })
    },
  }
  return { sessions, prompts }
}

const ok = (summary: PrSummary) => () => Promise.resolve(summary)
const bad = (error: unknown) => () => Promise.reject(error)

const watched = (overrides: Partial<PrLink> = {}) =>
  linkOf({ source: "agent", watch: watchOf({ fingerprint: fingerprintOf(summaryOf()) }), ...overrides })

describe("fingerprintOf", () => {
  test("reads everything a summary can change", () => {
    const summary = summaryOf({ commentCount: 3, checks: "passing", mergeability: "conflicting" })
    expect(fingerprintOf(summary)).toEqual({
      state: "open",
      headSha: "1234567890abcdef",
      checks: "passing",
      mergeability: "conflicting",
      remarks: 3,
      newestRemarkAt: "2026-01-02T00:00:00.000Z",
    } satisfies WatchFingerprint)
  })
})

describe("compareFingerprints", () => {
  const compare = (previous: Partial<PrSummary>, next: Partial<PrSummary>, watch: Partial<Watch> = {}) => {
    const before = summaryOf(previous)
    const after = summaryOf(next)
    return compareFingerprints({
      previous: fingerprintOf(before),
      next: fingerprintOf(after),
      watch: watchOf(watch),
      summary: after,
      now: Date.parse(AT),
    })
  }

  test("reports a merge and ends", () => {
    const result = compare({}, { state: "merged", mergedAt: AT }, { until: "merged" })
    expect(result.lines).toEqual(["- It was merged."])
    expect(result.end).toBe(true)
  })

  test("reports a close without a merge and ends", () => {
    const result = compare({}, { state: "closed", closedAt: AT }, { until: "merged" })
    expect(result.lines).toEqual(["- It was closed without merging."])
    expect(result.end).toBe(true)
  })

  test("reports checks passing, and ends a checks watch", () => {
    const kept = compare({ checks: "pending" }, { checks: "passing" }, { until: "merged" })
    expect(kept.lines).toEqual(["- All checks passed on 1234567."])
    expect(kept.end).toBe(false)
    const ended = compare({ checks: "pending" }, { checks: "passing" }, { until: "checks" })
    expect(ended.end).toBe(true)
  })

  test("reports checks failing, and ends a checks watch", () => {
    const kept = compare({ checks: "none" }, { checks: "failing" }, { until: "merged" })
    expect(kept.lines).toEqual(["- Checks failed on 1234567."])
    expect(kept.end).toBe(false)
    expect(compare({ checks: "pending" }, { checks: "failing" }, { until: "checks" }).end).toBe(true)
  })

  test("a comment-only wake does not end a checks watch on an already green pull request", () => {
    const result = compare(
      { checks: "passing", commentCount: 1 },
      { checks: "passing", commentCount: 2 },
      { until: "checks" },
    )
    expect(result.lines).toEqual(["- 1 new comment or review."])
    expect(result.end).toBe(false)

    // Nor does a push: its new head has not reported checks yet.
    const pushed = compare(
      { checks: "passing" },
      { checks: "passing", headSha: "fedcba9876543210" },
      { until: "checks" },
    )
    expect(pushed.lines).toEqual(["- New commits were pushed (1234567 → fedcba9)."])
    expect(pushed.end).toBe(false)
  })

  test("a checks watch ends only on the checks line for the new head", () => {
    const pushed = compare(
      { checks: "pending" },
      { checks: "none", headSha: "fedcba9876543210" },
      { until: "checks", checksAwaitedSince: null },
    )
    expect(pushed.end).toBe(false)
    const finished = compare(
      { checks: "none", headSha: "fedcba9876543210" },
      { checks: "passing", headSha: "fedcba9876543210" },
      { until: "checks", checksAwaitedSince: null },
    )
    expect(finished.lines).toEqual(["- All checks passed on fedcba9."])
    expect(finished.end).toBe(true)
  })

  test("reports a pushed head and restarts the no-checks clock", () => {
    const result = compare(
      { checks: "passing" },
      { checks: "none", headSha: "fedcba9876543210" },
      { until: "merged", checksAwaitedSince: null },
    )
    expect(result.lines).toContain("- New commits were pushed (1234567 → fedcba9).")
    expect(result.watch.checksAwaitedSince).toBe(AT)
  })

  test("reports a conflict once per head", () => {
    const result = compare({}, { mergeability: "conflicting" })
    expect(result.lines).toEqual(["- The branch now conflicts with main."])
    const again = compare({ mergeability: "conflicting" }, { mergeability: "conflicting" })
    expect(again.lines).toEqual([])
    const pushed = compare(
      { mergeability: "conflicting" },
      { mergeability: "conflicting", headSha: "fedcba9876543210" },
    )
    expect(pushed.lines).toContain("- The branch now conflicts with main.")
  })

  test("reports new comments as a comment-only wake", () => {
    const result = compare({ commentCount: 1 }, { commentCount: 3 })
    expect(result.lines).toEqual(["- 2 new comments or reviews."])
    expect(result.commentOnly).toBe(true)
    expect(result.watch.commentWakes).toBe(1)
    expect(result.end).toBe(false)
  })

  test("resets the comment budget when something else is news", () => {
    const result = compare({ commentCount: 1 }, { commentCount: 2, checks: "failing" }, { commentWakes: 4 })
    expect(result.commentOnly).toBe(false)
    expect(result.watch.commentWakes).toBe(0)
  })

  test("ends the watch at ten comment-only wakes", () => {
    let watch = watchOf({ commentWakes: 0 })
    let end = false
    let lines: string[] = []
    for (let wake = 1; wake <= WATCH_COMMENT_WAKE_LIMIT; wake += 1) {
      const result = compareFingerprints({
        previous: fingerprintOf(summaryOf({ commentCount: wake - 1 })),
        next: fingerprintOf(summaryOf({ commentCount: wake })),
        watch,
        summary: summaryOf({ commentCount: wake }),
        now: Date.parse(AT),
      })
      watch = result.watch
      end = result.end
      lines = result.lines
    }
    expect(watch.commentWakes).toBe(WATCH_COMMENT_WAKE_LIMIT)
    expect(end).toBe(true)
    expect(lines.at(-1)).toBe("- Stopped watching after 10 comment-only updates.")
  })

  test("tells no checks once after fifteen minutes", () => {
    const now = Date.parse(AT)
    const started = new Date(now - WATCH_NO_CHECKS_MS).toISOString()
    const result = compare({ checks: "none" }, { checks: "none" }, { until: "merged", checksAwaitedSince: started })
    expect(result.lines).toEqual(["- No checks have reported on 1234567 after 15 minutes."])
    expect(result.watch.checksAwaitedSince).toBeNull()
    expect(result.end).toBe(false)

    const again = compareFingerprints({
      previous: fingerprintOf(summaryOf({ checks: "none" })),
      next: fingerprintOf(summaryOf({ checks: "none" })),
      watch: result.watch,
      summary: summaryOf({ checks: "none" }),
      now,
    })
    // Told once per head: the clock does not re-arm itself, so nothing is said again until a push.
    expect(again.lines).toEqual([])
    expect(again.watch.checksAwaitedSince).toBeNull()
  })

  test("ends a checks watch when no checks ever report", () => {
    const now = Date.parse(AT)
    const started = new Date(now - WATCH_NO_CHECKS_MS).toISOString()
    const result = compare({ checks: "none" }, { checks: "none" }, { until: "checks", checksAwaitedSince: started })
    expect(result.end).toBe(true)
  })
})

describe("wakeMessage", () => {
  test("names the pull request, its news and the standing instruction", () => {
    const text = wakeMessage(summaryOf(), ["- It was merged."], false)
    expect(text.split("\n")[0]).toBe('Pull request octo/widgets#12 "Fix the widget" changed:')
    expect(text).toContain("- It was merged.")
    expect(text).toContain("https://github.com/octo/widgets/pull/12")
    expect(text).toContain("Still watching. End your turn when there is nothing to do; you will be woken again.")
  })

  test("says the watch is over when it ended", () => {
    const text = wakeMessage(summaryOf(), ["- It was merged."], true)
    expect(text.endsWith("No longer watching this pull request.")).toBe(true)
  })
})

describe("createWatcher", () => {
  test("start links an unlinked pull request with source agent", async () => {
    const store = createStore([{ sessionID: "s1", links: [] }])
    const watcher = createWatcher({ ...empty(store.store), clock: { now: () => Date.parse(AT) } })

    await watcher.start("s1", KEY)

    const links = await store.store.all("s1")
    expect(links).toHaveLength(1)
    expect(links[0]!.source).toBe("agent")
    expect(links[0]!.url).toBe("https://github.com/octo/widgets/pull/12")
    expect(links[0]!.watch).toEqual(watchOf())
  })

  test("start keeps an existing link's source and takes the given until", async () => {
    const store = createStore([{ sessionID: "s1", links: [linkOf({ source: "manual" })] }])
    const watcher = createWatcher({ ...empty(store.store), clock: { now: () => Date.parse(AT) } })
    await watcher.start("s1", KEY, "merged")
    const links = await store.store.all("s1")
    expect(links[0]!.source).toBe("manual")
    expect(links[0]!.watch?.until).toBe("merged")
    expect(links[0]!.watch?.startedAt).toBe(AT)
  })

  test("start refuses a merged pull request", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ snapshot: snapshotOf({ state: "merged" }) })] },
    ])
    const watcher = createWatcher(empty(store.store))
    const error = await watcher.start("s1", KEY).catch((caught: unknown) => caught)
    expect(isPrError(error)).toBe(true)
    expect(isPrError(error) && error.type).toBe("refused")
    expect(isPrError(error) && error.message).toBe("This pull request is merged.")
  })

  test("start refuses a closed pull request", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ snapshot: snapshotOf({ state: "closed" }) })] },
    ])
    const watcher = createWatcher(empty(store.store))
    const error = await watcher.start("s1", KEY).catch((caught: unknown) => caught)
    expect(isPrError(error) && error.type).toBe("refused")
  })

  test("stop keeps the pull request linked", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const watcher = createWatcher(empty(store.store))
    await watcher.stop("s1", KEY)
    const links = await store.store.all("s1")
    expect(links).toHaveLength(1)
    expect(links[0]!.watch).toBeUndefined()
  })

  test("a baseline read stores a fingerprint and sends nothing", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ source: "agent", watch: watchOf() })] },
    ])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(ok(summaryOf()))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts).toEqual([])
    const watch = (await store.store.all("s1"))[0]!.watch
    expect(watch?.fingerprint).toEqual(fingerprintOf(summaryOf()))
  })

  test("a baseline read with no checks starts the no-checks clock", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ source: "agent", watch: watchOf() })] },
    ])
    const reads = createReads()
    reads.queue.push(ok(summaryOf({ checks: "none" })))
    const watcher = createWatcher({
      ...empty(store.store),
      reads: reads.reads,
      clock: { now: () => Date.parse(AT) },
    })
    await watcher.sweep()
    expect((await store.store.all("s1"))[0]!.watch?.checksAwaitedSince).toBe(AT)
  })

  test("a checks watch started after the checks finished wakes once at once and ends", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ source: "agent", watch: watchOf({ until: "checks" }) })] },
    ])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(ok(summaryOf({ checks: "passing" })))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.prompts[0]!.text).toContain("- Checks already finished on 1234567: passed.")
    expect(sessions.prompts[0]!.text).toContain("No longer watching this pull request.")
    expect((await store.store.all("s1"))[0]!.watch).toBeUndefined()
  })

  test("a failing baseline read says the checks failed and ends", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ source: "agent", watch: watchOf({ until: "checks" }) })] },
    ])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(ok(summaryOf({ checks: "failing" })))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts[0]!.text).toContain("- Checks already finished on 1234567: failed.")
    expect((await store.store.all("s1"))[0]!.watch).toBeUndefined()
  })

  test("a merged watch only stores the baseline even when checks already finished", async () => {
    const store = createStore([
      { sessionID: "s1", links: [linkOf({ source: "agent", watch: watchOf({ until: "merged" }) })] },
    ])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(ok(summaryOf({ checks: "passing" })))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts).toEqual([])
    const stored = (await store.store.all("s1"))[0]!.watch
    expect(stored?.fingerprint).toEqual(fingerprintOf(summaryOf({ checks: "passing" })))
  })

  test("a refused prompt keeps the old fingerprint so the next sweep reports the change again", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    let refuse = true
    const sessions = createSessions({ fail: () => refuse })
    const changed = summaryOf({ commentCount: 2, updatedAt: "2026-01-06T00:00:00.000Z" })
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    reads.queue.push(ok(changed))
    await watcher.sweep()

    expect(sessions.prompts).toEqual([])
    const afterFailure = (await store.store.all("s1"))[0]!.watch
    expect(afterFailure?.fingerprint).toEqual(fingerprintOf(summaryOf()))
    expect(afterFailure?.failures).toBe(1)

    refuse = false
    reads.queue.push(ok(changed))
    await watcher.sweep()

    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.prompts[0]!.text).toContain("- 2 new comments or reviews.")
    const afterWake = (await store.store.all("s1"))[0]!.watch
    expect(afterWake?.fingerprint).toEqual(fingerprintOf(changed))
    expect(afterWake?.failures).toBe(0)
  })

  test("enough refused prompts drop the watch like read failures", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    const sessions = createSessions({ fail: () => true })
    const changed = summaryOf({ commentCount: 2, updatedAt: "2026-01-06T00:00:00.000Z" })
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    for (let attempt = 0; attempt < WATCH_READ_FAILURE_LIMIT; attempt += 1) {
      reads.queue.push(ok(changed))
      await watcher.sweep()
    }
    expect((await store.store.all("s1"))[0]!.watch).toBeUndefined()
    expect(sessions.prompts).toEqual([])
  })

  test("a change wakes the agent and moves the fingerprint", async () => {
    const store = createStore([
      { sessionID: "s1", links: [watched()] },
    ])
    const reads = createReads()
    const sessions = createSessions()
    const changed = summaryOf({ commentCount: 2, updatedAt: "2026-01-06T00:00:00.000Z" })
    reads.queue.push(ok(changed))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.prompts[0]!.sessionID).toBe("s1")
    expect(sessions.prompts[0]!.text).toContain("- 2 new comments or reviews.")
    expect((await store.store.all("s1"))[0]!.watch?.fingerprint).toEqual(fingerprintOf(changed))
  })

  test("a merged pull request wakes once and drops the watch", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(ok(summaryOf({ state: "merged", mergedAt: AT })))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(sessions.prompts[0]!.text).toContain("- It was merged.")
    expect(sessions.prompts[0]!.text).toContain("No longer watching this pull request.")
    expect((await store.store.all("s1"))[0]!.watch).toBeUndefined()
  })

  test("eight failed reads drop the watch, and a success in between resets the count", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    const sessions = createSessions()
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    for (let attempt = 0; attempt < 3; attempt += 1) reads.queue.push(bad(new Error("boom")))
    reads.queue.push(ok(summaryOf()))
    for (let attempt = 0; attempt < WATCH_READ_FAILURE_LIMIT - 1; attempt += 1) reads.queue.push(bad(new Error("boom")))

    for (let attempt = 0; attempt < 4; attempt += 1) await watcher.sweep()
    expect((await store.store.all("s1"))[0]!.watch?.failures).toBe(0)

    for (let attempt = 0; attempt < WATCH_READ_FAILURE_LIMIT - 1; attempt += 1) await watcher.sweep()
    expect((await store.store.all("s1"))[0]!.watch?.failures).toBe(WATCH_READ_FAILURE_LIMIT - 1)
    expect(sessions.prompts).toEqual([])

    await watcher.sweep()
    expect((await store.store.all("s1"))[0]!.watch).toBeUndefined()
    expect(sessions.prompts).toHaveLength(1)
    expect(sessions.prompts[0]!.text).toBe(
      "Stopped watching octo/widgets#12: GitHub could not be read 8 times in a row.",
    )
  })

  test("a rate limit is not a failure and skips the rest of the sweep", async () => {
    const other = linkOf({
      number: 13,
      url: "https://github.com/octo/widgets/pull/13",
      source: "agent",
      watch: watchOf(),
    })
    const store = createStore([{ sessionID: "s1", links: [watched(), other] }])
    const reads = createReads()
    const sessions = createSessions()
    reads.queue.push(bad(new PrError("rate_limited", "GitHub rate limit reached.")))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    await watcher.sweep()

    expect(reads.calls).toHaveLength(1)
    expect(sessions.prompts).toEqual([])
    for (const link of await store.store.all("s1")) expect(link.watch?.failures).toBe(0)
  })

  test("a sweep already running is not started again", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    const sessions = createSessions()
    let release: (summary: PrSummary) => void = () => {}
    reads.queue.push(() => new Promise<PrSummary>((resolve) => (release = resolve)))
    const watcher = createWatcher({ store: store.store, reads: reads.reads, sessions: sessions.sessions })

    const first = watcher.sweep()
    await watcher.sweep()
    // The first pass is past its link scan now, but still waiting on the read.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reads.calls).toHaveLength(1)
    release(summaryOf())
    await first
    reads.queue.push(ok(summaryOf()))
    await watcher.sweep()
    expect(reads.calls).toHaveLength(2)
  })

  test("run sweeps once and returns a stop function", async () => {
    const store = createStore([{ sessionID: "s1", links: [watched()] }])
    const reads = createReads()
    reads.queue.push(ok(summaryOf()))
    const watcher = createWatcher(empty(store.store, reads.reads))
    const stop = watcher.run(3_600_000)
    await new Promise((resolve) => setTimeout(resolve, 0))
    stop()
    expect(reads.calls).toHaveLength(1)
  })
})

/** A watcher dependency set with no reads or prompts needed. */
function empty(store: LinkStore, reads?: PrReads): { store: LinkStore; reads: PrReads; sessions: SessionPort } {
  const unused: PrReads = {
    summary: () => Promise.reject(new Error("unexpected read")),
    summaries: unimplemented,
    detail: unimplemented,
    activity: unimplemented,
    checks: unimplemented,
    diff: unimplemented,
    list: unimplemented,
    forBranch: unimplemented,
    labelCandidates: unimplemented,
    reviewerCandidates: unimplemented,
    invalidate: () => {},
  }
  return { store, reads: reads ?? unused, sessions: createSessions().sessions }
}
