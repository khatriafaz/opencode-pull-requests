import { describe, expect, test } from "bun:test"
import { keyString, prUrl } from "../src/key"
import { PrError } from "../src/server/ports"
import type {
  DirectoryRepo,
  GitHubClient,
  LinkStore,
  PrReads,
  PrWrites,
  ReadOptions,
  RepoResolver,
  SessionInfo,
  SessionPort,
  TokenProvider,
} from "../src/server/ports"
import { createService, type ServiceDeps } from "../src/server/service"
import { addLink, removeLink } from "../src/server/links/model"
import type {
  CheckoutMode,
  CheckoutResult,
  ChecksSummary,
  HandoffInput,
  HandoffResult,
  LinkSource,
  PrActivity,
  PrDetail,
  PrDiff,
  PrKey,
  PrLink,
  PrListPage,
  PrListQuery,
  PrSummary,
  RepoRef,
  WatchUntil,
} from "../src/types"

const AT = "2026-12-11T12:00:00.000Z"
const CLOCK = { now: () => Date.parse(AT) }
const DIR = "/work/widgets"
const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}

const keyOf = (number = 12): PrKey => ({ host: "github.com", repository: "octo/widgets", number })

const summaryOf = (number = 12, overrides: Partial<PrSummary> = {}): PrSummary => ({
  ...keyOf(number),
  url: prUrl(keyOf(number)),
  title: `Pull request ${number}`,
  state: "open",
  isDraft: false,
  author: { login: "octocat", name: null, avatarUrl: null },
  headBranch: `feat/widget-${number}`,
  baseBranch: "main",
  headSha: "aaaaaaa1111111",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: AT,
  updatedAt: AT,
  closedAt: null,
  mergedAt: null,
  additions: 4,
  deletions: 1,
  changedFiles: 2,
  commentCount: 1,
  labels: [],
  checks: "passing",
  reviewDecision: "approved",
  mergeability: "mergeable",
  ...overrides,
})

const linkOf = (number = 12, overrides: Partial<PrLink> = {}): PrLink => ({
  ...keyOf(number),
  url: prUrl(keyOf(number)),
  source: "manual",
  linkedAt: AT,
  snapshot: null,
  ...overrides,
})

const sessionOf = (id: string, overrides: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  title: `Session ${id}`,
  directory: DIR,
  parentID: null,
  metadata: {},
  ...overrides,
})

const directoryOf = (overrides: Partial<DirectoryRepo> = {}): DirectoryRepo => ({
  root: DIR,
  repo: REPO,
  branch: "feat/widgets",
  ...overrides,
})

const detailOf = (summary: PrSummary): PrDetail => ({
  ...summary,
  id: "PR_kwDOwidgets",
  body: "",
  isPrivate: false,
  repositoryUrl: `https://github.com/${summary.repository}`,
  defaultBranch: "main",
  behindBy: 0,
  autoMergeEnabled: false,
  autoMergeMethod: null,
  maintainerCanModify: true,
  allowedMergeMethods: ["merge", "squash", "rebase"],
  deleteBranchOnMerge: false,
  headBranchExists: true,
  reviewers: [],
  commitCount: 1,
  viewer: {
    login: "octocat",
    canMerge: true,
    canClose: true,
    canReopen: true,
    canEdit: true,
    canComment: true,
    canReview: true,
    canApprove: true,
    canLabel: true,
    canRequestReviewers: true,
    canUpdateBranch: true,
    canDeleteBranch: true,
    isAuthor: false,
  },
  fetchedAt: AT,
})

const activityOf = (key: PrKey): PrActivity => ({
  key,
  comments: [],
  threads: [],
  commits: [],
  truncated: false,
  fetchedAt: AT,
})

const checksOf = (): ChecksSummary => ({
  state: "passing",
  total: 1,
  passed: 1,
  failed: 0,
  pending: 0,
  checks: [],
  workflowApprovalsRequired: 0,
})

const diffOf = (key: PrKey, commit: string | null): PrDiff => ({
  key,
  commit,
  headSha: "aaaaaaa1111111",
  files: [],
  truncated: false,
  fetchedAt: AT,
})

const listPageOf = (repo: RepoRef): PrListPage => ({ repo, items: [], nextCursor: null, viewer: "octocat" })

interface HarnessOptions {
  links?: Record<string, PrLink[]>
  sessions?: Record<string, SessionInfo>
  repos?: Record<string, DirectoryRepo>
  summaries?: Record<string, PrSummary>
  sessionsFor?: Record<string, { sessionID: string; source: LinkSource }[]>
  credential?: { token: string; source: "env" | "gh" } | null
}

