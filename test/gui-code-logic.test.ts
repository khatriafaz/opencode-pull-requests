import { describe, expect, test } from "bun:test"
import type {
  DiffFile,
  DiffHunk,
  DiffLine,
  DiffLineKind,
  PrCommit,
  ReviewDraftComment,
  ReviewThread,
} from "../src/types"
import {
  CODE_PREFS_STORAGE_KEY,
  DEFAULT_CODE_PREFS,
  changedLines,
  commitOptions,
  draftsByLine,
  fileTree,
  flashSelectors,
  isNewNavigation,
  lineAnchor,
  parseCodePrefs,
  patchText,
  planCodeFocus,
  rangeSelection,
  revertFolds,
  serializeCodePrefs,
  splitRows,
  startsCollapsed,
  statusLetter,
  threadsByLine,
  viewedRange,
  visibleFiles,
} from "../src/gui/detail/code-logic"

const line = (kind: DiffLineKind, oldLine: number | null, newLine: number | null, text: string): DiffLine => ({
  kind,
  oldLine,
  newLine,
  text,
})

const hunk = (lines: DiffLine[], header = "@@ -1,4 +1,4 @@"): DiffHunk => ({
  header,
  oldStart: 1,
  oldLines: 4,
  newStart: 1,
  newLines: 4,
  lines,
})

const file = (overrides: Partial<DiffFile> = {}): DiffFile => ({
  path: "src/a.ts",
  previousPath: null,
  status: "modified",
  additions: 0,
  deletions: 0,
  binary: false,
  withheld: false,
  hunks: [],
  viewed: false,
  ...overrides,
})

const thread = (overrides: Partial<ReviewThread> = {}): ReviewThread => ({
  id: "thread-1",
  path: "src/a.ts",
  line: 2,
  startLine: null,
  side: "RIGHT",
  isResolved: false,
  isOutdated: false,
  viewerCanResolve: true,
  viewerCanReply: true,
  diffHunk: null,
  comments: [],
  ...overrides,
})

const draft = (overrides: Partial<ReviewDraftComment> = {}): ReviewDraftComment => ({
  id: "draft-1",
  path: "src/a.ts",
  line: 2,
  side: "RIGHT",
  body: "note",
  ...overrides,
})

const commit = (sha: string, committedAt: string, headline = `Commit ${sha}`): PrCommit => ({
  sha,
  headline,
  message: headline,
  author: null,
  committedAt,
  url: `https://github.com/octo/widgets/commit/${sha}`,
})

/** A hunk with all three line kinds: context 1/1, delete 2, add 2, delete 3, context 4/3. */
const mixedHunk = () =>
  hunk([
    line("context", 1, 1, "a"),
    line("del", 2, null, "b"),
    line("add", null, 2, "B"),
    line("del", 3, null, "c"),
    line("context", 4, 3, "d"),
  ])

describe("visibleFiles", () => {
  const files = [file({ path: "src/app.ts" }), file({ path: "test/app.test.ts" }), file({ path: "src/App.spec.ts" })]

  test("keeps every file with no filter and no test hiding", () => {
    expect(visibleFiles(files, { hideTests: false, filter: "" }).map((entry) => entry.path)).toEqual([
      "src/app.ts",
      "test/app.test.ts",
      "src/App.spec.ts",
    ])
  })

  test("hides tests and their mocks", () => {
    expect(visibleFiles(files, { hideTests: true, filter: "" }).map((entry) => entry.path)).toEqual(["src/app.ts"])
  })

  test("filters by a case-insensitive path substring", () => {
    expect(visibleFiles(files, { hideTests: false, filter: "APP" }).map((entry) => entry.path)).toEqual([
      "src/app.ts",
      "test/app.test.ts",
      "src/App.spec.ts",
    ])
    expect(visibleFiles(files, { hideTests: false, filter: "src/app" }).map((entry) => entry.path)).toEqual([
      "src/app.ts",
      "src/App.spec.ts",
    ])
  })

  test("finds a renamed file by its old path too", () => {
    const renamed = file({ path: "src/new-name.ts", previousPath: "src/old-name.ts", status: "renamed" })
    expect(visibleFiles([renamed], { hideTests: false, filter: "old-name" })).toHaveLength(1)
    expect(visibleFiles([renamed], { hideTests: false, filter: "nope" })).toHaveLength(0)
  })

  test("applies the test filter and the path filter together", () => {
    expect(visibleFiles(files, { hideTests: true, filter: "spec" })).toHaveLength(0)
  })
})

