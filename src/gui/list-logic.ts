import type { ListInvolvement, ListState, PrListQuery, PrSummary } from "../types"

/**
 * Pure list logic for the pull request list tab: T3 Code's ranking, grouping, quick actions and saved list
 * preferences. No Solid, DOM or plugin imports, so the rules are unit-testable on their own.
 */

/** How the list is ordered. `ready`/`blocked` rank by merge readiness; the rest are plain field sorts. */
export type SortMode = "ready" | "blocked" | "updated" | "newest" | "oldest" | "largest" | "smallest"

/** One quick action a list row offers while Shift is held (T3's speed actions). */
export type QuickAction = "close" | "merge" | "ready" | "reopen"

/** The groups the "All" involvement list draws, in display order. */
export type GroupID = "authored" | "reviewRequested" | "others"

/** A list group: its identity and the rows it holds, in sorted order. */
export interface ListGroup {
  id: GroupID
  items: PrSummary[]
}

/** A saved list view: the filters and sort it restores. */
export interface SavedView {
  name: string
  state: ListState
  involvement: ListInvolvement
  sort: SortMode
  text: string
}

/** Everything the list remembers between visits. */
export interface ListPrefs {
  state: ListState
  involvement: ListInvolvement
  sort: SortMode
  text: string
  views: SavedView[]
}

/** At most this many saved views; the oldest is dropped when another is added. */
export const MAX_SAVED_VIEWS = 20

const DAY_MS = 24 * 60 * 60 * 1000

// "all" is deliberately absent: the state control offers Open/Closed/Merged only (T3's page has the same three), so a
// stored "all" would leave every segment unpressed while the query asked for all states.
const STATES: readonly ListState[] = ["open", "closed", "merged"]
const INVOLVEMENTS: readonly ListInvolvement[] = ["authored", "reviewing", "all"]
const SORTS: readonly SortMode[] = ["ready", "blocked", "updated", "newest", "oldest", "largest", "smallest"]

/** The list's defaults: open, authored by the viewer, most recently updated first, no text, no saved views. */
export const DEFAULT_PREFS: ListPrefs = { state: "open", involvement: "authored", sort: "updated", text: "", views: [] }

/**
 * Identifies one accumulated page set: the server and directory (its repository) plus the filter the pages belong to.
 * Pages loaded for one session must never be merged into another session's list, whose directory may be a different
 * repository, so both are part of the key; the cursor is not, because it says where a page starts, not which list it
 * belongs to.
 */
export function pageKey(serverID: string, directory: string, query: PrListQuery): string {
  return JSON.stringify({
    server: serverID,
    directory,
    state: query.state,
    involvement: query.involvement,
    text: query.text ?? null,
    limit: query.limit ?? null,
  })
}

/**
 * The load options for a page after the first. A later page is never taken from the client cache (a row merged a minute
 * ago must not come back from it), and once a refresh or a write has rebuilt page one, every page of the run also asks
 * the server to read past its own cache.
 */
export function pageLoadOptions(fresh: boolean): { fresh: boolean; staleMs: number } {
  return { fresh, staleMs: 0 }
}

/** A pull request's identity for map keys and dedupe, lower-cased like the host's. */
function identity(item: PrSummary): string {
  return `${item.host.toLowerCase()}/${item.repository.toLowerCase()}#${item.number}`
}

/** Epoch ms for an ISO time, or null when it is missing or unparsable. */
function timestamp(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.trim() === "") return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

