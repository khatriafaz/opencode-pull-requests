/**
 * Every write to a pull request: the eleven `runAction` actions and the rest of what the panel can do.
 *
 * Each method ends by dropping this pull request's cached reads, on success and on failure alike: a host refusal
 * (a merge conflict, a missing permission) means what the reader holds no longer matches the host.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/pullRequest/PullRequestService.ts and
 * packages/source-control-github/src/server/GitHubPullRequestApi.ts. See NOTICE.md.
 */
import { normalizeKey } from "../../key"
import type {
  CreatePrInput,
  GitHubClient,
  PrReads,
  PrWrites,
} from "../ports"
import { isPrError, PrError } from "../ports"
import type {
  MergeMethod,
  PrDetail,
  PrKey,
  PrSummary,
  ReactionContent,
  ReviewDraftComment,
  RunActionInput,
  RunActionResult,
  SubmitReviewInput,
  UpdateMethod,
} from "../../types"

// ---------------------------------------------------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------------------------------------------------

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
// packages/source-control-github/src/server/pullRequestMutations.graphql
// The selections are trimmed to the field the write needs: the payload object proves the write was applied, and the
// caller re-reads everything else through `PrReads`.

/** Merges a pull request, optionally pinned to the head the caller reviewed. */
export const MERGE_PULL_REQUEST = `mutation MergePullRequest($input: MergePullRequestInput!) {
  mergePullRequest(input: $input) {
    pullRequest {
      number
    }
  }
}`

/** Arms auto-merge, optionally pinned to the head the caller reviewed. */
export const ENABLE_PULL_REQUEST_AUTO_MERGE = `mutation EnablePullRequestAutoMerge(
  $input: EnablePullRequestAutoMergeInput!
) {
  enablePullRequestAutoMerge(input: $input) {
    pullRequest {
      number
    }
  }
}`

/** Disarms auto-merge. */
export const DISABLE_PULL_REQUEST_AUTO_MERGE = `mutation DisablePullRequestAutoMerge($pullRequestId: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      number
    }
  }
}`

/** Brings the base branch into the head branch, by rebase. */
export const UPDATE_PULL_REQUEST_BRANCH = `mutation UpdatePullRequestBranch(
  $pullRequestId: ID!
  $expectedHeadOid: GitObjectID!
  $updateMethod: PullRequestBranchUpdateMethod!
) {
  updatePullRequestBranch(
    input: { pullRequestId: $pullRequestId, expectedHeadOid: $expectedHeadOid, updateMethod: $updateMethod }
  ) {
    pullRequest {
      number
    }
  }
}`

/** Takes a draft out of draft. */
export const MARK_PULL_REQUEST_READY_FOR_REVIEW = `mutation MarkPullRequestReadyForReview($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      number
    }
  }
}`

/** Puts a pull request back into draft. */
export const CONVERT_PULL_REQUEST_TO_DRAFT = `mutation ConvertPullRequestToDraft($pullRequestId: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      number
    }
  }
}`

/** Closes without merging. */
export const CLOSE_PULL_REQUEST = `mutation ClosePullRequest($pullRequestId: ID!) {
  closePullRequest(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      number
    }
  }
}`

/** Reopens a closed, unmerged pull request. */
export const REOPEN_PULL_REQUEST = `mutation ReopenPullRequest($pullRequestId: ID!) {
  reopenPullRequest(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      number
    }
  }
}`

/** Opens the pull request that reverses a merged one; its url is the only thing the caller needs. */
export const REVERT_PULL_REQUEST = `mutation RevertPullRequest($pullRequestId: ID!) {
  revertPullRequest(input: { pullRequestId: $pullRequestId }) {
    revertPullRequest {
      url
    }
  }
}`

/**
 * Rewrites the pull request's own words or its maintainer-edit setting. Every variable is nullable so that one
 * document serves any combination: a variable that is not sent leaves that field as it was.
 */