/** Fakes for every port, with recordings. Mutate a fake before `createService` to drive a failure path. */
function harness(initial: HarnessOptions = {}) {
  const links = new Map(Object.entries(initial.links ?? {}).map(([id, list]) => [id, [...list]]))
  const sessions = new Map(Object.entries(initial.sessions ?? {}))
  const repositories = new Map(Object.entries(initial.repos ?? {}))
  const summaries = new Map(Object.entries(initial.summaries ?? {}))
  const sessionsFor = new Map(Object.entries(initial.sessionsFor ?? {}))
  const metadataWrites: { sessionID: string; metadata: Record<string, unknown> }[] = []
  const forgotten: string[] = []

  const calls = {
    reads: [] as { method: string; key: PrKey; options?: ReadOptions }[],
    diffs: [] as { key: PrKey; commit: string | null; options?: ReadOptions }[],
    lists: [] as { repo: RepoRef; query: PrListQuery; options?: ReadOptions }[],
    candidateSearches: [] as { kind: string; key: PrKey; search?: string }[],
    writes: [] as { method: string; input: Record<string, unknown> }[],
    emitted: [] as PrKey[],
    syncs: [] as { sessionID: string; force?: boolean }[],
    autolinks: [] as string[],
    watchStarts: [] as { sessionID: string; key: PrKey; until?: WatchUntil }[],
    watchStops: [] as { sessionID: string; key: PrKey }[],
    checkouts: [] as { directory: string; key: PrKey; mode: CheckoutMode }[],
    handoffs: [] as HandoffInput[],
  }

  const summaryFor = (key: PrKey): PrSummary => {
    const found = summaries.get(keyString(key))
    if (found === undefined) throw new PrError("not_found", "GitHub could not find that pull request.")
    return found
  }

  const reads: PrReads = {
    async summary(key, options) {
      calls.reads.push({ method: "summary", key, options })
      return summaryFor(key)
    },
    async summaries(keys, options) {
      calls.reads.push({ method: "summaries", key: keys[0] ?? keyOf(), options })
      const found = new Map<string, PrSummary | null>()
      for (const key of keys) found.set(keyString(key), summaries.get(keyString(key)) ?? null)
      return found
    },
    async detail(key, options) {
      calls.reads.push({ method: "detail", key, options })
      return detailOf(summaryFor(key))
    },
    async activity(key, options) {
      calls.reads.push({ method: "activity", key, options })
      return activityOf(key)
    },
    async checks(key, options) {
      calls.reads.push({ method: "checks", key, options })
      return checksOf()
    },
    async diff(key, commit, options) {
      calls.diffs.push({ key, commit, options })
      return diffOf(key, commit)
    },
    async list(repo, query, options) {
      calls.lists.push({ repo, query, options })
      return listPageOf(repo)
    },
    async forBranch() {
      return []
    },
    async labelCandidates(key, search) {
      calls.candidateSearches.push({ kind: "label", key, search })
      return [{ id: "bug", label: "bug" }]
    },
    async reviewerCandidates(key, search) {
      calls.candidateSearches.push({ kind: "reviewer", key, search })
      return [{ id: "octocat", label: "octocat", kind: "user" }]
    },
    invalidate() {},
  }

  const writes: PrWrites = {
    async runAction(input) {
      calls.writes.push({ method: "runAction", input: { ...input } as unknown as Record<string, unknown> })
      return { ok: true }
    },
    async update(input) {
      calls.writes.push({ method: "update", input: { ...input } as unknown as Record<string, unknown> })
    },
    async comment(input) {
      calls.writes.push({ method: "comment", input: { ...input } as unknown as Record<string, unknown> })
    },
    async updateComment(input) {
      calls.writes.push({ method: "updateComment", input: { ...input } as unknown as Record<string, unknown> })
    },
    async replyToThread(input) {
      calls.writes.push({ method: "replyToThread", input: { ...input } as unknown as Record<string, unknown> })
    },
    async resolveThread(input) {
      calls.writes.push({ method: "resolveThread", input: { ...input } as unknown as Record<string, unknown> })
    },
    async submitReview(input) {
      calls.writes.push({ method: "submitReview", input: { ...input } as unknown as Record<string, unknown> })
    },
    async setReaction(input) {
      calls.writes.push({ method: "setReaction", input: { ...input } as unknown as Record<string, unknown> })
    },
    async setLabels(input) {
      calls.writes.push({ method: "setLabels", input: { ...input } as unknown as Record<string, unknown> })
    },
    async requestReviewers(input) {
      calls.writes.push({ method: "requestReviewers", input: { ...input } as unknown as Record<string, unknown> })
    },
    async setViewed(input) {
      calls.writes.push({ method: "setViewed", input: { ...input } as unknown as Record<string, unknown> })
    },
    async create() {
      throw new Error("create is not part of the RPC surface")
    },
  }

  const repos: RepoResolver = {
    async forDirectory(directory) {
      return repositories.get(directory) ?? { root: null, repo: null, branch: null }
    },
  }

  const sessionPort: SessionPort = {
    async get(sessionID) {
      return sessions.get(sessionID) ?? null
    },
    async setMetadata(sessionID, metadata) {
      metadataWrites.push({ sessionID, metadata })
      const session = sessions.get(sessionID)
      if (session !== undefined) sessions.set(sessionID, { ...session, metadata })
    },
    async prompt() {},
  }

  const client: GitHubClient = {
    async rest() {
      throw new Error("the service does not call rest directly")
    },
    async restText() {
      throw new Error("the service does not call restText directly")
    },
    async graphql() {
      throw new Error("the service does not call graphql directly")
    },
    async viewer() {
      return "octocat"
    },
  }

  const tokens: TokenProvider = {
    async get() {
      return initial.credential === undefined ? { token: "token", source: "env" } : initial.credential
    },
    invalidate() {},
  }

  const store: LinkStore = {
    all: async (sessionID) => [...(links.get(sessionID) ?? [])],
    async link(sessionID, input) {
      const before = links.get(sessionID) ?? []
      const result = addLink(before, input, AT)
      if (!result.added) return { links: before, added: false }
      links.set(sessionID, result.links)
      return { links: result.links, added: true }
    },
    async unlink(sessionID, key) {
      const before = links.get(sessionID) ?? []
      const result = removeLink(before, key)
      const after = result.removed ? result.links : before
      if (result.removed) links.set(sessionID, after)
      return { links: after, removed: result.removed }
    },
    async update(sessionID, change) {
      const before = links.get(sessionID) ?? []
      const after = change(before)
      if (after === before) return before
      links.set(sessionID, after)
      return after
    },
    async sessionsFor(key) {
      return sessionsFor.get(keyString(key)) ?? []
    },
    async sessions() {
      return [...links.keys()]
    },
    async forget(sessionID) {
      forgotten.push(sessionID)
      links.delete(sessionID)
    },
    onChange() {
      return () => {}
    },
  }

  const deps: ServiceDeps = {
    store,
    reads,
    writes,
    repos,
    sessions: sessionPort,
    client,
    tokens,
    sync: {
      async syncSession(sessionID, options) {
        calls.syncs.push({ sessionID, force: options?.force })
      },
    },
    watcher: {
      async start(sessionID, key, until) {
        calls.watchStarts.push({ sessionID, key, until })
      },
      async stop(sessionID, key) {
        calls.watchStops.push({ sessionID, key })
      },
    },
    autolink: {
      async onBranch(sessionID) {
        calls.autolinks.push(sessionID)
        return []
      },
    },
    checkout: {
      async checkout(directory, key, mode): Promise<CheckoutResult> {
        calls.checkouts.push({ directory, key, mode })
        return { directory: "/work/widgets-pr-12", branch: `pr-${key.number}`, mode }
      },
    },
    handoff: {
      async build(input): Promise<HandoffResult> {
        calls.handoffs.push(input)
        return { prompt: "prompt text", title: "Session title" }
      },
    },
    emitPr(key) {
      calls.emitted.push(key)
    },
    clock: CLOCK,
  }

  return { deps, calls, links, sessions, repositories, summaries, sessionsFor, metadataWrites, forgotten }
}

