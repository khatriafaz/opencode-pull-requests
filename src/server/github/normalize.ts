/**
 * Parsing of the raw GitHub GraphQL answers into the plugin's data model. Every function here is pure: the readers
 * fetch, this file decides what the numbers and enums mean.
 */
import { prUrl } from "../../key"
import type {
  Actor,
  Check,
  ChecksState,
  ChecksSummary,
  CheckStatus,
  Label,
  Mergeability,
  MergeMethod,
  PrActivity,
  PrComment,
  PrCommit,
  PrDetail,
  PrKey,
  PrState,
  PrSummary,
  Reaction,
  ReactionContent,
  ReviewDecision,
  Reviewer,
  ReviewThread,
  ReviewVerdict,
  ViewerPermissions,
} from "../../types"

// --- raw shapes ------------------------------------------------------------------------------------------------------

/** An `Actor` interface value: a person, a bot, an app or an organization. */
export interface RawActor {
  __typename?: string | null
  login?: string | null
  name?: string | null
  avatarUrl?: string | null
}

export interface RawLabel {
  name?: string | null
  color?: string | null
  description?: string | null
}

/** The fields of `PrSummary`, before mapping. */
export interface RawSummary {
  number?: number | null
  title?: string | null
  url?: string | null
  state?: string | null
  isDraft?: boolean | null
  author?: RawActor | null
  headRefName?: string | null
  baseRefName?: string | null
  headRefOid?: string | null
  headRepository?: { nameWithOwner?: string | null } | null
  isCrossRepository?: boolean | null
  createdAt?: string | null
  updatedAt?: string | null
  closedAt?: string | null
  mergedAt?: string | null
  additions?: number | null
  deletions?: number | null
  changedFiles?: number | null
  comments?: { totalCount?: number | null } | null
  reviewThreads?: { totalCount?: number | null } | null
  labels?: { nodes?: readonly (RawLabel | null)[] | null } | null
  commits?: {
    totalCount?: number | null
    nodes?: readonly ({ commit?: { statusCheckRollup?: { state?: string | null } | null } | null } | null)[] | null
  } | null
  reviewDecision?: string | null
  mergeable?: string | null
}

/** The repository settings `PrDetail` needs. */
export interface RawRepository {
  url?: string | null
  isPrivate?: boolean | null
  defaultBranchRef?: { name?: string | null } | null
  mergeCommitAllowed?: boolean | null
  squashMergeAllowed?: boolean | null
  rebaseMergeAllowed?: boolean | null
  deleteBranchOnMerge?: boolean | null
  viewerPermission?: string | null
}

/** A requested reviewer, which is a user, a bot or a team. */
export interface RawRequestedReviewer extends RawActor {
  slug?: string | null
}

export interface RawRequestedReviewerEntry {
  requestedReviewer?: RawRequestedReviewer | null
}

/** The latest opinionated review of one person. */
export interface RawLatestReview {
  state?: string | null
  author?: RawActor | null
  commit?: { oid?: string | null } | null
}

/** The fields of `PrDetail`, before mapping. */
export interface RawDetail extends RawSummary {
  id?: string | null
  body?: string | null
  maintainerCanModify?: boolean | null
  headRef?: { id?: string | null } | null
  headRepository?: { nameWithOwner?: string | null; viewerPermission?: string | null } | null
  autoMergeRequest?: { mergeMethod?: string | null } | null
  reviewRequests?: { nodes?: readonly (RawRequestedReviewerEntry | null)[] | null } | null
  latestReviews?: { nodes?: readonly (RawLatestReview | null)[] | null } | null
  viewerCanUpdate?: boolean | null
  viewerCanUpdateBranch?: boolean | null
  viewerCanMergeAsAdmin?: boolean | null
  viewerCanDeleteHeadRef?: boolean | null
  viewerDidAuthor?: boolean | null
}

export interface RawReactionGroup {
  content?: string | null
  viewerHasReacted?: boolean | null
  reactors?: { totalCount?: number | null } | null
}

export interface RawPageInfo {
  hasNextPage?: boolean | null
  endCursor?: string | null
}