describe("changedLines", () => {
  test("counts added and deleted lines in the hunks", () => {
    expect(changedLines(file({ hunks: [mixedHunk()], additions: 1, deletions: 2 }))).toBe(3)
  })

  test("falls back to the host's counts when there is no patch", () => {
    expect(changedLines(file({ withheld: true, additions: 900, deletions: 40 }))).toBe(940)
  })

  test("is zero for a binary or untouched file", () => {
    expect(changedLines(file({ binary: true }))).toBe(0)
  })
})

describe("startsCollapsed", () => {
  const big = file({ additions: 900, hunks: [] })

  test("a viewed file starts folded", () => {
    expect(startsCollapsed(file(), 1, true)).toBe(true)
  })

  test("a large file starts folded when other files are on screen", () => {
    expect(startsCollapsed(big, 2, false)).toBe(true)
  })

  test("a large file alone stays open", () => {
    expect(startsCollapsed(big, 1, false)).toBe(false)
  })

  test("a diff of more than fifteen files folds them all", () => {
    expect(startsCollapsed(file(), 16, false)).toBe(true)
    expect(startsCollapsed(file(), 15, false)).toBe(false)
  })
})

describe("splitRows", () => {
  test("puts a context line on both sides", () => {
    const rows = splitRows(hunk([line("context", 5, 7, "same")]))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.left?.oldLine).toBe(5)
    expect(rows[0]!.right?.newLine).toBe(7)
    expect(rows[0]!.left).toBe(rows[0]!.right)
  })

  test("pairs a run of deletions with the following additions row by row", () => {
    const rows = splitRows(mixedHunk())
    expect(rows).toHaveLength(4)
    expect(rows[1]!.left?.text).toBe("b")
    expect(rows[1]!.right?.text).toBe("B")
    // The second deletion has no addition to pair with.
    expect(rows[2]!.left?.text).toBe("c")
    expect(rows[2]!.right).toBeNull()
    expect(rows[3]!.left?.text).toBe("d")
    expect(rows[3]!.right?.text).toBe("d")
  })

  test("keeps extra additions on their own rows", () => {
    const rows = splitRows(hunk([line("del", 1, null, "a"), line("add", null, 1, "A"), line("add", null, 2, "B")]))
    expect(rows.map((row) => [row.left?.text ?? null, row.right?.text ?? null])).toEqual([
      ["a", "A"],
      [null, "B"],
    ])
  })

  test("leaves a deletion run with no additions on the old side", () => {
    const rows = splitRows(hunk([line("context", 1, 1, "keep"), line("del", 2, null, "x"), line("del", 3, null, "y")]))
    expect(rows).toHaveLength(3)
    expect(rows[1]!.right).toBeNull()
    expect(rows[2]!.right).toBeNull()
  })

  test("gives an addition run with no deletions empty left rows", () => {
    const rows = splitRows(hunk([line("add", null, 1, "x"), line("add", null, 2, "y")]))
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.left === null)).toBe(true)
  })

  test("is empty for an empty hunk", () => {
    expect(splitRows(hunk([]))).toEqual([])
  })
})

describe("lineAnchor", () => {
  test("a deleted line anchors on the old side", () => {
    expect(lineAnchor(line("del", 9, null, "x"))).toEqual({ side: "LEFT", line: 9 })
  })

  test("an added line anchors on the new side", () => {
    expect(lineAnchor(line("add", null, 4, "x"))).toEqual({ side: "RIGHT", line: 4 })
  })

  test("a context line anchors on the new side", () => {
    expect(lineAnchor(line("context", 4, 6, "x"))).toEqual({ side: "RIGHT", line: 6 })
  })

  test("a line with no number cannot be anchored", () => {
    expect(lineAnchor(line("context", null, null, "x"))).toBeNull()
  })
})

