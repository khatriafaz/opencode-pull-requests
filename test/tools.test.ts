import { describe, expect, test } from "bun:test"
import { PrError } from "../src/server/ports"
import type {
  Exec,
  ExecResult,
  LinkInput,
  LinkStore,
  PrReads,
  PrWrites,
  RepoResolver,
  SessionPort,
} from "../src/server/ports"
import { buildTools, TOOL_NAMESPACE } from "../src/server/tools"
import type { ToolDef } from "../src/server/tools"
import { sameKey } from "../src/key"
import type {
  ChecksSummary,
  PrActivity,
  PrDetail,
  PrDiff,
  PrKey,
  PrLink,
  PrListPage,
  PrSummary,
  RepoRef,
  SessionLinks,
  WatchUntil,
} from "../src/types"

const AT = "2026-01-05T10:00:00.000Z"
const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}

const keyOf = (number: number): PrKey => ({ host: "github.com", repository: "octo/widgets", number })
const KEY = keyOf(12)
const urlOf = (number: number) => `https://github.com/octo/widgets/pull/${number}`

const summaryOf = (number = 12, overrides: Partial<PrSummary> = {}): PrSummary => ({
  host: "github.com",
  repository: "octo/widgets",
  number,
  url: urlOf(number),
  title: `Pull request ${number}`,
  state: "open",
  isDraft: false,
  author: { login: "octo", name: null, avatarUrl: null },
  headBranch: `fix/widget-${number}`,
  baseBranch: "main",
  headSha: "1234567890abcdef",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: AT,
  updatedAt: AT,
  closedAt: null,
  mergedAt: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  commentCount: 0,
  labels: [],
  checks: "passing",
  reviewDecision: null,
  mergeability: "mergeable",
  ...overrides,
})

const linkOf = (number: number, overrides: Partial<PrLink> = {}): PrLink => ({
  ...keyOf(number),
  url: urlOf(number),
  source: "manual",
  linkedAt: AT,
  snapshot: {
    state: "open",
    title: `Pull request ${number}`,
    headBranch: `fix/widget-${number}`,
    baseBranch: "main",
    isDraft: false,
    updatedAt: AT,
    syncedAt: AT,
  },
  ...overrides,
})

const detailOf = (number = 12): PrDetail => ({
  ...summaryOf(number),
  id: "PR_1",
  body: "This fixes the widget.",
  isPrivate: false,
  repositoryUrl: "https://github.com/octo/widgets",
  defaultBranch: "main",
  behindBy: 0,
  autoMergeEnabled: false,
  autoMergeMethod: null,
  maintainerCanModify: true,
  allowedMergeMethods: ["merge", "squash"],
  deleteBranchOnMerge: false,
  headBranchExists: true,
  reviewers: [],
  commitCount: 1,
  viewer: {
    login: "octo",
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
    isAuthor: true,
  },
  fetchedAt: AT,
})

const activityOf = (number = 12): PrActivity => ({
  key: keyOf(number),
  comments: [
    {
      id: "C1",
      databaseId: 1,
      kind: "issue",
      author: { login: "octo", name: null, avatarUrl: null },
      body: "Looks good overall.",
      createdAt: AT,
      updatedAt: null,
      url: `${urlOf(number)}#issuecomment-1`,
      reactions: [],
      viewerCanEdit: false,
    },
  ],
  threads: [
    {
      id: "T1",
      path: "src/widget.ts",
      line: 42,
      startLine: null,
      side: "RIGHT",
      isResolved: false,
      isOutdated: false,
      viewerCanResolve: true,
      viewerCanReply: true,
      diffHunk: null,
      comments: [
        {
          id: "C2",
          databaseId: 2,
          kind: "review-comment",
          author: { login: "octo", name: null, avatarUrl: null },
          body: "Please rename this.",
          createdAt: AT,
          updatedAt: null,
          url: `${urlOf(number)}#discussion_r1`,
          reactions: [],
          viewerCanEdit: false,
        },
      ],
    },
    {
      id: "T2",
      path: "src/other.ts",
      line: 3,
      startLine: null,
      side: "RIGHT",
      isResolved: true,
      isOutdated: false,
      viewerCanResolve: true,
      viewerCanReply: true,
      diffHunk: null,
      comments: [],
    },
  ],
  commits: [],
  truncated: false,
  fetchedAt: AT,
})

const checksOf = (number = 12): ChecksSummary => ({
  state: "passing",
  total: 1,
  passed: 1,
  failed: 0,
  pending: 0,
  workflowApprovalsRequired: 0,
  checks: [{ id: "c1", name: "build", status: "passed", url: "https://github.com/octo/widgets/actions/runs/1" }],
})

