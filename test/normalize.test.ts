import { describe, expect, test } from "bun:test"
import type { PrKey } from "../src/types"
import type {
  RawActivity,
  RawCheckContext,
  RawDetail,
  RawRepository,
  RawSummary,
} from "../src/server/github/normalize"
import {
  lastLines,
  toActivity,
  toActor,
  toCheckStatus,
  toChecksState,
  toChecksSummary,
  toDetail,
  toMergeability,
  toMergeMethod,
  toPrState,
  toReactions,
  toReviewDecision,
  toReviewers,
  toReviewVerdict,
  toSummary,
} from "../src/server/github/normalize"

const KEY: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }

function rawSummary(overrides: Partial<RawSummary> = {}): RawSummary {
  return {
    number: 12,
    title: "Add a widget",
    url: "https://github.com/octo/widgets/pull/12",
    state: "OPEN",
    isDraft: false,
    author: { __typename: "User", login: "octo", name: "Octo Cat", avatarUrl: "https://avatars/octo" },
    headRefName: "feature",
    baseRefName: "main",
    headRefOid: "sha-head",
    headRepository: { nameWithOwner: "Octo/Widgets" },
    isCrossRepository: false,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-02T00:00:00Z",
    closedAt: null,
    mergedAt: null,
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    comments: { totalCount: 4 },
    reviewThreads: { totalCount: 1 },
    labels: { nodes: [{ name: "bug", color: "d73a4a", description: "Something is wrong" }] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    reviewDecision: "APPROVED",
    mergeable: "MERGEABLE",
    ...overrides,
  }
}

function rawDetail(overrides: Partial<RawDetail> = {}): RawDetail {
  return {
    ...rawSummary(),
    id: "PR_node",
    body: "Body text",
    maintainerCanModify: true,
    headRef: { id: "REF_node" },
    headRepository: { nameWithOwner: "Octo/Widgets", viewerPermission: "READ" },
    autoMergeRequest: { mergeMethod: "SQUASH" },
    commits: { totalCount: 7, nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    reviewRequests: { nodes: [] },
    latestReviews: { nodes: [] },
    viewerCanUpdate: true,
    viewerCanUpdateBranch: false,
    viewerCanMergeAsAdmin: false,
    viewerCanDeleteHeadRef: false,
    viewerDidAuthor: false,
    ...overrides,
  }
}

function rawRepository(overrides: Partial<RawRepository> = {}): RawRepository {
  return {
    url: "https://github.com/octo/widgets",
    isPrivate: false,
    defaultBranchRef: { name: "main" },
    mergeCommitAllowed: true,
    squashMergeAllowed: true,
    rebaseMergeAllowed: false,
    deleteBranchOnMerge: true,
    viewerPermission: "READ",
    ...overrides,
  }
}

describe("actors", () => {
  test("a bot is marked, a person is not", () => {
    expect(toActor({ __typename: "Bot", login: "dependabot[bot]", avatarUrl: "a" })).toEqual({
      login: "dependabot[bot]",
      name: null,
      avatarUrl: "a",
      isBot: true,
    })
    expect(toActor({ __typename: "User", login: "octo", name: " Octo ", avatarUrl: null })).toEqual({
      login: "octo",
      name: "Octo",
      avatarUrl: null,
    })
  })

  test("a deleted account is null", () => {
    expect(toActor({ __typename: "User", login: null })).toBeNull()
    expect(toActor(null)).toBeNull()
    expect(toActor(undefined)).toBeNull()
  })
})

describe("state mappings", () => {
  test("pull request state", () => {
    expect(toPrState("OPEN")).toBe("open")
    expect(toPrState("CLOSED")).toBe("closed")
    expect(toPrState("MERGED")).toBe("merged")
    expect(toPrState(null)).toBe("open")
  })

  test("checks state", () => {
    expect(toChecksState("SUCCESS")).toBe("passing")
    expect(toChecksState("FAILURE")).toBe("failing")
    expect(toChecksState("ERROR")).toBe("failing")
    expect(toChecksState("PENDING")).toBe("pending")
    expect(toChecksState("EXPECTED")).toBe("pending")
    expect(toChecksState(null)).toBe("none")
  })

  test("review decision", () => {
    expect(toReviewDecision("APPROVED")).toBe("approved")
    expect(toReviewDecision("CHANGES_REQUESTED")).toBe("changes_requested")
    expect(toReviewDecision("REVIEW_REQUIRED")).toBe("review_required")
    expect(toReviewDecision("SOMETHING_ELSE")).toBeNull()
    expect(toReviewDecision(null)).toBeNull()
  })

  test("mergeability and merge method", () => {
    expect(toMergeability("MERGEABLE")).toBe("mergeable")
    expect(toMergeability("CONFLICTING")).toBe("conflicting")
    expect(toMergeability("UNKNOWN")).toBe("unknown")
    expect(toMergeability(undefined)).toBe("unknown")
    expect(toMergeMethod("MERGE")).toBe("merge")
    expect(toMergeMethod("SQUASH")).toBe("squash")
    expect(toMergeMethod("REBASE")).toBe("rebase")
    expect(toMergeMethod(null)).toBeNull()
  })

  test("review verdict", () => {
    expect(toReviewVerdict("APPROVED")).toBe("approved")
    expect(toReviewVerdict("CHANGES_REQUESTED")).toBe("changes_requested")
    expect(toReviewVerdict("COMMENTED")).toBe("commented")
    expect(toReviewVerdict("DISMISSED")).toBe("dismissed")
    expect(toReviewVerdict("PENDING")).toBe("pending")
    expect(toReviewVerdict("SOMETHING_ELSE")).toBe("commented")
  })
})

describe("toCheckStatus", () => {
  const run = (overrides: Partial<RawCheckContext>): RawCheckContext => ({ __typename: "CheckRun", ...overrides })

  test("a check run still going is running, whatever the conclusion says", () => {
    expect(toCheckStatus(run({ status: "QUEUED" }))).toBe("running")
    expect(toCheckStatus(run({ status: "IN_PROGRESS" }))).toBe("running")
    expect(toCheckStatus(run({ status: "PENDING" }))).toBe("running")
    expect(toCheckStatus(run({ status: "WAITING" }))).toBe("running")
  })

  test("a completed check run maps its conclusion", () => {
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "ACTION_REQUIRED" }))).toBe("awaiting")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "SUCCESS" }))).toBe("passed")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "FAILURE" }))).toBe("failed")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "TIMED_OUT" }))).toBe("failed")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "ERROR" }))).toBe("failed")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "STARTUP_FAILURE" }))).toBe("failed")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "CANCELLED" }))).toBe("cancelled")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "SKIPPED" }))).toBe("skipped")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "NEUTRAL" }))).toBe("neutral")
    expect(toCheckStatus(run({ status: "COMPLETED", conclusion: "STALE" }))).toBe("neutral")
  })

  test("a status context maps its state", () => {
    const status = (state: string): RawCheckContext => ({ __typename: "StatusContext", state })
    expect(toCheckStatus(status("SUCCESS"))).toBe("passed")
    expect(toCheckStatus(status("FAILURE"))).toBe("failed")
    expect(toCheckStatus(status("ERROR"))).toBe("failed")
    expect(toCheckStatus(status("PENDING"))).toBe("running")
    expect(toCheckStatus(status("EXPECTED"))).toBe("running")
  })
})