export const UPDATE_PULL_REQUEST = `mutation UpdatePullRequest(
  $pullRequestId: ID!
  $title: String
  $body: String
  $maintainerCanModify: Boolean
) {
  updatePullRequest(
    input: {
      pullRequestId: $pullRequestId
      title: $title
      body: $body
      maintainerCanModify: $maintainerCanModify
    }
  ) {
    pullRequest {
      id
    }
  }
}`

/** Posts a conversation comment. */
export const ADD_COMMENT = `mutation AddComment($subjectId: ID!, $body: String!) {
  addComment(input: { subjectId: $subjectId, body: $body }) {
    clientMutationId
  }
}`

/** Rewrites a conversation comment. */
export const UPDATE_ISSUE_COMMENT = `mutation UpdateIssueComment($commentId: ID!, $body: String!) {
  updateIssueComment(input: { id: $commentId, body: $body }) {
    issueComment {
      id
    }
  }
}`

/** Rewrites one comment of a review thread. */
export const UPDATE_REVIEW_COMMENT = `mutation UpdateReviewComment($commentId: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $commentId, body: $body }) {
    pullRequestReviewComment {
      id
    }
  }
}`

/** Rewrites a review's summary. */
export const UPDATE_PULL_REQUEST_REVIEW = `mutation UpdatePullRequestReview($reviewId: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $reviewId, body: $body }) {
    pullRequestReview {
      id
    }
  }
}`

/** Replies in a review thread. */
export const ADD_REVIEW_THREAD_REPLY = `mutation AddReviewThreadReply($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment {
      id
    }
  }
}`

/** Marks a review thread resolved. */
export const RESOLVE_REVIEW_THREAD = `mutation ResolveReviewThread($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread {
      isResolved
    }
  }
}`

/** Marks a review thread unresolved again. */
export const UNRESOLVE_REVIEW_THREAD = `mutation UnresolveReviewThread($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread {
      isResolved
    }
  }
}`

/** Adds the viewer's reaction to a comment or review. */
export const ADD_REACTION = `mutation AddReaction($subjectId: ID!, $content: ReactionContent!) {
  addReaction(input: { subjectId: $subjectId, content: $content }) {
    reaction {
      content
    }
  }
}`

/** Removes the viewer's reaction. */
export const REMOVE_REACTION = `mutation RemoveReaction($subjectId: ID!, $content: ReactionContent!) {
  removeReaction(input: { subjectId: $subjectId, content: $content }) {
    reaction {
      content
    }
  }
}`

/** Marks one file viewed. GitHub has no bulk form, so a caller sends one of these per file. */
export const MARK_FILE_AS_VIEWED = `mutation MarkFileAsViewed($pullRequestId: ID!, $path: String!) {
  markFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
    clientMutationId
  }
}`

/** Marks one file unviewed. */
export const UNMARK_FILE_AS_VIEWED = `mutation UnmarkFileAsViewed($pullRequestId: ID!, $path: String!) {
  unmarkFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
    clientMutationId
  }
}`

// ---------------------------------------------------------------------------------------------------------------------
// Limits and constants
// ---------------------------------------------------------------------------------------------------------------------

/** GitHub takes at most 25 labels in one call. */
const MAX_LABELS = 25

/** T3 Code's cap on the inline comments of one review. */
const MAX_REVIEW_COMMENTS = 50

/** T3 Code's cap on the files one "mark viewed" call may carry. */
const MAX_VIEWED_PATHS = 25

/** Workflow runs looked at per approval pass. */
const WORKFLOW_APPROVALS_PAGE_SIZE = 20

/** The contract's lower-case merge methods as GitHub's enum spells them. */
const GRAPHQL_MERGE_METHODS: Record<MergeMethod, "MERGE" | "SQUASH" | "REBASE"> = {
  merge: "MERGE",
  squash: "SQUASH",
  rebase: "REBASE",
}

/** The contract's verdicts as GitHub's review `event` spells them. Ported from T3 Code `REVIEW_EVENTS`. */
const REVIEW_EVENTS = {
  approve: "APPROVE",
  request_changes: "REQUEST_CHANGES",
  comment: "COMMENT",
} as const