const diffOf = (number = 12): PrDiff => ({
  key: keyOf(number),
  commit: null,
  headSha: "1234567890abcdef",
  truncated: false,
  fetchedAt: AT,
  files: [
    {
      path: "src/widget.ts",
      previousPath: null,
      status: "modified",
      additions: 1,
      deletions: 1,
      binary: false,
      withheld: false,
      viewed: false,
      hunks: [
        {
          header: "@@ -1,1 +1,1 @@",
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: [{ kind: "add", oldLine: null, newLine: 1, text: "const widget = 1" }],
        },
      ],
    },
  ],
})

const okay = (stdout = ""): ExecResult => ({ ok: true, code: 0, stdout, stderr: "" })
const failed = (stderr = "fatal: nope"): ExecResult => ({ ok: false, code: 1, stdout: "", stderr })

interface ExecCall {
  args: string[]
  cwd?: string
  timeoutMs?: number
}

const createExec = (
  rules: { when: string; result: ExecResult }[] = [{ when: "symbolic-ref", result: okay("origin/main\n") }],
) => {
  const calls: ExecCall[] = []
  const exec: Exec = async (_command, args, options) => {
    calls.push({ args: [...args], cwd: options?.cwd, timeoutMs: options?.timeoutMs })
    const line = args.join(" ")
    for (const rule of rules) if (line.includes(rule.when)) return rule.result
    return okay()
  }
  return { exec, calls }
}

interface HarnessInput {
  links?: PrLink[]
  primary?: PrKey | null
  repo?: RepoRef | null
  branch?: string | null
  directory?: string
  summary?: PrSummary
  diff?: PrDiff
  push?: ExecResult
  /** The answer to `git symbolic-ref --short refs/remotes/origin/HEAD`. */
  symbolicRef?: ExecResult
  /** When set, `watcher.start` refuses with this sentence, as a refusal from `createWatcher.start` does. */
  watchRefusal?: string
}

