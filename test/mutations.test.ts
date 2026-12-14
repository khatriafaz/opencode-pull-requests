/**
 * Writes are exercised only against fakes: no test here talks to GitHub, spawns git or reads the clock.
 */
import { describe, expect, test } from "bun:test"
import { keyString } from "../src/key"
import {
  ADD_COMMENT,
  ADD_REACTION,
  ADD_REVIEW_THREAD_REPLY,
  CLOSE_PULL_REQUEST,
  CONVERT_PULL_REQUEST_TO_DRAFT,
  createWrites,
  DISABLE_PULL_REQUEST_AUTO_MERGE,
  ENABLE_PULL_REQUEST_AUTO_MERGE,
  MARK_FILE_AS_VIEWED,
  MARK_PULL_REQUEST_READY_FOR_REVIEW,
  MERGE_PULL_REQUEST,
  REMOVE_REACTION,
  REOPEN_PULL_REQUEST,
  RESOLVE_REVIEW_THREAD,
  REVERT_PULL_REQUEST,
  UNMARK_FILE_AS_VIEWED,
  UNRESOLVE_REVIEW_THREAD,
  UPDATE_ISSUE_COMMENT,
  UPDATE_PULL_REQUEST,
  UPDATE_PULL_REQUEST_BRANCH,
  UPDATE_PULL_REQUEST_REVIEW,
  UPDATE_REVIEW_COMMENT,
} from "../src/server/github/mutations"
import { isPrError, PrError } from "../src/server/ports"
import type { FailureType } from "../src/rpc"
import type { GitHubClient, PrReads, PrWrites, ReadOptions, RestRequest } from "../src/server/ports"
import type {
  PrAction,
  PrDetail,
  PrKey,
  PrSummary,
  ReactionContent,
  RepoRef,
  ReviewDraftComment,
  RunActionInput,
} from "../src/types"

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------------

const HEAD = "0123456789abcdef0123456789abcdef01234567"
const OTHER_HEAD = "89abcdef0123456789abcdef0123456789abcdef"
const NODE_ID = "PR_kwDOwidgets12"

const KEY: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }

const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}

const prSummary = (overrides: Partial<PrSummary> = {}): PrSummary => ({
  host: "github.com",
  repository: "octo/widgets",
  number: 12,
  url: "https://github.com/octo/widgets/pull/12",
  title: "Add a widget",
  state: "open",
  isDraft: false,
  author: null,
  headBranch: "widgets/add",
  baseBranch: "main",
  headSha: HEAD,
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  closedAt: null,
  mergedAt: null,
  additions: 3,
  deletions: 1,
  changedFiles: 2,
  commentCount: 0,
  labels: [],
  checks: "none",
  reviewDecision: null,
  mergeability: "mergeable",
  ...overrides,
})

const prDetail = (overrides: Partial<PrDetail> = {}): PrDetail => ({
  ...prSummary(),
  id: NODE_ID,
  body: "A widget.",
  isPrivate: false,
  repositoryUrl: "https://github.com/octo/widgets",
  defaultBranch: "main",
  behindBy: 2,
  autoMergeEnabled: false,
  autoMergeMethod: null,
  maintainerCanModify: true,
  allowedMergeMethods: ["merge", "squash", "rebase"],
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
    isAuthor: false,
  },
  fetchedAt: "2026-01-02T00:00:00Z",
  ...overrides,
})

const draftComment = (overrides: Partial<ReviewDraftComment> = {}): ReviewDraftComment => ({
  id: "local-1",
  path: "src/widget.ts",
  line: 12,
  side: "RIGHT",
  body: "Why this?",
  ...overrides,
})

// ---------------------------------------------------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------------------------------------------------

interface RestCall {
  kind: "rest"
  host: string
  method: string
  path: string
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
}

interface GraphqlCall {
  kind: "graphql"
  host: string
  document: string
  variables?: Record<string, unknown>
  options?: { strict?: boolean }
}

type Call = RestCall | GraphqlCall
type RestReply = { status?: number; data?: unknown } | Error
type GraphqlReply = unknown | Error

/** A client that records every request and answers from a queue. */
const createFakeClient = (options: { rest?: RestReply[]; graphql?: GraphqlReply[] } = {}) => {
  const calls: Call[] = []
  const restReplies = [...(options.rest ?? [])]
  const graphqlReplies = [...(options.graphql ?? [])]
  let inFlight = 0
  let maxInFlight = 0

  const enter = () => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
  }

  const client: GitHubClient = {
    async rest<T>(host: string, request: RestRequest) {
      enter()
      try {
        calls.push({
          kind: "rest",
          host,
          method: request.method ?? "GET",
          path: request.path,
          query: request.query,
          body: request.body,
        })
        const reply = restReplies.shift()
        if (reply instanceof Error) throw reply
        return { status: reply?.status ?? 200, data: (reply?.data ?? {}) as T, headers: {} }
      } finally {
        inFlight -= 1
      }
    },
    async restText() {
      throw new Error("restText is not used by writes")
    },
    async graphql<T>(
      host: string,
      document: string,
      variables?: Record<string, unknown>,
      options?: { strict?: boolean },
    ) {
      enter()
      try {
        calls.push({ kind: "graphql", host, document, variables, options })
        const reply = graphqlReplies.shift()
        if (reply instanceof Error) throw reply
        return (reply ?? {}) as T
      } finally {
        inFlight -= 1
      }
    },
    async viewer() {
      return "octo"
    },
  }

  return { client, calls, maxInFlight: () => maxInFlight }
}

/** The answer GitHub sends when a mutation was applied: its payload object, which is never null on success. */
const mutationReply = (field: string, payload: unknown = {}): Record<string, unknown> => ({ [field]: payload })

/** Reads a module needs, with only `detail` and `summary` doing anything. */
const createFakeReads = (config: {
  detail?: PrDetail | Error
  summaries?: PrSummary[]
} = {}) => {
  const invalidated: string[] = []
  const detailReads: (ReadOptions | undefined)[] = []
  const summaryReads: { key: PrKey; options?: ReadOptions }[] = []

  const unused = async (): Promise<never> => {
    throw new Error("this read is not used by writes")
  }

  const reads: PrReads = {
    async summary(key, options) {
      summaryReads.push({ key, options })
      const found = (config.summaries ?? []).find((summary) => keyString(summary) === keyString(key))
      if (!found) throw new PrError("not_found", `No pull request ${keyString(key)}.`)
      return found
    },
    summaries: unused,
    async detail(_key, options) {
      detailReads.push(options)
      if (config.detail instanceof Error) throw config.detail
      return config.detail ?? prDetail()
    },
    activity: unused,
    checks: unused,
    diff: unused,
    list: unused,
    forBranch: unused,
    labelCandidates: unused,
    reviewerCandidates: unused,
    invalidate(key) {
      invalidated.push(keyString(key))
    },
  }

  return { reads, invalidated, detailReads, summaryReads }
}

