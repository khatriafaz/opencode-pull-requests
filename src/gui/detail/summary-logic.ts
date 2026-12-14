import type { ChecksSummary, PrActivity, PrComment, PrDetail, Reviewer, ReviewThread } from "../../types"

/**
 * Pure model of the Summary tab: the conversation list, its filtering and paging, the checks line, per-reviewer
 * tones, the task-list checkbox edit and the text "Add to chat" quotes. No Solid, no DOM, no plugin imports, so every
 * rule here is unit-tested.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------------------------------------------------

/** One row of the conversation: a comment or review body, or a whole review thread. */
export type ConversationItem =
  | { kind: "comment"; at: string; comment: PrComment }
  | { kind: "thread"; at: string; thread: ReviewThread }

/** Epoch ms of an ISO time, or null when it is missing or unparsable. */
function toMillis(time: string | null | undefined): number | null {
  if (typeof time !== "string" || time.trim() === "") return null
  const parsed = Date.parse(time)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts.
 * The Summary tab's conversation, oldest first. A review thread is dated by its first comment and stays one row, so
 * its replies are not listed twice.
 */
export function conversationItems(activity: PrActivity): ConversationItem[] {
  const dated: { item: ConversationItem; millis: number; index: number }[] = []
  for (const comment of activity.comments) {
    dated.push({
      item: { kind: "comment", at: comment.createdAt, comment },
      millis: toMillis(comment.createdAt) ?? Number.MAX_SAFE_INTEGER,
      index: dated.length,
    })
  }
  for (const thread of activity.threads) {
    const at = thread.comments.find((comment) => comment.createdAt !== "")?.createdAt ?? ""
    dated.push({
      item: { kind: "thread", at, thread },
      millis: toMillis(at) ?? Number.MAX_SAFE_INTEGER,
      index: dated.length,
    })
  }
  dated.sort((left, right) => left.millis - right.millis || left.index - right.index)
  return dated.map((entry) => entry.item)
}

/** Which conversation rows a filter keeps: bot authors and resolved or dismissed reviews can be hidden. */
export interface ConversationFilter {
  bots: boolean
  resolved: boolean
}

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx. */
export const DEFAULT_CONVERSATION_FILTER: ConversationFilter = { bots: false, resolved: false }

/** How many comments a row stands for: a thread counts every reply it holds. */
function commentUnits(item: ConversationItem): number {
  return item.kind === "comment" ? 1 : Math.max(1, item.thread.comments.length)
}

/** Whether a filter hides this row. */
function isFilteredOut(item: ConversationItem, filter: ConversationFilter): boolean {
  if (item.kind === "comment") {
    const comment = item.comment
    if (!filter.bots && comment.author?.isBot === true) return true
    return !filter.resolved && comment.kind === "review" && comment.verdict === "dismissed"
  }
  const thread = item.thread
  if (!filter.resolved && thread.isResolved) return true
  if (!filter.bots) {
    const authors = thread.comments.map((comment) => comment.author)
    if (authors.length > 0 && authors.every((author) => author?.isBot === true)) return true
  }
  return false
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx.
 * Applies the comment filter. `hidden` counts comments, not rows, so a hidden thread hiding four remarks reads
 * "4 hidden".
 */
export function filterConversation(
  items: ConversationItem[],
  filter: ConversationFilter,
): { shown: ConversationItem[]; hidden: number } {
  const shown: ConversationItem[] = []
  let hidden = 0
  for (const item of items) {
    if (isFilteredOut(item, filter)) hidden += commentUnits(item)
    else shown.push(item)
  }
  return { shown, hidden }
}

/** How the conversation is ordered on screen. */
export type ConversationOrder = "newest" | "oldest"

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx. */
export const CONVERSATION_PAGE = 10

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx.
 * Keeps the most recent `pages * pageSize` rows, in the requested order. `items` must be oldest first, as
 * `conversationItems` returns them.
 */
export function pageConversation(
  items: ConversationItem[],
  order: ConversationOrder,
  pages: number,
  pageSize: number = CONVERSATION_PAGE,
): { shown: ConversationItem[]; hidden: number } {
  const size = Math.max(1, Math.floor(pages)) * Math.max(1, Math.floor(pageSize))
  const recent = items.slice(Math.max(0, items.length - size))
  const shown = order === "newest" ? [...recent].reverse() : recent
  return { shown, hidden: items.length - recent.length }
}

// ---------------------------------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------------------------------

/** One part of the Checks section's one-line summary, with its i18n key and count. */
export interface ChecksLinePart {
  key: "summary.checks.failed" | "summary.checks.passed" | "summary.checks.running"
  count: number
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestPresentation.tsx.
 * The Checks heading's summary, e.g. ["3 passed", "1 failed", "2 running"], with empty parts left out.
 */
export function checksLine(summary: ChecksSummary): ChecksLinePart[] {
  const parts: ChecksLinePart[] = [
    { key: "summary.checks.passed", count: summary.passed },
    { key: "summary.checks.failed", count: summary.failed },
    { key: "summary.checks.running", count: summary.pending },
  ]
  return parts.filter((part) => part.count > 0)
}

// ---------------------------------------------------------------------------------------------------------------------
// Task-list checkboxes in a description
// ---------------------------------------------------------------------------------------------------------------------

// A task item: optional blockquote prefixes, a bullet or number, then the `[ ]` marker. Applied per line.
const TASK_LINE = /^([ \t]*(?:>[ \t]?)*[ \t]*)([-+*]|\d+[.)])([ \t]+)\[([ xX])\]/u
// A bullet alone on its line, whose marker sits on the next line (GitHub reads that as one item too). A CRLF line
// arrives with its `\r` attached.
const BARE_BULLET = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])[ \t]*\r?$/u
// The marker of a task item whose bullet stood alone, past any blockquote prefix.
const NEXT_LINE_MARKER = /^[ \t]*(?:>[ \t]?)*[ \t]*\[([ xX])\]/u
// An opening or closing code fence. Its marker character decides which kind ends it.
const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})/u
// Any list item's mark, used to measure how far inside a list the next content starts.
const LIST_MARK = /^([ \t]*)([-+*]|\d+[.)])([ \t]*)/u