/** An issue comment, a review or one comment of a review thread; the fields they share. */
export interface RawComment {
  id?: string | null
  databaseId?: number | null
  body?: string | null
  createdAt?: string | null
  submittedAt?: string | null
  lastEditedAt?: string | null
  url?: string | null
  viewerCanUpdate?: boolean | null
  author?: RawActor | null
  reactionGroups?: readonly (RawReactionGroup | null)[] | null
  state?: string | null
  commit?: { oid?: string | null } | null
  diffHunk?: string | null
}

export interface RawThread {
  id?: string | null
  path?: string | null
  line?: number | null
  startLine?: number | null
  diffSide?: string | null
  isResolved?: boolean | null
  isOutdated?: boolean | null
  viewerCanResolve?: boolean | null
  viewerCanReply?: boolean | null
  comments?: {
    pageInfo?: RawPageInfo | null
    nodes?: readonly (RawComment | null)[] | null
  } | null
}

/** One author of one commit: a git identity, with a GitHub account when the email matched one. */
export interface RawCommitAuthor {
  name?: string | null
  avatarUrl?: string | null
  user?: { login?: string | null } | null
}

/** One commit of the pull request, as the activity read returns it. */
export interface RawCommit {
  oid?: string | null
  messageHeadline?: string | null
  message?: string | null
  committedDate?: string | null
  url?: string | null
  authors?: { nodes?: readonly (RawCommitAuthor | null)[] | null } | null
  statusCheckRollup?: { state?: string | null } | null
}

/** The conversation of one pull request. */
export interface RawActivity {
  comments?: { pageInfo?: RawPageInfo | null; nodes?: readonly (RawComment | null)[] | null } | null
  reviews?: { pageInfo?: RawPageInfo | null; nodes?: readonly (RawComment | null)[] | null } | null
  reviewThreads?: { pageInfo?: RawPageInfo | null; nodes?: readonly (RawThread | null)[] | null } | null
  commits?: { pageInfo?: RawPageInfo | null; nodes?: readonly ({ commit?: RawCommit | null } | null)[] | null } | null
}

/** A `CheckRun` or a `StatusContext`. */
export interface RawCheckContext {
  __typename?: string | null
  name?: string | null
  context?: string | null
  status?: string | null
  conclusion?: string | null
  state?: string | null
  detailsUrl?: string | null
  targetUrl?: string | null
  startedAt?: string | null
  completedAt?: string | null
  createdAt?: string | null
  isRequired?: boolean | null
  checkSuite?: { workflowRun?: { workflow?: { name?: string | null } | null } | null } | null
}

// --- primitives ------------------------------------------------------------------------------------------------------

/** A person or bot, or null for a deleted account. `[stated]` bots carry `isBot`. */
export function toActor(raw: RawActor | null | undefined): Actor | null {
  const login = raw?.login?.trim()
  if (raw === null || raw === undefined || login === undefined || login.length === 0) return null
  return {
    login,
    name: raw.name?.trim() || null,
    avatarUrl: raw.avatarUrl ?? null,
    ...(raw.__typename === "Bot" ? { isBot: true } : {}),
  }
}