/** Builds the writes under test from a fake transport and fake reads. */
const setup = (options: {
  detail?: Partial<PrDetail> | Error
  rest?: RestReply[]
  graphql?: GraphqlReply[]
  summaries?: PrSummary[]
} = {}) => {
  const detail =
    options.detail instanceof Error ? options.detail : prDetail(options.detail ?? {})
  const client = createFakeClient({ rest: options.rest, graphql: options.graphql })
  const reads = createFakeReads({ detail, summaries: options.summaries })
  const writes = createWrites({ client: client.client, reads: reads.reads })
  return { writes, client, reads }
}

/** Asserts that a call fails with the given `PrError` type, and returns it. */
const expectFailure = async (
  run: () => Promise<unknown>,
  type: FailureType,
  message?: string,
): Promise<PrError> => {
  try {
    await run()
  } catch (error) {
    expect(isPrError(error)).toBe(true)
    const failure = error as PrError
    expect(failure.type).toBe(type)
    if (message !== undefined) expect(failure.message).toContain(message)
    return failure
  }
  throw new Error(`expected a ${type} failure`)
}

// ---------------------------------------------------------------------------------------------------------------------
// runAction: merge
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: merge", () => {
  test("sends the requested method pinned to the head that was read", async () => {
    const { writes, client, reads } = setup({ graphql: [mutationReply("mergePullRequest")] })
    await expect(writes.runAction({ key: KEY, action: "merge", mergeMethod: "squash" })).resolves.toEqual({
      ok: true,
    })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: MERGE_PULL_REQUEST,
        variables: {
          input: { pullRequestId: NODE_ID, mergeMethod: "SQUASH", expectedHeadOid: HEAD },
        },
        options: { strict: true },
      },
    ])
    expect(reads.detailReads).toEqual([{ fresh: true }])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("defaults to the repository's first allowed method", async () => {
    const { writes, client } = setup({
      detail: { allowedMergeMethods: ["rebase", "merge"] },
      graphql: [mutationReply("mergePullRequest")],
    })
    await writes.runAction({ key: KEY, action: "merge" })
    expect(client.calls[0]).toMatchObject({
      variables: { input: { mergeMethod: "REBASE" } },
    })
  })

  test("refuses a method the repository does not allow", async () => {
    const { writes, client, reads } = setup({ detail: { allowedMergeMethods: ["merge"] } })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "merge", mergeMethod: "rebase" }),
      "invalid_input",
      "does not allow the rebase merge method",
    )
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("refuses to merge a pull request that is not open", async () => {
    const { writes, client } = setup({ detail: { state: "closed" } })
    await expectFailure(() => writes.runAction({ key: KEY, action: "merge" }), "refused", "not open")
    expect(client.calls).toEqual([])
  })

  test("refuses to merge a draft", async () => {
    const { writes, client } = setup({ detail: { isDraft: true } })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "merge" }),
      "refused",
      "Mark it ready for review first.",
    )
    expect(client.calls).toEqual([])
  })

  test("refuses to merge while the head conflicts", async () => {
    const { writes, client } = setup({ detail: { mergeability: "conflicting" } })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "merge" }),
      "refused",
      "Resolve the conflicts first.",
    )
    expect(client.calls).toEqual([])
  })

  test("refuses a merge whose head moved since the caller read it", async () => {
    const { writes, client } = setup()
    const failure = await expectFailure(
      () => writes.runAction({ key: KEY, action: "merge", expectedHeadSha: OTHER_HEAD }),
      "stale_head",
    )
    expect(failure.message).toBe(
      "The head is now 0123456, not 89abcde. Review the new commits first.",
    )
    expect(client.calls).toEqual([])
  })

  test("pins the write to the full head even when the caller passed a prefix", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("mergePullRequest")] })
    await writes.runAction({ key: KEY, action: "merge", expectedHeadSha: HEAD.slice(0, 7) })
    expect(client.calls[0]).toMatchObject({
      variables: { input: { expectedHeadOid: HEAD } },
    })
  })

  test("drops cached reads when the host refuses the merge", async () => {
    const { writes, reads } = setup({
      graphql: [new PrError("refused", "Required status check is missing.")],
    })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "merge" }),
      "refused",
      "Required status check",
    )
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("drops cached reads when the pull request cannot be read", async () => {
    const { writes, reads, client } = setup({ detail: new PrError("failed", "Network is down.") })
    await expectFailure(() => writes.runAction({ key: KEY, action: "merge" }), "failed")
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: auto-merge
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: auto-merge", () => {
  test("enables auto-merge with the method and the head", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("enablePullRequestAutoMerge")] })
    await expect(
      writes.runAction({ key: KEY, action: "enable-auto-merge", mergeMethod: "merge" }),
    ).resolves.toEqual({ ok: true })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: ENABLE_PULL_REQUEST_AUTO_MERGE,
        variables: {
          input: { pullRequestId: NODE_ID, mergeMethod: "MERGE", expectedHeadOid: HEAD },
        },
        options: { strict: true },
      },
    ])
  })

  test("defaults the auto-merge method to the first allowed one", async () => {
    const { writes, client } = setup({
      detail: { allowedMergeMethods: ["squash"] },
      graphql: [mutationReply("enablePullRequestAutoMerge")],
    })
    await writes.runAction({ key: KEY, action: "enable-auto-merge" })
    expect(client.calls[0]).toMatchObject({ variables: { input: { mergeMethod: "SQUASH" } } })
  })

  test("pins auto-merge to the full head even when the caller passed a prefix", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("enablePullRequestAutoMerge")] })
    await writes.runAction({ key: KEY, action: "enable-auto-merge", expectedHeadSha: HEAD.slice(0, 7) })
    expect(client.calls[0]).toMatchObject({ variables: { input: { expectedHeadOid: HEAD } } })
  })

  test("refuses an auto-merge method the repository does not allow", async () => {
    const { writes, client } = setup({ detail: { allowedMergeMethods: ["squash"] } })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "enable-auto-merge", mergeMethod: "merge" }),
      "invalid_input",
    )
    expect(client.calls).toEqual([])
  })

  test("refuses auto-merge on a head that moved", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "enable-auto-merge", expectedHeadSha: OTHER_HEAD }),
      "stale_head",
    )
    expect(client.calls).toEqual([])
  })

  test("disables auto-merge", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("disablePullRequestAutoMerge")] })
    await writes.runAction({ key: KEY, action: "disable-auto-merge" })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: DISABLE_PULL_REQUEST_AUTO_MERGE,
        variables: { pullRequestId: NODE_ID },
        options: { strict: true },
      },
    ])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: the four single-mutation actions
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: simple actions", () => {
  const actions: [PrAction, string, string][] = [
    ["ready", MARK_PULL_REQUEST_READY_FOR_REVIEW, "markPullRequestReadyForReview"],
    ["draft", CONVERT_PULL_REQUEST_TO_DRAFT, "convertPullRequestToDraft"],
    ["close", CLOSE_PULL_REQUEST, "closePullRequest"],
    ["reopen", REOPEN_PULL_REQUEST, "reopenPullRequest"],
  ]

  for (const [action, document, field] of actions) {
    test(`${action} sends its mutation against the pull request node`, async () => {
      const { writes, client, reads } = setup({ graphql: [mutationReply(field)] })
      await expect(writes.runAction({ key: KEY, action })).resolves.toEqual({ ok: true })
      expect(client.calls).toEqual([
        {
          kind: "graphql",
          host: "github.com",
          document,
          variables: { pullRequestId: NODE_ID },
          options: { strict: true },
        },
      ])
      expect(reads.invalidated).toEqual([keyString(KEY)])
    })
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: update-branch
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: update-branch", () => {
  test("does nothing and still succeeds when the head is not behind", async () => {
    const { writes, client, reads } = setup({ detail: { behindBy: 0 } })
    await expect(writes.runAction({ key: KEY, action: "update-branch" })).resolves.toEqual({ ok: true })
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("merges through REST by default", async () => {
    const { writes, client } = setup()
    await expect(writes.runAction({ key: KEY, action: "update-branch" })).resolves.toEqual({ ok: true })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "PUT",
        path: "/repos/octo/widgets/pulls/12/update-branch",
        query: undefined,
        body: { expected_head_sha: HEAD },
      },
    ])
  })

  test("rebases through GraphQL when asked", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updatePullRequestBranch")] })
    await writes.runAction({ key: KEY, action: "update-branch", updateMethod: "rebase" })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UPDATE_PULL_REQUEST_BRANCH,
        variables: { pullRequestId: NODE_ID, expectedHeadOid: HEAD, updateMethod: "REBASE" },
        options: { strict: true },
      },
    ])
  })

  test("pins the full head even when the caller passed a prefix", async () => {
    const { writes, client } = setup()
    await writes.runAction({ key: KEY, action: "update-branch", expectedHeadSha: HEAD.slice(0, 7) })
    expect(client.calls[0]).toMatchObject({ body: { expected_head_sha: HEAD } })
  })

  test("pins the full head of a rebase too", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updatePullRequestBranch")] })
    await writes.runAction({
      key: KEY,
      action: "update-branch",
      updateMethod: "rebase",
      expectedHeadSha: HEAD.slice(0, 7),
    })
    expect(client.calls[0]).toMatchObject({ variables: { expectedHeadOid: HEAD } })
  })

  test("refuses when the head moved", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "update-branch", expectedHeadSha: OTHER_HEAD }),
      "stale_head",
    )
    expect(client.calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: delete-branch
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: delete-branch", () => {
  test("deletes the head ref of a closed pull request", async () => {
    const { writes, client } = setup({ detail: { state: "closed" } })
    await expect(writes.runAction({ key: KEY, action: "delete-branch" })).resolves.toEqual({ ok: true })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "DELETE",
        path: "/repos/octo/widgets/git/refs/heads/widgets/add",
        query: undefined,
        body: undefined,
      },
    ])
  })

  test("deletes in the head repository of a fork", async () => {
    const { writes, client } = setup({
      detail: {
        state: "merged",
        isCrossRepository: true,
        headRepository: "octo/widgets-fork",
        headBranch: "patch-1",
      },
    })
    await writes.runAction({ key: KEY, action: "delete-branch" })
    expect(client.calls[0]).toMatchObject({
      path: "/repos/octo/widgets-fork/git/refs/heads/patch-1",
    })
  })

  test("escapes the branch name but keeps its slashes", async () => {
    const { writes, client } = setup({ detail: { state: "closed", headBranch: "feature/a b#1" } })
    await writes.runAction({ key: KEY, action: "delete-branch" })
    expect(client.calls[0]).toMatchObject({
      path: "/repos/octo/widgets/git/refs/heads/feature/a%20b%231",
    })
  })

  test("refuses while the pull request is open", async () => {
    const { writes, client, reads } = setup()
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "delete-branch" }),
      "refused",
      "Close or merge the pull request first.",
    )
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("treats a branch that is already gone as deleted", async () => {
    const { writes } = setup({
      detail: { state: "closed" },
      rest: [new PrError("refused", "Reference does not exist")],
    })
    await expect(writes.runAction({ key: KEY, action: "delete-branch" })).resolves.toEqual({ ok: true })
  })

  test("rethrows a refusal that is not a missing ref", async () => {
    const { writes } = setup({
      detail: { state: "closed" },
      rest: [new PrError("refused", "Protected branch update failed.")],
    })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "delete-branch" }),
      "refused",
      "Protected branch",
    )
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: revert
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: revert", () => {
  test("opens the revert and returns its url", async () => {
    const { writes, client } = setup({
      detail: { state: "merged" },
      graphql: [
        {
          revertPullRequest: {
            revertPullRequest: { url: "https://github.com/octo/widgets/pull/13" },
          },
        },
      ],
    })
    await expect(writes.runAction({ key: KEY, action: "revert" })).resolves.toEqual({
      ok: true,
      url: "https://github.com/octo/widgets/pull/13",
    })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: REVERT_PULL_REQUEST,
        variables: { pullRequestId: NODE_ID },
        options: { strict: true },
      },
    ])
  })

  test("refuses to revert a pull request that is not merged", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "revert" }),
      "refused",
      "Only a merged pull request can be reverted.",
    )
    expect(client.calls).toEqual([])
  })

  test("fails when the host does not name the revert it opened", async () => {
    const { writes } = setup({
      detail: { state: "merged" },
      graphql: [{ revertPullRequest: { revertPullRequest: {} } }],
    })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "revert" }),
      "failed",
      "did not say which pull request",
    )
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// runAction: approve-workflows
// ---------------------------------------------------------------------------------------------------------------------