describe("status", () => {
  test("without a repository", async () => {
    const h = harness()
    const service = createService(h.deps)
    const status = await service.status({ directory: DIR })
    expect(status.repo).toBeNull()
    expect(status.unavailable).toBe("no-repository")
    expect(status.authenticated).toBe(false)
  })

  test("without a credential", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() }, credential: null })
    const service = createService(h.deps)
    const status = await service.status({ directory: DIR })
    expect(status.repo).toEqual(REPO)
    expect(status.unavailable).toBe("not-authenticated")
    expect(status.authenticated).toBe(false)
    expect(status.message).toContain("gh auth login")
  })

  test("signed in", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    const service = createService(h.deps)
    const status = await service.status({ directory: DIR })
    expect(status.unavailable).toBeNull()
    expect(status.authenticated).toBe(true)
    expect(status.credential).toBe("env")
    expect(status.viewer).toBe("octocat")
    expect(status.branch).toBe("feat/widgets")
  })

  test("a rate-limited viewer read", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    h.deps.client.viewer = async () => {
      throw new PrError("rate_limited", "GitHub rate limit reached. Try again at 12:30.")
    }
    const status = await createService(h.deps).status({ directory: DIR })
    expect(status.unavailable).toBe("rate-limited")
    expect(status.message).toContain("rate limit")
    expect(status.authenticated).toBe(true)
  })

  test("a failed viewer read is a network problem", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    h.deps.client.viewer = async () => {
      throw new PrError("failed", "Could not reach GitHub.")
    }
    const status = await createService(h.deps).status({ directory: DIR })
    expect(status.unavailable).toBe("network")
    expect(status.message).toBe("Could not reach GitHub.")
  })

  test("a rejected token is not a network problem", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    h.deps.client.viewer = async () => {
      throw new PrError("not_authenticated", "GitHub answered 401.")
    }
    const status = await createService(h.deps).status({ directory: DIR })
    expect(status.unavailable).toBe("not-authenticated")
    expect(status.authenticated).toBe(false)
    expect(status.viewer).toBeNull()
    expect(status.message).toContain("gh auth login")
  })

  test("a viewer that answers null is signed out", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    h.deps.client.viewer = async () => null
    const status = await createService(h.deps).status({ directory: DIR })
    expect(status.unavailable).toBe("not-authenticated")
    expect(status.viewer).toBeNull()
  })

  test("never throws, even when the checkout cannot be read", async () => {
    const h = harness()
    h.deps.repos.forDirectory = async () => {
      throw new Error("git exploded")
    }
    const status = await createService(h.deps).status({ directory: DIR })
    expect(status.unavailable).toBe("network")
    expect(status.message).toBe("git exploded")
  })
})

describe("rootSession", () => {
  test("follows the parent chain", async () => {
    const h = harness({
      sessions: {
        leaf: sessionOf("leaf", { parentID: "middle" }),
        middle: sessionOf("middle", { parentID: "root" }),
        root: sessionOf("root"),
      },
    })
    expect(await createService(h.deps).rootSession("leaf")).toBe("root")
  })

  test("stops at a missing session", async () => {
    const h = harness({ sessions: { leaf: sessionOf("leaf", { parentID: "gone" }) } })
    expect(await createService(h.deps).rootSession("leaf")).toBe("gone")
  })

  test("survives a parent cycle", async () => {
    const h = harness({
      sessions: {
        a: sessionOf("a", { parentID: "b" }),
        b: sessionOf("b", { parentID: "a" }),
      },
    })
    expect(await createService(h.deps).rootSession("a")).toBe("a")
  })
})

