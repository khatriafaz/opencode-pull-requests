import { describe, expect, test } from "bun:test"
import { keyString } from "../src/key"
import type { LinkSnapshot, PrKey, PrLink, PrSummary } from "../src/types"
import type { LinkStore, PrReads, ReadOptions } from "../src/server/ports"
import { PrError } from "../src/server/ports"
import { snapshotFromSummary } from "../src/server/links/model"
import { createSync } from "../src/server/links/sync"

const BASE = Date.parse("2026-12-11T12:00:00.000Z")

const keyOf = (number: number, repository = "octo/widgets"): PrKey => ({
  host: "github.com",
  repository,
  number,
})

const summaryOf = (key: PrKey, overrides: Partial<PrSummary> = {}): PrSummary => ({
  ...key,
  url: `https://github.com/${key.repository}/pull/${key.number}`,
  title: "Add widgets",
  state: "open",
  isDraft: false,
  author: { login: "octocat", name: null, avatarUrl: null },
  headBranch: "feat/widgets",
  baseBranch: "main",
  headSha: "aaaaaaa",
  headRepository: key.repository,
  isCrossRepository: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: new Date(BASE - 10 * 60_000).toISOString(),
  closedAt: null,
  mergedAt: null,
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  commentCount: 1,
  labels: [],
  checks: "passing",
  reviewDecision: "approved",
  mergeability: "mergeable",
  ...overrides,
})

const linkOf = (number: number, snapshot: LinkSnapshot | null): PrLink => ({
  ...keyOf(number),
  url: `https://github.com/octo/widgets/pull/${number}`,
  source: "manual",
  linkedAt: "2026-12-01T00:00:00.000Z",
  snapshot,
})

/** A store fake: `update` follows the real "same array means nothing to write" rule. */
function createStore(initial: Record<string, PrLink[]> = {}) {
  const data = new Map(Object.entries(initial).map(([sessionID, links]) => [sessionID, [...links]]))
  const updates: string[] = []
  const store: LinkStore = {
    all: async (sessionID) => data.get(sessionID) ?? [],
    link: async () => {
      throw new Error("sync must not link")
    },
    unlink: async () => {
      throw new Error("sync must not unlink")
    },
    update: async (sessionID, change) => {
      const before = data.get(sessionID) ?? []
      const after = change(before)
      if (after === before) return before
      data.set(sessionID, after)
      updates.push(sessionID)
      return after
    },
    sessionsFor: async () => [],
    sessions: async () => [...data.keys()],
    forget: async () => {},
    onChange: () => () => {},
  }
  return { store, data, updates }
}

/** A reads fake: one answer per key, recording each batch. */
function createReads(answer: (key: PrKey) => PrSummary | null | Error) {
  const calls: { keys: PrKey[]; fresh: boolean }[] = []
  const reads = {
    async summaries(keys: readonly PrKey[], options?: ReadOptions) {
      calls.push({ keys: keys.map((key) => ({ ...key })), fresh: options?.fresh === true })
      const result = new Map<string, PrSummary | null>()
      for (const key of keys) {
        const value = answer(key)
        if (value instanceof Error) throw value
        result.set(keyString(key), value)
      }
      return result
    },
  } as unknown as PrReads
  return { reads, calls }
}

/** A sync on a fake store and clock; `now` moves only when the test says so. */
function setup(options: {
  links?: PrLink[]
  answer?: (key: PrKey) => PrSummary | null | Error
}) {
  let now = BASE
  const { store, data, updates } = createStore({ ses_1: options.links ?? [] })
  const reads = createReads(options.answer ?? ((key) => summaryOf(key)))
  const changed: PrKey[] = []
  const sync = createSync({
    store,
    reads: reads.reads,
    clock: { now: () => now },
    onPrChanged: (key) => changed.push(key),
  })
  return {
    sync,
    store,
    data,
    updates,
    calls: reads.calls,
    changed,
    get now() {
      return now
    },
    advance(ms: number) {
      now += ms
    },
  }
}