describe("runAction: approve-workflows", () => {
  test("lists the waiting runs and approves each one in order", async () => {
    const { writes, client } = setup({
      rest: [{ data: { workflow_runs: [{ id: 41 }, { id: 42 }] } }, {}, {}],
    })
    await expect(writes.runAction({ key: KEY, action: "approve-workflows" })).resolves.toEqual({ ok: true })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "GET",
        path: "/repos/octo/widgets/actions/runs",
        query: { head_sha: HEAD, status: "action_required", per_page: 20 },
        body: undefined,
      },
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/actions/runs/41/approve",
        query: undefined,
        body: undefined,
      },
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/actions/runs/42/approve",
        query: undefined,
        body: undefined,
      },
    ])
    expect(client.maxInFlight()).toBe(1)
  })

  test("refuses when no run is waiting for approval", async () => {
    const { writes, client } = setup({ rest: [{ data: { workflow_runs: [] } }] })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "approve-workflows" }),
      "refused",
      "No workflow run is waiting for approval.",
    )
    expect(client.calls).toHaveLength(1)
  })

  test("refuses when the host's answer has no runs in it", async () => {
    const { writes } = setup({ rest: [{ data: {} }] })
    await expectFailure(
      () => writes.runAction({ key: KEY, action: "approve-workflows" }),
      "refused",
      "No workflow run is waiting for approval.",
    )
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------------------------------------------------

describe("update", () => {
  test("sends only the fields that changed, with a trimmed title", async () => {
    const { writes, client, reads } = setup({ graphql: [mutationReply("updatePullRequest")] })
    await expect(
      writes.update({ key: KEY, title: "  A better widget  ", body: "Fresh words." }),
    ).resolves.toBeUndefined()
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UPDATE_PULL_REQUEST,
        variables: { title: "A better widget", body: "Fresh words.", pullRequestId: NODE_ID },
        options: { strict: true },
      },
    ])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("sends maintainer edits on their own", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updatePullRequest")] })
    await writes.update({ key: KEY, maintainerCanModify: false })
    expect(client.calls[0]).toMatchObject({
      variables: { maintainerCanModify: false, pullRequestId: NODE_ID },
    })
  })

  test("refuses a call that changes nothing", async () => {
    const { writes, client, reads } = setup()
    await expectFailure(
      () => writes.update({ key: KEY }),
      "invalid_input",
      "Nothing was changed.",
    )
    expect(client.calls).toEqual([])
    expect(reads.detailReads).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("refuses an empty title", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.update({ key: KEY, title: "   ", body: "Body" }),
      "invalid_input",
      "needs a title",
    )
    expect(client.calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// comment
// ---------------------------------------------------------------------------------------------------------------------

describe("comment", () => {
  test("posts the body against the pull request node", async () => {
    const { writes, client, reads } = setup({ graphql: [mutationReply("addComment")] })
    await writes.comment({ key: KEY, body: "Looks good to me." })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: ADD_COMMENT,
        variables: { subjectId: NODE_ID, body: "Looks good to me." },
        options: { strict: true },
      },
    ])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("refuses a blank body", async () => {
    const { writes, client, reads } = setup()
    await expectFailure(
      () => writes.comment({ key: KEY, body: "   \n " }),
      "invalid_input",
      "A comment cannot be empty.",
    )
    expect(client.calls).toEqual([])
    expect(reads.detailReads).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("drops cached reads when the host refuses the comment", async () => {
    const { writes, reads } = setup({ graphql: [new PrError("refused", "Locked conversation.")] })
    await expectFailure(() => writes.comment({ key: KEY, body: "Hi." }), "refused", "Locked")
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// updateComment
// ---------------------------------------------------------------------------------------------------------------------

describe("updateComment", () => {
  test("rewrites a conversation comment", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updateIssueComment")] })
    await writes.updateComment({ key: KEY, commentId: "IC_1", kind: "issue", body: "Rewritten." })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UPDATE_ISSUE_COMMENT,
        variables: { commentId: "IC_1", body: "Rewritten." },
        options: { strict: true },
      },
    ])
  })

  test("rewrites a review comment", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updatePullRequestReviewComment")] })
    await writes.updateComment({ key: KEY, commentId: "PRRC_1", kind: "review-comment", body: "Rewritten." })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UPDATE_REVIEW_COMMENT,
        variables: { commentId: "PRRC_1", body: "Rewritten." },
        options: { strict: true },
      },
    ])
  })

  test("rewrites a review summary", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("updatePullRequestReview")] })
    await writes.updateComment({ key: KEY, commentId: "PRR_1", kind: "review", body: "Rewritten." })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UPDATE_PULL_REQUEST_REVIEW,
        variables: { reviewId: "PRR_1", body: "Rewritten." },
        options: { strict: true },
      },
    ])
  })

  test("refuses a blank body", async () => {
    const { writes, client, reads } = setup()
    await expectFailure(
      () => writes.updateComment({ key: KEY, commentId: "IC_1", kind: "issue", body: "" }),
      "invalid_input",
      "A comment cannot be empty.",
    )
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// threads
// ---------------------------------------------------------------------------------------------------------------------

describe("review threads", () => {
  test("replies in a thread", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("addPullRequestReviewThreadReply")] })
    await writes.replyToThread({ key: KEY, threadId: "PRRT_1", body: "Fixed in abc1234." })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: ADD_REVIEW_THREAD_REPLY,
        variables: { threadId: "PRRT_1", body: "Fixed in abc1234." },
        options: { strict: true },
      },
    ])
  })

  test("refuses an empty reply", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.replyToThread({ key: KEY, threadId: "PRRT_1", body: "  " }),
      "invalid_input",
      "A reply cannot be empty.",
    )
    expect(client.calls).toEqual([])
  })

  test("resolves a thread", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("resolveReviewThread")] })
    await writes.resolveThread({ key: KEY, threadId: "PRRT_1", resolved: true })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: RESOLVE_REVIEW_THREAD,
        variables: { threadId: "PRRT_1" },
        options: { strict: true },
      },
    ])
  })

  test("unresolves a thread", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("unresolveReviewThread")] })
    await writes.resolveThread({ key: KEY, threadId: "PRRT_1", resolved: false })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UNRESOLVE_REVIEW_THREAD,
        variables: { threadId: "PRRT_1" },
        options: { strict: true },
      },
    ])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// submitReview