/** `OPEN`/`CLOSED`/`MERGED` as the model spells them. */
export function toPrState(raw: string | null | undefined): PrState {
  switch (raw?.trim().toUpperCase()) {
    case "CLOSED":
      return "closed"
    case "MERGED":
      return "merged"
    default:
      return "open"
  }
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/** GitHub's rollup enum as the badge state. */
export function toChecksState(raw: string | null | undefined): ChecksState {
  switch (raw?.trim().toUpperCase()) {
    case "SUCCESS":
      return "passing"
    case "FAILURE":
    case "ERROR":
      return "failing"
    case "PENDING":
    case "EXPECTED":
      return "pending"
    default:
      return "none"
  }
}

/** `reviewDecision` as the model spells it; anything else is no decision. */
export function toReviewDecision(raw: string | null | undefined): ReviewDecision {
  switch (raw?.trim().toUpperCase()) {
    case "APPROVED":
      return "approved"
    case "CHANGES_REQUESTED":
      return "changes_requested"
    case "REVIEW_REQUIRED":
      return "review_required"
    default:
      return null
  }
}

/** `mergeable` as the model spells it. */
export function toMergeability(raw: string | null | undefined): Mergeability {
  switch (raw?.trim().toUpperCase()) {
    case "MERGEABLE":
      return "mergeable"
    case "CONFLICTING":
      return "conflicting"
    default:
      return "unknown"
  }
}

/** A merge method the repository allows, or null. */
export function toMergeMethod(raw: string | null | undefined): MergeMethod | null {
  switch (raw?.trim().toUpperCase()) {
    case "MERGE":
      return "merge"
    case "SQUASH":
      return "squash"
    case "REBASE":
      return "rebase"
    default:
      return null
  }
}

/** A review state as the verdict the rows show. */
export function toReviewVerdict(raw: string | null | undefined): ReviewVerdict {
  switch (raw?.trim().toUpperCase()) {
    case "APPROVED":
      return "approved"
    case "CHANGES_REQUESTED":
      return "changes_requested"
    case "DISMISSED":
      return "dismissed"
    case "PENDING":
      return "pending"
    default:
      return "commented"
  }
}

/** The eight reaction kinds, in GitHub's order. */
export const REACTION_CONTENTS: readonly ReactionContent[] = [
  "THUMBS_UP",
  "THUMBS_DOWN",
  "LAUGH",
  "HOORAY",
  "CONFUSED",
  "HEART",
  "ROCKET",
  "EYES",
]

function isReactionContent(value: string): value is ReactionContent {
  return (REACTION_CONTENTS as readonly string[]).includes(value)
}

/** Only the kinds somebody used: a zero count with no viewer reaction says nothing. */
export function toReactions(groups: readonly (RawReactionGroup | null)[] | null | undefined): Reaction[] {
  return (groups ?? []).flatMap((group) => {
    const content = group?.content?.trim()
    if (group === null || group === undefined || content === undefined || !isReactionContent(content)) return []
    const count = group.reactors?.totalCount ?? 0
    if (count <= 0 && group.viewerHasReacted !== true) return []
    return [{ content, count, viewerReacted: group.viewerHasReacted === true }]
  })
}

function toLabel(raw: RawLabel | null | undefined): Label | null {
  const name = raw?.name?.trim()
  if (raw === null || raw === undefined || name === undefined || name.length === 0) return null
  return { name, color: raw.color?.trim() ?? "", description: raw.description ?? null }
}

/** Labels, newest first as the host returned them; a label without a name is dropped. */
export function toLabels(raw: { nodes?: readonly (RawLabel | null)[] | null } | null | undefined): Label[] {
  return (raw?.nodes ?? []).flatMap((node) => {
    const label = toLabel(node)
    return label === null ? [] : [label]
  })
}

// --- summaries -------------------------------------------------------------------------------------------------------

/** The GraphQL pull request as a `PrSummary`, keyed by the pull request it was asked for. */
export function toSummary(key: PrKey, raw: RawSummary): PrSummary {
  const rollup = raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
  return {
    host: key.host,
    repository: key.repository,
    number: typeof raw.number === "number" ? raw.number : key.number,
    url: raw.url?.trim() || prUrl(key),
    title: raw.title?.trim() ?? "",
    state: toPrState(raw.state),
    isDraft: raw.isDraft === true,
    author: toActor(raw.author),
    headBranch: raw.headRefName?.trim() ?? "",
    baseBranch: raw.baseRefName?.trim() ?? "",
    headSha: raw.headRefOid?.trim() ?? "",
    headRepository: raw.headRepository?.nameWithOwner?.toLowerCase() ?? null,
    isCrossRepository: raw.isCrossRepository === true,
    createdAt: raw.createdAt ?? "",
    updatedAt: raw.updatedAt ?? "",
    closedAt: raw.closedAt ?? null,
    mergedAt: raw.mergedAt ?? null,
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    changedFiles: raw.changedFiles ?? 0,
    commentCount: (raw.comments?.totalCount ?? 0) + (raw.reviewThreads?.totalCount ?? 0),
    labels: toLabels(raw.labels),
    checks: toChecksState(rollup),
    reviewDecision: toReviewDecision(raw.reviewDecision),
    mergeability: toMergeability(raw.mergeable),
  }
}

// --- detail ----------------------------------------------------------------------------------------------------------

const WRITE_PERMISSIONS: readonly string[] = ["ADMIN", "MAINTAIN", "WRITE"]

function canWrite(permission: string | null | undefined): boolean {
  return permission !== null && permission !== undefined && WRITE_PERMISSIONS.includes(permission.trim().toUpperCase())
}

/** What the signed-in user may do. A missing flag counts as allowed; the host refuses if it disagrees. */
export function toViewerPermissions(input: {
  login: string | null
  repositoryPermission: string | null | undefined
  headPermission: string | null | undefined
  raw: RawDetail
}): ViewerPermissions {
  const isAuthor = input.raw.viewerDidAuthor === true
  const canMerge = input.raw.viewerCanMergeAsAdmin === true || canWrite(input.repositoryPermission)
  const canWriteHead = canWrite(input.headPermission)
  return {
    login: input.login,
    canMerge,
    canClose: canMerge,
    canReopen: canMerge,
    canEdit: input.raw.viewerCanUpdate === true,
    canComment: input.login !== null,
    canReview: input.login !== null,
    canApprove: input.login !== null && !isAuthor,
    canLabel: canMerge,
    canRequestReviewers: canMerge,
    canUpdateBranch: input.raw.viewerCanUpdateBranch === true,
    canDeleteBranch:
      typeof input.raw.viewerCanDeleteHeadRef === "boolean" ? input.raw.viewerCanDeleteHeadRef : canWriteHead,
    isAuthor,
  }
}

/** The people the review is asked of and the people who reviewed. Verdicts given on an older head are stale. */
export function toReviewers(input: {
  requested?: readonly (RawRequestedReviewerEntry | null)[] | null
  latest?: readonly (RawLatestReview | null)[] | null
  headSha: string
}): Reviewer[] {
  const reviewers = new Map<string, Reviewer>()
  for (const entry of input.requested ?? []) {
    const raw = entry?.requestedReviewer
    if (raw === null || raw === undefined) continue
    const team = raw.slug?.trim()
    const login = raw.login?.trim()
    const id = team !== undefined && team.length > 0 ? team : login
    if (id === undefined || id.length === 0) continue
    const isTeam = team !== undefined && team.length > 0
    reviewers.set(`${isTeam ? "team" : "user"}:${id.toLowerCase()}`, {
      actor: { login: id, name: raw.name?.trim() || null, avatarUrl: raw.avatarUrl ?? null },
      verdict: null,
      stale: false,
      requested: true,
      id,
      kind: isTeam ? "team" : "user",
    })
  }
  for (const review of input.latest ?? []) {
    const actor = toActor(review?.author)
    if (actor === null) continue
    const verdict = toReviewVerdict(review?.state)
    const stale = typeof review?.commit?.oid === "string" && review.commit.oid !== input.headSha
    const slot = `user:${actor.login.toLowerCase()}`
    const known = reviewers.get(slot)
    if (known === undefined) {
      reviewers.set(slot, { actor, verdict, stale, requested: false, id: actor.login, kind: "user" })
    } else {
      known.verdict = verdict
      known.stale = stale
      known.actor = {
        ...known.actor,
        name: known.actor.name ?? actor.name,
        avatarUrl: known.actor.avatarUrl ?? actor.avatarUrl,
      }
    }
  }
  return [...reviewers.values()]
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/** Everything `PrDetail` holds, from one detail read plus the comparison and the viewer's login. */
export function toDetail(input: {
  key: PrKey
  raw: RawDetail
  repository: RawRepository
  viewer: string | null
  behindBy: number | null
  fetchedAt: string
}): PrDetail {
  const summary = toSummary(input.key, input.raw)
  const allowed: MergeMethod[] = []
  if (input.repository.mergeCommitAllowed === true) allowed.push("merge")
  if (input.repository.squashMergeAllowed === true) allowed.push("squash")
  if (input.repository.rebaseMergeAllowed === true) allowed.push("rebase")
  return {
    ...summary,
    id: input.raw.id?.trim() ?? "",
    body: input.raw.body ?? "",
    isPrivate: input.repository.isPrivate === true,
    repositoryUrl: input.repository.url?.trim() || `https://${input.key.host}/${input.key.repository}`,
    defaultBranch: input.repository.defaultBranchRef?.name?.trim() ?? "",
    behindBy: input.behindBy,
    autoMergeEnabled: input.raw.autoMergeRequest !== null && input.raw.autoMergeRequest !== undefined,
    autoMergeMethod: toMergeMethod(input.raw.autoMergeRequest?.mergeMethod),
    maintainerCanModify:
      typeof input.raw.maintainerCanModify === "boolean" ? input.raw.maintainerCanModify : null,
    allowedMergeMethods: allowed,
    deleteBranchOnMerge: input.repository.deleteBranchOnMerge === true,
    headBranchExists: input.raw.headRef?.id !== null && input.raw.headRef?.id !== undefined,
    reviewers: toReviewers({
      requested: input.raw.reviewRequests?.nodes,
      latest: input.raw.latestReviews?.nodes,
      headSha: summary.headSha,
    }),
    commitCount: input.raw.commits?.totalCount ?? 0,
    viewer: toViewerPermissions({
      login: input.viewer,
      repositoryPermission: input.repository.viewerPermission,
      headPermission: input.raw.headRepository?.viewerPermission,
      raw: input.raw,
    }),
    fetchedAt: input.fetchedAt,
  }
}

// --- checks ----------------------------------------------------------------------------------------------------------

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/** One `CheckRun`/`StatusContext` conclusion as the check row shows it. */
export function toCheckStatus(raw: RawCheckContext): CheckStatus {
  if (raw.__typename === "StatusContext") {
    switch (raw.state?.trim().toUpperCase()) {
      case "SUCCESS":
        return "passed"
      case "FAILURE":
      case "ERROR":
        return "failed"
      case "EXPECTED":
      case "PENDING":
      default:
        return "running"
    }
  }
  const status = raw.status?.trim().toUpperCase()
  if (status !== undefined && status !== "COMPLETED" && status.length > 0) return "running"
  switch (raw.conclusion?.trim().toUpperCase()) {
    case "ACTION_REQUIRED":
      return "awaiting"
    case "SUCCESS":
      return "passed"
    case "FAILURE":
    case "TIMED_OUT":
    case "ERROR":
    case "STARTUP_FAILURE":
      return "failed"
    case "CANCELLED":
      return "cancelled"
    case "SKIPPED":
      return "skipped"
    default:
      return "neutral"
  }
}

function toCheck(raw: RawCheckContext, index: number): Check {
  const kind = raw.__typename === "StatusContext" ? "StatusContext" : "CheckRun"
  const name = raw.name?.trim() || raw.context?.trim() || `check ${index + 1}`
  const workflow = raw.checkSuite?.workflowRun?.workflow?.name?.trim()
  return {
    id: `${kind}:${name}`,
    name,
    status: toCheckStatus(raw),
    url: raw.detailsUrl?.trim() || raw.targetUrl?.trim() || null,
    ...(workflow === undefined || workflow.length === 0 ? {} : { workflow }),
    required: raw.isRequired === true,
    startedAt: raw.startedAt ?? raw.createdAt ?? null,
    completedAt: raw.completedAt ?? null,
  }
}

function checkRank(check: Check): number {
  if (check.status === "failed") return 0
  if (check.status === "running" || check.status === "awaiting") return 1
  return 2
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-core/src/server/pullRequestChecks.ts
/**
 * The head commit's checks, sorted the way the panel lists them: failures first, then the ones still to finish, then
 * the rest, each group by name.
 */
export function toChecksSummary(
  raw: readonly (RawCheckContext | null)[] | null | undefined,
  workflowApprovalsRequired: number,
): ChecksSummary {
  const checks = (raw ?? []).flatMap((context, index) => (context === null ? [] : [toCheck(context, index)]))
  checks.sort((left, right) => checkRank(left) - checkRank(right) || left.name.localeCompare(right.name))
  const failed = checks.filter((check) => check.status === "failed").length
  const pending = checks.filter((check) => check.status === "running" || check.status === "awaiting").length
  const passed = checks.filter((check) => check.status === "passed").length
  return {
    state: failed > 0 ? "failing" : pending > 0 ? "pending" : checks.length > 0 ? "passing" : "none",
    total: checks.length,
    passed,
    failed,
    pending,
    checks,
    workflowApprovalsRequired,
  }
}

// --- activity --------------------------------------------------------------------------------------------------------

/** A comment, review body or thread comment in the model's shape. */
export function toComment(
  raw: RawComment,
  kind: PrComment["kind"],
  extra: { verdict?: ReviewVerdict; commitSha?: string | null } = {},
): PrComment {
  const createdAt = kind === "review" ? raw.submittedAt ?? raw.createdAt ?? "" : raw.createdAt ?? ""
  return {
    id: raw.id?.trim() ?? "",
    databaseId: typeof raw.databaseId === "number" ? raw.databaseId : null,
    kind,
    author: toActor(raw.author),
    body: raw.body ?? "",
    createdAt,
    updatedAt: raw.lastEditedAt ?? null,
    url: raw.url?.trim() ?? "",
    reactions: toReactions(raw.reactionGroups),
    viewerCanEdit: raw.viewerCanUpdate === true,
    ...(extra.verdict === undefined ? {} : { verdict: extra.verdict }),
    ...(extra.commitSha === undefined ? {} : { commitSha: extra.commitSha }),
  }
}

/** The last `count` lines of a hunk, which is what a thread row has room for. */
export function lastLines(text: string | null | undefined, count: number): string | null {
  const value = text?.replace(/\r\n/g, "\n").replace(/\s+$/, "")
  if (value === undefined || value.length === 0) return null
  const lines = value.split("\n")
  return lines.slice(Math.max(0, lines.length - count)).join("\n")
}

function toThread(raw: RawThread): ReviewThread {
  const comments = (raw.comments?.nodes ?? []).flatMap((comment) =>
    comment === null ? [] : [toComment(comment, "review-comment")],
  )
  return {
    id: raw.id?.trim() ?? "",
    path: raw.path?.trim() ?? "",
    line: typeof raw.line === "number" ? raw.line : null,
    startLine: typeof raw.startLine === "number" ? raw.startLine : null,
    side: raw.diffSide?.trim().toUpperCase() === "LEFT" ? "LEFT" : "RIGHT",
    isResolved: raw.isResolved === true,
    isOutdated: raw.isOutdated === true,
    viewerCanResolve: raw.viewerCanResolve === true,
    viewerCanReply: raw.viewerCanReply === true,
    diffHunk: lastLines(raw.comments?.nodes?.[0]?.diffHunk, 4),
    comments,
  }
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/** A commit row; a commit signed with an address GitHub cannot link keeps its git name as the author. */
function toCommit(raw: RawCommit): PrCommit {
  const person = raw.authors?.nodes?.[0]
  const name = person?.name?.trim() || null
  // T3's `toGraphqlCommitActor`: the login is the linked account, else the git name, so an unlinked commit is not
  // blank.
  const login = person?.user?.login?.trim() || name
  const message = raw.message ?? ""
  return {
    sha: raw.oid?.trim() ?? "",
    headline: raw.messageHeadline?.trim() || message.split("\n")[0] || "",
    message,
    author: login === null ? null : { login, name, avatarUrl: person?.avatarUrl ?? null },
    committedAt: raw.committedDate ?? "",
    url: raw.url?.trim() ?? "",
    checks: toChecksState(raw.statusCheckRollup?.state),
  }
}

/** The whole conversation in the model's shape. Two comment sources are merged and ordered oldest first. */
export function toActivity(input: { key: PrKey; raw: RawActivity; fetchedAt: string }): PrActivity {
  const issueComments = (input.raw.comments?.nodes ?? []).flatMap((comment) =>
    comment === null ? [] : [toComment(comment, "issue")],
  )
  const reviews = (input.raw.reviews?.nodes ?? []).flatMap((review) => {
    if (review === null) return []
    const body = review.body?.trim() ?? ""
    const verdict = toReviewVerdict(review.state)
    // An empty "commented" review is the approval-less submission GitHub records when only inline comments exist.
    if (body.length === 0 && verdict === "commented") return []
    return [toComment(review, "review", { verdict, commitSha: review.commit?.oid ?? null })]
  })
  const comments = [...issueComments, ...reviews].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  const threads = (input.raw.reviewThreads?.nodes ?? []).flatMap((thread) =>
    thread === null ? [] : [toThread(thread)],
  )
  const commits = (input.raw.commits?.nodes ?? []).flatMap((entry) =>
    entry?.commit === null || entry?.commit === undefined ? [] : [toCommit(entry.commit)],
  )
  const pages = [
    input.raw.comments?.pageInfo,
    input.raw.reviews?.pageInfo,
    input.raw.reviewThreads?.pageInfo,
    input.raw.commits?.pageInfo,
    ...(input.raw.reviewThreads?.nodes ?? []).map((thread) => thread?.comments?.pageInfo),
  ]
  return {
    key: input.key,
    comments,
    threads,
    commits,
    truncated: pages.some((page) => page?.hasNextPage === true),
    fetchedAt: input.fetchedAt,
  }
}