describe("linksGet", () => {
  test("reads the root session and starts branch discovery and sync", async () => {
    const h = harness({
      sessions: { leaf: sessionOf("leaf", { parentID: "root" }), root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      links: { root: [linkOf(12)] },
    })
    const result = await createService(h.deps).linksGet({ sessionID: "leaf" })
    expect(result.sessionID).toBe("root")
    expect(result.links).toHaveLength(1)
    expect(result.repo).toEqual(REPO)
    expect(result.branch).toBe("feat/widgets")
    expect(h.calls.autolinks).toEqual(["root"])
    expect(h.calls.syncs).toEqual([{ sessionID: "root", force: undefined }])
  })

  test("polling within a minute starts the background work once", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      links: { root: [linkOf(12)] },
    })
    const service = createService(h.deps)
    await service.linksGet({ sessionID: "root" })
    await service.linksGet({ sessionID: "root" })
    await service.linksGet({ sessionID: "root" })
    expect(h.calls.autolinks).toEqual(["root"])
    expect(h.calls.syncs).toHaveLength(1)
  })

  test("does not wait for the background work", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    let resolved = false
    h.deps.sync.syncSession = () =>
      new Promise<void>((resolve) => {
        void resolve
        resolved = true
      })
    h.deps.autolink.onBranch = async () => {
      throw new Error("discovery failed")
    }
    const result = await createService(h.deps).linksGet({ sessionID: "root" })
    expect(result.sessionID).toBe("root")
    expect(resolved).toBe(true)
  })

  test("derives the primary link and the badge", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      links: {
        root: [
          linkOf(12, { snapshot: null }),
          linkOf(13, { snapshot: null }),
        ],
      },
    })
    const result = await createService(h.deps).linksGet({ sessionID: "root" })
    expect(result.primary).toEqual(keyOf(12))
    expect(result.aggregate).toBe("open")
  })
})

describe("linksAdd", () => {
  test("links a URL and applies the snapshot", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      summaries: { [keyString(keyOf())]: summaryOf() },
    })
    const result = await createService(h.deps).linksAdd({
      sessionID: "root",
      text: "https://github.com/Octo/Widgets/pull/12/files",
    })
    expect(result.links).toHaveLength(1)
    expect(result.links[0]!.source).toBe("manual")
    expect(result.links[0]!.url).toBe("https://github.com/octo/widgets/pull/12")
    expect(result.links[0]!.snapshot?.title).toBe("Pull request 12")
    expect(result.links[0]!.snapshot?.state).toBe("open")
    expect(result.links[0]!.snapshot?.syncedAt).toBe(AT)
    expect(h.calls.reads[0]?.method).toBe("summary")
  })

  test("links a bare number against the session directory's repository", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      summaries: { [keyString(keyOf(12))]: summaryOf(12) },
    })
    await createService(h.deps).linksAdd({ sessionID: "root", text: "#12" })
    expect(h.links.get("root")?.[0]).toMatchObject({ number: 12, repository: "octo/widgets", source: "manual" })
  })

  test("rejects text that is not a pull request", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .linksAdd({ sessionID: "root", text: "let us look at the thing" })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(PrError)
    expect((failure as PrError).type).toBe("invalid_input")
    expect((failure as PrError).message).toBe("Enter a pull request URL or number.")
  })

  test("rejects an empty reference", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .linksAdd({ sessionID: "root", text: "   " })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("a number without a repository fails with no_repository", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .linksAdd({ sessionID: "root", text: "12" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("no_repository")
  })

  test("a number GitHub does not know fails with not_found and links nothing", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, repos: { [DIR]: directoryOf() } })
    const failure = await createService(h.deps)
      .linksAdd({ sessionID: "root", text: "999" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("not_found")
    expect(h.links.has("root")).toBe(false)
  })

  test("links onto the root session from a child", async () => {
    const h = harness({
      sessions: { leaf: sessionOf("leaf", { parentID: "root" }), root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
      summaries: { [keyString(keyOf())]: summaryOf() },
    })
    const result = await createService(h.deps).linksAdd({ sessionID: "leaf", text: "12" })
    expect(result.sessionID).toBe("root")
    expect(h.links.get("leaf")).toBeUndefined()
    expect(h.links.get("root")).toHaveLength(1)
  })

  test("rejects a missing session id", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .linksAdd({ sessionID: "", text: "12" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })
})

describe("linksLink and linksUnlink", () => {
  test("defaults the url from the key", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, summaries: { [keyString(keyOf())]: summaryOf() } })
    const result = await createService(h.deps).linksLink({ sessionID: "root", key: keyOf() })
    expect(result.links[0]!.url).toBe("https://github.com/octo/widgets/pull/12")
  })

  test("keeps a given url", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, summaries: { [keyString(keyOf())]: summaryOf() } })
    const result = await createService(h.deps).linksLink({
      sessionID: "root",
      key: keyOf(),
      url: "https://example.test/pull/12",
    })
    expect(result.links[0]!.url).toBe("https://example.test/pull/12")
  })

  test("rejects a malformed key", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .linksLink({ sessionID: "root", key: { host: "github.com", repository: "octo/widgets", number: 0 } })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("trims a padded key instead of storing a link that never syncs", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, summaries: { [keyString(keyOf())]: summaryOf() } })
    const result = await createService(h.deps).linksLink({
      sessionID: "root",
      key: { host: " GitHub.com", repository: "Octo/Widgets ", number: 12 },
    })
    expect(result.links[0]).toMatchObject({ host: "github.com", repository: "octo/widgets", number: 12 })
    expect(result.links[0]!.url).toBe("https://github.com/octo/widgets/pull/12")
  })

  test("rejects a repository that is not owner/name", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    for (const repository of ["octo", "octo/widgets/extra", "  "]) {
      const failure = await createService(h.deps)
        .linksLink({ sessionID: "root", key: { host: "github.com", repository, number: 12 } })
        .catch((error: unknown) => error)
      expect((failure as PrError).type).toBe("invalid_input")
    }
    expect(h.calls.reads).toEqual([])
  })

  test("rejects a host that carries a path or an escape", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    for (const host of ["github.com/octo/widgets", "github..com", "git hub.com"]) {
      const failure = await createService(h.deps)
        .linksLink({ sessionID: "root", key: { host, repository: "octo/widgets", number: 12 } })
        .catch((error: unknown) => error)
      expect((failure as PrError).type).toBe("invalid_input")
    }
  })

  test("rejects a repository with a parent-directory segment", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .linksLink({ sessionID: "root", key: { host: "github.com", repository: "octo/../widgets", number: 12 } })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("unlinks and returns the new view", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, links: { root: [linkOf(12)] } })
    const result = await createService(h.deps).linksUnlink({ sessionID: "root", key: keyOf() })
    expect(result.links).toEqual([])
    expect(result.primary).toBeNull()
  })

  test("unlinking a pull request that is not linked succeeds", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const result = await createService(h.deps).linksUnlink({ sessionID: "root", key: keyOf() })
    expect(result.links).toEqual([])
  })
})