// ---------------------------------------------------------------------------------------------------------------------

describe("submitReview", () => {
  test("posts the verdict, the head and the inline comments", async () => {
    const { writes, client, reads } = setup()
    await writes.submitReview({
      key: KEY,
      verdict: "approve",
      body: "Looks good.",
      comments: [draftComment()],
      expectedHeadSha: HEAD,
    })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/pulls/12/reviews",
        query: undefined,
        body: {
          commit_id: HEAD,
          event: "APPROVE",
          body: "Looks good.",
          comments: [{ path: "src/widget.ts", body: "Why this?", line: 12, side: "RIGHT" }],
        },
      },
    ])
    expect(reads.detailReads).toEqual([{ fresh: true }])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("pins the review to the full head even when the caller passed a prefix", async () => {
    const { writes, client } = setup()
    await writes.submitReview({
      key: KEY,
      verdict: "approve",
      body: "",
      comments: [],
      expectedHeadSha: HEAD.slice(0, 7),
    })
    expect(client.calls[0]).toMatchObject({ body: { commit_id: HEAD } })
  })

  test("sends a range as start_line and start_side", async () => {
    const { writes, client } = setup()
    await writes.submitReview({
      key: KEY,
      verdict: "request_changes",
      body: "",
      comments: [draftComment({ startLine: 8, line: 12, side: "LEFT" })],
      expectedHeadSha: HEAD,
    })
    expect(client.calls[0]).toMatchObject({
      body: {
        event: "REQUEST_CHANGES",
        comments: [
          {
            path: "src/widget.ts",
            body: "Why this?",
            line: 12,
            side: "LEFT",
            start_line: 8,
            start_side: "LEFT",
          },
        ],
      },
    })
  })

  test("sends a one-line range as a single line", async () => {
    const { writes, client } = setup()
    await writes.submitReview({
      key: KEY,
      verdict: "comment",
      body: "One note.",
      comments: [draftComment({ startLine: 12, line: 12 })],
      expectedHeadSha: HEAD,
    })
    expect(client.calls[0]).toMatchObject({
      body: { comments: [{ path: "src/widget.ts", body: "Why this?", line: 12, side: "RIGHT" }] },
    })
    const body = (client.calls[0] as RestCall).body as { comments: Record<string, unknown>[] }
    expect(body.comments[0]).not.toHaveProperty("start_line")
  })

  test("refuses a changes request with no words and no comments", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () =>
        writes.submitReview({
          key: KEY,
          verdict: "request_changes",
          body: "  ",
          comments: [],
          expectedHeadSha: HEAD,
        }),
      "invalid_input",
      "Write a comment first.",
    )
    expect(client.calls).toEqual([])
  })

  test("allows an approval with nothing written", async () => {
    const { writes, client } = setup()
    await expect(
      writes.submitReview({ key: KEY, verdict: "approve", body: "", comments: [], expectedHeadSha: HEAD }),
    ).resolves.toBeUndefined()
    expect(client.calls[0]).toMatchObject({
      body: { event: "APPROVE", body: "", comments: [] },
    })
  })

  test("refuses more than fifty comments", async () => {
    const { writes, client } = setup()
    const comments = Array.from({ length: 51 }, (_unused, index) =>
      draftComment({ id: `local-${index}`, line: index + 1 }),
    )
    await expectFailure(
      () =>
        writes.submitReview({
          key: KEY,
          verdict: "comment",
          body: "Many notes.",
          comments,
          expectedHeadSha: HEAD,
        }),
      "invalid_input",
      "at most 50 comments",
    )
    expect(client.calls).toEqual([])
  })

  test("accepts exactly fifty comments", async () => {
    const { writes, client } = setup()
    const comments = Array.from({ length: 50 }, (_unused, index) =>
      draftComment({ id: `local-${index}`, line: index + 1 }),
    )
    await writes.submitReview({
      key: KEY,
      verdict: "comment",
      body: "Many notes.",
      comments,
      expectedHeadSha: HEAD,
    })
    const body = (client.calls[0] as RestCall).body as { comments: unknown[] }
    expect(body.comments).toHaveLength(50)
  })

  test("refuses a review of a head that moved", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () =>
        writes.submitReview({
          key: KEY,
          verdict: "approve",
          body: "",
          comments: [],
          expectedHeadSha: OTHER_HEAD,
        }),
      "stale_head",
    )
    expect(client.calls).toEqual([])
  })

  test("drops cached reads when the host refuses the review", async () => {
    const { writes, reads } = setup({
      rest: [new PrError("refused", "Review cannot be submitted on a closed pull request.")],
    })
    await expectFailure(
      () =>
        writes.submitReview({
          key: KEY,
          verdict: "approve",
          body: "",
          comments: [],
          expectedHeadSha: HEAD,
        }),
      "refused",
      "closed pull request",
    )
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// reactions
// ---------------------------------------------------------------------------------------------------------------------

describe("setReaction", () => {
  test("adds a reaction", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("addReaction")] })
    await writes.setReaction({ key: KEY, subjectId: "IC_1", content: "HEART", on: true })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: ADD_REACTION,
        variables: { subjectId: "IC_1", content: "HEART" },
        options: { strict: true },
      },
    ])
  })

  test("removes a reaction", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("removeReaction")] })
    const content: ReactionContent = "THUMBS_UP"
    await writes.setReaction({ key: KEY, subjectId: "IC_1", content, on: false })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: REMOVE_REACTION,
        variables: { subjectId: "IC_1", content },
        options: { strict: true },
      },
    ])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// labels