const createHarness = (input: HarnessInput = {}) => {
  const links: PrLink[] = input.links ?? []
  const linked: LinkInput[] = []
  const unlinked: PrKey[] = []
  const prompts: { sessionID: string; text: string }[] = []
  const resolved: string[] = []
  const viewCalls: string[] = []
  const readCalls: string[] = []
  const watches: { kind: "start" | "stop"; key: PrKey; until?: WatchUntil }[] = []
  const writeCalls: { method: string; input: unknown }[] = []

  const store: LinkStore = {
    async all() {
      return [...links]
    },
    async link(_sessionID, link) {
      linked.push(link)
      if (links.some((candidate) => sameKey(candidate, link.key))) return { links: [...links], added: false }
      links.push({ ...link.key, url: link.url, source: link.source, linkedAt: AT, snapshot: null })
      return { links: [...links], added: true }
    },
    async unlink(_sessionID, key) {
      unlinked.push(key)
      const before = links.length
      const remaining = links.filter((candidate) => !sameKey(candidate, key))
      links.length = 0
      links.push(...remaining)
      return { links: [...links], removed: remaining.length !== before }
    },
    async update(_sessionID, change) {
      const next = change([...links])
      links.length = 0
      links.push(...next)
      return next
    },
    async sessionsFor() {
      return []
    },
    async sessions() {
      return links.length === 0 ? [] : ["root"]
    },
    async forget() {},
    onChange() {
      return () => {}
    },
  }

  const reads: PrReads = {
    async summary(key, options) {
      readCalls.push(`summary ${key.number}${options?.fresh === true ? " fresh" : ""}`)
      return input.summary ?? summaryOf(key.number)
    },
    summaries: async () => new Map(),
    async detail(key) {
      readCalls.push(`detail ${key.number}`)
      return detailOf(key.number)
    },
    async activity(key) {
      readCalls.push(`activity ${key.number}`)
      return activityOf(key.number)
    },
    async checks(key) {
      readCalls.push(`checks ${key.number}`)
      return checksOf(key.number)
    },
    async diff(key) {
      readCalls.push(`diff ${key.number}`)
      return input.diff ?? diffOf(key.number)
    },
    async list(repo, query): Promise<PrListPage> {
      readCalls.push(`list ${repo.repository} ${query.state}/${query.involvement} ${query.limit ?? ""}`)
      return { repo, items: [summaryOf(7), summaryOf(8)], nextCursor: null, viewer: "octo" }
    },
    forBranch: async () => [],
    labelCandidates: async () => [],
    reviewerCandidates: async () => [],
    invalidate: () => {},
  }

  const writes: PrWrites = {
    async runAction(action) {
      writeCalls.push({ method: "runAction", input: action })
      return { ok: true }
    },
    async update(update) {
      writeCalls.push({ method: "update", input: update })
    },
    async comment(comment) {
      writeCalls.push({ method: "comment", input: comment })
    },
    async updateComment(comment) {
      writeCalls.push({ method: "updateComment", input: comment })
    },
    async replyToThread(reply) {
      writeCalls.push({ method: "replyToThread", input: reply })
    },
    async resolveThread(resolve) {
      writeCalls.push({ method: "resolveThread", input: resolve })
    },
    async submitReview(review) {
      writeCalls.push({ method: "submitReview", input: review })
    },
    async setReaction(reaction) {
      writeCalls.push({ method: "setReaction", input: reaction })
    },
    async setLabels(labels) {
      writeCalls.push({ method: "setLabels", input: labels })
    },
    async requestReviewers(reviewers) {
      writeCalls.push({ method: "requestReviewers", input: reviewers })
    },
    async setViewed(viewed) {
      writeCalls.push({ method: "setViewed", input: viewed })
    },
    async create(create) {
      writeCalls.push({ method: "create", input: create })
      return summaryOf(21, { url: urlOf(21) })
    },
  }

  const repos: RepoResolver = {
    forDirectory: async () => ({
      root: input.directory ?? "/repo",
      repo: input.repo === undefined ? REPO : input.repo,
      branch: input.branch === undefined ? "fix/widget" : input.branch,
    }),
  }

  const parents = new Map<string, string | null>([
    ["root", null],
    ["child", "root"],
  ])
  const sessions: SessionPort = {
    async get(sessionID) {
      if (!parents.has(sessionID)) return null
      return {
        id: sessionID,
        title: null,
        directory: input.directory ?? "/repo",
        parentID: parents.get(sessionID) ?? null,
        metadata: {},
      }
    },
    async setMetadata() {},
    async prompt(sessionID, text) {
      prompts.push({ sessionID, text })
    },
  }

  const git = createExec([
    { when: "symbolic-ref", result: input.symbolicRef ?? okay("origin/main\n") },
    { when: "push", result: input.push ?? okay() },
  ])

  const deps = {
    store,
    reads,
    writes,
    repos,
    sessions,
    exec: git.exec,
    watcher: {
      async start(_sessionID: string, key: PrKey, until?: WatchUntil) {
        watches.push({ kind: "start", key, until })
        if (input.watchRefusal !== undefined) throw new PrError("refused", input.watchRefusal)
      },
      async stop(_sessionID: string, key: PrKey) {
        watches.push({ kind: "stop", key })
      },
    },
    async resolve(_sessionID: string, text: string) {
      resolved.push(text)
      const bare = text.replace(/^#/, "")
      const number = /^\d+$/.test(bare) ? Number(bare) : Number(/\/pull\/(\d+)/.exec(text)?.[1])
      if (!Number.isInteger(number) || number <= 0) throw new PrError("invalid_input", `Not a pull request: ${text}`)
      return { key: keyOf(number), url: urlOf(number) }
    },
    async view(sessionID: string): Promise<SessionLinks> {
      viewCalls.push(sessionID)
      const visible = links.filter((link) => link.source !== "stack-dismissed")
      return {
        sessionID,
        links: visible,
        primary: input.primary === undefined ? (visible[0] ?? null) : input.primary,
        aggregate: null,
        repo: input.repo === undefined ? REPO : input.repo,
        branch: input.branch === undefined ? "fix/widget" : input.branch,
        syncedAt: AT,
      }
    },
  }

  const tools = buildTools(deps)
  const tool = (name: string): ToolDef => {
    const found = tools.find((candidate) => candidate.name === name)
    if (found === undefined) throw new Error(`no tool ${name}`)
    return found
  }
  const call = (name: string, input: unknown = {}, sessionID = "root") => tool(name).execute(input, { sessionID })

  return {
    tools,
    tool,
    call,
    linked,
    unlinked,
    resolved,
    viewCalls,
    readCalls,
    watches,
    writeCalls,
    execCalls: git.calls,
    prompts,
    links,
  }
}

describe("buildTools", () => {
  test("exposes the namespace and a strict object schema per tool", () => {
    expect(TOOL_NAMESPACE).toBe("pull_requests")
    const { tools } = createHarness()
    expect(tools.map((entry) => entry.name).sort()).toEqual([
      "create",
      "link",
      "link_many",
      "list",
      "list_linked",
      "read",
      "respond",
      "review",
      "unlink",
      "unlink_many",
      "unwatch",
      "update",
      "watch",
    ])
    for (const entry of tools) {
      expect(entry.input.type).toBe("object")
      expect(entry.input.additionalProperties).toBe(false)
      expect(entry.description.length).toBeGreaterThan(10)
    }
  })

  test("every targeting tool accepts a pr as a URL string or a number", () => {
    const { tools } = createHarness()
    const withTarget = tools.filter((entry) => {
      const properties = entry.input.properties as Record<string, unknown> | undefined
      return properties?.pr !== undefined
    })
    expect(withTarget.map((entry) => entry.name).sort()).toEqual([
      "link",
      "read",
      "respond",
      "review",
      "unlink",
      "unwatch",
      "update",
      "watch",
    ])
    for (const entry of withTarget) {
      const pr = (entry.input.properties as Record<string, Record<string, unknown>>).pr!
      expect(pr.type).toEqual(["string", "integer"])
      expect(pr.minimum).toBe(1)
    }
  })
})

describe("targeting", () => {
  test("a numeric pr is used, never the session's primary link", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("update", { pr: 99, title: "x" })
    expect(harness.resolved).toEqual(["99"])
    expect(harness.writeCalls).toEqual([{ method: "update", input: { key: keyOf(99), title: "x", body: undefined } }])
    expect(text).toBe("Updated octo/widgets#99: title.")
  })

  test("respond, review, unlink and watch accept a numeric pr", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    await harness.call("respond", { pr: 7, body: "Hi" })
    await harness.call("review", { pr: 42, verdict: "approve" })
    await harness.call("unlink", { pr: 12 })
    const watches = await harness.call("watch", { pr: 31, until: "merged" })

    expect(harness.writeCalls[0]).toEqual({ method: "comment", input: { key: keyOf(7), body: "Hi" } })
    expect(harness.writeCalls[1]!.input).toMatchObject({ key: keyOf(42), verdict: "approve" })
    expect(harness.unlinked[0]).toEqual(keyOf(12))
    expect(harness.watches[0]).toEqual({ kind: "start", key: keyOf(31), until: "merged" })
    expect(watches).toContain("Watching octo/widgets#31 until it merges or closes")
  })

  test("a present but unusable pr is rejected without touching the primary link", async () => {
    const unusable: unknown[] = [{ number: 12 }, true, "", "   ", 0, -3, 1.5, null, [12]]
    for (const pr of unusable) {
      const harness = createHarness({ links: [linkOf(12)] })
      const text = await harness.call("update", { pr, title: "x" })
      expect(text).toBe("`pr` must be a URL or a number.")
      expect(harness.resolved).toEqual([])
      expect(harness.writeCalls).toEqual([])
    }
  })

  test("every targeting tool rejects an invalid pr and does nothing", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["link", {}],
      ["unlink", {}],
      ["unwatch", {}],
      ["watch", {}],
      ["read", {}],
      ["update", {}],
      ["respond", {}],
      ["review", { verdict: "comment" }],
    ]
    for (const [name, extra] of calls) {
      const harness = createHarness({ links: [linkOf(12)] })
      const text = await harness.call(name, { pr: 0, ...extra })
      expect(text).toBe("`pr` must be a URL or a number.")
      expect(harness.linked).toEqual([])
      expect(harness.unlinked).toEqual([])
      expect(harness.watches).toEqual([])
      expect(harness.writeCalls).toEqual([])
      expect(harness.readCalls).toEqual([])
    }
  })
})