describe("threadsByLine", () => {
  const target = file({ hunks: [mixedHunk()] })

  test("places a thread on an added line", () => {
    const placed = thread({ line: 2, side: "RIGHT" })
    const result = threadsByLine([placed], target)
    expect(result.byLine.get("RIGHT:2")).toEqual([placed])
    expect(result.orphans).toEqual([])
  })

  test("places a thread on either side of a context line", () => {
    const left = thread({ id: "l", line: 1, side: "LEFT" })
    const right = thread({ id: "r", line: 1, side: "RIGHT" })
    const result = threadsByLine([left, right], target)
    expect(result.byLine.get("LEFT:1")).toEqual([left])
    expect(result.byLine.get("RIGHT:1")).toEqual([right])
    expect(result.orphans).toEqual([])
  })

  test("keeps two threads on one line together", () => {
    const first = thread({ id: "a" })
    const second = thread({ id: "b" })
    expect(threadsByLine([first, second], target).byLine.get("RIGHT:2")).toHaveLength(2)
  })

  test("makes an outdated thread an orphan", () => {
    const result = threadsByLine([thread({ isOutdated: true })], target)
    expect(result.byLine.size).toBe(0)
    expect(result.orphans).toHaveLength(1)
  })

  test("makes a file-level thread an orphan", () => {
    expect(threadsByLine([thread({ line: null })], target).orphans).toHaveLength(1)
  })

  test("makes a thread whose line left the diff an orphan", () => {
    expect(threadsByLine([thread({ line: 88 })], target).orphans).toHaveLength(1)
    // A right-side thread never lands on a deleted line's number.
    expect(threadsByLine([thread({ line: 5, side: "RIGHT" })], target).orphans).toHaveLength(1)
  })

  test("makes a thread on another file an orphan here", () => {
    expect(threadsByLine([thread({ path: "src/b.ts" })], target).orphans).toHaveLength(1)
  })
})

describe("draftsByLine", () => {
  const target = file({ hunks: [mixedHunk()] })

  test("places a pending comment and keeps its body", () => {
    const pending = draft({ line: 2, body: "please rename" })
    const result = draftsByLine([pending], target)
    expect(result.byLine.get("RIGHT:2")?.[0]?.body).toBe("please rename")
    expect(result.orphans).toEqual([])
  })

  test("places a left-side comment on the old line", () => {
    const pending = draft({ line: 3, side: "LEFT" })
    expect(draftsByLine([pending], target).byLine.get("LEFT:3")).toEqual([pending])
  })

  test("orphans a comment whose line is gone", () => {
    expect(draftsByLine([draft({ line: 77 })], target).orphans).toHaveLength(1)
  })

  test("ignores comments of other files rather than orphaning them", () => {
    const result = draftsByLine([draft({ path: "src/b.ts" })], target)
    expect(result.byLine.size).toBe(0)
    expect(result.orphans).toEqual([])
  })
})

describe("rangeSelection", () => {
  const target = mixedHunk()
  const context = target.lines[0]!
  const deleted = target.lines[1]!
  const added = target.lines[2]!
  const later = target.lines[4]!

  test("spans two lines of the new side from the lower one", () => {
    expect(rangeSelection(target, context, added)).toEqual({ startLine: 1, line: 2, side: "RIGHT" })
  })

  test("sorts the ends whichever way they were clicked", () => {
    expect(rangeSelection(target, later, context)).toEqual({ startLine: 1, line: 3, side: "RIGHT" })
  })

  test("refuses two ends on different sides", () => {
    expect(rangeSelection(target, deleted, added)).toBeNull()
  })

  test("refuses a line that is not in the hunk", () => {
    expect(rangeSelection(target, context, line("add", null, 99, "x"))).toBeNull()
    expect(rangeSelection(target, context, line("context", null, null, "x"))).toBeNull()
  })

  test("works on the old side", () => {
    expect(rangeSelection(target, deleted, target.lines[3]!)).toEqual({
      startLine: 2,
      line: 3,
      side: "LEFT",
    })
  })
})

describe("viewedRange", () => {
  const paths = ["a.ts", "b.ts", "c.ts", "d.ts"]

  test("takes the inclusive slice in either direction", () => {
    expect(viewedRange(paths, "a.ts", "c.ts")).toEqual(["a.ts", "b.ts", "c.ts"])
    expect(viewedRange(paths, "d.ts", "b.ts")).toEqual(["b.ts", "c.ts", "d.ts"])
  })

  test("gives one path when the anchor is unknown", () => {
    expect(viewedRange(paths, "missing.ts", "c.ts")).toEqual(["c.ts"])
  })

  test("gives nothing when the clicked path is unknown", () => {
    expect(viewedRange(paths, "a.ts", "missing.ts")).toEqual([])
  })
})

describe("fileTree", () => {
  test("groups files by directory in first-appearance order", () => {
    const groups = fileTree([
      file({ path: "src/gui/a.ts" }),
      file({ path: "README.md" }),
      file({ path: "src/gui/b.ts" }),
      file({ path: "src/index.ts" }),
    ])
    expect(groups.map((group) => [group.dir, group.files.length])).toEqual([
      ["src/gui/", 2],
      ["", 1],
      ["src/", 1],
    ])
  })

  test("is empty without files", () => {
    expect(fileTree([])).toEqual([])
  })
})