describe("linksRefresh", () => {
  test("forces a sync of the root session", async () => {
    const h = harness({
      sessions: { leaf: sessionOf("leaf", { parentID: "root" }), root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
    })
    await createService(h.deps).linksRefresh({ sessionID: "leaf" })
    expect(h.calls.syncs).toEqual([{ sessionID: "root", force: true }])
  })
})

describe("linksSessions", () => {
  test("names the sessions that link a pull request", async () => {
    const h = harness({
      sessions: { root: sessionOf("root"), other: sessionOf("other", { title: "Other work" }) },
      sessionsFor: {
        [keyString(keyOf())]: [
          { sessionID: "root", source: "manual" },
          { sessionID: "other", source: "agent" },
        ],
      },
    })
    const result = await createService(h.deps).linksSessions({ key: keyOf() })
    expect(result.sessions).toEqual([
      { sessionID: "root", title: "Session root", source: "manual" },
      { sessionID: "other", title: "Other work", source: "agent" },
    ])
  })

  test("skips sessions that no longer exist", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      sessionsFor: {
        [keyString(keyOf())]: [
          { sessionID: "root", source: "manual" },
          { sessionID: "gone", source: "manual" },
        ],
      },
    })
    const result = await createService(h.deps).linksSessions({ key: keyOf() })
    expect(result.sessions.map((session) => session.sessionID)).toEqual(["root"])
  })

  test("answers with no sessions for an unknown pull request", async () => {
    const h = harness()
    expect((await createService(h.deps).linksSessions({ key: keyOf() })).sessions).toEqual([])
  })
})

describe("watches", () => {
  test("starts a watch on the root session", async () => {
    const h = harness({
      sessions: { leaf: sessionOf("leaf", { parentID: "root" }), root: sessionOf("root") },
      repos: { [DIR]: directoryOf() },
    })
    await createService(h.deps).watchStart({ sessionID: "leaf", key: keyOf(), until: "merged" })
    expect(h.calls.watchStarts).toEqual([{ sessionID: "root", key: keyOf(), until: "merged" }])
  })

  test("rejects an unknown until", async () => {
    const h = harness({ sessions: { root: sessionOf("root") } })
    const failure = await createService(h.deps)
      .watchStart({ sessionID: "root", key: keyOf(), until: "forever" as WatchUntil })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("stops a watch on the root session", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, repos: { [DIR]: directoryOf() } })
    await createService(h.deps).watchStop({ sessionID: "root", key: keyOf() })
    expect(h.calls.watchStops).toEqual([{ sessionID: "root", key: keyOf() }])
  })
})

describe("prResolve", () => {
  test("resolves a URL without a repository", async () => {
    const h = harness({ summaries: { [keyString(keyOf())]: summaryOf() } })
    const summary = await createService(h.deps).prResolve({
      directory: DIR,
      text: "https://github.com/octo/widgets/pull/12",
    })
    expect(summary.number).toBe(12)
  })

  test("resolves a number against the directory", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() }, summaries: { [keyString(keyOf())]: summaryOf() } })
    const summary = await createService(h.deps).prResolve({ directory: DIR, text: "gh pr checkout 12" })
    expect(summary.number).toBe(12)
  })

  test("a number needs the directory's repository", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prResolve({ directory: DIR, text: "12" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("no_repository")
  })

  test("rejects unknown text", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prResolve({ directory: DIR, text: "the widget one" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })
})

