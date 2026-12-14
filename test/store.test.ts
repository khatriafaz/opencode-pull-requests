import { describe, expect, test } from "bun:test"
import type { LinkSnapshot, PrKey, PrLink } from "../src/types"
import type { SessionInfo } from "../src/server/ports"
import { addLink } from "../src/server/links/model"
import { createLinkStore } from "../src/server/links/store"

const NOW_MS = Date.parse("2026-12-11T12:00:00.000Z")
const NOW = new Date(NOW_MS).toISOString()
const clock = { now: () => NOW_MS }

const keyOf = (number: number, repository = "octo/widgets"): PrKey => ({
  host: "github.com",
  repository,
  number,
})

const snapshotOf = (overrides: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  state: "open",
  title: "Add widgets",
  headBranch: "feat/widgets",
  baseBranch: "main",
  isDraft: false,
  updatedAt: "2026-12-11T10:00:00.000Z",
  syncedAt: "2026-12-11T11:00:00.000Z",
  ...overrides,
})

const linkOf = (number: number, overrides: Partial<PrLink> = {}): PrLink => ({
  ...keyOf(number),
  url: `https://github.com/octo/widgets/pull/${number}`,
  source: "manual",
  linkedAt: "2026-12-01T00:00:00.000Z",
  snapshot: snapshotOf(),
  ...overrides,
})

/** A Map-backed `KeyValue` that can force page boundaries, like a paging host. */
function createStorage(initial: Record<string, unknown> = {}, options: { pageSize?: number } = {}) {
  const values = new Map<string, unknown>(Object.entries(initial))
  const sets: string[] = []
  const removes: string[] = []
  return {
    values,
    sets,
    removes,
    async get(key: string) {
      return values.get(key)
    },
    async set(key: string, value: unknown) {
      sets.push(key)
      values.set(key, value)
    },
    async remove(key: string) {
      removes.push(key)
      values.delete(key)
    },
    async scan(input: { prefix: string; after?: string; limit?: number }) {
      const keys = [...values.keys()].filter((key) => key.startsWith(input.prefix)).sort()
      const remaining = input.after === undefined ? keys : keys.filter((key) => key > input.after!)
      const size = Math.min(input.limit ?? 1000, options.pageSize ?? 1000)
      const page = remaining.slice(0, size)
      const next = remaining.length > page.length ? page[page.length - 1] : undefined
      return {
        entries: page.map((key) => ({ key, value: values.get(key) })),
        ...(next === undefined ? {} : { next }),
      }
    },
  }
}

/** A `SessionPort` fake that can refuse the metadata write. */
function createSessions(
  initial: SessionInfo[] = [],
  options: { failMetadata?: boolean } = {},
) {
  const records = new Map(initial.map((session) => [session.id, { ...session, metadata: { ...session.metadata } }]))
  const metadataWrites: { sessionID: string; metadata: Record<string, unknown> }[] = []
  return {
    records,
    metadataWrites,
    async get(sessionID: string) {
      return records.get(sessionID) ?? null
    },
    async setMetadata(sessionID: string, metadata: Record<string, unknown>) {
      if (options.failMetadata) throw new Error("metadata is read-only")
      metadataWrites.push({ sessionID, metadata })
      const record = records.get(sessionID)
      if (record) records.set(sessionID, { ...record, metadata })
    },
    async prompt() {},
  }
}

const sessionInfo = (id: string, metadata: Record<string, unknown> = {}): SessionInfo => ({
  id,
  title: "A session",
  directory: "/tmp/repo",
  parentID: null,
  metadata,
})

const inputOf = (number: number, source: PrLink["source"] = "manual", auto?: boolean) => ({
  key: keyOf(number),
  url: `https://github.com/octo/widgets/pull/${number}`,
  source,
  ...(auto === undefined ? {} : { auto }),
})

