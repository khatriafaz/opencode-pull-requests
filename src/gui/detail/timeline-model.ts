import type { Actor, PrActivity, PrComment, PrCommit, PrDetail, ReviewDraftComment, ReviewThread } from "../../types"

/**
 * Pure model behind the Timeline tab: the six event kinds T3 Code draws, their order, the folding of adjacent rows and
 * the counts in the tab's top bar. No Solid, DOM or plugin imports, so every rule here is unit-tested directly.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts
 * (buildPullRequestTimeline, groupPullRequestTimelineConversations).
 */

/** One row of the conversation. `review` carries the threads that review started; `thread` is a thread on its own. */
export type TimelineEvent =
  | { kind: "opened"; at: string; actor: Actor | null }
  | { kind: "commit"; at: string; commit: PrCommit }
  | { kind: "comment"; at: string; comment: PrComment }
  | { kind: "review"; at: string; review: PrComment; threads: ReviewThread[] }
  | { kind: "thread"; at: string; thread: ReviewThread }
  | { kind: "merged"; at: string }
  | { kind: "closed"; at: string }

/** A folded run of adjacent comments, or a run of adjacent commits, becomes one row. */
export type TimelineRow =
  | { kind: "event"; id: string; event: TimelineEvent }
  | { kind: "group"; id: string; events: TimelineEvent[]; comments: number; authors: number }
  | { kind: "commits"; id: string; commits: PrCommit[] }

/** A review's verdict as the Timeline words it: lower-case, as T3 Code prints it. */
export type ReviewOutcome = "approved" | "changes_requested" | "commented" | "dismissed"

/** The smallest run of adjacent plain comments that folds into one "N comments" row (T3 Code folds every run). */
export const GROUP_MIN = 3
/** The smallest run of adjacent commits that folds into one commits row. */
export const COMMIT_RUN_MIN = 2
/**
 * A thread is attached to a review of the same author whose body was posted at most this long before the thread's first
 * comment. GitHub creates a review's line comments with the review itself; the window absorbs clock and rounding skew.
 */
const THREAD_REVIEW_WINDOW_MS = 5 * 60_000

/** Milliseconds for an ISO time, or 0 when it cannot be read, so an unknown time sorts to the oldest end. */
function instant(at: string): number {
  const millis = Date.parse(at)
  return Number.isNaN(millis) ? 0 : millis
}

/** Sorts by instant, keeping the input order for equal times (Array.prototype.sort is stable). */
function byTime<T>(items: T[], at: (item: T) => string): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => instant(at(left.item)) - instant(at(right.item)) || left.index - right.index)
    .map((entry) => entry.item)
}

/** The first comment of a thread, which dates the thread. Undefined for a thread the host returned empty. */
function threadRoot(thread: ReviewThread): PrComment | undefined {
  if (thread.comments.length === 0) return undefined
  return byTime(thread.comments, (comment) => comment.createdAt)[0]
}

/** ISO time a thread starts at, or "" when it has no comments (an unknown time sorts to the oldest end). */
function threadAt(thread: ReviewThread): string {
  return threadRoot(thread)?.createdAt ?? ""
}