// ---------------------------------------------------------------------------------------------------------------------

describe("setLabels", () => {
  test("replaces the whole set with one PUT", async () => {
    const { writes, client, reads } = setup()
    await writes.setLabels({ key: KEY, labels: ["bug", "needs review"] })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "PUT",
        path: "/repos/octo/widgets/issues/12/labels",
        query: undefined,
        body: { labels: ["bug", "needs review"] },
      },
    ])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("sends an empty set to clear every label", async () => {
    const { writes, client } = setup()
    await writes.setLabels({ key: KEY, labels: [] })
    expect(client.calls[0]).toMatchObject({ body: { labels: [] } })
  })

  test("refuses more than twenty-five labels", async () => {
    const { writes, client, reads } = setup()
    const labels = Array.from({ length: 26 }, (_unused, index) => `label-${index}`)
    await expectFailure(
      () => writes.setLabels({ key: KEY, labels }),
      "invalid_input",
      "At most 25 labels",
    )
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// reviewers
// ---------------------------------------------------------------------------------------------------------------------

describe("requestReviewers", () => {
  test("removes before it adds", async () => {
    const { writes, client } = setup()
    await writes.requestReviewers({
      key: KEY,
      add: [
        { id: "wren", kind: "user" },
        { id: "core-team", kind: "team" },
      ],
      remove: [{ id: "ada", kind: "user" }],
    })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "DELETE",
        path: "/repos/octo/widgets/pulls/12/requested_reviewers",
        query: undefined,
        body: { reviewers: ["ada"], team_reviewers: [] },
      },
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/pulls/12/requested_reviewers",
        query: undefined,
        body: { reviewers: ["wren"], team_reviewers: ["core-team"] },
      },
    ])
  })

  test("skips the call that asks for or drops nobody", async () => {
    const { writes, client } = setup()
    await writes.requestReviewers({ key: KEY, add: [{ id: "wren", kind: "user" }], remove: [] })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/pulls/12/requested_reviewers",
        query: undefined,
        body: { reviewers: ["wren"], team_reviewers: [] },
      },
    ])
  })

  test("sends only a removal when nothing is added", async () => {
    const { writes, client } = setup()
    await writes.requestReviewers({
      key: KEY,
      add: [],
      remove: [{ id: "core-team", kind: "team" }],
    })
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "DELETE",
        path: "/repos/octo/widgets/pulls/12/requested_reviewers",
        query: undefined,
        body: { reviewers: [], team_reviewers: ["core-team"] },
      },
    ])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// viewed files