/** The shape of `GET /repos/{o}/{n}/actions/runs` that the approval pass reads. */
interface WorkflowRunList {
  workflow_runs?: { id?: number }[]
}

/** The shape of the revert mutation's answer. */
interface RevertPullRequestResult {
  revertPullRequest?: { revertPullRequest?: { url?: string } } | null
}

/** One inline review comment as GitHub's review endpoint takes it. */
interface RestReviewComment {
  path: string
  body: string
  line: number
  side: "LEFT" | "RIGHT"
  start_line?: number
  start_side?: "LEFT" | "RIGHT"
}

/** A reviewer candidate as the review request endpoints take it. */
interface ReviewerRequest {
  reviewers: string[]
  team_reviewers: string[]
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------

/** The first seven characters of a commit, which is as much as a message needs. */
const shortSha = (sha: string): string => sha.slice(0, 7)

/**
 * Whether a caller's expected head still names the current one. Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * apps/server/src/pullRequest/PullRequestService.ts (`isHeadSha`) — the full SHA, or a prefix of at least 7.
 */
const headMatches = (expected: string, current: string): boolean => {
  const want = expected.trim().toLowerCase()
  const have = current.trim().toLowerCase()
  return want === have || (want.length >= 7 && have.startsWith(want))
}

/**
 * Refuses when the head moved since the caller read it, so nobody merges or approves commits they never saw.
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/pullRequest/PullRequestService.ts.
 */
const assertHead = (detail: PrDetail, expected: string | undefined): void => {
  if (expected === undefined) return
  if (headMatches(expected, detail.headSha)) return
  throw new PrError(
    "stale_head",
    `The head is now ${shortSha(detail.headSha)}, not ${shortSha(expected)}. Review the new commits first.`,
    { headSha: detail.headSha, expectedHeadSha: expected },
  )
}

/** Splits `owner/name`, refusing anything that is not one. */
const splitRepository = (repository: string): { owner: string; name: string } => {
  const [owner, name] = repository.split("/")
  if (!owner || !name) throw new PrError("invalid_input", `Not a repository: ${repository}.`)
  return { owner, name }
}

/** `/repos/{owner}/{name}`, the root of every REST path here. */
const repoPath = (repository: string): string => {
  const { owner, name } = splitRepository(repository)
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
}

/** A branch name for a path: its slashes stay, everything else is escaped. */
const encodedBranch = (branch: string): string => branch.split("/").map(encodeURIComponent).join("/")

/**
 * The two halves of a head selector: `branch` names a branch of the repository the pull request is filed in,
 * `owner:branch` a branch of a fork.
 */
const splitHead = (head: string): { owner: string | null; branch: string } => {
  const separator = head.indexOf(":")
  if (separator === -1) return { owner: null, branch: head }
  return { owner: head.slice(0, separator), branch: head.slice(separator + 1) }
}

/** The merge method to use: the caller's, else the repository's first allowed one. */
const mergeMethodOf = (detail: PrDetail, wanted: MergeMethod | undefined): MergeMethod => {
  const fallback = detail.allowedMergeMethods[0]
  if (fallback === undefined) {
    throw new PrError("invalid_input", "This repository does not allow merging pull requests.")
  }
  const method = wanted ?? fallback
  if (!detail.allowedMergeMethods.includes(method)) {
    throw new PrError("invalid_input", `This repository does not allow the ${method} merge method.`)
  }
  return method
}

/** Mirrors T3 Code's `buildReviewerRequest`: users in one list, teams in the other. */
const reviewerRequest = (people: { id: string; kind: "user" | "team" }[]): ReviewerRequest => ({
  reviewers: people.flatMap((person) => (person.kind === "user" ? [person.id] : [])),
  team_reviewers: people.flatMap((person) => (person.kind === "team" ? [person.id] : [])),
})

/** Whether a reviewer request would ask for or drop anybody. */
const isEmptyRequest = (request: ReviewerRequest): boolean =>
  request.reviewers.length === 0 && request.team_reviewers.length === 0

/**
 * One draft comment as the reviews endpoint takes it. GitHub refuses a `start_line` that is the end itself, so a
 * one-line range is sent as a single line. Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * packages/source-control-github/src/server/gitHubPullRequestJson.ts (`buildReviewSubmission`).
 */
const restReviewComment = (comment: ReviewDraftComment): RestReviewComment => {
  const start = comment.startLine ?? null
  const ranged = start !== null && start < comment.line
  return {
    path: comment.path,
    body: comment.body,
    line: comment.line,
    side: comment.side,
    ...(ranged ? { start_line: start, start_side: comment.side } : {}),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------------------------------------------------

/** Builds the write surface: every method talks to the host through `client` and re-reads through `reads`. */
export function createWrites(deps: { client: GitHubClient; reads: PrReads }): PrWrites {
  const { client, reads } = deps

  /**
   * Sends one GraphQL mutation and refuses when GitHub answered without this mutation's payload. GitHub reports a
   * refused write as `{ data: { <mutation>: null }, errors: [...] }`, so `strict` turns any `errors` entry into a
   * `refused`, and a null payload with no error is a refusal too: the payload object is non-null exactly when the
   * write was applied.
   */
  const mutate = async <T>(
    host: string,
    document: string,
    field: string,
    variables?: Record<string, unknown>,
  ): Promise<T> => {
    const result = await client.graphql<T>(host, document, variables, { strict: true })
    const payload =
      typeof result === "object" && result !== null
        ? (result as Record<string, unknown>)[field]
        : null
    if (payload === null || payload === undefined) {
      throw new PrError("refused", "GitHub did not accept the change.")
    }
    return result
  }

  /**
   * Runs a write and always drops this pull request's cached reads afterwards. A refusal can mean the host applied
   * part of the write, and it certainly means the cache is behind, so both outcomes invalidate.
   */
  const invalidateAfter = async <T>(key: PrKey, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } finally {
      reads.invalidate(key)
    }
  }

  /** Everything `runAction` can do, given a freshly read detail. */
  const runOne = async (key: PrKey, detail: PrDetail, input: RunActionInput): Promise<RunActionResult> => {
    const host = key.host
    const repository = key.repository
    switch (input.action) {
      case "merge": {
        assertHead(detail, input.expectedHeadSha)
        if (detail.state !== "open") throw new PrError("refused", "This pull request is not open.")
        if (detail.isDraft) throw new PrError("refused", "Mark it ready for review first.")
        if (detail.mergeability === "conflicting") throw new PrError("refused", "Resolve the conflicts first.")
        const method = mergeMethodOf(detail, input.mergeMethod)
        await mutate(host, MERGE_PULL_REQUEST, "mergePullRequest", {
          input: {
            pullRequestId: detail.id,
            mergeMethod: GRAPHQL_MERGE_METHODS[method],
            // Always pinned to the full head the preflight matched: GitHub compares the whole object id.
            expectedHeadOid: detail.headSha,
          },
        })
        return { ok: true }
      }
      case "enable-auto-merge": {
        assertHead(detail, input.expectedHeadSha)
        const method = mergeMethodOf(detail, input.mergeMethod)
        await mutate(host, ENABLE_PULL_REQUEST_AUTO_MERGE, "enablePullRequestAutoMerge", {
          input: {
            pullRequestId: detail.id,
            mergeMethod: GRAPHQL_MERGE_METHODS[method],
            // Always pinned: the caller asks for the head it read.
            expectedHeadOid: detail.headSha,
          },
        })
        return { ok: true }
      }
      case "disable-auto-merge": {
        await mutate(host, DISABLE_PULL_REQUEST_AUTO_MERGE, "disablePullRequestAutoMerge", {
          pullRequestId: detail.id,
        })
        return { ok: true }
      }
      case "update-branch": {
        assertHead(detail, input.expectedHeadSha)
        // Nothing to bring in: T3 Code skips the call entirely rather than letting the host refuse it.
        if (detail.behindBy === 0) return { ok: true }
        const method: UpdateMethod = input.updateMethod ?? "merge"
        // Always pinned: the caller updates the head it read.
        const expected = detail.headSha
        if (method === "rebase") {
          await mutate(host, UPDATE_PULL_REQUEST_BRANCH, "updatePullRequestBranch", {
            pullRequestId: detail.id,
            expectedHeadOid: expected,
            updateMethod: "REBASE",
          })
          return { ok: true }
        }
        await client.rest(host, {
          method: "PUT",
          path: `${repoPath(repository)}/pulls/${detail.number}/update-branch`,
          body: { expected_head_sha: expected },
        })
        return { ok: true }
      }
      case "ready": {
        await mutate(host, MARK_PULL_REQUEST_READY_FOR_REVIEW, "markPullRequestReadyForReview", {
          pullRequestId: detail.id,
        })
        return { ok: true }
      }
      case "draft": {
        await mutate(host, CONVERT_PULL_REQUEST_TO_DRAFT, "convertPullRequestToDraft", {
          pullRequestId: detail.id,
        })
        return { ok: true }
      }
      case "close": {
        await mutate(host, CLOSE_PULL_REQUEST, "closePullRequest", { pullRequestId: detail.id })
        return { ok: true }
      }
      case "reopen": {
        await mutate(host, REOPEN_PULL_REQUEST, "reopenPullRequest", { pullRequestId: detail.id })
        return { ok: true }
      }
      case "delete-branch": {
        // Deleting the head of a live pull request would leave it pointing nowhere.
        if (detail.state === "open") throw new PrError("refused", "Close or merge the pull request first.")
        if (detail.headBranch.length === 0) {
          throw new PrError("invalid_input", "This pull request has no head branch to delete.")
        }
        // A fork's branch lives in the head repository, not in the repository the pull request is filed in.
        const source = detail.headRepository ?? repository
        const path = `${repoPath(source)}/git/refs/heads/${encodedBranch(detail.headBranch)}`
        try {
          await client.rest(host, { method: "DELETE", path })
        } catch (error) {
          // The branch the caller asked to be gone is gone: the host says so with a 422 on a missing ref.
          if (isPrError(error) && error.type === "refused" && /reference does not exist/i.test(error.message)) {
            return { ok: true }
          }
          throw error
        }
        return { ok: true }
      }
      case "revert": {
        if (detail.state !== "merged") throw new PrError("refused", "Only a merged pull request can be reverted.")
        const result = await mutate<RevertPullRequestResult>(
          host,
          REVERT_PULL_REQUEST,
          "revertPullRequest",
          { pullRequestId: detail.id },
        )
        const url = result.revertPullRequest?.revertPullRequest?.url
        if (typeof url !== "string" || url.length === 0) {
          throw new PrError("failed", "The host did not say which pull request it opened for the revert.")
        }
        return { ok: true, url }
      }
      case "approve-workflows": {
        const root = repoPath(repository)
        const listed = await client.rest<WorkflowRunList>(host, {
          method: "GET",
          path: `${root}/actions/runs`,
          query: { head_sha: detail.headSha, status: "action_required", per_page: WORKFLOW_APPROVALS_PAGE_SIZE },
        })
        const runs = (listed.data.workflow_runs ?? []).flatMap((run) =>
          typeof run.id === "number" ? [run.id] : [],
        )
        if (runs.length === 0) throw new PrError("refused", "No workflow run is waiting for approval.")
        // One at a time: GitHub rate-limits bursts of approvals.
        for (const id of runs) {
          await client.rest(host, { method: "POST", path: `${root}/actions/runs/${id}/approve` })
        }
        return { ok: true }
      }
      default: {
        const unhandled: never = input.action
        throw new PrError("invalid_input", `Unknown action: ${String(unhandled)}.`)
      }
    }
  }

  return {
    async runAction(input: RunActionInput): Promise<RunActionResult> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        const detail = await reads.detail(key, { fresh: true })
        return runOne(key, detail, input)
      })
    },