describe("toReactions", () => {
  test("keeps used kinds and the viewer's own, drops empty and unknown ones", () => {
    const reactions = toReactions([
      { content: "HEART", reactors: { totalCount: 2 }, viewerHasReacted: false },
      { content: "ROCKET", reactors: { totalCount: 0 }, viewerHasReacted: false },
      { content: "EYES", reactors: { totalCount: 0 }, viewerHasReacted: true },
      { content: "SMILE", reactors: { totalCount: 9 }, viewerHasReacted: true },
      null,
    ])
    expect(reactions).toEqual([
      { content: "HEART", count: 2, viewerReacted: false },
      { content: "EYES", count: 0, viewerReacted: true },
    ])
  })
})

describe("toSummary", () => {
  test("maps every field, counting comments and threads together", () => {
    const summary = toSummary(KEY, rawSummary())
    expect(summary).toMatchObject({
      host: "github.com",
      repository: "octo/widgets",
      number: 12,
      title: "Add a widget",
      state: "open",
      isDraft: false,
      headBranch: "feature",
      baseBranch: "main",
      headSha: "sha-head",
      headRepository: "octo/widgets",
      isCrossRepository: false,
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      commentCount: 5,
      checks: "passing",
      reviewDecision: "approved",
      mergeability: "mergeable",
    })
    expect(summary.author).toEqual({ login: "octo", name: "Octo Cat", avatarUrl: "https://avatars/octo" })
    expect(summary.labels).toEqual([{ name: "bug", color: "d73a4a", description: "Something is wrong" }])
  })

  test("a missing author and rollup are null and none", () => {
    const summary = toSummary(KEY, rawSummary({ author: null, commits: { nodes: [] }, mergeable: null }))
    expect(summary.author).toBeNull()
    expect(summary.checks).toBe("none")
    expect(summary.mergeability).toBe("unknown")
  })

  test("a bot author keeps isBot", () => {
    const summary = toSummary(KEY, rawSummary({ author: { __typename: "Bot", login: "renovate[bot]" } }))
    expect(summary.author?.isBot).toBe(true)
  })
})

