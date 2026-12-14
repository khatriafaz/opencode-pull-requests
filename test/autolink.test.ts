import { describe, expect, test } from "bun:test"
import { createAutoLink } from "../src/server/links/autolink"
import { PrError } from "../src/server/ports"
import type {
  Clock,
  DirectoryRepo,
  LinkInput,
  LinkStore,
  PrReads,
  RepoResolver,
  SessionPort,
} from "../src/server/ports"
import type { LinkSource, PrKey, PrLink, PrSummary, RepoRef } from "../src/types"

const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}

function summary(number: number, overrides: Partial<PrSummary> = {}): PrSummary {
  return {
    host: "github.com",
    repository: "octo/widgets",
    number,
    url: `https://github.com/octo/widgets/pull/${number}`,
    title: `Pull request ${number}`,
    state: "open",
    isDraft: false,
    author: null,
    headBranch: "feature/widgets",
    baseBranch: "main",
    headSha: "abc1234",
    headRepository: "octo/widgets",
    isCrossRepository: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    mergedAt: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    commentCount: 0,
    labels: [],
    checks: "passing",
    reviewDecision: null,
    mergeability: "mergeable",
    ...overrides,
  }
}

function createFakeStore(clock: Clock) {
  const bySession = new Map<string, PrLink[]>()
  const calls: { sessionID: string; input: LinkInput }[] = []
  const store: LinkStore = {
    async all(sessionID) {
      return [...(bySession.get(sessionID) ?? [])]
    },
    async link(sessionID, input) {
      calls.push({ sessionID, input })
      const links = bySession.get(sessionID) ?? []
      const existing = links.find(
        (link) =>
          link.host === input.key.host.toLowerCase() &&
          link.repository === input.key.repository.toLowerCase() &&
          link.number === input.key.number,
      )
      if (existing !== undefined && existing.source !== "stack-dismissed") {
        return { links: [...links], added: false }
      }
      if (existing !== undefined && input.auto === true) return { links: [...links], added: false }
      const link: PrLink = {
        host: input.key.host.toLowerCase(),
        repository: input.key.repository.toLowerCase(),
        number: input.key.number,
        url: input.url,
        source: input.source,
        linkedAt: new Date(clock.now()).toISOString(),
        snapshot: null,
      }
      const next = existing === undefined
        ? [...links, link]
        : links.map((candidate) => (candidate === existing ? link : candidate))
      bySession.set(sessionID, next)
      return { links: next, added: true }
    },
    async unlink(sessionID) {
      return { links: [...(bySession.get(sessionID) ?? [])], removed: false }
    },
    async update(sessionID) {
      return [...(bySession.get(sessionID) ?? [])]
    },
    async sessionsFor() {
      return []
    },
    async sessions() {
      return [...bySession.keys()]
    },
    async forget(sessionID) {
      bySession.delete(sessionID)
    },
    onChange() {
      return () => {}
    },
  }
  return { store, calls, bySession }
}

interface SessionSeed {
  id: string
  directory: string
  parentID?: string | null
}

function createFakeSessions(seed: readonly SessionSeed[]) {
  const map = new Map(
    seed.map((entry) => [
      entry.id,
      {
        id: entry.id,
        title: entry.id,
        directory: entry.directory,
        parentID: entry.parentID ?? null,
        metadata: {},
      },
    ]),
  )
  const sessions: SessionPort = {
    async get(sessionID) {
      return map.get(sessionID) ?? null
    },
    async setMetadata() {},
    async prompt() {},
  }
  return { sessions, map }
}

function fakeRepos(answer: (directory: string) => DirectoryRepo, calls: string[] = []): RepoResolver {
  return {
    async forDirectory(directory) {
      calls.push(directory)
      return answer(directory)
    },
  }
}

const DIRECTORY: DirectoryRepo = { root: "/tmp/widgets", repo: REPO, branch: "feature/widgets" }
const NO_REPO: DirectoryRepo = { root: "/tmp/widgets", repo: null, branch: null }

/** Every read except `forBranch`, which the tests override. */
function unusedReads(): PrReads {
  const fail = async (): Promise<never> => {
    throw new Error("unused read")
  }
  return {
    summary: fail,
    summaries: fail,
    detail: fail,
    activity: fail,
    checks: fail,
    diff: fail,
    list: fail,
    forBranch: fail,
    labelCandidates: fail,
    reviewerCandidates: fail,
    invalidate: () => {},
  }
}