/** Whether two authors are the same person; a deleted author (null) only matches another deleted author. */
function sameAuthor(left: Actor | null, right: Actor | null): boolean {
  if (left === null || right === null) return left === right
  return left.login.toLowerCase() === right.login.toLowerCase()
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestReviewStore.ts
 * review verdicts, mapped onto the four words the Timeline prints.
 */
export function reviewOutcome(review: PrComment): ReviewOutcome {
  switch (review.verdict) {
    case "approved":
      return "approved"
    case "changes_requested":
      return "changes_requested"
    case "dismissed":
      return "dismissed"
    default:
      return "commented"
  }
}

/**
 * The review that started a thread: the latest review by the same author at or shortly before the thread's first
 * comment. T3 Code knows the link from its host model; GitHub only gives times, so this is the closest match.
 */
function reviewForThread(reviews: PrComment[], thread: ReviewThread): PrComment | undefined {
  const at = instant(threadAt(thread))
  let best: PrComment | undefined
  let bestAt = Number.NEGATIVE_INFINITY
  for (const review of reviews) {
    if (!sameAuthor(review.author, threadRoot(thread)?.author ?? null)) continue
    const reviewAt = instant(review.createdAt)
    if (reviewAt > at || at - reviewAt > THREAD_REVIEW_WINDOW_MS) continue
    if (reviewAt >= bestAt) {
      best = review
      bestAt = reviewAt
    }
  }
  return best
}

/**
 * The conversation oldest first: opened, commits, comments and reviews (each review with the threads it started), loose
 * threads, then merged or closed. A merged pull request never also gets a closed row.
 */
export function buildTimeline(detail: PrDetail, activity: PrActivity): TimelineEvent[] {
  const events: TimelineEvent[] = [{ kind: "opened", at: detail.createdAt, actor: detail.author }]
  for (const commit of activity.commits) events.push({ kind: "commit", at: commit.committedAt, commit })

  const reviews = activity.comments.filter((comment) => comment.kind === "review")
  const threads = byTime(activity.threads, threadAt)
  const startedBy = new Map<string, ReviewThread[]>()
  const attached = new Set<string>()
  for (const thread of threads) {
    const review = reviewForThread(reviews, thread)
    if (!review) continue
    attached.add(thread.id)
    const list = startedBy.get(review.id) ?? []
    list.push(thread)
    startedBy.set(review.id, list)
  }

  for (const comment of activity.comments) {
    if (comment.kind === "review") {
      events.push({ kind: "review", at: comment.createdAt, review: comment, threads: startedBy.get(comment.id) ?? [] })
    } else {
      events.push({ kind: "comment", at: comment.createdAt, comment })
    }
  }
  for (const thread of threads) {
    if (!attached.has(thread.id)) events.push({ kind: "thread", at: threadAt(thread), thread })
  }

  if (detail.mergedAt) events.push({ kind: "merged", at: detail.mergedAt })
  else if (detail.closedAt) events.push({ kind: "closed", at: detail.closedAt })

  return byTime(events, (event) => event.at)
}

/** The id an unfolded row keeps across re-renders: its event's own identity in the activity. */
export function timelineRowID(event: TimelineEvent): string {
  switch (event.kind) {
    case "opened":
    case "merged":
    case "closed":
      return `event:${event.kind}`
    case "commit":
      return `event:commit:${event.commit.sha}`
    case "comment":
      return `event:comment:${event.comment.id}`
    case "review":
      return `event:review:${event.review.id}`
    case "thread":
      return `event:thread:${event.thread.id}`
  }
}

/** The id a folded comment run keeps across re-renders: its chronologically oldest comment. */
function groupID(run: TimelineEvent[]): string {
  const oldest = byTime(run, (event) => event.at)[0]
  const first = oldest?.kind === "comment" ? oldest.comment.id : "unknown"
  return `group:${first}`
}

/** The id a folded commit run keeps across re-renders: its chronologically oldest commit. */
function commitsID(run: TimelineEvent[]): string {
  const oldest = byTime(run, (event) => event.at)[0]
  const sha = oldest?.kind === "commit" ? oldest.commit.sha : "unknown"
  return `commits:${sha}`
}

/** How many different people wrote the comments of a run. */
function authorCount(run: TimelineEvent[]): number {
  const logins = new Set<string>()
  for (const event of run) {
    const login = event.kind === "comment" ? event.comment.author?.login : undefined
    if (login) logins.add(login.toLowerCase())
  }
  return logins.size
}

/**
 * Folds runs of adjacent rows after ordering: three or more plain comments become one "N comments / N authors" row
 * (T3 Code's conversation folding) and two or more commits become one commits row. Reviews, threads and lifecycle rows
 * always keep their own row.
 */
export function foldTimeline(events: TimelineEvent[], order: "newest" | "oldest"): TimelineRow[] {
  const ascending = byTime(events, (event) => event.at)
  const ordered = order === "oldest" ? ascending : ascending.slice().reverse()
  const rows: TimelineRow[] = []
  let index = 0
  while (index < ordered.length) {
    const event = ordered[index]!
    if (event.kind === "comment") {
      let end = index + 1
      while (end < ordered.length && ordered[end]!.kind === "comment") end += 1
      const run = ordered.slice(index, end)
      if (run.length >= GROUP_MIN) {
        rows.push({ kind: "group", id: groupID(run), events: run, comments: run.length, authors: authorCount(run) })
      } else {
        for (const item of run) rows.push({ kind: "event", id: timelineRowID(item), event: item })
      }
      index = end
      continue
    }
    if (event.kind === "commit") {
      let end = index + 1
      while (end < ordered.length && ordered[end]!.kind === "commit") end += 1
      const run = ordered.slice(index, end)
      if (run.length >= COMMIT_RUN_MIN) {
        rows.push({
          kind: "commits",
          id: commitsID(run),
          commits: run.flatMap((item) => (item.kind === "commit" ? [item.commit] : [])),
        })
      } else {
        for (const item of run) rows.push({ kind: "event", id: timelineRowID(item), event: item })
      }
      index = end
      continue
    }
    rows.push({ kind: "event", id: timelineRowID(event), event })
    index += 1
  }
  return rows
}

/** Structural equality of the plain data a row holds, so a row whose content did not change can be reused. */
function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameData(item, right[index]))
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => key in rightRecord && sameData(leftRecord[key], rightRecord[key]))
}