describe("toChecksSummary", () => {
  const check = (name: string, overrides: Partial<RawCheckContext> = {}): RawCheckContext => ({
    __typename: "CheckRun",
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
    ...overrides,
  })

  test("sorts failures, then unfinished, then the rest by name, and counts them", () => {
    const summary = toChecksSummary(
      [
        check("test"),
        check("build", { conclusion: "FAILURE" }),
        check("lint", { status: "IN_PROGRESS", conclusion: null }),
        { __typename: "StatusContext", context: "ci/status", state: "PENDING" },
        check("skip", { conclusion: "SKIPPED" }),
      ],
      2,
    )
    expect(summary.checks.map((entry) => entry.name)).toEqual(["build", "ci/status", "lint", "skip", "test"])
    expect(summary).toMatchObject({ state: "failing", total: 5, passed: 1, failed: 1, pending: 2 })
    expect(summary.workflowApprovalsRequired).toBe(2)
    expect(summary.checks[0]).toMatchObject({ id: "CheckRun:build", status: "failed", required: false })
    expect(summary.checks[1]).toMatchObject({ id: "StatusContext:ci/status", status: "running" })
  })

  test("carries the workflow name, details url and required flag", () => {
    const summary = toChecksSummary(
      [
        check("build", {
          detailsUrl: "https://github.com/octo/widgets/runs/1",
          isRequired: true,
          startedAt: "2024-01-01T00:00:00Z",
          completedAt: "2024-01-01T00:05:00Z",
          checkSuite: { workflowRun: { workflow: { name: "CI" } } },
        }),
      ],
      0,
    )
    expect(summary.checks[0]).toEqual({
      id: "CheckRun:build",
      name: "build",
      status: "passed",
      url: "https://github.com/octo/widgets/runs/1",
      workflow: "CI",
      required: true,
      startedAt: "2024-01-01T00:00:00Z",
      completedAt: "2024-01-01T00:05:00Z",
    })
  })

  test("state follows the worst news: failing, else pending, else passing, else none", () => {
    expect(toChecksSummary([check("a")], 0).state).toBe("passing")
    expect(toChecksSummary([check("a", { status: "QUEUED" })], 0).state).toBe("pending")
    expect(toChecksSummary([], 0).state).toBe("none")
  })
})

describe("toReviewers", () => {
  test("merges requested people and teams with their latest verdicts", () => {
    const reviewers = toReviewers({
      headSha: "sha-head",
      requested: [
        {
          requestedReviewer: { __typename: "User", login: "rev-one", name: "Rev One", avatarUrl: "a1" },
        },
        {
          requestedReviewer: { __typename: "Team", slug: "platform", name: "Platform", avatarUrl: "a2" },
        },
      ],
      latest: [
        { state: "APPROVED", author: { __typename: "User", login: "rev-one" }, commit: { oid: "sha-head" } },
        {
          state: "CHANGES_REQUESTED",
          author: { __typename: "User", login: "rev-two" },
          commit: { oid: "sha-old" },
        },
      ],
    })
    expect(reviewers).toHaveLength(3)
    expect(reviewers[0]).toMatchObject({
      id: "rev-one",
      kind: "user",
      requested: true,
      verdict: "approved",
      stale: false,
    })
    expect(reviewers[1]).toMatchObject({
      actor: { login: "platform", name: "Platform" },
      id: "platform",
      kind: "team",
      requested: true,
      verdict: null,
    })
    expect(reviewers[2]).toMatchObject({
      id: "rev-two",
      kind: "user",
      requested: false,
      verdict: "changes_requested",
      stale: true,
    })
  })

  test("drops a requested reviewer with no login or slug", () => {
    expect(toReviewers({ headSha: "x", requested: [{ requestedReviewer: { __typename: "Mannequin" } }] })).toEqual([])
  })
})