describe("reads", () => {
  test("prDetail passes fresh through", async () => {
    const h = harness({ summaries: { [keyString(keyOf())]: summaryOf() } })
    const detail = await createService(h.deps).prDetail({ key: keyOf(), fresh: true })
    expect(detail.headBranch).toBe("feat/widget-12")
    expect(h.calls.reads).toEqual([
      { method: "detail", key: keyOf(), options: { fresh: true } },
    ])
  })

  test("prActivity passes fresh through", async () => {
    const h = harness()
    const activity: PrActivity = await createService(h.deps).prActivity({ key: keyOf(), fresh: false })
    expect(activity.truncated).toBe(false)
    expect(h.calls.reads[0]?.options).toEqual({ fresh: false })
  })

  test("prChecks passes fresh through", async () => {
    const h = harness()
    const checks = await createService(h.deps).prChecks({ key: keyOf() })
    expect(checks.state).toBe("passing")
    expect(h.calls.reads[0]?.method).toBe("checks")
  })

  test("prDiff passes the commit and fresh through", async () => {
    const h = harness()
    const diff = await createService(h.deps).prDiff({ key: keyOf(), commit: "abc123", fresh: true })
    expect(diff.commit).toBe("abc123")
    expect(h.calls.diffs).toEqual([{ key: keyOf(), commit: "abc123", options: { fresh: true } }])
  })

  test("prDiff treats a missing commit as the whole pull request", async () => {
    const h = harness()
    await createService(h.deps).prDiff({ key: keyOf() })
    expect(h.calls.diffs[0]?.commit).toBeNull()
  })

  test("label candidates come back wrapped", async () => {
    const h = harness()
    const result = await createService(h.deps).labelCandidates({ key: keyOf(), search: "bu" })
    expect(result.candidates).toEqual([{ id: "bug", label: "bug" }])
    expect(h.calls.candidateSearches).toEqual([{ kind: "label", key: keyOf(), search: "bu" }])
  })

  test("reviewer candidates come back wrapped", async () => {
    const h = harness()
    const result = await createService(h.deps).reviewerCandidates({ key: keyOf() })
    expect(result.candidates[0]?.kind).toBe("user")
  })

  test("prList needs the directory's repository", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prList({ directory: DIR, query: { state: "open", involvement: "all" } })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("no_repository")
  })

  test("prList lists against the directory's repository", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    const page = await createService(h.deps).prList({
      directory: DIR,
      query: { state: "closed", involvement: "reviewing", text: "label:bug", limit: 10 },
    })
    expect(page.repo).toEqual(REPO)
    expect(h.calls.lists).toEqual([
      {
        repo: REPO,
        query: { state: "closed", involvement: "reviewing", text: "label:bug", cursor: undefined, limit: 10 },
        options: { fresh: undefined },
      },
    ])
  })

  test("prList passes fresh through", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    await createService(h.deps).prList({
      directory: DIR,
      query: { state: "open", involvement: "all" },
      fresh: true,
    })
    expect(h.calls.lists[0]?.options).toEqual({ fresh: true })
  })

  test("prList rejects a missing query", async () => {
    const h = harness({ repos: { [DIR]: directoryOf() } })
    const failure = await createService(h.deps)
      .prList({ directory: DIR, query: undefined as unknown as PrListQuery })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })
})