function fakeReads(read: (repo: RepoRef, branch: string) => Promise<PrSummary[]>) {
  const calls: { repo: RepoRef; branch: string }[] = []
  const reads: PrReads = {
    ...unusedReads(),
    async forBranch(repo, branch) {
      calls.push({ repo, branch })
      return read(repo, branch)
    },
  }
  return { reads, calls }
}

function linksOf(store: { bySession: Map<string, PrLink[]> }, sessionID: string): PrLink[] {
  return store.bySession.get(sessionID) ?? []
}

const KEY_12: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }

describe("autolink — shell results", () => {
  const command = "gh pr create --fill"
  const output = "https://github.com/octo/widgets/pull/12\n"

  test("links a created pull request to the root session", async () => {
    const clock: Clock = { now: () => 1_000 }
    const { store, calls, bySession } = createFakeStore(clock)
    const { sessions } = createFakeSessions([
      { id: "child", directory: "/tmp/widgets", parentID: "root" },
      { id: "root", directory: "/tmp/widgets" },
    ])
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions,
      clock,
    })
    const added = await link.onShellResult({ sessionID: "child", command, output, exitCode: 0 })
    expect(added).toEqual([KEY_12])
    expect(calls.length).toBe(1)
    expect(calls[0]?.sessionID).toBe("root")
    expect(calls[0]?.input).toEqual({
      key: KEY_12,
      url: "https://github.com/octo/widgets/pull/12",
      source: "created",
    })
    expect(bySession.get("root")).toHaveLength(1)
    expect(bySession.get("root")?.[0]).toMatchObject({ ...KEY_12, source: "created" })
  })

  test("follows several parent levels to the root", async () => {
    const clock: Clock = { now: () => 0 }
    const { store, calls } = createFakeStore(clock)
    const { sessions } = createFakeSessions([
      { id: "leaf", directory: "/tmp/widgets", parentID: "middle" },
      { id: "middle", directory: "/tmp/widgets", parentID: "root" },
      { id: "root", directory: "/tmp/widgets" },
    ])
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions,
      clock,
    })
    await link.onShellResult({ sessionID: "leaf", command, output, exitCode: 0 })
    expect(calls[0]?.sessionID).toBe("root")
  })

  test("a parent cycle ends instead of looping", async () => {
    const clock: Clock = { now: () => 0 }
    const { store, calls } = createFakeStore(clock)
    const { sessions } = createFakeSessions([
      { id: "a", directory: "/tmp/widgets", parentID: "b" },
      { id: "b", directory: "/tmp/widgets", parentID: "a" },
    ])
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions,
      clock,
    })
    const added = await link.onShellResult({ sessionID: "a", command, output, exitCode: 0 })
    expect(added).toEqual([KEY_12])
    expect(["a", "b"]).toContain(calls[0]?.sessionID)
  })

  test("ignores a non-zero exit", async () => {
    const { store, calls } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    const added = await link.onShellResult({ sessionID: "root", command, output, exitCode: 1 })
    expect(added).toEqual([])
    expect(calls).toEqual([])
  })

  test("accepts an unknown (null) exit code", async () => {
    const { store } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    const added = await link.onShellResult({ sessionID: "root", command, output, exitCode: null })
    expect(added).toEqual([KEY_12])
  })

  test("ignores a command that does not create a pull request", async () => {
    const { store, calls } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    const added = await link.onShellResult({
      sessionID: "root",
      command: "echo \"gh pr create\"",
      output,
      exitCode: 0,
    })
    expect(added).toEqual([])
    expect(calls).toEqual([])
  })

  test("links every printed pull request in order", async () => {
    const { store, calls } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    const added = await link.onShellResult({
      sessionID: "root",
      command,
      output: "https://github.com/octo/widgets/pull/14\nhttps://github.com/octo/widgets/pull/12\n",
      exitCode: 0,
    })
    expect(added).toEqual([{ ...KEY_12, number: 14 }, KEY_12])
    expect(calls.length).toBe(2)
  })

  test("a second call does not relink and returns nothing new", async () => {
    const { store } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    await link.onShellResult({ sessionID: "root", command, output, exitCode: 0 })
    const second = await link.onShellResult({ sessionID: "root", command, output, exitCode: 0 })
    expect(second).toEqual([])
  })

  test("keeps an existing manual link untouched", async () => {
    const { store, bySession, calls } = createFakeStore({ now: () => 0 })
    bySession.set("root", [
      { ...KEY_12, url: "https://github.com/octo/widgets/pull/12", source: "manual", linkedAt: "x", snapshot: null },
    ])
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    const added = await link.onShellResult({ sessionID: "root", command, output, exitCode: 0 })
    expect(added).toEqual([])
    expect(calls.length).toBe(1)
    expect(calls[0]?.input.source).toBe("created")
    expect(linksOf({ bySession }, "root")[0]?.source).toBe("manual")
  })

  test("a store failure is swallowed", async () => {
    const { store } = createFakeStore({ now: () => 0 })
    const failing: LinkStore = {
      ...store,
      async link() {
        throw new PrError("failed", "storage is unavailable")
      },
    }
    const link = createAutoLink({
      store: failing,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      sessions: createFakeSessions([{ id: "root", directory: "/tmp/widgets" }]).sessions,
      clock: { now: () => 0 },
    })
    expect(await link.onShellResult({ sessionID: "root", command, output, exitCode: 0 })).toEqual([])
  })

  test("a missing session in the chain links nothing", async () => {
    const { store, calls } = createFakeStore({ now: () => 0 })
    const link = createAutoLink({
      store,
      reads: fakeReads(async () => []).reads,
      repos: fakeRepos(() => DIRECTORY),
      // The child survives, its parent (the session the user sees) is gone.
      sessions: createFakeSessions([{ id: "child", directory: "/tmp/widgets", parentID: "deleted" }]).sessions,
      clock: { now: () => 0 },
    })
    expect(await link.onShellResult({ sessionID: "child", command, output, exitCode: 0 })).toEqual([])
    expect(calls).toEqual([])
  })
})

