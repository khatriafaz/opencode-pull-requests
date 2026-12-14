import { isTestPath, splitPath } from "../format"
import type {
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  PrCommit,
  ReviewDraftComment,
  ReviewThread,
} from "../../types"

/**
 * Pure model of the Code tab: which files show, how a file starts folded, how a hunk becomes side-by-side rows, which
 * comment belongs under which line, and the text "Add to chat" quotes. No Solid, DOM or plugin imports, so it is
 * unit-tested directly.
 */

/** Changed lines past which a file starts folded when other files are on screen. github-panel's `LARGE_FILE`. */
export const LARGE_FILE_LINES = 600
/** File count past which every file starts folded. github-panel's `files.length > 15`. */
export const LARGE_DIFF_FILES = 15

/** localStorage key of the Code tab's own toggles, shared by every pull request. */
export const CODE_PREFS_STORAGE_KEY = "opencode-pull-requests:code-prefs:v1"

/** The Code tab's remembered toggles. */
export interface CodePrefs {
  wrap: boolean
  split: boolean
  hideTests: boolean
  tree: boolean
}

/** What the toggles start as: unified, unwrapped, every file shown, no file tree. */
export const DEFAULT_CODE_PREFS: CodePrefs = Object.freeze({
  wrap: false,
  split: false,
  hideTests: false,
  tree: false,
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads stored toggles, keeping the default for anything missing or malformed. Never throws. */
export function parseCodePrefs(raw: string | null): CodePrefs {
  if (!raw) return { ...DEFAULT_CODE_PREFS }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_CODE_PREFS }
  }
  if (!isRecord(value)) return { ...DEFAULT_CODE_PREFS }
  const flag = (name: keyof CodePrefs) => (typeof value[name] === "boolean" ? value[name] : DEFAULT_CODE_PREFS[name])
  return { wrap: flag("wrap"), split: flag("split"), hideTests: flag("hideTests"), tree: flag("tree") }
}

/** The stored form of the toggles. */
export function serializeCodePrefs(prefs: CodePrefs): string {
  return JSON.stringify({ wrap: prefs.wrap, split: prefs.split, hideTests: prefs.hideTests, tree: prefs.tree })
}

/** The files the tab draws: the test filter and the path filter, in the diff's own order. */
export function visibleFiles(files: DiffFile[], options: { hideTests: boolean; filter: string }): DiffFile[] {
  const filter = options.filter.trim().toLowerCase()
  return files.filter((file) => {
    if (options.hideTests && isTestPath(file.path)) return false
    if (filter === "") return true
    if (file.path.toLowerCase().includes(filter)) return true
    // A rename is found by either of its names.
    return file.previousPath !== null && file.previousPath.toLowerCase().includes(filter)
  })
}

/** Lines a file changed: its hunks' added and deleted lines, else the host's counts for a withheld patch. */
export function changedLines(file: DiffFile): number {
  let counted = 0
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) if (line.kind !== "context") counted += 1
  }
  return counted > 0 ? counted : file.additions + file.deletions
}

/**
 * Whether a file starts folded. A viewed file folds; a big diff folds every file; a file over 600 changed lines folds
 * when it is not the only one on screen, so a single large change still opens on its own.
 */
export function startsCollapsed(file: DiffFile, fileCount: number, viewed: boolean): boolean {
  if (viewed) return true
  if (changedLines(file) > LARGE_FILE_LINES) return fileCount > 1
  return fileCount > LARGE_DIFF_FILES
}

/** One row of the split view: the old side, the new side, or both for a context line. */
export interface SplitRow {
  left: DiffLine | null
  right: DiffLine | null
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestCodeTab.tsx
 * stacked-vs-split rendering. Pairs a run of deletions with the following run of additions row by row; a context line
 * sits on both sides. Unpaired lines keep their own row.
 */
export function splitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  const lines = hunk.lines
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (line.kind === "context") {
      rows.push({ left: line, right: line })
      index += 1
      continue
    }
    const deletions: DiffLine[] = []
    while (index < lines.length && lines[index]!.kind === "del") {
      deletions.push(lines[index]!)
      index += 1
    }
    const additions: DiffLine[] = []
    while (index < lines.length && lines[index]!.kind === "add") {
      additions.push(lines[index]!)
      index += 1
    }
    const height = Math.max(deletions.length, additions.length)
    for (let row = 0; row < height; row += 1) {
      rows.push({ left: deletions[row] ?? null, right: additions[row] ?? null })
    }
  }
  return rows
}