describe("writes", () => {
  test("prRunAction runs the action, emits and resyncs linking sessions", async () => {
    const h = harness({
      sessions: { root: sessionOf("root") },
      sessionsFor: {
        [keyString(keyOf())]: [
          { sessionID: "root", source: "manual" },
          { sessionID: "other", source: "agent" },
        ],
      },
    })
    const result = await createService(h.deps).prRunAction({
      key: keyOf(),
      action: "merge",
      mergeMethod: "squash",
      expectedHeadSha: "aaaaaaa1111111",
    })
    expect(result).toEqual({ ok: true })
    expect(h.calls.writes[0]).toEqual({
      method: "runAction",
      input: { key: keyOf(), action: "merge", mergeMethod: "squash", expectedHeadSha: "aaaaaaa1111111" },
    })
    expect(h.calls.emitted).toEqual([keyOf()])
    expect(h.calls.syncs).toEqual([
      { sessionID: "root", force: true },
      { sessionID: "other", force: true },
    ])
  })

  test("prRunAction does not resync for a branch delete", async () => {
    const h = harness({ sessionsFor: { [keyString(keyOf())]: [{ sessionID: "root", source: "manual" }] } })
    await createService(h.deps).prRunAction({ key: keyOf(), action: "delete-branch" })
    expect(h.calls.syncs).toEqual([])
    expect(h.calls.emitted).toHaveLength(1)
  })

  test("prRunAction rejects an unknown action", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prRunAction({ key: keyOf(), action: "explode" as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
    expect(h.calls.writes).toEqual([])
  })

  test("prUpdate forwards the edit", async () => {
    const h = harness()
    const result = await createService(h.deps).prUpdate({ key: keyOf(), title: "New title", body: "New body" })
    expect(result).toEqual({ ok: true })
    expect(h.calls.writes[0]).toEqual({
      method: "update",
      input: { key: keyOf(), title: "New title", body: "New body", maintainerCanModify: undefined },
    })
    expect(h.calls.emitted).toEqual([keyOf()])
  })

  test("prComment posts the body", async () => {
    const h = harness()
    await createService(h.deps).prComment({ key: keyOf(), body: "Looks good" })
    expect(h.calls.writes[0]).toEqual({ method: "comment", input: { key: keyOf(), body: "Looks good" } })
  })

  test("prComment rejects an empty body", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prComment({ key: keyOf(), body: "  " })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prUpdateComment forwards the kind", async () => {
    const h = harness()
    await createService(h.deps).prUpdateComment({
      key: keyOf(),
      commentId: "IC_kw1",
      kind: "review-comment",
      body: "Fixed",
    })
    expect(h.calls.writes[0]?.input).toMatchObject({ commentId: "IC_kw1", kind: "review-comment" })
  })

  test("prUpdateComment rejects an unknown kind", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prUpdateComment({ key: keyOf(), commentId: "IC_kw1", kind: "thread" as never, body: "Fixed" })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prReplyToThread replies", async () => {
    const h = harness()
    await createService(h.deps).prReplyToThread({ key: keyOf(), threadId: "PRRT_1", body: "On it" })
    expect(h.calls.writes[0]).toEqual({
      method: "replyToThread",
      input: { key: keyOf(), threadId: "PRRT_1", body: "On it" },
    })
  })

  test("prResolveThread resolves and reopens", async () => {
    const h = harness()
    await createService(h.deps).prResolveThread({ key: keyOf(), threadId: "PRRT_1", resolved: true })
    expect(h.calls.writes[0]?.input).toMatchObject({ threadId: "PRRT_1", resolved: true })
  })

  test("prResolveThread needs a boolean", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prResolveThread({ key: keyOf(), threadId: "PRRT_1", resolved: "yes" as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prSubmitReview rebuilds the review", async () => {
    const h = harness()
    await createService(h.deps).prSubmitReview({
      key: keyOf(),
      verdict: "request_changes",
      body: "Please fix",
      expectedHeadSha: "aaaaaaa1111111",
      comments: [{ id: "c1", path: "src/a.ts", line: 4, startLine: null, side: "RIGHT", body: "Hmm" }],
    })
    expect(h.calls.writes[0]).toEqual({
      method: "submitReview",
      input: {
        key: keyOf(),
        verdict: "request_changes",
        body: "Please fix",
        expectedHeadSha: "aaaaaaa1111111",
        comments: [{ id: "c1", path: "src/a.ts", line: 4, startLine: null, side: "RIGHT", body: "Hmm" }],
      },
    })
    expect(h.calls.emitted).toEqual([keyOf()])
  })

  test("prSubmitReview rejects an unknown verdict", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prSubmitReview({
        key: keyOf(),
        verdict: "lgtm" as never,
        body: "",
        expectedHeadSha: "aaaaaaa1111111",
        comments: [],
      })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prSubmitReview rejects a comment without a line", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prSubmitReview({
        key: keyOf(),
        verdict: "comment",
        body: "",
        expectedHeadSha: "aaaaaaa1111111",
        comments: [{ id: "c1", path: "src/a.ts", line: 0, side: "RIGHT", body: "Hmm" }],
      })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prSubmitReview rejects a side that is not LEFT or RIGHT", async () => {
    const h = harness()
    for (const side of ["left", "Left", "both"]) {
      const failure = await createService(h.deps)
        .prSubmitReview({
          key: keyOf(),
          verdict: "comment",
          body: "",
          expectedHeadSha: "aaaaaaa1111111",
          comments: [{ id: "c1", path: "src/a.ts", line: 4, side: side as never, body: "Hmm" }],
        })
        .catch((error: unknown) => error)
      expect((failure as PrError).type).toBe("invalid_input")
    }
    expect(h.calls.writes).toEqual([])
  })

  test("prSubmitReview keeps a LEFT comment on the left", async () => {
    const h = harness()
    await createService(h.deps).prSubmitReview({
      key: keyOf(),
      verdict: "comment",
      body: "",
      expectedHeadSha: "aaaaaaa1111111",
      comments: [{ id: "c1", path: "src/a.ts", line: 4, startLine: 2, side: "LEFT", body: "Hmm" }],
    })
    expect(h.calls.writes[0]?.input).toMatchObject({
      comments: [{ side: "LEFT", line: 4, startLine: 2 }],
    })
  })

  test("prSubmitReview rejects a startLine that is not a positive whole number", async () => {
    const h = harness()
    for (const startLine of [0, -1, 2.5, "2"]) {
      const failure = await createService(h.deps)
        .prSubmitReview({
          key: keyOf(),
          verdict: "comment",
          body: "",
          expectedHeadSha: "aaaaaaa1111111",
          comments: [{ id: "c1", path: "src/a.ts", line: 4, startLine: startLine as never, side: "RIGHT", body: "" }],
        })
        .catch((error: unknown) => error)
      expect((failure as PrError).type).toBe("invalid_input")
    }
    expect(h.calls.writes).toEqual([])
  })

  test("prSubmitReview rejects a startLine after its line", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prSubmitReview({
        key: keyOf(),
        verdict: "comment",
        body: "",
        expectedHeadSha: "aaaaaaa1111111",
        comments: [{ id: "c1", path: "src/a.ts", line: 4, startLine: 5, side: "RIGHT", body: "" }],
      })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
    expect((failure as PrError).message).toContain("starts after")
  })

  test("prSetReaction toggles a reaction", async () => {
    const h = harness()
    await createService(h.deps).prSetReaction({
      key: keyOf(),
      subjectId: "PR_kw1",
      content: "ROCKET",
      on: true,
    })
    expect(h.calls.writes[0]?.input).toMatchObject({ subjectId: "PR_kw1", content: "ROCKET", on: true })
  })

  test("prSetReaction rejects an unknown content", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prSetReaction({ key: keyOf(), subjectId: "PR_kw1", content: "WAVE" as never, on: true })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prSetLabels sends the whole set", async () => {
    const h = harness()
    await createService(h.deps).prSetLabels({ key: keyOf(), labels: ["bug", "urgent"] })
    expect(h.calls.writes[0]).toEqual({ method: "setLabels", input: { key: keyOf(), labels: ["bug", "urgent"] } })
  })

  test("prSetLabels rejects a non-string label", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prSetLabels({ key: keyOf(), labels: ["bug", 7] as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prRequestReviewers normalizes logins and teams", async () => {
    const h = harness()
    await createService(h.deps).prRequestReviewers({
      key: keyOf(),
      add: [{ id: "@octocat", kind: "user" }],
      remove: [{ id: "octo/reviewers", kind: "team" }],
    })
    expect(h.calls.writes[0]?.input).toMatchObject({
      add: [{ id: "octocat", kind: "user" }],
      remove: [{ id: "octo/reviewers", kind: "team" }],
    })
  })

  test("prSetViewed marks paths viewed", async () => {
    const h = harness()
    await createService(h.deps).prSetViewed({ key: keyOf(), paths: ["src/a.ts"], viewed: true })
    expect(h.calls.writes[0]).toEqual({
      method: "setViewed",
      input: { key: keyOf(), paths: ["src/a.ts"], viewed: true },
    })
  })

  test("prSetViewed announces nothing, so no other window refetches the diff", async () => {
    const h = harness({ sessionsFor: { [keyString(keyOf())]: [{ sessionID: "root", source: "manual" }] } })
    await createService(h.deps).prSetViewed({ key: keyOf(), paths: ["src/a.ts"], viewed: true })
    expect(h.calls.writes).toHaveLength(1)
    expect(h.calls.emitted).toEqual([])
    expect(h.calls.syncs).toEqual([])
  })

  test("emitPr normalizes the key", async () => {
    const h = harness()
    const key = { host: "GitHub.com", repository: "Octo/Widgets", number: 12 }
    await createService(h.deps).prComment({ key, body: "Hi" })
    expect(h.calls.emitted).toEqual([{ host: "github.com", repository: "octo/widgets", number: 12 }])
  })
})