describe("link tools", () => {
  test("link resolves the target and links it as the agent", async () => {
    const harness = createHarness()
    const text = await harness.call("link", { pr: "https://github.com/octo/widgets/pull/12" })
    expect(text).toContain("Linked octo/widgets#12")
    expect(harness.linked[0]!.source).toBe("agent")
    expect(harness.resolved).toEqual(["https://github.com/octo/widgets/pull/12"])
  })

  test("link says when it is already linked", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("link", { pr: "12" })
    expect(text).toContain("already linked")
  })

  test("link without pr defaults to the primary link and reports it as already linked", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("link")
    expect(text).toContain("already linked")
    expect(harness.linked[0]!.key.number).toBe(12)
    expect(harness.linked[0]!.source).toBe("agent")
  })

  test("link without pr and without links explains what to pass", async () => {
    const harness = createHarness()
    const text = await harness.call("link")
    expect(text).toContain("No pull request is linked to this session")
    expect(text).toContain("Pass `pr`")
  })

  test("link_many links what it can and reports what it could not resolve", async () => {
    const harness = createHarness()
    const text = await harness.call("link_many", { urls: ["12", "not a pull request", "13"] })
    expect(text).toContain("Linked 2 of 3 pull request(s).")
    expect(text).toContain("octo/widgets#12")
    expect(text).toContain("Could not resolve:")
    expect(text).toContain("not a pull request")
  })

  test("link_many needs urls", async () => {
    const harness = createHarness()
    expect(await harness.call("link_many", { urls: [] })).toContain("at least one pull request URL")
  })

  test("unlink removes the link", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("unlink", { pr: "12" })
    expect(text).toBe("Unlinked octo/widgets#12. It stays on GitHub.")
    expect(harness.unlinked[0]!.number).toBe(12)
  })

  test("unlink says when it was not linked", async () => {
    const harness = createHarness()
    expect(await harness.call("unlink", { pr: "12" })).toContain("was not linked")
  })

  test("unlink_many removes only links in the named states", async () => {
    const harness = createHarness({
      links: [
        linkOf(12, { snapshot: { ...linkOf(12).snapshot!, state: "merged" } }),
        linkOf(13, { snapshot: { ...linkOf(13).snapshot!, state: "closed" } }),
        linkOf(14),
        linkOf(15, { snapshot: null }),
      ],
    })
    const text = await harness.call("unlink_many", { states: ["merged"] })
    expect(text).toContain("Unlinked 1 pull request(s).")
    expect(harness.unlinked.map((key) => key.number)).toEqual([12])
  })

  test("unlink_many rejects an unknown state", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("unlink_many", { states: ["open"] })).toContain("accepts only: merged, closed")
  })
})