/**
 * Where a line can take a comment: a deleted line on the old side, an added or context line on the new side. Null for a
 * line with neither number.
 */
export function lineAnchor(line: DiffLine): { side: "LEFT" | "RIGHT"; line: number } | null {
  if (line.kind === "del") return line.oldLine === null ? null : { side: "LEFT", line: line.oldLine }
  return line.newLine === null ? null : { side: "RIGHT", line: line.newLine }
}

/** The map key a thread or draft is stored under: its side and line. */
export function anchorKey(side: "LEFT" | "RIGHT", line: number): string {
  return `${side}:${line}`
}

/** Every comment anchor a file's hunks can draw: both sides of a context line, one side of a change. */
function fileAnchors(file: DiffFile): Set<string> {
  const keys = new Set<string>()
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.oldLine !== null) keys.add(anchorKey("LEFT", line.oldLine))
      if (line.newLine !== null) keys.add(anchorKey("RIGHT", line.newLine))
    }
  }
  return keys
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestCodeTab.tsx
 * annotation grouping. Groups a file's review threads by the line they are drawn under. A thread is an orphan when it
 * is outdated, has no line, belongs to another file, or its line is not in any hunk (a force-push moved it).
 */
export function threadsByLine(
  threads: ReviewThread[],
  file: DiffFile,
): { byLine: Map<string, ReviewThread[]>; orphans: ReviewThread[] } {
  const anchors = fileAnchors(file)
  const byLine = new Map<string, ReviewThread[]>()
  const orphans: ReviewThread[] = []
  for (const thread of threads) {
    if (thread.path !== file.path || thread.isOutdated || thread.line === null) {
      orphans.push(thread)
      continue
    }
    const key = anchorKey(thread.side, thread.line)
    if (!anchors.has(key)) {
      orphans.push(thread)
      continue
    }
    const list = byLine.get(key)
    if (list) list.push(thread)
    else byLine.set(key, [thread])
  }
  return { byLine, orphans }
}