/** Newest update first; undated rows last. T3's `comparePullRequestsByRecency`. */
function byUpdatedDesc(left: PrSummary, right: PrSummary): number {
  const a = timestamp(left.updatedAt)
  const b = timestamp(right.updatedAt)
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return b - a
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts
/** Merge-readiness rank used by the `ready` sort: lower is more ready. Conflicts and closed rows sink to the end. */
function readyTier(item: PrSummary): number {
  if (item.mergeability === "conflicting") return 4
  if (item.state !== "open") return 3
  if (item.isDraft) return 2
  if (item.checks === "passing" && item.reviewDecision === "approved") return 0
  if (item.checks === "passing") return 1
  return 2
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts
/** Blocked-on-you rank used by the `blocked` sort: what needs attention first, finished rows last. */
function blockedTier(item: PrSummary): number {
  if (item.state !== "open") return 6
  if (item.mergeability === "conflicting") return 0
  if (item.reviewDecision === "changes_requested") return 1
  if (item.checks === "failing") return 2
  if (item.isDraft) return 3
  if (item.checks === "passing" && item.reviewDecision === "approved") return 5
  return 4
}

/** Lines changed, which is what the size sorts compare. */
function size(item: PrSummary): number {
  return item.additions + item.deletions
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts
 * Orders a copy of the rows. `ready` and `blocked` fall back to the host's order while a text search runs, as T3's
 * sort does (they are selectable but inert during a search). Ties break on the newest update.
 */
export function sortItems(items: PrSummary[], mode: SortMode, searching: boolean): PrSummary[] {
  const copy = [...items]
  if (mode === "updated") return copy
  if (searching && (mode === "ready" || mode === "blocked")) return copy
  if (mode === "ready") {
    return copy.sort((left, right) => readyTier(left) - readyTier(right) || byUpdatedDesc(left, right))
  }
  if (mode === "blocked") {
    return copy.sort((left, right) => blockedTier(left) - blockedTier(right) || byUpdatedDesc(left, right))
  }
  if (mode === "newest" || mode === "oldest") {
    return copy.sort((left, right) => {
      const a = timestamp(left.createdAt)
      const b = timestamp(right.createdAt)
      if (a === null && b === null) return byUpdatedDesc(left, right)
      if (a === null) return 1
      if (b === null) return -1
      return mode === "newest" ? b - a : a - b
    })
  }
  // largest / smallest: rows with no measured line count go last, as the host's unmeasured rows do.
  return copy.sort((left, right) => {
    const measured = Number(size(right) > 0) - Number(size(left) > 0)
    if (measured !== 0) return measured
    const sized = mode === "largest" ? size(right) - size(left) : size(left) - size(right)
    return sized || byUpdatedDesc(left, right)
  })
}

/**
 * How close a pull request is to merging: `ready` when it is open, out of draft, mergeable, with passing checks and an
 * approval; `blocked` when it conflicts, fails checks, needs changes, or is no longer open; `waiting` otherwise.
 */
export function readiness(item: PrSummary): "ready" | "blocked" | "waiting" {
  if (item.state !== "open") return "blocked"
  if (item.mergeability === "conflicting") return "blocked"
  if (item.checks === "failing") return "blocked"
  if (item.reviewDecision === "changes_requested") return "blocked"
  if (item.isDraft) return "waiting"
  if (item.mergeability === "mergeable" && item.checks === "passing" && item.reviewDecision === "approved") {
    return "ready"
  }
  return "waiting"
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts
/**
 * Splits the "All" involvement list into Authored (author is the viewer), Review requested (a review is required and
 * the viewer did not author it — an approximation: the list row carries no per-viewer review request) and Others.
 * Empty groups are omitted and the display order is authored → reviewRequested → others.
 */
export function groupItems(items: PrSummary[], viewer: string | null): ListGroup[] {
  const mine = viewer === null ? null : viewer.trim().toLowerCase()
  const authored: PrSummary[] = []
  const reviewRequested: PrSummary[] = []
  const others: PrSummary[] = []
  for (const item of items) {
    const author = item.author?.login.toLowerCase() ?? null
    if (mine !== null && author !== null && author === mine) authored.push(item)
    else if (item.reviewDecision === "review_required") reviewRequested.push(item)
    else others.push(item)
  }
  return (
    [
      { id: "authored", items: authored },
      { id: "reviewRequested", items: reviewRequested },
      { id: "others", items: others },
    ] as const
  ).filter((group) => group.items.length > 0)
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts
/**
 * The quick actions a row offers: open → Close, Merge; draft → Close, Ready for review; closed → Reopen;
 * merged → none.
 */
export function speedActions(item: Pick<PrSummary, "state" | "isDraft">): QuickAction[] {
  if (item.state === "merged") return []
  if (item.state === "closed") return ["reopen"]
  if (item.isDraft) return ["close", "ready"]
  return ["close", "merge"]
}

/** Whether a row shows the conflict badge: an open pull request whose merge state conflicts. */
export function isConflicted(item: Pick<PrSummary, "state" | "mergeability">): boolean {
  return item.state === "open" && item.mergeability === "conflicting"
}

/** Concatenates pages, removing duplicates by identity: a later copy replaces the earlier one in its first position. */
export function mergePages(pages: readonly (readonly PrSummary[])[]): PrSummary[] {
  const positions = new Map<string, number>()
  const merged: PrSummary[] = []
  for (const page of pages) {
    for (const item of page) {
      const key = identity(item)
      const at = positions.get(key)
      if (at === undefined) {
        positions.set(key, merged.length)
        merged.push(item)
      } else {
        merged[at] = item
      }
    }
  }
  return merged
}

/** Whether `value` is one of `allowed`, narrowing it. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** One saved view from stored data, or undefined when its name or any of its filters is not valid. */
function parseView(value: unknown): SavedView | undefined {
  if (!isRecord(value)) return undefined
  const name = typeof value.name === "string" ? value.name.trim() : ""
  if (name === "") return undefined
  return {
    name,
    state: oneOf(value.state, STATES) ? value.state : DEFAULT_PREFS.state,
    involvement: oneOf(value.involvement, INVOLVEMENTS) ? value.involvement : DEFAULT_PREFS.involvement,
    sort: oneOf(value.sort, SORTS) ? value.sort : DEFAULT_PREFS.sort,
    text: typeof value.text === "string" ? value.text : "",
  }
}

/**
 * Reads the stored preferences, tolerating anything: invalid JSON, a missing list, or a field with an unknown (or, for
 * `state`, unsupported) value falls back to that field's default. Saved views with no usable name or an unknown filter
 * are dropped, duplicates by name (case-insensitively) are kept once, and the list is capped.
 */
export function parsePrefs(raw: string | null): ListPrefs {
  const defaults = (): ListPrefs => ({ ...DEFAULT_PREFS, views: [] })
  if (typeof raw !== "string" || raw.trim() === "") return defaults()
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return defaults()
  }
  if (!isRecord(data)) return defaults()
  const views: SavedView[] = []
  const seen = new Set<string>()
  if (Array.isArray(data.views)) {
    for (const entry of data.views) {
      const view = parseView(entry)
      if (!view) continue
      const key = view.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      views.push(view)
      if (views.length === MAX_SAVED_VIEWS) break
    }
  }
  return {
    state: oneOf(data.state, STATES) ? data.state : DEFAULT_PREFS.state,
    involvement: oneOf(data.involvement, INVOLVEMENTS) ? data.involvement : DEFAULT_PREFS.involvement,
    sort: oneOf(data.sort, SORTS) ? data.sort : DEFAULT_PREFS.sort,
    text: typeof data.text === "string" ? data.text : "",
    views,
  }
}

/**
 * The preferences a control change produces: the search field's text is committed with it, so a keystroke still waiting
 * on the debounce is not thrown away (and does not disappear from the field) when the user changes another filter. An
 * explicit `text` in `change` (a saved view, "Clear filters") wins over the draft. Never mutates `prefs`.
 */
export function applyPrefs(prefs: ListPrefs, draftText: string, change: Partial<ListPrefs> = {}): ListPrefs {
  return { ...prefs, text: draftText, ...change }
}

/**
 * Saves the current filters under `name`. A name already used (case-insensitively) updates that view in place; a new
 * name appends, dropping the oldest view past the cap. A blank name saves nothing.
 */
export function saveView(prefs: ListPrefs, name: string): ListPrefs {
  const trimmed = name.trim()
  if (trimmed === "") return prefs
  const view: SavedView = {
    name: trimmed,
    state: prefs.state,
    involvement: prefs.involvement,
    sort: prefs.sort,
    text: prefs.text,
  }
  const at = prefs.views.findIndex((saved) => saved.name.toLowerCase() === trimmed.toLowerCase())
  if (at >= 0) {
    const views = [...prefs.views]
    views[at] = view
    return { ...prefs, views }
  }
  const views = [...prefs.views, view]
  while (views.length > MAX_SAVED_VIEWS) views.shift()
  return { ...prefs, views }
}

/** Removes the saved view with this name (case-insensitively); returns the preferences unchanged when there is none. */
export function removeView(prefs: ListPrefs, name: string): ListPrefs {
  const target = name.trim().toLowerCase()
  const views = prefs.views.filter((view) => view.name.toLowerCase() !== target)
  return views.length === prefs.views.length ? prefs : { ...prefs, views }
}

/** Whether the pull request changed within the last 24 hours (a future timestamp counts as recent). */
export function isRecentlyUpdated(item: PrSummary, now: number): boolean {
  const updated = timestamp(item.updatedAt)
  if (updated === null) return false
  return now - updated <= DAY_MS
}