    async update(input: { key: PrKey; title?: string; body?: string; maintainerCanModify?: boolean }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        const variables: Record<string, unknown> = {}
        if (input.title !== undefined) {
          const title = input.title.trim()
          if (title.length === 0) throw new PrError("invalid_input", "A pull request needs a title.")
          variables.title = title
        }
        if (input.body !== undefined) variables.body = input.body
        if (input.maintainerCanModify !== undefined) variables.maintainerCanModify = input.maintainerCanModify
        if (Object.keys(variables).length === 0) throw new PrError("invalid_input", "Nothing was changed.")
        const detail = await reads.detail(key)
        await mutate(key.host, UPDATE_PULL_REQUEST, "updatePullRequest", {
          ...variables,
          pullRequestId: detail.id,
        })
      })
    },

    async comment(input: { key: PrKey; body: string }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.body.trim().length === 0) throw new PrError("invalid_input", "A comment cannot be empty.")
        const detail = await reads.detail(key)
        await mutate(key.host, ADD_COMMENT, "addComment", { subjectId: detail.id, body: input.body })
      })
    },

    async updateComment(input: {
      key: PrKey
      commentId: string
      kind: "issue" | "review" | "review-comment"
      body: string
    }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.body.trim().length === 0) throw new PrError("invalid_input", "A comment cannot be empty.")
        if (input.kind === "issue") {
          await mutate(key.host, UPDATE_ISSUE_COMMENT, "updateIssueComment", {
            commentId: input.commentId,
            body: input.body,
          })
          return
        }
        if (input.kind === "review-comment") {
          await mutate(key.host, UPDATE_REVIEW_COMMENT, "updatePullRequestReviewComment", {
            commentId: input.commentId,
            body: input.body,
          })
          return
        }
        await mutate(key.host, UPDATE_PULL_REQUEST_REVIEW, "updatePullRequestReview", {
          reviewId: input.commentId,
          body: input.body,
        })
      })
    },

    async replyToThread(input: { key: PrKey; threadId: string; body: string }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.body.trim().length === 0) throw new PrError("invalid_input", "A reply cannot be empty.")
        await mutate(key.host, ADD_REVIEW_THREAD_REPLY, "addPullRequestReviewThreadReply", {
          threadId: input.threadId,
          body: input.body,
        })
      })
    },

    async resolveThread(input: { key: PrKey; threadId: string; resolved: boolean }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.resolved) {
          await mutate(key.host, RESOLVE_REVIEW_THREAD, "resolveReviewThread", { threadId: input.threadId })
          return
        }
        await mutate(key.host, UNRESOLVE_REVIEW_THREAD, "unresolveReviewThread", { threadId: input.threadId })
      })
    },

    async submitReview(input: SubmitReviewInput): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.comments.length > MAX_REVIEW_COMMENTS) {
          throw new PrError(
            "invalid_input",
            `A review can carry at most ${MAX_REVIEW_COMMENTS} comments.`,
          )
        }
        const hasBody = input.body.trim().length > 0
        if (input.verdict !== "approve" && !hasBody && input.comments.length === 0) {
          throw new PrError("invalid_input", "Write a comment first.")
        }
        // The preflight must see the current head, not a cached one.
        const detail = await reads.detail(key, { fresh: true })
        assertHead(detail, input.expectedHeadSha)
        await client.rest(key.host, {
          method: "POST",
          path: `${repoPath(key.repository)}/pulls/${detail.number}/reviews`,
          body: {
            // Always pinned to the full head the preflight matched.
            commit_id: detail.headSha,
            event: REVIEW_EVENTS[input.verdict],
            body: input.body,
            comments: input.comments.map(restReviewComment),
          },
        })
      })
    },

    async setReaction(input: {
      key: PrKey
      subjectId: string
      content: ReactionContent
      on: boolean
    }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        const variables = { subjectId: input.subjectId, content: input.content }
        if (input.on) {
          await mutate(key.host, ADD_REACTION, "addReaction", variables)
          return
        }
        await mutate(key.host, REMOVE_REACTION, "removeReaction", variables)
      })
    },

    async setLabels(input: { key: PrKey; labels: string[] }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.labels.length > MAX_LABELS) {
          throw new PrError("invalid_input", `At most ${MAX_LABELS} labels can be set at once.`)
        }
        await client.rest(key.host, {
          method: "PUT",
          path: `${repoPath(key.repository)}/issues/${key.number}/labels`,
          body: { labels: input.labels },
        })
      })
    },

    async requestReviewers(input: {
      key: PrKey
      add: { id: string; kind: "user" | "team" }[]
      remove: { id: string; kind: "user" | "team" }[]
    }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        const path = `${repoPath(key.repository)}/pulls/${key.number}/requested_reviewers`
        // Removals first: a host holding one reviewer is likelier to accept the replacement afterwards.
        const removals = reviewerRequest(input.remove)
        if (!isEmptyRequest(removals)) {
          await client.rest(key.host, { method: "DELETE", path, body: removals })
        }
        const additions = reviewerRequest(input.add)
        if (!isEmptyRequest(additions)) {
          await client.rest(key.host, { method: "POST", path, body: additions })
        }
      })
    },

    async setViewed(input: { key: PrKey; paths: string[]; viewed: boolean }): Promise<void> {
      const key = normalizeKey(input.key)
      return invalidateAfter(key, async () => {
        if (input.paths.length > MAX_VIEWED_PATHS) {
          throw new PrError("invalid_input", `At most ${MAX_VIEWED_PATHS} files can be marked at once.`)
        }
        if (input.paths.length === 0) return
        const detail = await reads.detail(key)
        // One mutation per file, sent in order: GitHub has no bulk form and order keeps the last tick winning.
        for (const path of input.paths) {
          const variables = { pullRequestId: detail.id, path }
          if (input.viewed) {
            await mutate(key.host, MARK_FILE_AS_VIEWED, "markFileAsViewed", variables)
            continue
          }
          await mutate(key.host, UNMARK_FILE_AS_VIEWED, "unmarkFileAsViewed", variables)
        }
      })
    },

    async create(input: CreatePrInput): Promise<PrSummary> {
      const title = input.title.trim()
      if (title.length === 0) throw new PrError("invalid_input", "A pull request needs a title.")
      try {
        const response = await client.rest<{ number?: number }>(input.repo.host.toLowerCase(), {
          method: "POST",
          path: `${repoPath(input.repo.repository)}/pulls`,
          body: {
            title,
            body: input.body,
            head: input.head,
            base: input.base,
            draft: input.draft === true,
            // Matches `gh`: the API default is undocumented.
            maintainer_can_modify: true,
          },
        })
        const number = response.data.number
        if (typeof number !== "number") {
          throw new PrError("failed", "The host did not return the new pull request.")
        }
        return await reads.summary(
          { host: input.repo.host.toLowerCase(), repository: input.repo.repository.toLowerCase(), number },
          { fresh: true },
        )
      } catch (error) {
        // A pull request for this branch already exists — a retry, or `gh pr create` raced us. Return that one.
        if (!isPrError(error) || error.type !== "refused" || !/already exists/i.test(error.message)) throw error
        const host = input.repo.host.toLowerCase()
        const repository = input.repo.repository.toLowerCase()
        const { owner, branch } = splitHead(input.head)
        // The owner has to be in the filter: `head` without one means "any repository", which also hides a fork's
        // pull request from a reader that drops cross-repository rows.
        const listed = await client.rest<{ number?: number }[]>(host, {
          method: "GET",
          path: `${repoPath(repository)}/pulls`,
          query: {
            head: `${owner ?? splitRepository(repository).owner}:${branch}`,
            state: "open",
            per_page: 5,
          },
        })
        const number = Array.isArray(listed.data) ? listed.data[0]?.number : undefined
        if (typeof number !== "number") throw error
        return await reads.summary({ host, repository, number }, { fresh: true })
      }
    },
  }
}