describe("createSync isDue", () => {
  const { sync } = setup({})

  const snapshotAt = (syncedAt: number, overrides: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
    state: "open",
    title: "Add widgets",
    headBranch: "feat/widgets",
    baseBranch: "main",
    isDraft: false,
    updatedAt: new Date(syncedAt - 2 * 60 * 60_000).toISOString(),
    syncedAt: new Date(syncedAt).toISOString(),
    ...overrides,
  })

  test("never reads a tombstone", () => {
    const tombstone: PrLink = { ...linkOf(1, snapshotAt(BASE)), source: "stack-dismissed" }
    expect(sync.isDue(tombstone, BASE)).toBe(false)
  })

  test("reads a link with no snapshot at once", () => {
    expect(sync.isDue(linkOf(1, null), BASE)).toBe(true)
  })

  test("never reads a merged pull request that has a merge time", () => {
    const merged = linkOf(1, snapshotAt(BASE, { state: "merged", mergedAt: "2026-12-10T00:00:00.000Z" }))
    expect(sync.isDue(merged, BASE + 24 * 60 * 60_000)).toBe(false)
  })

  test("keeps reading a merged pull request without a merge time", () => {
    const merged = linkOf(1, snapshotAt(BASE, { state: "merged", mergedAt: null }))
    expect(sync.isDue(merged, BASE)).toBe(false)
    expect(sync.isDue(merged, BASE + 6 * 60_000)).toBe(true)
  })

  test("never reads a pull request closed more than a day ago", () => {
    const closedAt = new Date(BASE - 30 * 60 * 60_000).toISOString()
    const closed = linkOf(1, snapshotAt(BASE - 30 * 60 * 60_000, { state: "closed", closedAt }))
    expect(sync.isDue(closed, BASE)).toBe(false)
  })

  test("keeps reading a pull request closed less than a day ago", () => {
    const closedAt = new Date(BASE - 60 * 60_000).toISOString()
    const closed = linkOf(1, snapshotAt(BASE - 4 * 60_000, { state: "closed", closedAt }))
    expect(sync.isDue(closed, BASE)).toBe(false)
    expect(sync.isDue(closed, BASE + 2 * 60_000)).toBe(true)
  })

  test("reads a recently changed pull request every minute", () => {
    const active = linkOf(1, snapshotAt(BASE - 30_000, { updatedAt: new Date(BASE - 10 * 60_000).toISOString() }))
    expect(sync.isDue(active, BASE)).toBe(false)
    expect(sync.isDue(active, BASE + 31_000)).toBe(true)
  })

  test("reads a quiet pull request every five minutes", () => {
    const quiet = linkOf(1, snapshotAt(BASE - 4 * 60_000))
    expect(sync.isDue(quiet, BASE)).toBe(false)
    expect(sync.isDue(quiet, BASE + 90_000)).toBe(true)
  })

  test("reads a week-old pull request every thirty minutes", () => {
    const old = linkOf(
      1,
      snapshotAt(BASE - 20 * 60_000, { updatedAt: new Date(BASE - 8 * 24 * 60 * 60_000).toISOString() }),
    )
    expect(sync.isDue(old, BASE)).toBe(false)
    expect(sync.isDue(old, BASE + 11 * 60_000)).toBe(true)
  })
})

