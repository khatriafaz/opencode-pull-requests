/**
 * Data model shared by the server part and the GUI part. Plain JSON types only: no imports, no classes.
 *
 * The shapes follow T3 Code's pull request contracts (packages/contracts/src/pullRequest.ts and
 * threadPullRequest.ts at commit ea9bf204, MIT, Copyright (c) 2026 T3 Tools Inc.), trimmed to GitHub. See NOTICE.md.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------------------------------------------------

/** Identity of a pull request. `host` and `repository` are lower-case. `repository` is `owner/name`. */
export interface PrKey {
  host: string
  repository: string
  number: number
}

/** A GitHub repository a directory points at. */
export interface RepoRef {
  host: string
  /** `owner/name`, lower-case. */
  repository: string
  /** Name of the git remote it came from, e.g. `origin`. */
  remote: string
  /** Browser URL of the repository. */
  webUrl: string
}

export type PrState = "open" | "closed" | "merged"
/** What the UI shows: draft wins over open. */
export type PrDisplayState = "open" | "draft" | "closed" | "merged"

export type ChecksState = "pending" | "passing" | "failing" | "none"
export type ReviewDecision = "approved" | "changes_requested" | "review_required" | null
export type Mergeability = "mergeable" | "conflicting" | "unknown"
export type MergeMethod = "merge" | "squash" | "rebase"
export type UpdateMethod = "merge" | "rebase"

export interface Actor {
  login: string
  name: string | null
  avatarUrl: string | null
  isBot?: boolean
}

export interface Label {
  name: string
  /** Hex colour without `#`. */
  color: string
  description?: string | null
}