describe("local work", () => {
  test("prCheckout passes the mode through", async () => {
    const h = harness()
    const result = await createService(h.deps).prCheckout({ directory: DIR, key: keyOf(), mode: "worktree" })
    expect(result).toEqual({ directory: "/work/widgets-pr-12", branch: "pr-12", mode: "worktree" })
    expect(h.calls.checkouts).toEqual([{ directory: DIR, key: keyOf(), mode: "worktree" }])
  })

  test("prCheckout rejects an unknown mode", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prCheckout({ directory: DIR, key: keyOf(), mode: "branch" as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prHandoff passes the finding through", async () => {
    const h = harness()
    const result = await createService(h.deps).prHandoff({
      key: keyOf(),
      kind: "fix-check",
      checkName: "ci / test",
    })
    expect(result.title).toBe("Session title")
    expect(h.calls.handoffs).toEqual([{ key: keyOf(), kind: "fix-check", checkName: "ci / test" }])
  })

  test("prHandoff rejects an unknown kind", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prHandoff({ key: keyOf(), kind: "summarize" as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
  })

  test("prHandoff rejects a finding that is not an object", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prHandoff({ key: keyOf(), kind: "fix-finding", finding: "x" as never })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
    expect(h.calls.handoffs).toEqual([])
  })

  test("prHandoff rejects a finding without a body", async () => {
    const h = harness()
    const failure = await createService(h.deps)
      .prHandoff({ key: keyOf(), kind: "fix-finding", finding: { body: "  " } })
      .catch((error: unknown) => error)
    expect((failure as PrError).type).toBe("invalid_input")
    expect(h.calls.handoffs).toEqual([])
  })

  test("prHandoff rebuilds the finding and drops what it does not use", async () => {
    const h = harness()
    await createService(h.deps).prHandoff({
      key: keyOf(),
      kind: "fix-finding",
      finding: {
        path: null,
        line: 12,
        author: "octocat",
        body: "This branch is never taken",
        url: "https://github.com/octo/widgets/pull/12#discussion_r1",
        extra: "junk",
        lineCount: 900,
      } as never,
    })
    expect(h.calls.handoffs[0]?.finding).toEqual({
      path: null,
      line: 12,
      author: "octocat",
      body: "This branch is never taken",
      url: "https://github.com/octo/widgets/pull/12#discussion_r1",
    })
  })

  test("prHandoff drops a line that names none", async () => {
    const h = harness()
    await createService(h.deps).prHandoff({
      key: keyOf(),
      kind: "fix-finding",
      finding: { body: "Off by one", line: 4.5 },
    })
    expect(h.calls.handoffs[0]?.finding).toEqual({ body: "Off by one" })
  })
})

describe("view", () => {
  test("reports the session directory's branch and repository", async () => {
    const h = harness({ sessions: { root: sessionOf("root") }, repos: { [DIR]: directoryOf() } })
    const view = await createService(h.deps).view("root")
    expect(view.sessionID).toBe("root")
    expect(view.repo).toEqual(REPO)
    expect(view.branch).toBe("feat/widgets")
    expect(view.syncedAt).toBeNull()
  })

  test("a missing session has no repository", async () => {
    const h = harness()
    const view = await createService(h.deps).view("gone")
    expect(view.repo).toBeNull()
    expect(view.branch).toBeNull()
  })

  test("the newest snapshot time is reported", async () => {
    const linked = linkOf(12, {
      snapshot: {
        state: "open",
        title: "Pull request 12",
        headBranch: "feat/widgets",
        baseBranch: "main",
        isDraft: false,
        updatedAt: AT,
        syncedAt: "2026-12-11T11:00:00.000Z",
      },
    })
    const h = harness({ sessions: { root: sessionOf("root") }, links: { root: [linked] } })
    const view = await createService(h.deps).view("root")
    expect(view.syncedAt).toBe("2026-12-11T11:00:00.000Z")
  })
})