describe("createLinkStore", () => {
  test("stores a versioned entry per session", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    expect(storage.values.get("links/session/ses_1")).toEqual({
      version: 1,
      links: [
        {
          host: "github.com",
          repository: "octo/widgets",
          number: 7,
          url: "https://github.com/octo/widgets/pull/7",
          source: "manual",
          linkedAt: NOW,
          snapshot: null,
        },
      ],
    })
  })

  test("indexes the pull request by session", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toEqual({ sessions: ["ses_1"] })
  })

  test("keeps the original link when the same pull request is linked again", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7, "agent"))
    const again = await store.link("ses_1", inputOf(7, "manual"))
    expect(again.added).toBe(false)
    expect(again.links).toHaveLength(1)
    expect(again.links[0]!.source).toBe("agent")
  })

  test("normalises the identity, so case never duplicates a link", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", {
      key: { host: "GitHub.com", repository: "Octo/Widgets", number: 7 },
      url: "u",
      source: "manual",
    })
    const again = await store.link("ses_1", { key: keyOf(7), url: "u", source: "manual" })
    expect(again.added).toBe(false)
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toEqual({ sessions: ["ses_1"] })
  })

  test("unlink removes the link and its index entry", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    const result = await store.unlink("ses_1", keyOf(7))
    expect(result.removed).toBe(true)
    expect(result.links).toEqual([])
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toBeUndefined()
  })

  test("unlink of the branch pull request leaves a tombstone and no index entry", async () => {
    const storage = createStorage()
    const store = createLinkStore({
      storage,
      sessions: createSessions(),
      clock,
      isBranchPr: async () => true,
    })
    await store.link("ses_1", inputOf(7, "created"))
    await store.update("ses_1", (links) =>
      links.map((link) => ({ ...link, snapshot: snapshotOf() })),
    )
    const result = await store.unlink("ses_1", keyOf(7))
    expect(result.links).toHaveLength(1)
    expect(result.links[0]!.source).toBe("stack-dismissed")
    expect(result.links[0]!.snapshot).toEqual(snapshotOf())
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toBeUndefined()
  })

  test("unlink of an unknown pull request reports nothing and writes nothing", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    const result = await store.unlink("ses_1", keyOf(7))
    expect(result.removed).toBe(false)
    expect(storage.sets).toEqual([])
    expect(storage.removes).toEqual([])
  })

  test("a failing branch lookup keeps a tombstone, so branch discovery cannot re-add it", async () => {
    const storage = createStorage()
    let lookups = 0
    const store = createLinkStore({
      storage,
      sessions: createSessions(),
      clock,
      isBranchPr: async () => {
        lookups += 1
        throw new Error("no branch")
      },
    })
    await store.link("ses_1", inputOf(7, "created"))
    const result = await store.unlink("ses_1", keyOf(7))
    expect(lookups).toBe(1)
    expect(result.removed).toBe(true)
    expect(result.links).toHaveLength(1)
    expect(result.links[0]!.source).toBe("stack-dismissed")
  })

  test("a negative branch lookup removes the link without a tombstone", async () => {
    const storage = createStorage()
    const store = createLinkStore({
      storage,
      sessions: createSessions(),
      clock,
      isBranchPr: async () => false,
    })
    await store.link("ses_1", inputOf(7))
    const result = await store.unlink("ses_1", keyOf(7))
    expect(result.removed).toBe(true)
    expect(result.links).toEqual([])
  })

  test("unlink asks for the branch pull request only when the answer can matter", async () => {
    const storage = createStorage()
    let lookups = 0
    const store = createLinkStore({
      storage,
      sessions: createSessions(),
      clock,
      isBranchPr: async () => {
        lookups += 1
        return false
      },
    })
    // A key the session does not hold, an existing tombstone and a stack member need no lookup.
    expect((await store.unlink("ses_1", keyOf(7))).removed).toBe(false)
    expect(lookups).toBe(0)
    await store.link("ses_1", inputOf(8, "stack"))
    await store.unlink("ses_1", keyOf(8))
    expect(lookups).toBe(0)
    await store.link("ses_1", inputOf(9, "created"))
    await store.unlink("ses_1", keyOf(9))
    expect(lookups).toBe(1)
    await store.unlink("ses_1", keyOf(9))
    expect(lookups).toBe(1)
  })

  test("drops the session entry when its last link goes away", async () => {
    const storage = createStorage()
    const sessions = createSessions([sessionInfo("ses_1")])
    const store = createLinkStore({ storage, sessions, clock })
    await store.link("ses_1", inputOf(7))
    expect(await store.sessions()).toEqual(["ses_1"])
    await store.unlink("ses_1", keyOf(7))
    expect(storage.values.get("links/session/ses_1")).toBeUndefined()
    expect(await store.sessions()).toEqual([])
    expect(sessions.records.get("ses_1")!.metadata.pullRequests).toBeUndefined()
  })

  test("drops the session entry when update empties it", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    await store.update("ses_1", () => [])
    expect(await store.sessions()).toEqual([])
    expect(await store.all("ses_1")).toEqual([])
  })

  test("serialises twenty concurrent links into one session", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => store.link("ses_1", inputOf(index + 1))))
    expect(results.every((result) => result.added)).toBe(true)
    const stored = await store.all("ses_1")
    expect(stored.map((link) => link.number).sort((left, right) => left - right)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    )
  })

  test("serialises concurrent links of the same pull request to one entry", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    const results = await Promise.all(Array.from({ length: 10 }, () => store.link("ses_1", inputOf(7))))
    expect(results.filter((result) => result.added)).toHaveLength(1)
    expect(await store.all("ses_1")).toHaveLength(1)
  })

  test("update writes and emits nothing when the callback returns the same array", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    const sets = storage.sets.length
    const events: string[] = []
    store.onChange((sessionID) => events.push(sessionID))
    const result = await store.update("ses_1", (links) => links)
    expect(result).toHaveLength(1)
    expect(storage.sets).toHaveLength(sets)
    expect(events).toEqual([])
  })

  test("update persists a new array and emits once", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    const events: string[] = []
    store.onChange((sessionID) => events.push(sessionID))
    const result = await store.update("ses_1", (links) =>
      addLink(links, inputOf(8, "agent"), NOW).links,
    )
    expect(result.map((link) => link.number)).toEqual([7, 8])
    expect(events).toEqual(["ses_1"])
    expect((await store.all("ses_1")).map((link) => link.number)).toEqual([7, 8])
    expect(storage.values.get("links/pr/github.com/octo/widgets#8")).toEqual({ sessions: ["ses_1"] })
  })

  test("indexes keys that become visible through update", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    await store.update("ses_1", (links) => links.map((link) => ({ ...link, source: "stack-dismissed" })))
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toBeUndefined()
  })

  test("mirrors the visible links into session metadata and keeps other keys", async () => {
    const sessions = createSessions([sessionInfo("ses_1", { sidebar: "pinned", title: "kept" })])
    const store = createLinkStore({ storage: createStorage(), sessions, clock })
    await store.link("ses_1", inputOf(7))
    const metadata = sessions.records.get("ses_1")!.metadata
    expect(metadata.sidebar).toBe("pinned")
    expect(metadata.title).toBe("kept")
    expect(metadata.pullRequests).toEqual([
      {
        host: "github.com",
        repository: "octo/widgets",
        number: 7,
        url: "https://github.com/octo/widgets/pull/7",
        state: null,
        isDraft: false,
        title: null,
      },
    ])
  })

  test("mirrors the snapshot state, draft flag and title", async () => {
    const storage = createStorage()
    const sessions = createSessions([sessionInfo("ses_1")])
    const store = createLinkStore({ storage, sessions, clock })
    await store.link("ses_1", inputOf(7))
    await store.update("ses_1", (links) =>
      links.map((link) => ({ ...link, snapshot: snapshotOf({ state: "merged", isDraft: true, title: "Done" }) })),
    )
    expect(sessions.records.get("ses_1")!.metadata.pullRequests).toEqual([
      {
        host: "github.com",
        repository: "octo/widgets",
        number: 7,
        url: "https://github.com/octo/widgets/pull/7",
        state: "merged",
        isDraft: true,
        title: "Done",
      },
    ])
  })

  test("skips the metadata write when the mirror is unchanged", async () => {
    const storage = createStorage()
    const sessions = createSessions([sessionInfo("ses_1")])
    const store = createLinkStore({ storage, sessions, clock })
    await store.link("ses_1", inputOf(7))
    const writes = sessions.metadataWrites.length
    await store.update("ses_1", (links) => [...links])
    expect(sessions.metadataWrites).toHaveLength(writes)
  })

  test("removes the mirrored key when nothing is visible any more", async () => {
    const sessions = createSessions([sessionInfo("ses_1", { sidebar: "pinned" })])
    const store = createLinkStore({ storage: createStorage(), sessions, clock })
    await store.link("ses_1", inputOf(7))
    await store.unlink("ses_1", keyOf(7))
    const metadata = sessions.records.get("ses_1")!.metadata
    expect("pullRequests" in metadata).toBe(false)
    expect(metadata.sidebar).toBe("pinned")
  })

  test("swallows a metadata failure: the storage write still stands", async () => {
    const storage = createStorage()
    const sessions = createSessions([sessionInfo("ses_1")], { failMetadata: true })
    const store = createLinkStore({ storage, sessions, clock })
    const result = await store.link("ses_1", inputOf(7))
    expect(result.added).toBe(true)
    expect(await store.all("ses_1")).toHaveLength(1)
  })

  test("tolerates a missing session", async () => {
    const storage = createStorage()
    const sessions = createSessions()
    const store = createLinkStore({ storage, sessions, clock })
    await store.link("ses_missing", inputOf(7))
    expect(sessions.metadataWrites).toEqual([])
    expect(await store.all("ses_missing")).toHaveLength(1)
  })

  test("sessions() follows scan pages", async () => {
    const initial: Record<string, unknown> = {}
    for (const id of ["a", "b", "c", "d", "e"]) initial[`links/session/${id}`] = { version: 1, links: [] }
    const storage = createStorage(initial, { pageSize: 2 })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    expect(await store.sessions()).toEqual(["a", "b", "c", "d", "e"])
  })

  test("forget removes the session and its index entries without emitting", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    await store.link("ses_1", inputOf(7))
    await store.link("ses_2", inputOf(7))
    const events: string[] = []
    store.onChange((sessionID) => events.push(sessionID))
    await store.forget("ses_1")
    expect(storage.values.get("links/session/ses_1")).toBeUndefined()
    expect(storage.values.get("links/pr/github.com/octo/widgets#7")).toEqual({ sessions: ["ses_2"] })
    expect(events).toEqual([])
    expect(await store.sessions()).toEqual(["ses_2"])
  })

  test("tolerates garbage in storage", async () => {
    const storage = createStorage({
      "links/session/ses_text": "not a record",
      "links/session/ses_links": { version: 1, links: "nope" },
      "links/session/ses_mixed": {
        version: 1,
        links: [{ nope: true }, linkOf(7), { host: "github.com", repository: "octo/widgets", number: 8 }],
      },
    })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    expect(await store.all("ses_text")).toEqual([])
    expect(await store.all("ses_links")).toEqual([])
    expect((await store.all("ses_mixed")).map((link) => link.number)).toEqual([7])
  })

  test("round-trips a full snapshot and its watch", async () => {
    const watch = {
      until: "checks" as const,
      startedAt: NOW,
      fingerprint: {
        state: "open" as const,
        headSha: "abc1234",
        checks: "pending" as const,
        mergeability: "mergeable" as const,
        remarks: 3,
        newestRemarkAt: NOW,
      },
      commentWakes: 1,
      failures: 0,
      checksAwaitedSince: NOW,
    }
    const link = linkOf(7, { snapshot: snapshotOf({ headSha: "abc1234", additions: 5 }), watch })
    const storage = createStorage({ "links/session/ses_1": { version: 1, links: [link] } })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    const stored = await store.all("ses_1")
    expect(stored).toEqual([link])
  })

  test("notifies one listener per change and survives a listener that throws", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    let good = 0
    store.onChange(() => {
      throw new Error("listener bug")
    })
    store.onChange(() => {
      good += 1
    })
    const unsubscribe = store.onChange(() => {
      throw new Error("another listener bug")
    })
    await store.link("ses_1", inputOf(7))
    expect(good).toBe(1)
    unsubscribe()
    await store.link("ses_1", inputOf(8))
    expect(good).toBe(2)
  })

  test("unsubscribing stops the listener", async () => {
    const storage = createStorage()
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    let calls = 0
    const unsubscribe = store.onChange(() => {
      calls += 1
    })
    unsubscribe()
    await store.link("ses_1", inputOf(7))
    expect(calls).toBe(0)
  })

  test("sessionsFor reports the source of the link and skips stale entries", async () => {
    const storage = createStorage({
      "links/pr/github.com/octo/widgets#7": { sessions: ["ses_1", "ses_gone"] },
      "links/session/ses_1": {
        version: 1,
        links: [linkOf(7, { source: "agent" })],
      },
    })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    expect(await store.sessionsFor(keyOf(7))).toEqual([{ sessionID: "ses_1", source: "agent" }])
  })

  test("sessionsFor ignores a session that only keeps a tombstone", async () => {
    const storage = createStorage({
      "links/pr/github.com/octo/widgets#7": { sessions: ["ses_1"] },
      "links/session/ses_1": {
        version: 1,
        links: [linkOf(7, { source: "stack-dismissed" })],
      },
    })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    expect(await store.sessionsFor(keyOf(7))).toEqual([])
  })

  test("all() returns tombstones in stored order", async () => {
    const storage = createStorage({
      "links/session/ses_1": {
        version: 1,
        links: [linkOf(3), linkOf(1, { source: "stack-dismissed" }), linkOf(2)],
      },
    })
    const store = createLinkStore({ storage, sessions: createSessions(), clock })
    expect((await store.all("ses_1")).map((link) => link.number)).toEqual([3, 1, 2])
  })
})