describe("createSync syncSession", () => {
  test("reads every due link in one batched, fresh request", async () => {
    const test_ = setup({ links: [linkOf(1, null), linkOf(2, null), linkOf(3, null)] })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    expect(test_.calls[0]!.keys.map((key) => key.number)).toEqual([1, 2, 3])
    expect(test_.calls[0]!.fresh).toBe(true)
  })

  test("skips a session with nothing due", async () => {
    const stored = snapshotFromSummary(summaryOf(keyOf(1)), new Date(BASE - 10_000).toISOString())
    const test_ = setup({ links: [linkOf(1, stored)] })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toEqual([])
  })

  test("does not read a tombstone", async () => {
    const test_ = setup({ links: [{ ...linkOf(1, null), source: "stack-dismissed" }] })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toEqual([])
  })

  test("writes nothing when an unchanged snapshot was stored recently", async () => {
    const summary = summaryOf(keyOf(1))
    const stored = snapshotFromSummary(summary, new Date(BASE - 2 * 60_000).toISOString())
    const test_ = setup({ links: [linkOf(1, stored)], answer: () => summary })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    expect(test_.updates).toEqual([])
    expect(test_.changed).toEqual([])
  })

  test("refreshes syncedAt when the stored snapshot is old, even when nothing changed", async () => {
    const summary = summaryOf(keyOf(1))
    const stored = snapshotFromSummary(summary, new Date(BASE - 11 * 60_000).toISOString())
    const test_ = setup({ links: [linkOf(1, stored)], answer: () => summary })
    await test_.sync.syncSession("ses_1")
    expect(test_.updates).toEqual(["ses_1"])
    const [link] = test_.data.get("ses_1")!
    expect(link!.snapshot!.syncedAt).toBe(new Date(BASE).toISOString())
    expect(test_.changed).toEqual([])
  })

  test("writes a changed snapshot and reports the change", async () => {
    const before = summaryOf(keyOf(1))
    const stored = snapshotFromSummary(before, new Date(BASE - 2 * 60_000).toISOString())
    const after = summaryOf(keyOf(1), { headSha: "bbbbbbb" })
    const test_ = setup({ links: [linkOf(1, stored)], answer: () => after })
    await test_.sync.syncSession("ses_1")
    expect(test_.updates).toEqual(["ses_1"])
    expect(test_.changed).toEqual([keyOf(1)])
    expect(test_.data.get("ses_1")![0]!.snapshot!.headSha).toBe("bbbbbbb")
  })

  test("writes a title-only change without reporting it as a state change", async () => {
    const before = summaryOf(keyOf(1))
    const stored = snapshotFromSummary(before, new Date(BASE - 2 * 60_000).toISOString())
    const after = summaryOf(keyOf(1), { title: "A new title" })
    const test_ = setup({ links: [linkOf(1, stored)], answer: () => after })
    await test_.sync.syncSession("ses_1")
    expect(test_.updates).toEqual(["ses_1"])
    expect(test_.data.get("ses_1")![0]!.snapshot!.title).toBe("A new title")
    expect(test_.changed).toEqual([])
  })

  test("stops reading once a merge and its merge time are stored", async () => {
    const merged = summaryOf(keyOf(1), { state: "merged", mergedAt: new Date(BASE).toISOString() })
    const test_ = setup({ links: [linkOf(1, null)], answer: () => merged })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    expect(test_.changed).toEqual([keyOf(1)])
    test_.advance(30 * 60_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
  })

  test("stops reading a pull request closed more than a day ago", async () => {
    const closedAt = new Date(BASE - 30 * 60 * 60_000).toISOString()
    const stored = snapshotFromSummary(
      summaryOf(keyOf(1), { state: "closed", closedAt }),
      new Date(BASE - 30 * 60 * 60_000).toISOString(),
    )
    const test_ = setup({ links: [linkOf(1, stored)] })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toEqual([])
  })

  test("keeps the stored snapshot when a read returns nothing", async () => {
    const before = summaryOf(keyOf(1))
    const stored = snapshotFromSummary(before, new Date(BASE - 2 * 60_000).toISOString())
    const test_ = setup({ links: [linkOf(1, stored)], answer: () => null })
    await test_.sync.syncSession("ses_1")
    expect(test_.updates).toEqual([])
    const storedLink = test_.data.get("ses_1")![0]!
    expect(test_.sync.isDue(storedLink, BASE + 5 * 60_000)).toBe(false)
    expect(test_.sync.isDue(storedLink, BASE + 16 * 60_000)).toBe(true)
  })

  test("retries a link that never had a snapshot every fifteen minutes, not every sweep", async () => {
    const test_ = setup({ links: [linkOf(1, null)], answer: () => null })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    // The 60 s sweep timer: thirty passes over 29 minutes, and only the 15-minute mark is due.
    for (let minute = 1; minute < 30; minute += 1) {
      test_.advance(60_000)
      await test_.sync.syncSession("ses_1")
    }
    expect(test_.calls).toHaveLength(2)
  })

  test("reads a link that was never read immediately, even with the missing interval in place", async () => {
    const test_ = setup({ links: [linkOf(1, null), linkOf(2, null)], answer: () => null })
    await test_.sync.syncSession("ses_1")
    // The host answers for nothing, so both links were recorded as missing.
    expect(test_.calls[0]!.keys.map((key) => key.number)).toEqual([1, 2])
    // A link added after those failed reads is new, so it is not missing and is due at once.
    test_.data.set("ses_1", [...test_.data.get("ses_1")!, linkOf(3, null)])
    await test_.sync.syncSession("ses_1")
    expect(test_.calls[1]!.keys.map((key) => key.number)).toEqual([3])
  })

  test("a throwing change listener does not hide the other changed pull requests", async () => {
    const stored = (number: number) =>
      snapshotFromSummary(summaryOf(keyOf(number)), new Date(BASE - 2 * 60_000).toISOString())
    const { store } = createStore({ ses_1: [linkOf(1, stored(1)), linkOf(2, stored(2))] })
    const reads = createReads((key) => summaryOf(key, { headSha: "bbbbbbb" }))
    const seen: number[] = []
    const sync = createSync({
      store,
      reads: reads.reads,
      clock: { now: () => BASE },
      onPrChanged: (key) => {
        seen.push(key.number)
        if (key.number === 1) throw new Error("listener bug")
      },
    })
    await expect(sync.syncSession("ses_1")).resolves.toBeUndefined()
    expect(seen).toEqual([1, 2])
  })

  test("refreshes every link, even a final one, with force", async () => {
    const merged = snapshotFromSummary(
      summaryOf(keyOf(1), { state: "merged", mergedAt: new Date(BASE - 60_000).toISOString() }),
      new Date(BASE - 30_000).toISOString(),
    )
    const test_ = setup({ links: [linkOf(1, merged)] })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toEqual([])
    await test_.sync.syncSession("ses_1", { force: true })
    expect(test_.calls).toHaveLength(1)
  })

  test("never throws when the store cannot be read", async () => {
    const test_ = setup({ links: [linkOf(1, null)] })
    const broken: LinkStore = {
      ...test_.store,
      all: async () => {
        throw new Error("storage is down")
      },
    }
    const sync = createSync({ store: broken, reads: createReads(() => null).reads })
    await expect(sync.syncSession("ses_1")).resolves.toBeUndefined()
  })

  test("records the read time so a second call does not read again", async () => {
    const test_ = setup({ links: [linkOf(1, null)] })
    await test_.sync.syncSession("ses_1")
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
  })
})

describe("createSync failures", () => {
  test("a rate limit pauses every session until the host's retry time", async () => {
    const retryAt = new Date(BASE + 5 * 60_000).toISOString()
    let limited = true
    const test_ = setup({
      links: [linkOf(1, null)],
      answer: () => {
        if (limited) return new PrError("rate_limited", "slow down", { retryAt })
        return summaryOf(keyOf(1))
      },
    })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    // Another session is paused by the same host-level limit.
    test_.data.set("ses_2", [linkOf(2, null)])
    limited = false
    await test_.sync.syncSession("ses_2")
    expect(test_.calls).toHaveLength(1)
    test_.advance(5 * 60_000 + 1_000)
    await test_.sync.syncSession("ses_2")
    expect(test_.calls).toHaveLength(2)
  })

  test("a rate limit without a retry time pauses for five minutes", async () => {
    const test_ = setup({
      links: [linkOf(1, null)],
      answer: () => new PrError("rate_limited", "slow down"),
    })
    await test_.sync.syncSession("ses_1")
    test_.data.set("ses_2", [linkOf(2, null)])
    await test_.sync.syncSession("ses_2")
    expect(test_.calls).toHaveLength(1)
    test_.advance(5 * 60_000 + 1_000)
    await test_.sync.syncSession("ses_2")
    expect(test_.calls).toHaveLength(2)
  })

  test("a failure backs off 60 s, doubles, and resets after a success", async () => {
    let failing = true
    const test_ = setup({
      links: [linkOf(1, null)],
      answer: () => (failing ? new Error("network") : summaryOf(keyOf(1))),
    })
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    test_.advance(30_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(1)
    test_.advance(30_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(2)
    // Second failure: the wait is now 120 s.
    test_.advance(60_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(2)
    test_.advance(60_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(3)
    // Third failure: 240 s.
    test_.advance(180_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(3)
    test_.advance(60_000)
    failing = false
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(4)
    // A success resets the backoff to the first step.
    failing = true
    test_.advance(10 * 60_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(5)
    test_.advance(30_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(5)
    test_.advance(31_000)
    await test_.sync.syncSession("ses_1")
    expect(test_.calls).toHaveLength(6)
  })
})

describe("createSync sweep", () => {
  test("reads every session and skips while a sweep is running", async () => {
    const test_ = setup({ links: [linkOf(1, null)] })
    test_.data.set("ses_2", [linkOf(2, null)])
    let scans = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gated: LinkStore = {
      ...test_.store,
      sessions: async () => {
        scans += 1
        await gate
        return ["ses_1", "ses_2"]
      },
    }
    const sync = createSync({ store: gated, reads: createReads((key) => summaryOf(key)).reads })
    const first = sync.sweep()
    const second = sync.sweep()
    await second
    expect(scans).toBe(1)
    release()
    await first
    await sync.sweep()
    expect(scans).toBe(2)
  })

  test("reads at most four sessions at once", async () => {
    const sessions: Record<string, PrLink[]> = {}
    for (let index = 0; index < 10; index += 1) sessions[`ses_${index}`] = [linkOf(index + 1, null)]
    const { store } = createStore(sessions)
    let active = 0
    let peak = 0
    const measured: LinkStore = {
      ...store,
      all: async (sessionID) => {
        active += 1
        peak = Math.max(peak, active)
        await Promise.resolve()
        const links = await store.all(sessionID)
        active -= 1
        return links
      },
    }
    const sync = createSync({ store: measured, reads: createReads((key) => summaryOf(key)).reads })
    await sync.sweep()
    expect(peak).toBe(4)
  })

  test("survives a failing session list", async () => {
    const test_ = setup({})
    const broken: LinkStore = {
      ...test_.store,
      sessions: async () => {
        throw new Error("storage is down")
      },
    }
    const sync = createSync({ store: broken, reads: createReads(() => null).reads })
    await expect(sync.sweep()).resolves.toBeUndefined()
  })
})

describe("createSync start", () => {
  test("returns a stop function", () => {
    const test_ = setup({})
    const stop = test_.sync.start(60_000)
    expect(typeof stop).toBe("function")
    stop()
  })
})

describe("createSync force and backoff", () => {
  test("a forced refresh ignores the failure backoff", async () => {
    let fail = true
    const t = setup({
      links: [linkOf(1, null)],
      answer: (key) => (fail ? new Error("offline") : summaryOf(key)),
    })
    await t.sync.syncSession("ses_1")
    const afterFailure = t.calls.length
    fail = false
    // Within the backoff an ordinary pass stays quiet, a forced one reads.
    await t.sync.syncSession("ses_1")
    expect(t.calls.length).toBe(afterFailure)
    await t.sync.syncSession("ses_1", { force: true })
    expect(t.calls.length).toBe(afterFailure + 1)
    expect(t.data.get("ses_1")?.[0]?.snapshot).not.toBeNull()
  })
})
