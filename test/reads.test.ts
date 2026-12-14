import { describe, expect, test } from "bun:test"
import type { GitHubClient, RestRequest } from "../src/server/ports"
import { PrError } from "../src/server/ports"
import { createReads, listSearchQuery } from "../src/server/github/reads"
import { ACTIVITY_DOCUMENT } from "../src/server/github/queries"
import type { RawSummary } from "../src/server/github/normalize"
import type { PrKey, RepoRef } from "../src/types"

const KEY: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }
const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}

function rawSummary(number: number, overrides: Partial<RawSummary> = {}): RawSummary {
  return {
    number,
    title: `Pull request ${number}`,
    url: `https://github.com/octo/widgets/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    author: { __typename: "User", login: "octo", name: "Octo Cat", avatarUrl: null },
    headRefName: "feature",
    baseRefName: "main",
    headRefOid: `sha-${number}`,
    headRepository: { nameWithOwner: "octo/widgets" },
    isCrossRepository: false,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-02T00:00:00Z",
    closedAt: null,
    mergedAt: null,
    additions: 1,
    deletions: 2,
    changedFiles: 3,
    comments: { totalCount: 0 },
    reviewThreads: { totalCount: 0 },
    labels: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    reviewDecision: null,
    mergeable: "MERGEABLE",
    ...overrides,
  }
}

interface GraphQLCall {
  host: string
  query: string
  variables: Record<string, unknown>
}

interface RestCall {
  host: string
  request: RestRequest
}

interface Handlers {
  graphql?: (host: string, query: string, variables: Record<string, unknown>) => unknown
  rest?: (host: string, request: RestRequest) => unknown
  restText?: (host: string, request: RestRequest) => string
  viewer?: string | null
}

/** A client whose two transports are functions the test writes, recording every call. */
function fakeClient(handlers: Handlers) {
  const calls = { graphql: [] as GraphQLCall[], rest: [] as RestCall[], restText: [] as RestCall[] }
  const client: GitHubClient = {
    async rest<T>(host: string, request: RestRequest) {
      calls.rest.push({ host, request })
      const data = handlers.rest?.(host, request)
      return { status: 200, data: data as T, headers: {} }
    },
    async restText(host: string, request: RestRequest) {
      calls.restText.push({ host, request })
      if (handlers.restText === undefined) throw new Error(`unexpected restText ${request.path}`)
      return handlers.restText(host, request)
    },
    async graphql<T>(host: string, query: string, variables?: Record<string, unknown>) {
      calls.graphql.push({ host, query, variables: variables ?? {} })
      if (handlers.graphql === undefined) throw new Error(`unexpected GraphQL ${query.slice(0, 40)}`)
      return handlers.graphql(host, query, variables ?? {}) as T
    },
    async viewer() {
      return handlers.viewer === undefined ? "me" : handlers.viewer
    },
  }
  return { client, calls }
}

function fakeClock() {
  let time = Date.parse("2024-03-01T00:00:00Z")
  return {
    clock: { now: () => time },
    advance(ms: number) {
      time += ms
    },
  }
}

function nodesForChunk(variables: Record<string, unknown>, missing: readonly number[] = []) {
  const data: Record<string, { pullRequest: RawSummary | null }> = {}
  for (let index = 0; ; index++) {
    const number = variables[`number${index}`]
    if (number === undefined) break
    data[`p${index}`] = {
      pullRequest: missing.includes(Number(number)) ? null : rawSummary(Number(number)),
    }
  }
  return data
}

describe("summaries", () => {
  test("batches 26 pull requests into two requests and maps a missing one to null", async () => {
    const keys = Array.from({ length: 26 }, (_, index) => ({ ...KEY, number: index + 1 }))
    const { client, calls } = fakeClient({
      graphql: (_host, _query, variables) => nodesForChunk(variables, [7]),
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const result = await reads.summaries(keys)

    expect(calls.graphql).toHaveLength(2)
    expect((calls.graphql[0]!.query.match(/repository\(owner:/g) ?? []).length).toBe(25)
    expect((calls.graphql[1]!.query.match(/repository\(owner:/g) ?? []).length).toBe(1)
    expect(result.size).toBe(26)
    expect(result.get("github.com/octo/widgets#1")?.title).toBe("Pull request 1")
    expect(result.get("github.com/octo/widgets#7")).toBeNull()
  })

  test("groups pull requests by host, one request group each", async () => {
    const { client, calls } = fakeClient({ graphql: (_host, _query, variables) => nodesForChunk(variables) })
    const reads = createReads({ client, clock: fakeClock().clock })

    const result = await reads.summaries([KEY, { ...KEY, host: "ghe.example.com", number: 3 }])

    expect(calls.graphql).toHaveLength(2)
    expect(calls.graphql.map((call) => call.host).sort()).toEqual(["ghe.example.com", "github.com"])
    expect(result.size).toBe(2)
  })

  test("two concurrent identical batches share one request", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let loads = 0
    const { client } = fakeClient({
      graphql: async (_host, _query, variables) => {
        loads += 1
        await gate
        return nodesForChunk(variables)
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })
    const keys = [KEY, { ...KEY, number: 13 }]

    const first = reads.summaries(keys)
    const second = reads.summaries(keys)
    release()
    const [left, right] = await Promise.all([first, second])

    expect(loads).toBe(1)
    expect(left.get("github.com/octo/widgets#13")?.title).toBe("Pull request 13")
    expect(right.size).toBe(2)

    // The single-key read of the same pull request is now a cache hit, so it adds no request either.
    expect((await reads.summary(KEY)).number).toBe(12)
    expect(loads).toBe(1)
  })

  test("a whole chunk the host refuses is null entries, while a rate limit still fails", async () => {
    const refused = fakeClient({
      graphql: () => {
        throw new PrError("refused", "Could not resolve to a Repository")
      },
    })
    const reads = createReads({ client: refused.client, clock: fakeClock().clock })
    const page = await reads.summaries([KEY])
    expect(page.get("github.com/octo/widgets#12")).toBeNull()

    const limited = new PrError("rate_limited", "slow down", { retryAt: "2024-03-01T01:00:00Z" })
    const throttled = fakeClient({
      graphql: () => {
        throw limited
      },
    })
    const throttledReads = createReads({ client: throttled.client, clock: fakeClock().clock })
    await expect(throttledReads.summaries([KEY])).rejects.toBe(limited)
  })
})

describe("read cache", () => {
  test("a cached summary is reused until its ttl, and fresh bypasses it", async () => {
    const { client, calls } = fakeClient({
      graphql: (_host, _query, variables) => nodesForChunk(variables),
    })
    const time = fakeClock()
    const reads = createReads({ client, clock: time.clock })

    await reads.summary(KEY)
    await reads.summary(KEY)
    expect(calls.graphql).toHaveLength(1)

    time.advance(60_000)
    await reads.summary(KEY)
    expect(calls.graphql).toHaveLength(2)

    await reads.summary(KEY, { fresh: true })
    expect(calls.graphql).toHaveLength(3)
    await reads.summary(KEY)
    expect(calls.graphql).toHaveLength(3)
  })

  test("invalidate drops the entries of one pull request only", async () => {
    const { client, calls } = fakeClient({
      graphql: (_host, _query, variables) => nodesForChunk(variables),
    })
    const reads = createReads({ client, clock: fakeClock().clock })
    const other = { ...KEY, number: 13 }

    await reads.summary(KEY)
    await reads.summary(other)
    reads.invalidate(KEY)
    await reads.summary(KEY)
    expect(calls.graphql).toHaveLength(3)
    await reads.summary(other)
    expect(calls.graphql).toHaveLength(3)
  })

  test("concurrent identical reads share one request", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let loads = 0
    const { client } = fakeClient({
      graphql: async (_host, query) => {
        if (!query.includes("PrDetail")) throw new Error("unexpected query")
        loads += 1
        await gate
        return {
          repository: {
            url: "https://github.com/octo/widgets",
            isPrivate: false,
            defaultBranchRef: { name: "main" },
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            deleteBranchOnMerge: false,
            viewerPermission: "READ",
            pullRequest: rawSummary(12),
          },
        }
      },
      rest: () => ({ behind_by: 0 }),
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const first = reads.detail(KEY)
    const second = reads.detail(KEY)
    release()
    const [left, right] = await Promise.all([first, second])

    expect(loads).toBe(1)
    expect(left).toBe(right)
  })

  test("a failed read is not cached", async () => {
    let attempts = 0
    const { client, calls } = fakeClient({
      graphql: (_host, _query, variables) => {
        attempts += 1
        if (attempts === 1) throw new PrError("failed", "connection reset")
        return nodesForChunk(variables)
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    await expect(reads.summary(KEY)).rejects.toMatchObject({ type: "failed" })
    expect((await reads.summary(KEY)).number).toBe(12)
    expect(calls.graphql).toHaveLength(2)
  })
})

describe("detail", () => {
  test("reads the comparison behind the head and the viewer's standing", async () => {
    const { client, calls } = fakeClient({
      graphql: (_host, query, variables) => {
        expect(query).toContain("PrDetail")
        expect(variables).toEqual({ owner: "octo", name: "widgets", number: 12 })
        return {
          repository: {
            url: "https://github.com/octo/widgets",
            isPrivate: false,
            defaultBranchRef: { name: "main" },
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: false,
            deleteBranchOnMerge: true,
            viewerPermission: "WRITE",
            pullRequest: { ...rawSummary(12), body: "Body text" },
          },
        }
      },
      rest: (_host, request) => {
        expect(request.path).toBe("/repos/octo/widgets/compare/main...sha-12")
        return { behind_by: 4 }
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const detail = await reads.detail(KEY)

    expect(detail.behindBy).toBe(4)
    expect(detail.body).toBe("Body text")
    expect(detail.viewer.login).toBe("me")
    expect(detail.viewer.canMerge).toBe(true)
    expect(detail.allowedMergeMethods).toEqual(["merge", "squash"])
    expect(calls.rest).toHaveLength(1)
  })

  test("a refused comparison is a null hint, not a failed detail", async () => {
    const { client } = fakeClient({
      graphql: () => ({
        repository: {
          mergeCommitAllowed: true,
          squashMergeAllowed: false,
          rebaseMergeAllowed: false,
          viewerPermission: "READ",
          pullRequest: rawSummary(12),
        },
      }),
      rest: () => {
        throw new PrError("refused", "not comparable")
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    expect((await reads.detail(KEY)).behindBy).toBeNull()
  })

  test("a missing pull request is not_found", async () => {
    const { client } = fakeClient({ graphql: () => ({ repository: { pullRequest: null } }) })
    const reads = createReads({ client, clock: fakeClock().clock })
    await expect(reads.detail(KEY)).rejects.toMatchObject({ type: "not_found" })
  })
})

describe("checks", () => {
  test("sorts and counts the head commit's contexts and reads workflow approvals", async () => {
    const { client, calls } = fakeClient({
      graphql: () => ({
        repository: {
          pullRequest: {
            headRefOid: "sha-head",
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: {
                        nodes: [
                          { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
                          { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" },
                          { __typename: "StatusContext", context: "ci", state: "PENDING" },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      }),
      rest: (_host, request) => {
        expect(request.path).toBe("/repos/octo/widgets/actions/runs")
        expect(request.query).toEqual({ head_sha: "sha-head", status: "action_required", per_page: 20 })
        return { workflow_runs: [{ id: 1 }, { id: 2 }] }
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const summary = await reads.checks(KEY)

    expect(summary.checks.map((check) => check.name)).toEqual(["build", "ci", "test"])
    expect(summary).toMatchObject({
      state: "failing",
      total: 3,
      passed: 1,
      failed: 1,
      pending: 1,
      workflowApprovalsRequired: 2,
    })
    expect(calls.rest).toHaveLength(1)
  })

  test("an unreadable approvals read is zero, and the checks still answer", async () => {
    const { client } = fakeClient({
      graphql: () => ({
        repository: {
          pullRequest: {
            headRefOid: "sha-head",
            commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }] },
          },
        },
      }),
      rest: () => {
        throw new PrError("refused", "Actions are disabled")
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    expect(await reads.checks(KEY)).toMatchObject({ state: "none", workflowApprovalsRequired: 0 })
  })
})

describe("diff", () => {
  const graphql = (_host: string, query: string) => {
    if (query.includes("PrFilesViewed")) {
      return {
        repository: {
          pullRequest: {
            files: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ path: "src/a.ts", viewerViewedState: "VIEWED" }],
            },
          },
        },
      }
    }
    return nodesForChunk({ number0: 12 })
  }

  test("falls back to the files API when the patch is too large, keeping a withheld file", async () => {
    const { client, calls } = fakeClient({
      graphql,
      restText: () => {
        throw new PrError("failed", "response body too large", { tooLarge: true })
      },
      rest: () => [
        {
          filename: "src/a.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          patch: "@@ -1 +1 @@\n-old\n+new",
        },
        { filename: "big.json", status: "modified", additions: 500, deletions: 0 },
        { filename: "img.png", status: "modified", additions: 0, deletions: 0 },
      ],
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const value = await reads.diff(KEY, null)

    expect(value.truncated).toBe(false)
    expect(value.headSha).toBe("sha-12")
    expect(value.commit).toBeNull()
    expect(value.files.map((file) => file.path)).toEqual(["src/a.ts", "big.json", "img.png"])
    expect(value.files[0]).toMatchObject({ viewed: true, status: "modified" })
    expect(value.files[0]!.hunks[0]!.lines).toHaveLength(2)
    expect(value.files[1]).toMatchObject({ withheld: true, binary: false, viewed: false })
    expect(value.files[2]).toMatchObject({ withheld: false, binary: true })

    expect(calls.restText).toHaveLength(1)
    expect(calls.restText[0]!.request).toMatchObject({
      path: "/repos/octo/widgets/pulls/12",
      accept: "application/vnd.github.diff",
      maxBytes: 8 * 1024 * 1024,
      timeoutMs: 60_000,
    })
    expect(calls.rest[0]!.request.query).toEqual({ per_page: 30, page: 1 })
  })

  test("falls back on a 406 refusal as well", async () => {
    const { client } = fakeClient({
      graphql,
      restText: () => {
        throw new PrError("refused", "The diff is too large", { status: 406 })
      },
      rest: () => [{ filename: "a.txt", status: "modified", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" }],
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const value = await reads.diff(KEY, null)
    expect(value.files).toHaveLength(1)
    expect(value.files[0]!.additions).toBe(1)
  })

  test("any other failure is rethrown", async () => {
    const failure = new PrError("not_authenticated", "no token")
    const { client } = fakeClient({
      graphql,
      restText: () => {
        throw failure
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })
    await expect(reads.diff(KEY, null)).rejects.toBe(failure)
  })

  test("a commit diff reads that commit's patch and no viewed state", async () => {
    const { client, calls } = fakeClient({
      graphql,
      restText: (_host, request) => {
        expect(request.path).toBe("/repos/octo/widgets/commits/abc123")
        return `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old
+new`
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const value = await reads.diff(KEY, "abc123")

    expect(value.commit).toBe("abc123")
    expect(value.files).toHaveLength(1)
    expect(value.files[0]!.viewed).toBe(false)
    expect(calls.graphql.some((call) => call.query.includes("PrFilesViewed"))).toBe(false)
  })

  test("the diff is cached under the head sha and the commit", async () => {
    const { client, calls } = fakeClient({
      graphql,
      restText: () => "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b",
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    await reads.diff(KEY, null)
    await reads.diff(KEY, null)
    expect(calls.restText).toHaveLength(1)

    await reads.diff(KEY, "abc123")
    await reads.diff(KEY, "abc123")
    expect(calls.restText).toHaveLength(2)
  })
})

describe("list", () => {
  test("builds the search query for every state and involvement", () => {
    const base = { involvement: "all" as const }
    expect(listSearchQuery(REPO, { state: "open", ...base })).toBe(
      "repo:octo/widgets is:pr is:open sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "closed", ...base })).toBe(
      "repo:octo/widgets is:pr is:closed is:unmerged sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "merged", ...base })).toBe(
      "repo:octo/widgets is:pr is:merged sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "all", ...base })).toBe("repo:octo/widgets is:pr sort:updated-desc")
    expect(listSearchQuery(REPO, { state: "open", involvement: "authored" })).toBe(
      "repo:octo/widgets is:pr is:open author:@me sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "open", involvement: "reviewing" })).toBe(
      "repo:octo/widgets is:pr is:open review-requested:@me sort:updated-desc",
    )
  })

  test("maps the panel's checks: filter to GitHub's status: filter, leaving the rest alone", () => {
    expect(listSearchQuery(REPO, { state: "open", involvement: "all", text: "checks:failing" })).toBe(
      "repo:octo/widgets is:pr is:open status:failure sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "all", involvement: "all", text: "checks:passing" })).toBe(
      "repo:octo/widgets is:pr status:success sort:updated-desc",
    )
    expect(listSearchQuery(REPO, { state: "all", involvement: "all", text: "checks:pending" })).toBe(
      "repo:octo/widgets is:pr status:pending sort:updated-desc",
    )
    expect(
      listSearchQuery(REPO, { state: "open", involvement: "all", text: "widget label:bug author:octo" }),
    ).toBe("repo:octo/widgets is:pr is:open widget label:bug author:octo sort:updated-desc")
  })

  test("reads one search page, dropping rows that are not pull requests", async () => {
    const { client, calls } = fakeClient({
      graphql: (_host, query, variables) => {
        expect(query).toContain("PrList")
        expect(variables).toEqual({
          q: "repo:octo/widgets is:pr is:open sort:updated-desc",
          first: 2,
          after: null,
        })
        return {
          search: {
            pageInfo: { hasNextPage: true, endCursor: "cursor-2" },
            nodes: [
              { __typename: "Issue", number: 1 },
              { __typename: "PullRequest", ...rawSummary(5), repository: { nameWithOwner: "Octo/Widgets" } },
            ],
          },
        }
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const page = await reads.list(REPO, { state: "open", involvement: "all", limit: 2 })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ repository: "octo/widgets", number: 5 })
    expect(page.nextCursor).toBe("cursor-2")
    expect(page.viewer).toBe("me")
    expect(calls.graphql).toHaveLength(1)
  })

  test("a last page has no next cursor and the cursor is passed through", async () => {
    const { client, calls } = fakeClient({
      graphql: () => ({ search: { pageInfo: { hasNextPage: false, endCursor: "end" }, nodes: [] } }),
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const page = await reads.list(REPO, { state: "all", involvement: "reviewing", cursor: "abc" })

    expect(page.nextCursor).toBeNull()
    expect(page.items).toEqual([])
    expect(calls.graphql[0]!.variables).toMatchObject({ first: 30, after: "abc" })
  })

  test("a search page is cached for its ttl and fresh bypasses the cache", async () => {
    const { client, calls } = fakeClient({
      graphql: () => ({ search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }),
    })
    const time = fakeClock()
    const reads = createReads({ client, clock: time.clock })
    const query = { state: "open", involvement: "all" } as const

    await reads.list(REPO, query)
    await reads.list(REPO, query)
    expect(calls.graphql).toHaveLength(1)

    time.advance(60_000)
    await reads.list(REPO, query)
    expect(calls.graphql).toHaveLength(2)

    await reads.list(REPO, query, { fresh: true })
    expect(calls.graphql).toHaveLength(3)
    await reads.list(REPO, query)
    expect(calls.graphql).toHaveLength(3)
  })

  test("invalidate drops every cached page of the repository and no other repository's", async () => {
    const { client, calls } = fakeClient({
      graphql: () => ({ search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }),
    })
    const reads = createReads({ client, clock: fakeClock().clock })
    const other: RepoRef = { ...REPO, repository: "octo/gadgets", webUrl: "https://github.com/octo/gadgets" }
    const query = { state: "open", involvement: "all" } as const

    await reads.list(REPO, query)
    await reads.list(other, query)
    expect(calls.graphql).toHaveLength(2)

    // A merge from the detail view invalidates that pull request, and the list must not keep showing its old row.
    reads.invalidate({ ...KEY, number: 99 })
    await reads.list(REPO, query)
    expect(calls.graphql).toHaveLength(3)
    await reads.list(other, query)
    expect(calls.graphql).toHaveLength(3)
  })
})

describe("forBranch", () => {
  test("drops forks and puts open pull requests first", async () => {
    const { client, calls } = fakeClient({
      graphql: (_host, query, variables) => {
        expect(query).toContain("PrForBranch")
        expect(variables).toEqual({ owner: "octo", name: "widgets", branch: "feature" })
        return {
          repository: {
            pullRequests: {
              nodes: [
                rawSummary(1, {
                  isCrossRepository: true,
                  updatedAt: "2024-04-01T00:00:00Z",
                  headRepository: { nameWithOwner: "someone/widgets" },
                }),
                rawSummary(2, { state: "CLOSED", updatedAt: "2024-03-01T00:00:00Z" }),
                rawSummary(3, { state: "OPEN", updatedAt: "2024-01-01T00:00:00Z" }),
              ],
            },
          },
        }
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const items = await reads.forBranch(REPO, "feature")

    expect(items.map((item) => item.number)).toEqual([3, 2])
    expect(calls.graphql).toHaveLength(1)
  })
})

describe("candidates", () => {
  test("labels by name, colour and description", async () => {
    const { client } = fakeClient({
      graphql: (_host, response) => {
        expect(response).toContain("PrLabelCandidates")
        return { repository: { labels: { nodes: [{ name: "bug", color: "d73a4a", description: "Broken" }] } } }
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    expect(await reads.labelCandidates(KEY, "bu")).toEqual([
      { id: "bug", label: "bug", color: "d73a4a", detail: "Broken" },
    ])
  })

  test("reviewers exclude the author and label a person by name or login", async () => {
    const { client, calls } = fakeClient({
      graphql: () => ({
        repository: {
          assignableUsers: {
            nodes: [
              { login: "octo", name: "Octo Cat", avatarUrl: null },
              { login: "rev", name: null, avatarUrl: "https://avatars/rev" },
            ],
          },
          pullRequest: { author: { login: "Octo" } },
        },
      }),
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    const candidates = await reads.reviewerCandidates(KEY)

    expect(candidates).toEqual([
      { id: "rev", label: "rev", detail: "@rev", avatarUrl: "https://avatars/rev", kind: "user" },
    ])
    expect(calls.graphql[0]!.variables).toEqual({ owner: "octo", name: "widgets", number: 12, query: null })
  })
})

describe("errors", () => {
  test("a client PrError passes through unchanged", async () => {
    const failure = new PrError("rate_limited", "GitHub API rate limit exceeded", { retryAt: "later" })
    const { client } = fakeClient({
      graphql: () => {
        throw failure
      },
    })
    const reads = createReads({ client, clock: fakeClock().clock })

    await expect(reads.summary(KEY)).rejects.toBe(failure)
    await expect(reads.detail(KEY)).rejects.toBe(failure)
    await expect(reads.checks(KEY)).rejects.toBe(failure)
    await expect(reads.activity(KEY)).rejects.toBe(failure)
  })
})

describe("activity document", () => {
  /** One fragment's body, so a field added outside its braces cannot satisfy a check meant for it. */
  function fragmentBody(name: string): string {
    const start = ACTIVITY_DOCUMENT.indexOf(`fragment ${name} on `)
    if (start < 0) return ""
    const end = ACTIVITY_DOCUMENT.indexOf("\n}", start)
    return ACTIVITY_DOCUMENT.slice(start, end < 0 ? undefined : end)
  }

  test("asks for the databaseId of conversation comments, reviews and thread comments", () => {
    for (const name of ["PrIssueComment", "PrReview", "PrThreadComment"]) {
      expect(fragmentBody(name)).toContain("\n  databaseId\n")
    }
  })
})