describe("list_linked", () => {
  test("lists state, title, branches, source and watching", async () => {
    const harness = createHarness({
      links: [
        linkOf(12, {
          source: "created",
          watch: { until: "merged", startedAt: AT, fingerprint: null, commentWakes: 0, failures: 0 },
        }),
      ],
    })
    const text = await harness.call("list_linked")
    expect(text).toContain("Primary: octo/widgets#12")
    expect(text).toContain("[open] Pull request 12")
    expect(text).toContain("fix/widget-12 → main")
    expect(text).toContain("created, watching until merged")
  })

  test("says so when nothing is linked", async () => {
    const harness = createHarness()
    expect(await harness.call("list_linked")).toBe("No pull requests are linked to this session.")
  })

  test("a subagent lists its root session's links", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("list_linked", {}, "child")
    expect(text).toContain("octo/widgets#12")
    expect(harness.viewCalls.at(-1)).toBe("root")
  })

  test("shows at most fifty links", async () => {
    const links = Array.from({ length: 51 }, (_, index) => linkOf(index + 1))
    const rendered = await createHarness({ links }).call("list_linked")
    expect(rendered).toContain("… and 1 more.")
    expect(rendered.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(50)
  })
})

describe("watch tools", () => {
  test("watch starts a watch on the primary link", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("watch", { until: "merged" })
    expect(harness.watches[0]).toEqual({ kind: "start", key: KEY, until: "merged" })
    expect(text).toContain("Watching octo/widgets#12 until it merges or closes")
    expect(text).toContain("end your turn")
  })

  test("watch passes no until when none is given", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    await harness.call("watch")
    expect(harness.watches[0]!.until).toBeUndefined()
  })

  test("watch rejects an unknown until", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("watch", { until: "forever" })).toContain('`until` must be "checks" or "merged"')
  })

  test("watch returns the reason a merged pull request cannot be watched", async () => {
    const harness = createHarness({ links: [linkOf(12)], watchRefusal: "This pull request is merged." })
    expect(await harness.call("watch")).toBe("This pull request is merged.")
  })

  test("unwatch stops the watch and keeps the link", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("unwatch")
    expect(harness.watches[0]).toEqual({ kind: "stop", key: KEY })
    expect(text).toBe("Stopped watching octo/widgets#12. It stays linked.")
    expect(harness.links).toHaveLength(1)
  })

  test("unwatch without a target explains what to pass", async () => {
    const harness = createHarness()
    expect(await harness.call("unwatch")).toContain("No pull request is linked to this session")
  })
})