// ---------------------------------------------------------------------------------------------------------------------
// Session links
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Why a pull request is linked to a session.
 * - manual: the user linked it.
 * - created: opened from this session (a tool, `gh pr create` in the shell, or found on the session's branch).
 * - agent: the agent linked it with a tool, or started watching it.
 * - stack / stack-dismissed: reserved for stacks; `stack-dismissed` is a tombstone that readers hide.
 */
export type LinkSource = "manual" | "created" | "agent" | "stack" | "stack-dismissed"

/** The pull request's state as of the last sync. */
export interface LinkSnapshot {
  state: PrState
  title: string
  headBranch: string
  baseBranch: string
  isDraft: boolean
  /** ISO time the pull request last changed on the host. */
  updatedAt: string | null
  /** ISO time of this sync. */
  syncedAt: string
  closedAt?: string | null
  mergedAt?: string | null
  author?: Actor | null
  checks?: ChecksState
  reviewDecision?: ReviewDecision
  mergeability?: Mergeability
  additions?: number
  deletions?: number
  headSha?: string
}

/** What a watch last told the agent, so the same thing is not reported twice. */
export interface WatchFingerprint {
  state: PrState
  headSha: string
  checks: ChecksState
  mergeability: Mergeability
  /** Comments plus review comments plus reviews. */
  remarks: number
  /** ISO time of the newest comment or review. */
  newestRemarkAt: string | null
}

export type WatchUntil = "checks" | "merged"

export interface Watch {
  until: WatchUntil
  startedAt: string
  /** Null until the first read. */
  fingerprint: WatchFingerprint | null
  /** Times the agent was woken only because of comments. The watch ends at 10. */
  commentWakes: number
  /** Consecutive failed reads. The watch ends at 8. */
  failures: number
  /** ISO time the head was first read without any check. Null once a check showed up or the agent was told. */
  checksAwaitedSince?: string | null
}

export interface PrLink extends PrKey {
  url: string
  source: LinkSource
  /** ISO time. */
  linkedAt: string
  snapshot: LinkSnapshot | null
  watch?: Watch
}

/** What `linksGet` returns for a session. */
export interface SessionLinks {
  sessionID: string
  /** Visible links only (no tombstones), in display order. */
  links: PrLink[]
  /** The link the UI treats as current, or null. Derived, never stored. */
  primary: PrKey | null
  /** Aggregate state for a badge, or null with no links. */
  aggregate: PrDisplayState | null
  /** The repository of the session's directory, or null when it is not a GitHub checkout. */
  repo: RepoRef | null
  /** The session directory's current branch. */
  branch: string | null
  /** ISO time of the newest snapshot sync. */
  syncedAt: string | null
}

/** A session a pull request is linked to. */
export interface LinkedSession {
  sessionID: string
  title: string | null
  source: LinkSource
}

// ---------------------------------------------------------------------------------------------------------------------
// Pull request reads
// ---------------------------------------------------------------------------------------------------------------------

export type CheckStatus = "running" | "awaiting" | "passed" | "failed" | "cancelled" | "skipped" | "neutral"

export interface Check {
  id: string
  name: string
  status: CheckStatus
  /** Browser URL of the check's details, if any. */
  url: string | null
  /** Workflow name for GitHub Actions checks. */
  workflow?: string | null
  required?: boolean
  startedAt?: string | null
  completedAt?: string | null
}

export interface ChecksSummary {
  state: ChecksState
  total: number
  passed: number
  failed: number
  pending: number
  checks: Check[]
  /** Workflow runs waiting for a maintainer to approve them (fork pull requests). */
  workflowApprovalsRequired: number
}

export type ReviewVerdict = "approved" | "changes_requested" | "commented" | "dismissed" | "pending"

export interface Reviewer {
  actor: Actor
  /** Null while only requested. */
  verdict: ReviewVerdict | null
  /** The verdict was given on an older head. */
  stale: boolean
  /** A review is currently requested from them. */
  requested: boolean
  /** User login or team slug, used to request or remove them (REST `requested_reviewers`). */
  id?: string
  kind?: "user" | "team"
}

/** What the signed-in user may do. Unknown counts as allowed; the host then refuses. */
export interface ViewerPermissions {
  login: string | null
  canMerge: boolean
  canClose: boolean
  canReopen: boolean
  canEdit: boolean
  canComment: boolean
  canReview: boolean
  canApprove: boolean
  canLabel: boolean
  canRequestReviewers: boolean
  canUpdateBranch: boolean
  canDeleteBranch: boolean
  isAuthor: boolean
}

/** List row and link snapshot source. */
export interface PrSummary extends PrKey {
  url: string
  title: string
  state: PrState
  isDraft: boolean
  author: Actor | null
  headBranch: string
  baseBranch: string
  headSha: string
  /** `owner/name` of the head repository; differs from `repository` for forks. */
  headRepository: string | null
  isCrossRepository: boolean
  createdAt: string
  updatedAt: string
  closedAt: string | null
  mergedAt: string | null
  additions: number
  deletions: number
  changedFiles: number
  commentCount: number
  labels: Label[]
  checks: ChecksState
  reviewDecision: ReviewDecision
  mergeability: Mergeability
}

export interface PrDetail extends PrSummary {
  /** GraphQL node id. */
  id: string
  /** Markdown. */
  body: string
  isPrivate: boolean
  repositoryUrl: string
  defaultBranch: string
  /** Commits the head is behind the base, or null when unknown. */
  behindBy: number | null
  autoMergeEnabled: boolean
  autoMergeMethod: MergeMethod | null
  maintainerCanModify: boolean | null
  allowedMergeMethods: MergeMethod[]
  /** The repository deletes head branches on merge. */
  deleteBranchOnMerge: boolean
  /** The head branch still exists. */
  headBranchExists: boolean
  reviewers: Reviewer[]
  commitCount: number
  viewer: ViewerPermissions
  /** ISO time this was read from the host. */
  fetchedAt: string
}

export type ReactionContent = "THUMBS_UP" | "THUMBS_DOWN" | "LAUGH" | "HOORAY" | "CONFUSED" | "HEART" | "ROCKET" | "EYES"

export interface Reaction {
  content: ReactionContent
  count: number
  viewerReacted: boolean
}

export type CommentKind = "issue" | "review" | "review-comment"

/** A conversation comment, a review body, or one comment in a review thread. */
export interface PrComment {
  /** GraphQL node id. */
  id: string
  /** REST database id, used in host anchors. */
  databaseId: number | null
  kind: CommentKind
  author: Actor | null
  /** Markdown. */
  body: string
  createdAt: string
  updatedAt: string | null
  url: string
  reactions: Reaction[]
  viewerCanEdit: boolean
  /** For `kind: "review"`. */
  verdict?: ReviewVerdict
  /** For `kind: "review"`: the commit the review was made on. */
  commitSha?: string | null
}

export interface ReviewThread {
  /** GraphQL node id. */
  id: string
  path: string
  /** Line in the new file, or null for file-level and outdated threads. */
  line: number | null
  startLine: number | null
  side: "LEFT" | "RIGHT"
  isResolved: boolean
  isOutdated: boolean
  viewerCanResolve: boolean
  viewerCanReply: boolean
  /** The last lines of the hunk the thread is on. */
  diffHunk: string | null
  comments: PrComment[]
}

export interface PrCommit {
  sha: string
  /** First line of the message. */
  headline: string
  message: string
  author: Actor | null
  committedAt: string
  url: string
  checks?: ChecksState
}

/** Everything the Summary comments section and the Timeline tab draw. */
export interface PrActivity {
  key: PrKey
  /** Conversation comments and review bodies, oldest first. */
  comments: PrComment[]
  threads: ReviewThread[]
  commits: PrCommit[]
  /** More exists on the host than was loaded. */
  truncated: boolean
  fetchedAt: string
}

/** Timeline rows. Exactly the six kinds T3 Code draws. */
export type TimelineEventKind = "opened" | "commit" | "comment" | "review" | "merged" | "closed"

export type DiffLineKind = "context" | "add" | "del"

export interface DiffLine {
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
  text: string
}

export interface DiffHunk {
  /** The `@@ -a,b +c,d @@ section` line. */
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export type DiffFileStatus = "added" | "removed" | "modified" | "renamed" | "copied"

export interface DiffFile {
  path: string
  previousPath: string | null
  status: DiffFileStatus
  additions: number
  deletions: number
  binary: boolean
  /** The host withheld the patch (too large). `hunks` is empty. */
  withheld: boolean
  hunks: DiffHunk[]
  /** Viewed state on the host. */
  viewed: boolean
}

export interface PrDiff {
  key: PrKey
  /** The commit this diff is for, or null for the whole pull request. */
  commit: string | null
  headSha: string
  files: DiffFile[]
  /** The diff was cut because it is too large. */
  truncated: boolean
  fetchedAt: string
}

export type ListState = "open" | "closed" | "merged" | "all"
export type ListInvolvement = "authored" | "reviewing" | "all"
export type ListSort = "updated" | "newest" | "oldest" | "largest" | "smallest"

export interface PrListQuery {
  state: ListState
  involvement: ListInvolvement
  /** Free text plus `label:`, `author:`, `draft:`, `review:`, `checks:` qualifiers. */
  text?: string
  /** Opaque cursor from the previous page. */
  cursor?: string | null
  limit?: number
}

export interface PrListPage {
  repo: RepoRef
  items: PrSummary[]
  nextCursor: string | null
  /** Login of the signed-in user. */
  viewer: string | null
}

export interface Candidate {
  /** User login or team slug for reviewers; name for labels. */
  id: string
  label: string
  detail?: string | null
  avatarUrl?: string | null
  color?: string | null
  kind?: "user" | "team"
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------------

/** The eleven actions of T3 Code's `PullRequestAction`. */
export type PrAction =
  | "merge"
  | "ready"
  | "draft"
  | "close"
  | "reopen"
  | "delete-branch"
  | "update-branch"
  | "enable-auto-merge"
  | "disable-auto-merge"
  | "revert"
  | "approve-workflows"

export interface RunActionInput {
  key: PrKey
  action: PrAction
  /** For merge and enable-auto-merge. */
  mergeMethod?: MergeMethod
  /** For update-branch. */
  updateMethod?: UpdateMethod
  /** Refuse when the head moved. Merges and auto-merge always send it. */
  expectedHeadSha?: string
}

export interface RunActionResult {
  ok: true
  /** For revert: the pull request that was opened. */
  url?: string
}

export type SubmitVerdict = "approve" | "request_changes" | "comment"

export interface ReviewDraftComment {
  /** Local id. */
  id: string
  path: string
  line: number
  startLine?: number | null
  side: "LEFT" | "RIGHT"
  body: string
}

export interface SubmitReviewInput {
  key: PrKey
  verdict: SubmitVerdict
  body: string
  comments: ReviewDraftComment[]
  expectedHeadSha: string
}

export type CheckoutMode = "local" | "worktree"

export interface CheckoutResult {
  /** Directory the branch is checked out in. */
  directory: string
  branch: string
  mode: CheckoutMode
}

export type HandoffKind = "ask" | "explain" | "fix-findings" | "fix-finding" | "fix-check" | "resolve-conflicts"

export interface HandoffInput {
  key: PrKey
  kind: HandoffKind
  /** For fix-finding: the comment or thread. For fix-check: the check name. */
  finding?: { path?: string | null; line?: number | null; author?: string | null; body: string; url?: string | null }
  checkName?: string
}

export interface HandoffResult {
  /** Prompt text for the agent. */
  prompt: string
  /** Short title for a new session. */
  title: string
}

// ---------------------------------------------------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------------------------------------------------

export type Unavailable =
  /** Not a git repository, or no GitHub remote. */
  | "no-repository"
  /** No token: `GH_TOKEN`/`GITHUB_TOKEN` unset and `gh` missing or signed out. */
  | "not-authenticated"
  | "rate-limited"
  | "network"

export interface Status {
  repo: RepoRef | null
  branch: string | null
  authenticated: boolean
  /** Where the token came from. */
  credential: "env" | "gh" | null
  viewer: string | null
  unavailable: Unavailable | null
  message: string | null
}