describe("autolink — branch discovery", () => {
  const branchLink = (
    answers: (directory: string) => DirectoryRepo,
    read: (repo: RepoRef, branch: string) => Promise<PrSummary[]>,
    seed: readonly SessionSeed[] = [{ id: "root", directory: "/tmp/widgets" }],
  ) => {
    const readCalls: { repo: RepoRef; branch: string }[] = []
    const reads: PrReads = {
      ...unusedReads(),
      async forBranch(repo, branch) {
        readCalls.push({ repo, branch })
        return read(repo, branch)
      },
    }
    const store = createFakeStore({ now: () => 0 })
    const sessions = createFakeSessions(seed)
    let now = 0
    const link = createAutoLink({
      store: store.store,
      reads,
      repos: fakeRepos(answers),
      sessions: sessions.sessions,
      clock: { now: () => now },
    })
    return {
      link,
      calls: store.calls,
      bySession: store.bySession,
      readCalls,
      setNow: (value: number) => {
        now = value
      },
    }
  }

  test("links only open pull requests of the branch", async () => {
    const harness = branchLink(
      () => DIRECTORY,
      async () => [summary(12), summary(13, { state: "closed" }), summary(14, { state: "merged" })],
    )
    const added = await harness.link.onBranch("root")
    expect(added).toEqual([KEY_12])
    expect(harness.calls.length).toBe(1)
    expect(harness.calls[0]?.input).toEqual({
      key: KEY_12,
      url: "https://github.com/octo/widgets/pull/12",
      source: "created",
      auto: true,
    })
    expect(harness.readCalls[0]).toEqual({ repo: REPO, branch: "feature/widgets" })
  })

  test("a subagent links onto the root session", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)], [
      { id: "child", directory: "/tmp/elsewhere", parentID: "root" },
      { id: "root", directory: "/tmp/widgets" },
    ])
    const added = await harness.link.onBranch("child")
    expect(added).toEqual([KEY_12])
    expect(harness.calls[0]?.sessionID).toBe("root")
    expect(harness.readCalls[0]?.repo).toBe(REPO)
  })

  test("skips default branches", async () => {
    for (const branch of ["main", "master", "develop", "trunk"]) {
      const harness = branchLink(() => ({ ...DIRECTORY, branch }), async () => [summary(12)])
      expect(await harness.link.onBranch("root")).toEqual([])
      expect(harness.readCalls).toEqual([])
    }
  })

  test("no repository or no branch gives nothing", async () => {
    const noRepo = branchLink(() => NO_REPO, async () => [summary(12)])
    expect(await noRepo.link.onBranch("root")).toEqual([])
    const noBranch = branchLink(() => ({ ...DIRECTORY, branch: null }), async () => [summary(12)])
    expect(await noBranch.link.onBranch("root")).toEqual([])
    expect(noRepo.readCalls).toEqual([])
    expect(noBranch.readCalls).toEqual([])
  })

  test("an unknown session gives nothing", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)])
    expect(await harness.link.onBranch("missing")).toEqual([])
    expect(harness.readCalls).toEqual([])
  })

  test("throttles one lookup per session and branch for 60 s", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)])
    expect(await harness.link.onBranch("root")).toEqual([KEY_12])
    harness.setNow(59_999)
    expect(await harness.link.onBranch("root")).toEqual([])
    expect(harness.readCalls.length).toBe(1)
    harness.setNow(60_000)
    expect(await harness.link.onBranch("root")).toEqual([])
    expect(harness.readCalls.length).toBe(2)
  })

  test("a new branch is looked up immediately", async () => {
    let branch = "feature/widgets"
    const harness = branchLink(() => ({ ...DIRECTORY, branch }), async () => [])
    await harness.link.onBranch("root")
    branch = "feature/other"
    await harness.link.onBranch("root")
    expect(harness.readCalls.map((call) => call.branch)).toEqual(["feature/widgets", "feature/other"])
  })

  test("a different session is throttled separately", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [], [
      { id: "one", directory: "/tmp/widgets" },
      { id: "two", directory: "/tmp/widgets" },
    ])
    await harness.link.onBranch("one")
    await harness.link.onBranch("two")
    expect(harness.readCalls.length).toBe(2)
  })

  test("a missing session in the chain links nothing", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)], [
      { id: "child", directory: "/tmp/widgets", parentID: "deleted" },
    ])
    expect(await harness.link.onBranch("child")).toEqual([])
    expect(harness.readCalls).toEqual([])
    expect(harness.calls).toEqual([])
  })

  test("keeps at most 500 throttle entries, dropping the oldest", async () => {
    const seed = Array.from({ length: 501 }, (_, index) => ({
      id: `s${index}`,
      directory: "/tmp/widgets",
    }))
    const harness = branchLink(() => DIRECTORY, async () => [], seed)
    for (const entry of seed) await harness.link.onBranch(entry.id)
    expect(harness.readCalls.length).toBe(501)
    // The first session's entry was pushed out, so it is asked again straight away.
    await harness.link.onBranch("s0")
    expect(harness.readCalls.length).toBe(502)
    // The newest one is still throttled.
    await harness.link.onBranch("s500")
    expect(harness.readCalls.length).toBe(502)
  })

  test("a read failure is swallowed", async () => {    const harness = branchLink(() => DIRECTORY, async () => {
      throw new PrError("rate_limited", "GitHub rate limit reached.")
    })
    expect(await harness.link.onBranch("root")).toEqual([])
  })

  test("a failed branch lookup still counts as the period's lookup", async () => {
    let attempts = 0
    const harness = branchLink(() => DIRECTORY, async () => {
      attempts += 1
      throw new PrError("not_authenticated", "Sign in to GitHub.")
    })
    await harness.link.onBranch("root")
    await harness.link.onBranch("root")
    expect(attempts).toBe(1)
  })

  test("canonicalises the key and URL from the summary", async () => {
    const harness = branchLink(
      () => DIRECTORY,
      async () => [summary(12, { host: "GitHub.com", repository: "Octo/Widgets" })],
    )
    const added = await harness.link.onBranch("root")
    expect(added).toEqual([KEY_12])
    expect(harness.calls[0]?.input.key).toEqual(KEY_12)
    expect(harness.calls[0]?.input.url).toBe("https://github.com/octo/widgets/pull/12")
  })

  test("does not relink an open pull request already linked", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)])
    await harness.link.onBranch("root")
    harness.setNow(60_000)
    expect(await harness.link.onBranch("root")).toEqual([])
  })

  test("auto links never revive a dismissed tombstone", async () => {
    const harness = branchLink(() => DIRECTORY, async () => [summary(12)])
    harness.bySession.set("root", [
      {
        ...KEY_12,
        url: "https://github.com/octo/widgets/pull/12",
        source: "stack-dismissed" as LinkSource,
        linkedAt: "2026-01-01T00:00:00.000Z",
        snapshot: null,
      },
    ])
    expect(await harness.link.onBranch("root")).toEqual([])
    expect(harness.bySession.get("root")?.[0]?.source).toBe("stack-dismissed")
  })
})