describe("read", () => {
  test("reports the facts an agent needs without sections", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("read")
    expect(text).toContain("octo/widgets#12 Pull request 12")
    expect(text).toContain("open")
    expect(text).toContain("fix/widget-12 → main")
    expect(text).toContain("head 1234567")
    expect(text).toContain("mergeable")
    expect(text).toContain("behind by 0")
    expect(text).toContain("auto-merge off")
    expect(text).toContain("checks passing")
    expect(text).toContain("Unresolved review threads: 1")
    expect(text).not.toContain("Diff:")
  })

  test("include adds body, checks, threads, comments and the diff", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("read", { include: ["body", "checks", "threads", "comments", "diff"] })
    expect(text).toContain("This fixes the widget.")
    expect(text).toContain("1 checks: 1 passed, 0 failed, 0 pending.")
    expect(text).toContain("- T1 src/widget.ts:42 by octo (unresolved)")
    expect(text).toContain("Looks good overall.")
    expect(text).toContain("Diff:")
    expect(text).toContain("+const widget = 1")
  })

  test("threads hide resolved ones unless includeResolved is set", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("read", { include: ["threads"] })).not.toContain("T2")
    expect(await harness.call("read", { include: ["threads"], includeResolved: true })).toContain("T2")
  })

  test("rejects an unknown section", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("read", { include: ["everything"] })).toContain("`include` accepts only")
  })

  test("trims a huge diff", async () => {
    const huge: PrDiff = {
      ...diffOf(),
      files: [
        {
          ...diffOf().files[0]!,
          hunks: [
            {
              header: "@@ -1,1 +1,1 @@",
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: [{ kind: "add", oldLine: null, newLine: 1, text: "x".repeat(70_000) }],
            },
          ],
        },
      ],
    }
    const text = await createHarness({ links: [linkOf(12)], diff: huge }).call("read", { include: ["diff"] })
    expect(text).toContain("diff trimmed at 60000 characters")
    expect(text.length).toBeLessThan(70_000)
  })
})

describe("list", () => {
  test("lists this session's repository", async () => {
    const harness = createHarness()
    const text = await harness.call("list", { state: "closed", involvement: "authored", limit: 5 })
    expect(text).toContain("2 pull request(s) in octo/widgets")
    expect(text).toContain("octo/widgets#7")
    expect(harness.readCalls[0]).toBe("list octo/widgets closed/authored 5")
  })

  test("clamps limit and rejects an unknown state", async () => {
    const harness = createHarness()
    await harness.call("list", { limit: 500 })
    expect(harness.readCalls.at(-1)).toBe("list octo/widgets open/all 100")
    expect(await harness.call("list", { state: "draft" })).toContain("`state` accepts only")
  })

  test("needs a repository", async () => {
    const harness = createHarness({ repo: null })
    expect(await harness.call("list")).toContain("not a GitHub repository")
  })
})