/** The same grouping for this tab's unsent review comments: one with no line in a hunk has nowhere to go. */
export function draftsByLine(
  comments: ReviewDraftComment[],
  file: DiffFile,
): { byLine: Map<string, ReviewDraftComment[]>; orphans: ReviewDraftComment[] } {
  const anchors = fileAnchors(file)
  const byLine = new Map<string, ReviewDraftComment[]>()
  const orphans: ReviewDraftComment[] = []
  for (const comment of comments) {
    if (comment.path !== file.path) continue
    const key = anchorKey(comment.side, comment.line)
    if (!anchors.has(key)) {
      orphans.push(comment)
      continue
    }
    const list = byLine.get(key)
    if (list) list.push(comment)
    else byLine.set(key, [comment])
  }
  return { byLine, orphans }
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/reviewCommentContext.ts `resolveDiffReviewAnchor`.
 * The comment range between two lines the user picked: the lower line as `startLine`, the higher as `line`. Null when
 * the two ends sit on different sides or either is not in this hunk (a range never spans hunks).
 */
export function rangeSelection(
  hunk: DiffHunk,
  a: DiffLine,
  b: DiffLine,
): { startLine: number; line: number; side: "LEFT" | "RIGHT" } | null {
  const first = lineAnchor(a)
  const second = lineAnchor(b)
  if (!first || !second) return null
  if (first.side !== second.side) return null
  const present = new Set<string>()
  for (const line of hunk.lines) {
    if (line.oldLine !== null) present.add(anchorKey("LEFT", line.oldLine))
    if (line.newLine !== null) present.add(anchorKey("RIGHT", line.newLine))
  }
  if (!present.has(anchorKey(first.side, first.line)) || !present.has(anchorKey(second.side, second.line))) {
    return null
  }
  return {
    startLine: Math.min(first.line, second.line),
    line: Math.max(first.line, second.line),
    side: first.side,
  }
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDiff.logic.ts
 * `getFileViewedRange`. The inclusive run of paths between the last toggled file and the clicked one, for shift-click.
 * The clicked path missing gives nothing; an unknown anchor gives just the clicked path.
 */
export function viewedRange(paths: string[], from: string, to: string): string[] {
  const end = paths.indexOf(to)
  if (end < 0) return []
  const start = paths.indexOf(from)
  if (start < 0) return [paths[end]!]
  const low = Math.min(start, end)
  const high = Math.max(start, end)
  return paths.slice(low, high + 1)
}

/**
 * The row selectors a focused line is looked for, in the order they are tried. The requested side comes first: a thread
 * on a deleted line carries an old line number, which in any file with a deletion also exists as some other row's new
 * line number, so trying the new side first lands on the wrong row. The other side is only a fallback.
 */
export function flashSelectors(side: "LEFT" | "RIGHT", line: number): string[] {
  const old = `[data-old-line="${line}"]`
  const fresh = `[data-new-line="${line}"]`
  return side === "LEFT" ? [old, fresh] : [fresh, old]
}

/** What the Code tab should do next with a `focus` request: narrow the scope, seek a line, or wait for the diff. */
export type CodeFocusPlan =
  | { kind: "idle" }
  /** Narrow the diff to one commit first; the line numbers belong to that diff. */
  | { kind: "scope"; commit: string }
  /** The requested file is not in the loaded diff yet. */
  | { kind: "wait" }
  | { kind: "seek"; path: string; line: number | null; side: "LEFT" | "RIGHT"; key: string }

/**
 * Decides what a `focus` request needs: a requested commit is applied before any line is resolved, a sha the activity
 * does not know (a force-push) is ignored, and a file that is not loaded yet makes the caller try again later. `key`
 * names the request, so the same scroll is not repeated for one focus. `sideOf` answers which side a line number
 * belongs to when the request does not say, which is the case for a deep link built from a thread.
 */
export function planCodeFocus(state: {
  visible: boolean
  focus: { path?: string; line?: number; side?: "LEFT" | "RIGHT"; commit?: string } | undefined
  commit: string | null
  commits: PrCommit[]
  files: DiffFile[]
  sideOf?: (path: string, line: number) => "LEFT" | "RIGHT" | undefined
}): CodeFocusPlan {
  const focus = state.focus
  if (!state.visible || focus === undefined) return { kind: "idle" }
  const commit = focus.commit ?? null
  if (commit !== null && state.commit !== commit) {
    if (state.commits.length > 0 && !state.commits.some((entry) => entry.sha === commit)) return { kind: "idle" }
    return { kind: "scope", commit }
  }
  if (focus.path === undefined) return { kind: "idle" }
  const line = focus.line ?? null
  const side = focus.side ?? (line === null ? "RIGHT" : (state.sideOf?.(focus.path, line) ?? "RIGHT"))
  const key = `${focus.path}:${line ?? ""}:${side}:${commit ?? ""}`
  if (state.files.length === 0) return { kind: "wait" }
  const target = state.files.find((file) => file.path === focus.path || file.previousPath === focus.path)
  if (target === undefined) return { kind: "wait" }
  return { kind: "seek", path: target.path, line, side, key }
}

/** One fold a viewed press wrote, kept until the host answers, so a refusal can put the file back as it was. */
export interface FoldPress {
  path: string
  /** The fold state the press wrote: a file marked viewed folds (true), one unmarked unfolds (false). */
  written: boolean
  /** The fold state before the press; undefined when nothing had been decided for that file yet. */
  previous: boolean | undefined
}

/**
 * The fold map after a refused viewed write: every file the failed press folded (or unfolded) goes back to the state it
 * had before, so a checkbox that reverts to unchecked does not leave its file collapsed. A file the reader has folded
 * again in the meantime is left alone.
 */
export function revertFolds(current: Record<string, boolean>, presses: FoldPress[]): Record<string, boolean> {
  let changed = false
  const next = { ...current }
  for (const press of presses) {
    if (next[press.path] !== press.written) continue
    if (press.previous === undefined) delete next[press.path]
    else next[press.path] = press.previous
    changed = true
  }
  return changed ? next : current
}

/**
 * Whether a navigation request is one this view has not handled yet. `go` hands a new focus object to every request,
 * so asking for the same deep link twice counts twice (switching tabs clears the focus, and the reader can click the
 * same link again), while a re-render that passes the same object must not scroll or reopen a second time.
 */
export function isNewNavigation<T>(request: T | undefined, handled: T | undefined): request is T {
  return request !== undefined && request !== handled
}

/** The files grouped by their directory, in first-appearance order; the root's directory is "". */
export function fileTree(files: DiffFile[]): { dir: string; files: DiffFile[] }[] {
  const groups = new Map<string, DiffFile[]>()
  for (const file of files) {
    const [dir] = splitPath(file.path)
    const list = groups.get(dir)
    if (list) list.push(file)
    else groups.set(dir, [file])
  }
  return [...groups].map(([dir, list]) => ({ dir, files: list }))
}

/** The marker a unified patch line carries: `+`, `-` or a space. */
function patchMarker(line: DiffLine): string {
  if (line.kind === "add") return "+"
  if (line.kind === "del") return "-"
  return " "
}

/**
 * The file's unified patch as text for "Add to chat", capped at `maxLines` lines. A longer patch ends with a
 * `… N more lines` marker that keeps the count exact, so a quote never arrives silently cut.
 */
export function patchText(file: DiffFile, maxLines: number): string {
  if (maxLines <= 0) return ""
  const oldPath = file.previousPath ?? file.path
  const lines: string[] = [`diff --git a/${oldPath} b/${file.path}`]
  if (file.binary) lines.push("Binary file not shown.")
  else if (file.withheld) lines.push("Diff too large to display.")
  else if (file.hunks.length === 0) lines.push("No text diff for this file.")
  else {
    lines.push(`--- a/${oldPath}`, `+++ b/${file.path}`)
    for (const hunk of file.hunks) {
      lines.push(hunk.header)
      for (const line of hunk.lines) lines.push(`${patchMarker(line)}${line.text}`)
    }
  }
  if (lines.length <= maxLines) return lines.join("\n")
  const kept = lines.slice(0, Math.max(0, maxLines - 1))
  kept.push(`… ${lines.length - kept.length} more lines`)
  return kept.join("\n")
}

/** Epoch ms of a commit time, or 0 so an unparsable date sorts last. */
function commitInstant(time: string): number {
  const parsed = Date.parse(time)
  return Number.isNaN(parsed) ? 0 : parsed
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestCodeTab.tsx
 * `newestCommitsFirst`. The newest commits first, however the host listed them: GitHub sends oldest first, so the list
 * is reversed before a stable sort by instant keeps same-second commits in that newest-first order. `shown` pages the
 * menu 10 at a time.
 */
export function commitOptions(commits: PrCommit[], shown: number): { options: PrCommit[]; more: number } {
  const ordered = [...commits].reverse()
  ordered.sort((left, right) => commitInstant(right.committedAt) - commitInstant(left.committedAt))
  const limit = Math.max(0, Math.floor(shown))
  return { options: ordered.slice(0, limit), more: Math.max(0, ordered.length - limit) }
}

/** The letter a file's header shows: A, D, M, R or C. */
export function statusLetter(status: DiffFileStatus): string {
  switch (status) {
    case "added":
      return "A"
    case "removed":
      return "D"
    case "renamed":
      return "R"
    case "copied":
      return "C"
    case "modified":
      return "M"
  }
}