describe("toDetail", () => {
  test("maps permissions, merge settings and auto-merge", () => {
    const detail = toDetail({
      key: KEY,
      raw: rawDetail(),
      repository: rawRepository(),
      viewer: "me",
      behindBy: 3,
      fetchedAt: "2024-01-03T00:00:00Z",
    })
    expect(detail).toMatchObject({
      id: "PR_node",
      body: "Body text",
      isPrivate: false,
      defaultBranch: "main",
      behindBy: 3,
      autoMergeEnabled: true,
      autoMergeMethod: "squash",
      maintainerCanModify: true,
      allowedMergeMethods: ["merge", "squash"],
      deleteBranchOnMerge: true,
      headBranchExists: true,
      commitCount: 7,
      fetchedAt: "2024-01-03T00:00:00Z",
    })
    expect(detail.viewer).toEqual({
      login: "me",
      canMerge: false,
      canClose: false,
      canReopen: false,
      canEdit: true,
      canComment: true,
      canReview: true,
      canApprove: true,
      canLabel: false,
      canRequestReviewers: false,
      canUpdateBranch: false,
      canDeleteBranch: false,
      isAuthor: false,
    })
  })

  test("write access opens the actions and an author cannot approve their own pull request", () => {
    const detail = toDetail({
      key: KEY,
      raw: rawDetail({
        viewerDidAuthor: true,
        viewerCanDeleteHeadRef: undefined,
        headRepository: { nameWithOwner: "Octo/Widgets", viewerPermission: "WRITE" },
      }),
      repository: rawRepository({ viewerPermission: "WRITE", mergeCommitAllowed: false, rebaseMergeAllowed: true }),
      viewer: "me",
      behindBy: null,
      fetchedAt: "2024-01-03T00:00:00Z",
    })
    expect(detail.viewer.canMerge).toBe(true)
    expect(detail.viewer.canClose).toBe(true)
    expect(detail.viewer.canReopen).toBe(true)
    expect(detail.viewer.canLabel).toBe(true)
    expect(detail.viewer.canRequestReviewers).toBe(true)
    expect(detail.viewer.canApprove).toBe(false)
    expect(detail.viewer.isAuthor).toBe(true)
    expect(detail.viewer.canDeleteBranch).toBe(true)
    expect(detail.allowedMergeMethods).toEqual(["squash", "rebase"])
    expect(detail.behindBy).toBeNull()
  })

  test("a missing head ref means the branch is gone and unknown fields count as false", () => {
    const detail = toDetail({
      key: KEY,
      raw: rawDetail({ headRef: null, autoMergeRequest: null, maintainerCanModify: null }),
      repository: rawRepository({ mergeCommitAllowed: false, squashMergeAllowed: false, rebaseMergeAllowed: false }),
      viewer: null,
      behindBy: null,
      fetchedAt: "2024-01-03T00:00:00Z",
    })
    expect(detail.headBranchExists).toBe(false)
    expect(detail.autoMergeEnabled).toBe(false)
    expect(detail.autoMergeMethod).toBeNull()
    expect(detail.maintainerCanModify).toBeNull()
    expect(detail.allowedMergeMethods).toEqual([])
    expect(detail.viewer.canComment).toBe(false)
    expect(detail.viewer.canApprove).toBe(false)
    expect(detail.repositoryUrl).toBe("https://github.com/octo/widgets")
  })
})

describe("lastLines", () => {
  test("keeps the tail of a hunk and drops a trailing newline", () => {
    expect(lastLines("one\ntwo\nthree\nfour\nfive\n", 3)).toBe("three\nfour\nfive")
    expect(lastLines("only", 4)).toBe("only")
    expect(lastLines("", 4)).toBeNull()
    expect(lastLines(null, 4)).toBeNull()
  })
})