describe("patchText", () => {
  const target = file({
    hunks: [
      hunk(
        [line("context", 1, 1, "a"), line("del", 2, null, "b"), line("add", null, 2, "B")],
        "@@ -1,2 +1,2 @@",
      ),
    ],
  })

  test("writes a unified patch with headers and markers", () => {
    expect(patchText(target, 200)).toBe(
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,2 +1,2 @@",
        " a",
        "-b",
        "+B",
      ].join("\n"),
    )
  })

  test("names both paths of a rename", () => {
    const renamed = file({
      path: "src/new.ts",
      previousPath: "src/old.ts",
      status: "renamed",
      hunks: [hunk([line("add", null, 1, "x")])],
    })
    const text = patchText(renamed, 200)
    expect(text).toContain("diff --git a/src/old.ts b/src/new.ts")
    expect(text).toContain("--- a/src/old.ts")
    expect(text).toContain("+++ b/src/new.ts")
  })

  test("caps the text at the line limit and says how much was cut", () => {
    const capped = patchText(target, 4)
    expect(capped.split("\n")).toEqual([
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "… 4 more lines",
    ])
    const single = patchText(target, 1)
    expect(single).toBe("… 7 more lines")
  })

  test("is empty at a zero limit", () => {
    expect(patchText(target, 0)).toBe("")
    expect(patchText(target, -3)).toBe("")
  })

  test("describes a binary file instead of a patch", () => {
    expect(patchText(file({ binary: true }), 10)).toBe(
      ["diff --git a/src/a.ts b/src/a.ts", "Binary file not shown."].join("\n"),
    )
  })

  test("describes a withheld or empty file", () => {
    expect(patchText(file({ withheld: true }), 10)).toContain("Diff too large to display.")
    expect(patchText(file(), 10)).toContain("No text diff for this file.")
  })
})

describe("commitOptions", () => {
  const oldest = commit("aaa1111", "2026-01-01T10:00:00.000Z")
  const middle = commit("bbb2222", "2026-01-02T10:00:00.000Z")
  const newest = commit("ccc3333", "2026-01-03T10:00:00.000Z")

  test("lists the newest first from GitHub's oldest-first order", () => {
    const result = commitOptions([oldest, middle, newest], 10)
    expect(result.options.map((entry) => entry.sha)).toEqual(["ccc3333", "bbb2222", "aaa1111"])
    expect(result.more).toBe(0)
  })

  test("keeps same-second commits in newest-first order", () => {
    const first = commit("first11", "2026-02-01T10:00:00.000Z")
    const second = commit("second2", "2026-02-01T10:00:00.000Z")
    expect(commitOptions([first, second], 10).options.map((entry) => entry.sha)).toEqual(["second2", "first11"])
  })

  test("pages ten at a time and reports what is left", () => {
    const commits = Array.from({ length: 24 }, (_, index) =>
      commit(`sha${String(index).padStart(4, "0")}`, `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`),
    )
    const first = commitOptions(commits, 10)
    expect(first.options).toHaveLength(10)
    expect(first.more).toBe(14)
    expect(first.options[0]!.sha).toBe("sha0023")
    const second = commitOptions(commits, 20)
    expect(second.options).toHaveLength(20)
    expect(second.more).toBe(4)
  })

  test("copes with a zero or negative page size and empty input", () => {
    expect(commitOptions([oldest, newest], 0)).toEqual({ options: [], more: 2 })
    expect(commitOptions([oldest], -1).options).toEqual([])
    expect(commitOptions([], 10)).toEqual({ options: [], more: 0 })
  })

  test("sorts an unparsable date last", () => {
    const broken = commit("broken1", "not a time")
    expect(commitOptions([broken, newest], 10).options[0]!.sha).toBe("ccc3333")
  })
})

describe("code preferences", () => {
  test("falls back to the defaults for missing or malformed storage", () => {
    expect(parseCodePrefs(null)).toEqual(DEFAULT_CODE_PREFS)
    expect(parseCodePrefs("{")).toEqual(DEFAULT_CODE_PREFS)
    expect(parseCodePrefs("[1,2]")).toEqual(DEFAULT_CODE_PREFS)
  })

  test("reads each stored flag and ignores a wrong type", () => {
    expect(parseCodePrefs(JSON.stringify({ wrap: true, split: "yes", hideTests: true }))).toEqual({
      wrap: true,
      split: false,
      hideTests: true,
      tree: false,
    })
  })

  test("round-trips through the stored form", () => {
    const prefs = { wrap: true, split: true, hideTests: false, tree: true }
    expect(parseCodePrefs(serializeCodePrefs(prefs))).toEqual(prefs)
  })

  test("names its storage key", () => {
    expect(CODE_PREFS_STORAGE_KEY).toBe("opencode-pull-requests:code-prefs:v1")
  })
})