describe("create", () => {
  test("pushes the branch, opens the pull request and links it as created", async () => {
    const harness = createHarness()
    const text = await harness.call("create", { title: "New widget", body: "Body", draft: true })

    expect(harness.execCalls.map((call) => call.args.join(" "))).toEqual([
      "symbolic-ref --short refs/remotes/origin/HEAD",
      "push -u origin -- fix/widget",
    ])
    expect(harness.execCalls[1]!.cwd).toBe("/repo")
    expect(harness.execCalls[1]!.timeoutMs).toBe(120_000)
    expect(harness.writeCalls[0]).toEqual({
      method: "create",
      input: {
        repo: REPO,
        head: "fix/widget",
        base: "main",
        title: "New widget",
        body: "Body",
        draft: true,
      },
    })
    expect(harness.linked[0]!.source).toBe("created")
    expect(harness.linked[0]!.key.number).toBe(21)
    expect(text).toContain("Opened octo/widgets#21")
  })

  test("refuses the default branch", async () => {
    const harness = createHarness({ branch: "main" })
    const text = await harness.call("create", { title: "New widget", body: "" })
    expect(text).toContain("Refusing to open a pull request from the default branch (main)")
    expect(harness.writeCalls).toEqual([])
  })

  test("a caller-supplied base cannot unlock the default branch", async () => {
    const harness = createHarness({ branch: "main" })
    const text = await harness.call("create", { title: "New widget", body: "", base: "release/2.x" })
    expect(text).toContain("Refusing to open a pull request from the default branch (main)")
    expect(harness.execCalls.map((call) => call.args.join(" "))).toEqual([
      "symbolic-ref --short refs/remotes/origin/HEAD",
    ])
    expect(harness.writeCalls).toEqual([])
  })

  test("uses the repository's real default branch, not main", async () => {
    const harness = createHarness({ symbolicRef: okay("origin/develop\n") })
    await harness.call("create", { title: "T", body: "" })
    expect((harness.writeCalls[0]!.input as { base: string }).base).toBe("develop")

    const onDevelop = createHarness({ branch: "develop", symbolicRef: okay("origin/develop\n") })
    expect(await onDevelop.call("create", { title: "T", body: "" })).toContain(
      "Refusing to open a pull request from the default branch (develop)",
    )
    expect(onDevelop.writeCalls).toEqual([])
  })

  test("refuses main or master when the default branch cannot be resolved", async () => {
    for (const branch of ["main", "master"]) {
      const harness = createHarness({ branch, symbolicRef: failed("fatal: no such ref") })
      const text = await harness.call("create", { title: "T", body: "" })
      expect(text).toContain(`Refusing to open a pull request from the default branch (${branch})`)
      expect(harness.execCalls).toHaveLength(1)
      expect(harness.writeCalls).toEqual([])
    }
  })

  test("falls back to main as the base when the default branch cannot be resolved", async () => {
    const harness = createHarness({ branch: "feature/x", symbolicRef: failed("fatal: no such ref") })
    await harness.call("create", { title: "T", body: "" })
    expect((harness.writeCalls[0]!.input as { base: string }).base).toBe("main")
  })

  test("refuses a detached head", async () => {
    const harness = createHarness({ branch: null })
    expect(await harness.call("create", { title: "T", body: "" })).toContain("not on a branch")
  })

  test("reports a failed push with git's first stderr line", async () => {
    const harness = createHarness({ push: failed("error: failed to push some refs\nhint") })
    expect(await harness.call("create", { title: "T", body: "" })).toBe("error: failed to push some refs")
    expect(harness.writeCalls).toEqual([])
  })

  test("redacts a token from a remote URL in the push error", async () => {
    const harness = createHarness({
      push: failed("fatal: unable to access 'https://x-access-token:ghp_secret@github.com/octo/widgets.git/': 403"),
    })
    const text = await harness.call("create", { title: "T", body: "" })
    expect(text).toContain("https://***@github.com/octo/widgets.git/")
    expect(text).not.toContain("ghp_secret")
  })

  test("puts the branch after -- so an option-shaped name is a ref", async () => {
    const harness = createHarness({ branch: "--force" })
    await harness.call("create", { title: "T", body: "" })
    expect(harness.execCalls[1]!.args).toEqual(["push", "-u", "origin", "--", "--force"])
  })

  test("needs a title", async () => {
    const harness = createHarness()
    expect(await harness.call("create", { body: "" })).toContain("Pass `title`")
  })
})

describe("update", () => {
  test("maps every field to the right write", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("update", {
      title: "New title",
      body: "New body",
      ready: true,
      state: "closed",
      labels: ["bug"],
      requestReviewers: ["octo", "octo/reviewers"],
    })

    expect(harness.writeCalls).toEqual([
      { method: "update", input: { key: KEY, title: "New title", body: "New body" } },
      { method: "runAction", input: { key: KEY, action: "ready" } },
      { method: "runAction", input: { key: KEY, action: "close" } },
      { method: "setLabels", input: { key: KEY, labels: ["bug"] } },
      {
        method: "requestReviewers",
        input: {
          key: KEY,
          add: [
            { id: "octo", kind: "user" },
            { id: "octo/reviewers", kind: "team" },
          ],
          remove: [],
        },
      },
    ])
    expect(text).toBe("Updated octo/widgets#12: title and body, ready for review, closed, 1 label(s), 2 reviewer(s).")
  })

  test("maps false ready and reopening", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    await harness.call("update", { ready: false, state: "open" })
    expect(harness.writeCalls).toEqual([
      { method: "runAction", input: { key: KEY, action: "draft" } },
      { method: "runAction", input: { key: KEY, action: "reopen" } },
    ])
  })

  test("rejects an empty update and an unknown state", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("update", {})).toContain("Nothing to change")
    expect(await harness.call("update", { state: "merged" })).toContain("`state` must be open or closed")
  })

  test("a labels or requestReviewers value that is not an array of strings writes nothing", async () => {
    const wrong: Record<string, unknown>[] = [
      { labels: "bug" },
      { labels: ["bug", 3] },
      { requestReviewers: "octo" },
      { requestReviewers: { login: "octo" } },
    ]
    for (const input of wrong) {
      const harness = createHarness({ links: [linkOf(12)] })
      expect(await harness.call("update", input)).toContain("must be an array of strings")
      expect(harness.writeCalls).toEqual([])
    }
  })

  test("an explicitly empty labels array still clears every label", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    await harness.call("update", { labels: [] })
    expect(harness.writeCalls).toEqual([{ method: "setLabels", input: { key: KEY, labels: [] } }])
  })

  test("drops empty reviewer names and refuses an empty list", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("update", { requestReviewers: [" octo ", ""] })
    expect(text).toBe("Updated octo/widgets#12: 1 reviewer(s).")
    expect((harness.writeCalls[0]!.input as { add: unknown[] }).add).toEqual([{ id: "octo", kind: "user" }])

    const empty = createHarness({ links: [linkOf(12)] })
    expect(await empty.call("update", { requestReviewers: [] })).toContain("at least one login or team")
    expect(empty.writeCalls).toEqual([])
  })

  test("a wrong-typed boolean or enum is rejected without a write", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["update", { ready: "yes" }, "`ready` must be true or false."],
      ["update", { state: 1 }, "`state` must be open or closed."],
      ["respond", { reviewThreadId: "T1", resolved: "yes" }, "`resolved` must be true or false."],
      ["respond", { reviewThreadId: 9, body: "x" }, "`reviewThreadId` must be a string."],
      ["read", { includeResolved: "yes" }, "`includeResolved` must be true or false."],
      ["read", { include: "threads" }, "`include` must be an array of section names."],
      ["review", { verdict: "comment", comments: "none" }, "`comments` must be an array of line comments."],
      ["create", { title: "T", body: "", draft: "yes" }, "`draft` must be true or false."],
    ]
    for (const [name, input, message] of cases) {
      const harness = createHarness({ links: [linkOf(12)] })
      expect(await harness.call(name, input)).toBe(message)
      expect(harness.writeCalls).toEqual([])
      expect(harness.watches).toEqual([])
    }
  })
})