describe("toActivity", () => {
  const activity: RawActivity = {
    comments: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          id: "c2",
          databaseId: 42,
          body: "second?",
          createdAt: "2024-02-01T00:00:00Z",
          author: { __typename: "User", login: "a" },
          reactionGroups: [{ content: "HEART", reactors: { totalCount: 2 }, viewerHasReacted: false }],
          viewerCanUpdate: true,
        },
      ],
    },
    reviews: {
      pageInfo: { hasNextPage: true },
      nodes: [
        {
          id: "r1",
          body: "",
          state: "COMMENTED",
          submittedAt: "2024-01-01T00:00:00Z",
          author: { login: "b" },
        },
        {
          id: "r2",
          databaseId: 6_283_938_487,
          body: "Looks good",
          state: "APPROVED",
          submittedAt: "2024-01-02T00:00:00Z",
          commit: { oid: "sha-old" },
          author: { login: "c" },
        },
        {
          id: "r3",
          body: "",
          state: "CHANGES_REQUESTED",
          submittedAt: "2024-01-03T00:00:00Z",
          author: { login: "d" },
        },
      ],
    },
    reviewThreads: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          id: "t1",
          path: "src/a.ts",
          line: 5,
          startLine: 4,
          diffSide: "LEFT",
          isResolved: true,
          isOutdated: false,
          viewerCanResolve: false,
          viewerCanReply: true,
          comments: {
            pageInfo: { hasNextPage: false },
            nodes: [
              {
                id: "tc1",
                databaseId: 4_875_748_395,
                body: "nit",
                createdAt: "2024-01-05T00:00:00Z",
                diffHunk: "@@ -1,2 +1,2 @@\n a\n b\n c\n d\n e\n f",
                author: { login: "e" },
              },
            ],
          },
        },
      ],
    },
    commits: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          commit: {
            oid: "sha",
            messageHeadline: "Fix it",
            message: "Fix it\n\nLonger body",
            committedDate: "2024-01-04T00:00:00Z",
            url: "https://github.com/octo/widgets/commit/sha",
            authors: { nodes: [{ name: "Ann", avatarUrl: "av", user: { login: "ann" } }] },
            statusCheckRollup: { state: "FAILURE" },
          },
        },
      ],
    },
  }

  test("merges comments oldest first, dropping only empty commented reviews", () => {
    const value = toActivity({ key: KEY, raw: activity, fetchedAt: "2024-01-06T00:00:00Z" })
    expect(value.comments.map((comment) => comment.id)).toEqual(["r2", "r3", "c2"])
    expect(value.comments.map((comment) => comment.kind)).toEqual(["review", "review", "issue"])
    expect(value.comments[0]).toMatchObject({
      verdict: "approved",
      commitSha: "sha-old",
      createdAt: "2024-01-02T00:00:00Z",
      databaseId: 6_283_938_487,
    })
    expect(value.comments[1]).toMatchObject({ verdict: "changes_requested", body: "" })
    expect(value.comments[2]).toMatchObject({
      databaseId: 42,
      viewerCanEdit: true,
      reactions: [{ content: "HEART", count: 2, viewerReacted: false }],
    })
  })

  test("maps threads, their hunk tail and the commit row", () => {
    const value = toActivity({ key: KEY, raw: activity, fetchedAt: "2024-01-06T00:00:00Z" })
    expect(value.threads[0]).toMatchObject({
      id: "t1",
      path: "src/a.ts",
      line: 5,
      startLine: 4,
      side: "LEFT",
      isResolved: true,
      viewerCanReply: true,
      diffHunk: " c\n d\n e\n f",
    })
    expect(value.threads[0]!.comments[0]).toMatchObject({
      id: "tc1",
      kind: "review-comment",
      databaseId: 4_875_748_395,
    })
    expect(value.commits[0]).toEqual({
      sha: "sha",
      headline: "Fix it",
      message: "Fix it\n\nLonger body",
      author: { login: "ann", name: "Ann", avatarUrl: "av" },
      committedAt: "2024-01-04T00:00:00Z",
      url: "https://github.com/octo/widgets/commit/sha",
      checks: "failing",
    })
  })

  test("truncated is true when any connection has another page", () => {
    expect(toActivity({ key: KEY, raw: activity, fetchedAt: "now" }).truncated).toBe(true)
    expect(toActivity({ key: KEY, raw: { comments: activity.comments }, fetchedAt: "now" }).truncated).toBe(false)
  })

  test("a commit with no GitHub account keeps its git name as the author", () => {
    const value = toActivity({
      key: KEY,
      raw: {
        commits: {
          pageInfo: { hasNextPage: false },
          nodes: [{ commit: { oid: "s", message: "msg", authors: { nodes: [{ name: "Robin Contributor" }] } } }],
        },
      },
      fetchedAt: "now",
    })
    expect(value.commits[0]).toMatchObject({
      author: { login: "Robin Contributor", name: "Robin Contributor", avatarUrl: null },
      headline: "msg",
    })
  })

  test("a commit with no author at all still has no author", () => {
    const value = toActivity({
      key: KEY,
      raw: {
        commits: {
          pageInfo: { hasNextPage: false },
          nodes: [{ commit: { oid: "s", message: "msg", authors: { nodes: [] } } }],
        },
      },
      fetchedAt: "now",
    })
    expect(value.commits[0]!.author).toBeNull()
  })
})