/**
 * Carries the rows of `previous` that `next` still holds unchanged into `next`, so a keyed list keeps their components
 * (and their local state: a half-typed reply, a thread the reader expanded) across an activity refresh. Returns
 * `previous` itself when nothing about the list changed at all.
 */
export function reconcileTimelineRows(previous: TimelineRow[], next: TimelineRow[]): TimelineRow[] {
  if (previous.length === 0) return next
  const reusable = new Map<string, TimelineRow>()
  for (const row of previous) reusable.set(row.id, row)
  let changed = previous.length !== next.length
  const merged = next.map((row, index) => {
    const kept = reusable.get(row.id)
    reusable.delete(row.id)
    const result = kept !== undefined && sameData(kept, row) ? kept : row
    if (!changed && previous[index] !== result) changed = true
    return result
  })
  return changed ? merged : previous
}

/**
 * The pending line comments a review can send: only the ones with words in them. GitHub refuses a whole review over one
 * empty thread, so a blank draft is dropped from the payload instead of failing the submit.
 */
export function submittableComments(comments: ReviewDraftComment[]): ReviewDraftComment[] {
  return comments.filter((comment) => comment.body.trim() !== "")
}

/**
 * The body an edited pending comment saves as, or null when the edit is blank. A pending comment is never emptied: an
 * empty one makes GitHub refuse the whole review.
 */
export function savedCommentBody(body: string): string | null {
  const value = body.trim()
  return value === "" ? null : value
}

/** What is left of a review draft after the given comments and summary were sent to the host. */
export interface ReviewSettlement {
  /** The comment ids to drop: only the ones this submit sent. */
  remove: string[]
  /** The summary was sent unchanged, so the box is cleared. */
  clearBody: boolean
  /** Nothing of the review is left (comments added while it was in flight keep it alive). */
  clearAll: boolean
}

/**
 * Splits a review draft into what a successful submit consumed and what arrived while the request was in flight. A
 * comment or an edited summary the user wrote meanwhile is a new draft and stays.
 */
export function settleReview(
  draft: { comments: ReviewDraftComment[]; body: string },
  sent: string[],
  sentBody: string,
): ReviewSettlement {
  const sentIDs = new Set(sent)
  const keep = draft.comments.filter((comment) => !sentIDs.has(comment.id))
  const bodySent = draft.body === sentBody
  return {
    remove: [...sentIDs],
    clearBody: bodySent,
    clearAll: keep.length === 0 && (bodySent || draft.body.trim() === ""),
  }
}

/**
 * The top bar's figures: comments written in the conversation and in review threads, commits loaded, and reviews that
 * approved the pull request.
 */
export function timelineCounts(activity: PrActivity): { comments: number; commits: number; approvals: number } {
  const conversation = activity.comments.filter((comment) => comment.kind !== "review").length
  const inThreads = activity.threads.reduce((sum, thread) => sum + thread.comments.length, 0)
  const approvals = activity.comments.filter(
    (comment) => comment.kind === "review" && comment.verdict === "approved",
  ).length
  return { comments: conversation + inThreads, commits: activity.commits.length, approvals }
}

/**
 * Whether a review was made on an older head than the one on screen. A review with no recorded commit cannot be called
 * stale, and neither can one on the current head.
 */
export function isStaleReview(review: PrComment, headSha: string): boolean {
  if (review.kind !== "review") return false
  const sha = review.commitSha
  if (typeof sha !== "string" || sha === "" || headSha === "") return false
  return sha !== headSha
}

/** Whether a deep link (a comment or thread node id) points at this row, including anything nested inside it. */
export function timelineFocusMatches(
  event: TimelineEvent,
  focus: { commentId?: string; threadId?: string },
): boolean {
  const threadHasComment = (thread: ReviewThread, id: string) =>
    thread.comments.some((comment) => comment.id === id)
  if (focus.threadId !== undefined) {
    if (event.kind === "thread" && event.thread.id === focus.threadId) return true
    if (event.kind === "review" && event.threads.some((thread) => thread.id === focus.threadId)) return true
  }
  if (focus.commentId !== undefined) {
    const id = focus.commentId
    if (event.kind === "comment") return event.comment.id === id
    if (event.kind === "review") {
      return event.review.id === id || event.threads.some((thread) => threadHasComment(thread, id))
    }
    if (event.kind === "thread") return threadHasComment(event.thread, id)
  }
  return false
}