/** A line with its blockquote markers removed, so indentation is measured the way the renderer sees it. */
function withoutQuotes(line: string): string {
  let rest = line
  for (;;) {
    const match = /^[ \t]*>[ \t]?/u.exec(rest)
    if (match === null) return rest
    rest = rest.slice(match[0].length)
  }
}

/** Leading indentation of a line in columns (a tab counts four), and whether a tab set it. */
function indentation(line: string): { width: number; tab: boolean } {
  let width = 0
  let tab = false
  for (const char of line) {
    if (char === " ") {
      width += 1
      continue
    }
    if (char === "\t") {
      width += 4
      tab = true
      continue
    }
    break
  }
  return { width, tab }
}

/**
 * `body` with every `<!-- … -->` span blanked out, keeping its length and its line breaks so an offset found in the
 * masked text is an offset in `body`. The renderer shows no checkbox for a task marker inside a comment.
 */
function maskHtmlComments(body: string): string {
  if (!body.includes("<!--")) return body
  let masked = ""
  let index = 0
  while (index < body.length) {
    const start = body.indexOf("<!--", index)
    if (start < 0) {
      masked += body.slice(index)
      break
    }
    masked += body.slice(index, start)
    const close = body.indexOf("-->", start + 4)
    const end = close < 0 ? body.length : close + 3
    masked += body.slice(start, end).replace(/[^\n]/gu, " ")
    index = end
  }
  return masked
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/shared/src/markdownTaskEdits.ts, adapted to a task
 * index because the rendered markdown only reports checkboxes in order. Toggles the `index`-th task item, counting
 * exactly the items a markdown renderer shows: fenced and indented code blocks, HTML comments and text that only
 * looks like a marker are skipped, and CRLF bodies are handled. Returns the body unchanged when there is no such item.
 */
export function setMarkdownTaskChecked(body: string, index: number, checked: boolean): string {
  if (!Number.isInteger(index) || index < 0 || !body.includes("[")) return body
  const lines = maskHtmlComments(body).split("\n")
  const starts: number[] = []
  let offset = 0
  for (const line of body.split("\n")) {
    starts.push(offset)
    offset += line.length + 1
  }

  let fence: string | null = null
  // Where the innermost open list item's content starts, or null outside a list: four columns past it is a code block.
  let contentIndent: number | null = null
  let seen = 0
  for (let position = 0; position < lines.length; position += 1) {
    const line = lines[position]!
    if (line.trim() === "") continue
    const quoteFree = withoutQuotes(line)
    const { width, tab } = indentation(quoteFree)
    if (contentIndent !== null && width < contentIndent) contentIndent = null
    // An indented code block renders its text, `- [ ]` included, and no checkbox: skip it while outside a fence.
    if (fence === null && (tab || width >= (contentIndent ?? 0) + 4)) continue
    const fenceMatch = FENCE_LINE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue

    const listMatch = LIST_MARK.exec(quoteFree)
    if (listMatch) {
      contentIndent = width + listMatch[2]!.length + Math.max(1, listMatch[3]!.length)
    }

    let markerOffset: number | null = null
    const match = TASK_LINE.exec(line)
    if (match) {
      markerOffset = starts[position]! + match[1]!.length + match[2]!.length + match[3]!.length
    } else if (BARE_BULLET.test(line) && position + 1 < lines.length) {
      const next = lines[position + 1]!
      const nextMatch = NEXT_LINE_MARKER.exec(next)
      if (nextMatch) markerOffset = starts[position + 1]! + nextMatch[0].length - 3
    }
    if (markerOffset === null) continue
    if (seen === index) {
      const next = `${body.slice(0, markerOffset + 1)}${checked ? "x" : " "}${body.slice(markerOffset + 2)}`
      return next
    }
    seen += 1
  }
  return body
}

// ---------------------------------------------------------------------------------------------------------------------
// Reviewers
// ---------------------------------------------------------------------------------------------------------------------

/** One entry of `prRequestReviewers`'s add/remove lists: a login or team slug, with the kind GitHub needs. */
export interface ReviewerRef {
  id: string
  kind: "user" | "team"
}

/**
 * The add/remove lists that turn the requested reviewers into `selected`. A requested team keeps its slug and its
 * `kind: "team"` — GitHub answers 422 to a team sent as a user, which would fail the whole request. The picker only
 * ticks the users it lists, so a requested team that is still selected is left alone. `kinds` names the kind of an
 * added id when the candidate list reported one (a team picked from the list is requested as a team).
 */
export function reviewerDiff(
  reviewers: readonly Reviewer[],
  selected: readonly string[],
  kinds?: ReadonlyMap<string, "user" | "team">,
): { add: ReviewerRef[]; remove: ReviewerRef[] } {
  const current: ReviewerRef[] = reviewers
    .filter((reviewer) => reviewer.requested)
    .map((reviewer) => ({ id: reviewer.id ?? reviewer.actor.login, kind: reviewer.kind ?? "user" }))
  const kept = new Set(selected)
  const add: ReviewerRef[] = selected
    .filter((id) => !current.some((reviewer) => reviewer.id === id))
    .map((id) => ({ id, kind: kinds?.get(id) ?? "user" }))
  const remove = current.filter((reviewer) => !kept.has(reviewer.id))
  return { add, remove }
}

/** How a reviewer's avatar is ringed: the verdict they gave, or pending while they owe one. */
export type ReviewerTone = "approved" | "changes" | "dismissed" | "pending"

/** A reviewer and the tone of their verdict. */
export interface ReviewerRow {
  reviewer: Reviewer
  tone: ReviewerTone
}

/** The tone of a verdict: a dismissed review reads muted, a requested-only or commented reviewer reads pending. */
export function reviewerTone(reviewer: Reviewer): ReviewerTone {
  switch (reviewer.verdict) {
    case "approved":
      return "approved"
    case "changes_requested":
      return "changes"
    case "dismissed":
      return "dismissed"
    default:
      return "pending"
  }
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx.
 * The Reviewers row: every reviewer once, lower-cased login wins, with the tone of their verdict.
 */
export function reviewerRows(detail: PrDetail): ReviewerRow[] {
  const seen = new Set<string>()
  const rows: ReviewerRow[] = []
  for (const reviewer of detail.reviewers) {
    const id = (reviewer.id ?? reviewer.actor.login).toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)
    rows.push({ reviewer, tone: reviewerTone(reviewer) })
  }
  return rows
}

// ---------------------------------------------------------------------------------------------------------------------
// Add to chat
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts's
 * `buildPullRequestCommentContext`; this plugin's hand-off is plain text for the composer, so the remark becomes a
 * quote naming its author, file and line. English on purpose: the agent reads it, not the user.
 */
export function quoteForChat(input: {
  author: string | null
  path?: string | null
  line?: number | null
  body: string
  url: string
}): string {
  const login = input.author?.trim() ?? ""
  const author = login === "" ? "Someone" : `@${login}`
  const path = input.path?.trim() ?? ""
  const at =
    path === "" ? "" : ` on \`${path}${typeof input.line === "number" ? `:${input.line}` : ""}\``
  const url = input.url.trim()
  const header = `> **${author}** wrote${at}${url === "" ? "" : ` (${url})`}:`
  const text = input.body.trim()
  if (text === "") return header
  const quoted = input.body
    .split("\n")
    .map((line) => (line.trim() === "" ? ">" : `> ${line.replace(/\s+$/u, "")}`))
  return [header, ">", ...quoted].join("\n")
}