// ---------------------------------------------------------------------------------------------------------------------

describe("setViewed", () => {
  test("marks each path with its own mutation, one after another", async () => {
    const { writes, client } = setup({
      graphql: [mutationReply("markFileAsViewed"), mutationReply("markFileAsViewed")],
    })
    await writes.setViewed({ key: KEY, paths: ["src/a.ts", "src/b.ts"], viewed: true })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: MARK_FILE_AS_VIEWED,
        variables: { pullRequestId: NODE_ID, path: "src/a.ts" },
        options: { strict: true },
      },
      {
        kind: "graphql",
        host: "github.com",
        document: MARK_FILE_AS_VIEWED,
        variables: { pullRequestId: NODE_ID, path: "src/b.ts" },
        options: { strict: true },
      },
    ])
    expect(client.maxInFlight()).toBe(1)
  })

  test("unmarks each path", async () => {
    const { writes, client } = setup({ graphql: [mutationReply("unmarkFileAsViewed")] })
    await writes.setViewed({ key: KEY, paths: ["src/a.ts"], viewed: false })
    expect(client.calls).toEqual([
      {
        kind: "graphql",
        host: "github.com",
        document: UNMARK_FILE_AS_VIEWED,
        variables: { pullRequestId: NODE_ID, path: "src/a.ts" },
        options: { strict: true },
      },
    ])
  })

  test("sends nothing for an empty list, and still drops cached reads", async () => {
    const { writes, client, reads } = setup()
    await writes.setViewed({ key: KEY, paths: [], viewed: true })
    expect(client.calls).toEqual([])
    expect(reads.invalidated).toEqual([keyString(KEY)])
  })

  test("refuses more than twenty-five paths", async () => {
    const { writes, client } = setup()
    const paths = Array.from({ length: 26 }, (_unused, index) => `src/file-${index}.ts`)
    await expectFailure(
      () => writes.setViewed({ key: KEY, paths, viewed: true }),
      "invalid_input",
      "At most 25 files",
    )
    expect(client.calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------------------------------------------------

describe("create", () => {
  test("posts the pull request and returns the fresh summary", async () => {
    const created = prSummary({ number: 21, url: "https://github.com/octo/widgets/pull/21" })
    const { writes, client, reads } = setup({
      rest: [{ data: { number: 21 } }],
      summaries: [created],
    })
    await expect(
      writes.create({
        repo: REPO,
        head: "widgets/add",
        base: "main",
        title: "  Add a widget  ",
        body: "A widget.",
      }),
    ).resolves.toEqual(created)
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/pulls",
        query: undefined,
        body: {
          title: "Add a widget",
          body: "A widget.",
          head: "widgets/add",
          base: "main",
          draft: false,
          maintainer_can_modify: true,
        },
      },
    ])
    expect(reads.summaryReads).toEqual([
      { key: { host: "github.com", repository: "octo/widgets", number: 21 }, options: { fresh: true } },
    ])
  })

  test("asks for a draft when the caller wants one", async () => {
    const { writes, client } = setup({
      rest: [{ data: { number: 21 } }],
      summaries: [prSummary({ number: 21 })],
    })
    await writes.create({
      repo: REPO,
      head: "octo:widgets/add",
      base: "main",
      title: "Add a widget",
      body: "",
      draft: true,
    })
    expect(client.calls[0]).toMatchObject({ body: { draft: true, head: "octo:widgets/add" } })
  })

  test("returns the open pull request that already exists for the branch", async () => {
    const existing = prSummary({ number: 12 })
    const { writes, client, reads } = setup({
      rest: [
        new PrError("refused", "A pull request already exists for octo:widgets/add."),
        { data: [{ number: 12 }] },
      ],
      summaries: [existing],
    })
    await expect(
      writes.create({
        repo: REPO,
        head: "octo:widgets/add",
        base: "main",
        title: "Add a widget",
        body: "",
      }),
    ).resolves.toEqual(existing)
    expect(client.calls).toEqual([
      {
        kind: "rest",
        host: "github.com",
        method: "POST",
        path: "/repos/octo/widgets/pulls",
        query: undefined,
        body: {
          title: "Add a widget",
          body: "",
          head: "octo:widgets/add",
          base: "main",
          draft: false,
          maintainer_can_modify: true,
        },
      },
      {
        kind: "rest",
        host: "github.com",
        method: "GET",
        path: "/repos/octo/widgets/pulls",
        query: { head: "octo:widgets/add", state: "open", per_page: 5 },
        body: undefined,
      },
    ])
    expect(reads.summaryReads).toEqual([
      { key: { host: "github.com", repository: "octo/widgets", number: 12 }, options: { fresh: true } },
    ])
  })

  test("names the repository's own owner when the head has none", async () => {
    const existing = prSummary({ number: 12 })
    const { writes, client } = setup({
      rest: [new PrError("refused", "A pull request already exists for octo:widgets/add."), { data: [{ number: 12 }] }],
      summaries: [existing],
    })
    await writes.create({ repo: REPO, head: "widgets/add", base: "main", title: "Add a widget", body: "" })
    expect(client.calls[1]).toMatchObject({
      method: "GET",
      query: { head: "octo:widgets/add", state: "open" },
    })
  })

  test("finds a pull request whose head is a fork branch", async () => {
    const existing = prSummary({ number: 12, isCrossRepository: true, headRepository: "octo-fork/widgets" })
    const { writes, client } = setup({
      rest: [
        new PrError("refused", "A pull request already exists for octo-fork:widgets/add."),
        { data: [{ number: 12 }] },
      ],
      summaries: [existing],
    })
    await expect(
      writes.create({
        repo: REPO,
        head: "octo-fork:widgets/add",
        base: "main",
        title: "Add a widget",
        body: "",
      }),
    ).resolves.toEqual(existing)
    expect(client.calls[1]).toMatchObject({
      method: "GET",
      path: "/repos/octo/widgets/pulls",
      query: { head: "octo-fork:widgets/add", state: "open" },
    })
  })

  test("rethrows when no open pull request exists for the branch", async () => {
    const { writes } = setup({
      rest: [new PrError("refused", "A pull request already exists for widgets/add."), { data: [] }],
    })
    await expectFailure(
      () =>
        writes.create({ repo: REPO, head: "widgets/add", base: "main", title: "Add a widget", body: "" }),
      "refused",
      "already exists",
    )
  })

  test("rethrows when the host answers the lookup without a number", async () => {
    const { writes } = setup({
      rest: [new PrError("refused", "A pull request already exists for widgets/add."), { data: {} }],
    })
    await expectFailure(
      () =>
        writes.create({ repo: REPO, head: "widgets/add", base: "main", title: "Add a widget", body: "" }),
      "refused",
      "already exists",
    )
  })

  test("rethrows a refusal that is not about an existing pull request", async () => {
    const { writes } = setup({ rest: [new PrError("refused", "No commits between main and widgets/add.")] })
    await expectFailure(
      () =>
        writes.create({ repo: REPO, head: "widgets/add", base: "main", title: "Add a widget", body: "" }),
      "refused",
      "No commits between",
    )
  })

  test("refuses an empty title before asking the host", async () => {
    const { writes, client } = setup()
    await expectFailure(
      () => writes.create({ repo: REPO, head: "widgets/add", base: "main", title: "  ", body: "" }),
      "invalid_input",
      "needs a title",
    )
    expect(client.calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// invalidation
// ---------------------------------------------------------------------------------------------------------------------

describe("invalidation", () => {
  test("drops the lower-case key whatever case the caller used", async () => {
    const { writes, reads } = setup({ graphql: [mutationReply("addComment")] })
    await writes.comment({ key: { host: "GitHub.com", repository: "Octo/Widgets", number: 12 }, body: "Hi." })
    expect(reads.invalidated).toEqual(["github.com/octo/widgets#12"])
  })

  test("drops cached reads for every action, including the ones the read cache would answer", async () => {
    const { writes, reads } = setup({
      graphql: [
        mutationReply("markPullRequestReadyForReview"),
        mutationReply("convertPullRequestToDraft"),
        mutationReply("closePullRequest"),
        mutationReply("reopenPullRequest"),
        mutationReply("disablePullRequestAutoMerge"),
      ],
    })
    const actions: RunActionInput["action"][] = [
      "ready",
      "draft",
      "close",
      "reopen",
      "disable-auto-merge",
      "update-branch",
    ]
    for (const action of actions) await writes.runAction({ key: KEY, action })
    expect(reads.invalidated).toEqual(actions.map(() => keyString(KEY)))
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// GraphQL answers
// ---------------------------------------------------------------------------------------------------------------------

interface MutationCase {
  name: string
  /** The payload field GitHub answers this mutation with, null exactly when it refused the write. */
  field: string
  detail?: Partial<PrDetail>
  payload?: unknown
  run: (writes: PrWrites) => Promise<unknown>
}

/** Every GraphQL write this module sends, with the payload field it expects back. */
const MUTATION_CASES: MutationCase[] = [
  { name: "merge", field: "mergePullRequest", run: (writes) => writes.runAction({ key: KEY, action: "merge" }) },
  {
    name: "enable-auto-merge",
    field: "enablePullRequestAutoMerge",
    run: (writes) => writes.runAction({ key: KEY, action: "enable-auto-merge" }),
  },
  {
    name: "disable-auto-merge",
    field: "disablePullRequestAutoMerge",
    run: (writes) => writes.runAction({ key: KEY, action: "disable-auto-merge" }),
  },
  {
    name: "update-branch by rebase",
    field: "updatePullRequestBranch",
    run: (writes) => writes.runAction({ key: KEY, action: "update-branch", updateMethod: "rebase" }),
  },
  {
    name: "ready",
    field: "markPullRequestReadyForReview",
    run: (writes) => writes.runAction({ key: KEY, action: "ready" }),
  },
  {
    name: "draft",
    field: "convertPullRequestToDraft",
    run: (writes) => writes.runAction({ key: KEY, action: "draft" }),
  },
  { name: "close", field: "closePullRequest", run: (writes) => writes.runAction({ key: KEY, action: "close" }) },
  { name: "reopen", field: "reopenPullRequest", run: (writes) => writes.runAction({ key: KEY, action: "reopen" }) },
  {
    name: "revert",
    field: "revertPullRequest",
    detail: { state: "merged" },
    payload: { revertPullRequest: { url: "https://github.com/octo/widgets/pull/13" } },
    run: (writes) => writes.runAction({ key: KEY, action: "revert" }),
  },
  {
    name: "update",
    field: "updatePullRequest",
    run: (writes) => writes.update({ key: KEY, body: "Fresh words." }),
  },
  {
    name: "comment",
    field: "addComment",
    run: (writes) => writes.comment({ key: KEY, body: "Looks good." }),
  },
  {
    name: "updateComment of an issue comment",
    field: "updateIssueComment",
    run: (writes) => writes.updateComment({ key: KEY, commentId: "IC_1", kind: "issue", body: "Rewritten." }),
  },
  {
    name: "updateComment of a review comment",
    field: "updatePullRequestReviewComment",
    run: (writes) =>
      writes.updateComment({ key: KEY, commentId: "PRRC_1", kind: "review-comment", body: "Rewritten." }),
  },
  {
    name: "updateComment of a review",
    field: "updatePullRequestReview",
    run: (writes) => writes.updateComment({ key: KEY, commentId: "PRR_1", kind: "review", body: "Rewritten." }),
  },
  {
    name: "replyToThread",
    field: "addPullRequestReviewThreadReply",
    run: (writes) => writes.replyToThread({ key: KEY, threadId: "PRRT_1", body: "Fixed." }),
  },
  {
    name: "resolveThread",
    field: "resolveReviewThread",
    run: (writes) => writes.resolveThread({ key: KEY, threadId: "PRRT_1", resolved: true }),
  },
  {
    name: "unresolveThread",
    field: "unresolveReviewThread",
    run: (writes) => writes.resolveThread({ key: KEY, threadId: "PRRT_1", resolved: false }),
  },
  {
    name: "setReaction on",
    field: "addReaction",
    run: (writes) => writes.setReaction({ key: KEY, subjectId: "IC_1", content: "HEART", on: true }),
  },
  {
    name: "setReaction off",
    field: "removeReaction",
    run: (writes) => writes.setReaction({ key: KEY, subjectId: "IC_1", content: "HEART", on: false }),
  },
  {
    name: "setViewed on",
    field: "markFileAsViewed",
    run: (writes) => writes.setViewed({ key: KEY, paths: ["src/a.ts"], viewed: true }),
  },
  {
    name: "setViewed off",
    field: "unmarkFileAsViewed",
    run: (writes) => writes.setViewed({ key: KEY, paths: ["src/a.ts"], viewed: false }),
  },
]

describe("mutation answers", () => {
  for (const entry of MUTATION_CASES) {
    test(`${entry.name} is sent strictly and accepts its payload`, async () => {
      const { writes, client } = setup({
        detail: entry.detail,
        graphql: [mutationReply(entry.field, entry.payload)],
      })
      // A rejection fails the test: the method must complete without a refusal.
      await entry.run(writes)
      const mutations = client.calls.filter((call) => call.kind === "graphql")
      expect(mutations.length).toBeGreaterThan(0)
      for (const call of mutations) expect(call).toMatchObject({ options: { strict: true } })
    })

    test(`${entry.name} reports a null ${entry.field} payload as a refusal`, async () => {
      // GitHub refuses a write by nulling its field while leaving `data` in place: the write did not happen.
      const { writes, client, reads } = setup({
        detail: entry.detail,
        graphql: [{ [entry.field]: null }],
      })
      await expectFailure(
        () => entry.run(writes),
        "refused",
        "GitHub did not accept the change.",
      )
      expect(client.calls).toHaveLength(1)
      expect(reads.invalidated).toEqual([keyString(KEY)])
    })
  }
})

// ---------------------------------------------------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------------------------------------------------

/**
 * What every document must literally say, checked as text so a wrong mutation name, variable or input field cannot
 * pass merely because the test and the module share one constant.
 */
const DOCUMENT_TEXTS: { mutation: string; document: string; expects: string[] }[] = [
  {
    mutation: "MergePullRequest",
    document: MERGE_PULL_REQUEST,
    expects: ["$input: MergePullRequestInput!", "mergePullRequest(input: $input)", "pullRequest {"],
  },
  {
    mutation: "EnablePullRequestAutoMerge",
    document: ENABLE_PULL_REQUEST_AUTO_MERGE,
    expects: [
      "$input: EnablePullRequestAutoMergeInput!",
      "enablePullRequestAutoMerge(input: $input)",
      "pullRequest {",
    ],
  },
  {
    mutation: "DisablePullRequestAutoMerge",
    document: DISABLE_PULL_REQUEST_AUTO_MERGE,
    expects: [
      "$pullRequestId: ID!",
      "disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId })",
      "pullRequest {",
    ],
  },
  {
    mutation: "UpdatePullRequestBranch",
    document: UPDATE_PULL_REQUEST_BRANCH,
    expects: [
      "$pullRequestId: ID!",
      "$expectedHeadOid: GitObjectID!",
      "$updateMethod: PullRequestBranchUpdateMethod!",
      "updatePullRequestBranch(",
      "input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, updateMethod: $updateMethod }",
    ],
  },
  {
    mutation: "MarkPullRequestReadyForReview",
    document: MARK_PULL_REQUEST_READY_FOR_REVIEW,
    expects: [
      "$pullRequestId: ID!",
      "markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId })",
    ],
  },
  {
    mutation: "ConvertPullRequestToDraft",
    document: CONVERT_PULL_REQUEST_TO_DRAFT,
    expects: ["$pullRequestId: ID!", "convertPullRequestToDraft(input: { pullRequestId: $pullRequestId })"],
  },
  {
    mutation: "ClosePullRequest",
    document: CLOSE_PULL_REQUEST,
    expects: ["$pullRequestId: ID!", "closePullRequest(input: { pullRequestId: $pullRequestId })"],
  },
  {
    mutation: "ReopenPullRequest",
    document: REOPEN_PULL_REQUEST,
    expects: ["$pullRequestId: ID!", "reopenPullRequest(input: { pullRequestId: $pullRequestId })"],
  },
  {
    mutation: "RevertPullRequest",
    document: REVERT_PULL_REQUEST,
    expects: [
      "$pullRequestId: ID!",
      "revertPullRequest(input: { pullRequestId: $pullRequestId })",
      "revertPullRequest {",
      "url",
    ],
  },
  {
    mutation: "UpdatePullRequest",
    document: UPDATE_PULL_REQUEST,
    expects: [
      "$pullRequestId: ID!",
      "$title: String",
      "$body: String",
      "$maintainerCanModify: Boolean",
      "updatePullRequest(",
      "pullRequestId: $pullRequestId",
      "title: $title",
      "body: $body",
      "maintainerCanModify: $maintainerCanModify",
    ],
  },
  {
    mutation: "AddComment",
    document: ADD_COMMENT,
    expects: [
      "$subjectId: ID!",
      "$body: String!",
      "addComment(input: { subjectId: $subjectId, body: $body })",
    ],
  },
  {
    mutation: "UpdateIssueComment",
    document: UPDATE_ISSUE_COMMENT,
    expects: ["$commentId: ID!", "$body: String!", "updateIssueComment(input: { id: $commentId, body: $body })"],
  },
  {
    mutation: "UpdateReviewComment",
    document: UPDATE_REVIEW_COMMENT,
    expects: [
      "$commentId: ID!",
      "$body: String!",
      "updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $commentId, body: $body })",
    ],
  },
  {
    mutation: "UpdatePullRequestReview",
    document: UPDATE_PULL_REQUEST_REVIEW,
    expects: [
      "$reviewId: ID!",
      "$body: String!",
      "updatePullRequestReview(input: { pullRequestReviewId: $reviewId, body: $body })",
    ],
  },
  {
    mutation: "AddReviewThreadReply",
    document: ADD_REVIEW_THREAD_REPLY,
    expects: [
      "$threadId: ID!",
      "$body: String!",
      "addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body })",
    ],
  },
  {
    mutation: "ResolveReviewThread",
    document: RESOLVE_REVIEW_THREAD,
    expects: ["$threadId: ID!", "resolveReviewThread(input: { threadId: $threadId })", "isResolved"],
  },
  {
    mutation: "UnresolveReviewThread",
    document: UNRESOLVE_REVIEW_THREAD,
    expects: ["$threadId: ID!", "unresolveReviewThread(input: { threadId: $threadId })", "isResolved"],
  },
  {
    mutation: "AddReaction",
    document: ADD_REACTION,
    expects: [
      "$subjectId: ID!",
      "$content: ReactionContent!",
      "addReaction(input: { subjectId: $subjectId, content: $content })",
      "content",
    ],
  },
  {
    mutation: "RemoveReaction",
    document: REMOVE_REACTION,
    expects: [
      "$subjectId: ID!",
      "$content: ReactionContent!",
      "removeReaction(input: { subjectId: $subjectId, content: $content })",
      "content",
    ],
  },
  {
    mutation: "MarkFileAsViewed",
    document: MARK_FILE_AS_VIEWED,
    expects: [
      "$pullRequestId: ID!",
      "$path: String!",
      "markFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path })",
    ],
  },
  {
    mutation: "UnmarkFileAsViewed",
    document: UNMARK_FILE_AS_VIEWED,
    expects: [
      "$pullRequestId: ID!",
      "$path: String!",
      "unmarkFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path })",
    ],
  },
]

describe("GraphQL documents", () => {
  test("cover all twenty-one writes", () => {
    expect(DOCUMENT_TEXTS).toHaveLength(21)
    expect(new Set(DOCUMENT_TEXTS.map((entry) => entry.mutation)).size).toBe(21)
  })

  for (const entry of DOCUMENT_TEXTS) {
    test(`${entry.mutation} says what GitHub expects`, () => {
      expect(entry.document).toContain(`mutation ${entry.mutation}(`)
      for (const fragment of entry.expects) expect(entry.document).toContain(fragment)
    })
  }
})