describe("statusLetter", () => {
  test("letters every status", () => {
    expect(statusLetter("added")).toBe("A")
    expect(statusLetter("removed")).toBe("D")
    expect(statusLetter("renamed")).toBe("R")
    expect(statusLetter("copied")).toBe("C")
    expect(statusLetter("modified")).toBe("M")
  })
})

// --- deep-link seeking -----------------------------------------------------------------------------------------------

describe("flashSelectors", () => {
  // A LEFT line number is the old file's, and in any file with a deletion the same number is also some row's new line
  // number. Seeking the new side first therefore flashed the wrong row for every thread on a deleted line.
  test("tries the requested side before the other one", () => {
    expect(flashSelectors("LEFT", 40)).toEqual(['[data-old-line="40"]', '[data-new-line="40"]'])
    expect(flashSelectors("RIGHT", 40)).toEqual(['[data-new-line="40"]', '[data-old-line="40"]'])
  })

  test("falls back to the other side so a guessed side still lands somewhere", () => {
    expect(flashSelectors("LEFT", 7)).toHaveLength(2)
    expect(flashSelectors("LEFT", 7)[1]).toBe('[data-new-line="7"]')
  })
})

describe("planCodeFocus", () => {
  const older = commit("aaa1111", "2026-01-01T10:00:00.000Z")
  const head = commit("bbb2222", "2026-01-02T10:00:00.000Z")
  const commits = [older, head]
  const files = [file()]
  const base = { visible: true, commit: null, commits, files }

  test("does nothing while the tab is not visible", () => {
    expect(planCodeFocus({ ...base, visible: false, focus: { path: "src/a.ts", line: 2 } })).toEqual({ kind: "idle" })
  })

  test("does nothing without a focus or a target inside it", () => {
    expect(planCodeFocus({ ...base, focus: undefined })).toEqual({ kind: "idle" })
    expect(planCodeFocus({ ...base, focus: {} })).toEqual({ kind: "idle" })
  })

  test("narrows to the requested commit before resolving a line", () => {
    expect(planCodeFocus({ ...base, focus: { commit: "bbb2222", path: "src/a.ts", line: 3, side: "RIGHT" } })).toEqual({
      kind: "scope",
      commit: "bbb2222",
    })
  })

  test("ignores a commit the activity no longer knows", () => {
    expect(planCodeFocus({ ...base, focus: { commit: "gone0000", path: "src/a.ts", line: 3 } })).toEqual({
      kind: "idle",
    })
  })

  test("waits for the commit list before calling a commit unknown", () => {
    expect(planCodeFocus({ ...base, commits: [], focus: { commit: "bbb2222", path: "src/a.ts" } })).toEqual({
      kind: "scope",
      commit: "bbb2222",
    })
  })

  test("seeks once the scope is the requested one, carrying the side", () => {
    const focus = { commit: "bbb2222", path: "src/a.ts", line: 40, side: "LEFT" as const }
    expect(planCodeFocus({ ...base, commit: "bbb2222", focus })).toEqual({
      kind: "seek",
      path: "src/a.ts",
      line: 40,
      side: "LEFT",
      key: "src/a.ts:40:LEFT:bbb2222",
    })
  })

  test("defaults the side to the new file", () => {
    expect(planCodeFocus({ ...base, focus: { path: "src/a.ts", line: 12 } })).toEqual({
      kind: "seek",
      path: "src/a.ts",
      line: 12,
      side: "RIGHT",
      key: "src/a.ts:12:RIGHT:",
    })
  })

  test("seeks a renamed file by the path the diff draws", () => {
    expect(
      planCodeFocus({
        ...base,
        files: [file({ path: "src/b.ts", previousPath: "src/a.ts" })],
        focus: { path: "src/a.ts", line: 2 },
      }),
    ).toEqual({ kind: "seek", path: "src/b.ts", line: 2, side: "RIGHT", key: "src/a.ts:2:RIGHT:" })
  })

  test("opens a file that has no line", () => {
    expect(planCodeFocus({ ...base, focus: { path: "src/a.ts" } })).toEqual({
      kind: "seek",
      path: "src/a.ts",
      line: null,
      side: "RIGHT",
      key: "src/a.ts::RIGHT:",
    })
  })

  test("waits while the diff has not loaded or lacks the file", () => {
    expect(planCodeFocus({ ...base, files: [], focus: { path: "src/a.ts", line: 2 } })).toEqual({ kind: "wait" })
    expect(planCodeFocus({ ...base, focus: { path: "src/other.ts", line: 2 } })).toEqual({ kind: "wait" })
  })

  test("names each request in the scope it was made for, so a repeat acts again", () => {
    const focus = { path: "src/a.ts", line: 2 }
    const scopedFocus = { commit: "bbb2222", path: "src/a.ts", line: 2 }
    const free = planCodeFocus({ ...base, focus })
    const scoped = planCodeFocus({ ...base, commit: "bbb2222", focus: scopedFocus })
    const same = planCodeFocus({ ...base, commit: "bbb2222", focus: scopedFocus })
    if (free.kind !== "seek" || scoped.kind !== "seek" || same.kind !== "seek") throw new Error("no seek plan")
    expect(scoped.key).not.toBe(free.key)
    expect(same.key).toBe(scoped.key)
  })

  // A thread card hands over only `path` and `line`; a thread on a deleted line numbers the old file, and the same
  // number is some row's new line number too.
  test("takes the side of the thread anchored at the line", () => {
    const sideOf = (path: string, line: number) =>
      path === "src/a.ts" && line === 40 ? ("LEFT" as const) : undefined
    expect(planCodeFocus({ ...base, focus: { path: "src/a.ts", line: 40 }, sideOf })).toEqual({
      kind: "seek",
      path: "src/a.ts",
      line: 40,
      side: "LEFT",
      key: "src/a.ts:40:LEFT:",
    })
  })

  test("prefers the side the request names over the one the thread has", () => {
    const sideOf = () => "LEFT" as const
    expect(planCodeFocus({ ...base, focus: { path: "src/a.ts", line: 40, side: "RIGHT" }, sideOf })).toEqual({
      kind: "seek",
      path: "src/a.ts",
      line: 40,
      side: "RIGHT",
      key: "src/a.ts:40:RIGHT:",
    })
  })
})