describe("respond", () => {
  test("comments without a review thread", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("respond", { body: "Thanks." })).toBe("Commented on octo/widgets#12.")
    expect(harness.writeCalls[0]).toEqual({ method: "comment", input: { key: KEY, body: "Thanks." } })
  })

  test("replies to and resolves a thread", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("respond", { reviewThreadId: "T1", body: "Done.", resolved: true })
    expect(harness.writeCalls).toEqual([
      { method: "replyToThread", input: { key: KEY, threadId: "T1", body: "Done." } },
      { method: "resolveThread", input: { key: KEY, threadId: "T1", resolved: true } },
    ])
    expect(text).toBe("replied and resolved review thread on octo/widgets#12.")
  })

  test("rejects a call with nothing to say", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("respond", {})).toContain("Pass `body` to comment")
    expect(await harness.call("respond", { reviewThreadId: "T1" })).toContain("Pass `body`, `resolved`")
  })
})

describe("review", () => {
  test("submits a review with mapped line comments", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("review", {
      verdict: "request_changes",
      body: "Please fix.",
      comments: [
        { path: "src/widget.ts", line: 4, body: "Here.", side: "old" },
        { path: "src/widget.ts", line: 9, startLine: 8, body: "And here." },
      ],
    })

    const call = harness.writeCalls[0]!
    expect(call.method).toBe("submitReview")
    expect(call.input).toMatchObject({
      key: KEY,
      verdict: "request_changes",
      body: "Please fix.",
      expectedHeadSha: "1234567890abcdef",
    })
    expect((call.input as { comments: unknown[] }).comments).toEqual([
      { id: "comment-1", path: "src/widget.ts", line: 4, startLine: null, side: "LEFT", body: "Here." },
      { id: "comment-2", path: "src/widget.ts", line: 9, startLine: 8, side: "RIGHT", body: "And here." },
    ])
    expect(text).toContain("Submitted a request changes review on octo/widgets#12")
    expect(text).toContain("2 line comment(s)")
  })

  test("refuses more than fifty line comments", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const comments = Array.from({ length: 51 }, (_, index) => ({ path: "src/a.ts", line: index + 1, body: "x" }))
    expect(await harness.call("review", { verdict: "comment", comments })).toContain("at most 50 line comments")
    expect(harness.writeCalls).toEqual([])
  })

  test("refuses when the head moved", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    const text = await harness.call("review", { verdict: "approve", expectedHeadSha: "oldsha" })
    expect(text).toContain("The head is now 1234567, not oldsha.")
    expect(harness.writeCalls).toEqual([])
  })

  test("rejects an unknown verdict and a comment without a line", async () => {
    const harness = createHarness({ links: [linkOf(12)] })
    expect(await harness.call("review", { verdict: "ship it" })).toContain("`verdict` must be")
    expect(await harness.call("review", { verdict: "comment", comments: [{ path: "a.ts", body: "x" }] })).toContain(
      "positive integer `line`",
    )
  })
})