// --- one action per navigation ---------------------------------------------------------------------------------------

describe("isNewNavigation", () => {
  // The guard used to be a `path:line` string that was never reset when the focus was cleared, so after switching tab
  // by hand the same deep link did nothing at all.
  test("acts again for a fresh request object holding the same fields", () => {
    const request = { tab: "code", path: "src/a.ts", line: 42 }
    expect(isNewNavigation(request, { tab: "code", path: "src/a.ts", line: 42 })).toBe(true)
  })

  test("does not act twice on the same request object", () => {
    const request = { tab: "code", path: "src/a.ts", line: 42 }
    expect(isNewNavigation(request, request)).toBe(false)
  })

  test("ignores an absent request", () => {
    expect(isNewNavigation(undefined, undefined)).toBe(false)
    expect(isNewNavigation(undefined, { tab: "code" })).toBe(false)
  })

  test("acts on the first request after a cleared focus", () => {
    expect(isNewNavigation({ tab: "code", path: "src/a.ts" }, undefined)).toBe(true)
  })
})

// --- refused viewed writes -------------------------------------------------------------------------------------------
describe("revertFolds", () => {
  test("unfolds a file whose viewed write the host refused", () => {
    const current = { "src/a.ts": true }
    expect(revertFolds(current, [{ path: "src/a.ts", written: true, previous: undefined }])).toEqual({})
  })

  test("restores a fold the reader had decided before the press", () => {
    const current = { "src/a.ts": true, "src/b.ts": false }
    expect(revertFolds(current, [{ path: "src/a.ts", written: true, previous: false }])).toEqual({
      "src/a.ts": false,
      "src/b.ts": false,
    })
  })

  test("leaves a file the reader folded again after the press", () => {
    const current = { "src/a.ts": false }
    const presses = [{ path: "src/a.ts", written: true, previous: undefined }]
    expect(revertFolds(current, presses)).toBe(current)
  })

  test("reverts only the files of the refused batch", () => {
    const current = { "src/a.ts": true, "src/b.ts": true }
    const presses = [{ path: "src/a.ts", written: true, previous: undefined }]
    expect(revertFolds(current, presses)).toEqual({ "src/b.ts": true })
  })
})
