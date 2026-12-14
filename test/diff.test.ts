import { describe, expect, test } from "bun:test"
import { parseUnifiedDiff, patchToFile } from "../src/server/github/diff"

describe("parseUnifiedDiff", () => {
  test("an empty input has no files", () => {
    expect(parseUnifiedDiff("")).toEqual([])
    expect(parseUnifiedDiff("\n\n")).toEqual([])
  })

  test("reads a modified file and numbers every line", () => {
    const files = parseUnifiedDiff(`diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@ export function a() {
 line one
+added
 line two
 line three`)

    expect(files).toHaveLength(1)
    const file = files[0]!
    expect(file.path).toBe("src/a.ts")
    expect(file.previousPath).toBeNull()
    expect(file.status).toBe("modified")
    expect(file.additions).toBe(1)
    expect(file.deletions).toBe(0)
    expect(file.binary).toBe(false)
    expect(file.withheld).toBe(false)
    expect(file.viewed).toBe(false)
    expect(file.hunks).toHaveLength(1)

    const hunk = file.hunks[0]!
    expect(hunk.header).toBe("@@ -1,3 +1,4 @@ export function a() {")
    expect(hunk.oldStart).toBe(1)
    expect(hunk.oldLines).toBe(3)
    expect(hunk.newStart).toBe(1)
    expect(hunk.newLines).toBe(4)
    expect(hunk.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "line one" },
      { kind: "add", oldLine: null, newLine: 2, text: "added" },
      { kind: "context", oldLine: 2, newLine: 3, text: "line two" },
      { kind: "context", oldLine: 3, newLine: 4, text: "line three" },
    ])
  })

  test("numbers a hunk that does not start at line one", () => {
    const files = parseUnifiedDiff(`diff --git a/b.txt b/b.txt
--- a/b.txt
+++ b/b.txt
@@ -10,2 +20,3 @@ section
 keep
+inserted
-goes
 tail`)
    const lines = files[0]!.hunks[0]!.lines
    expect(lines.map((line) => [line.kind, line.oldLine, line.newLine])).toEqual([
      ["context", 10, 20],
      ["add", null, 21],
      ["del", 11, null],
      ["context", 12, 22],
    ])
    expect(files[0]!.additions).toBe(1)
    expect(files[0]!.deletions).toBe(1)
  })

  test("reads a new file", () => {
    const files = parseUnifiedDiff(`diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world`)
    const file = files[0]!
    expect(file.path).toBe("new.txt")
    expect(file.status).toBe("added")
    expect(file.additions).toBe(2)
    expect(file.deletions).toBe(0)
    expect(file.hunks[0]!.lines.map((line) => line.newLine)).toEqual([1, 2])
  })

  test("reads a deleted file", () => {
    const files = parseUnifiedDiff(`diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-bye
-now`)
    const file = files[0]!
    expect(file.path).toBe("gone.txt")
    expect(file.status).toBe("removed")
    expect(file.additions).toBe(0)
    expect(file.deletions).toBe(2)
    expect(file.hunks[0]!.lines.map((line) => line.oldLine)).toEqual([1, 2])
  })

  test("reads a rename with a change and unquoted paths holding spaces", () => {
    const files = parseUnifiedDiff(`diff --git a/old name.md b/new name.md
similarity index 80%
rename from old name.md
rename to new name.md
index aaaaaaa..bbbbbbb 100644
--- a/old name.md
+++ b/new name.md
@@ -1 +1 @@
-old
+new`)
    const file = files[0]!
    expect(file.path).toBe("new name.md")
    expect(file.previousPath).toBe("old name.md")
    expect(file.status).toBe("renamed")
    expect(file.additions).toBe(1)
    expect(file.deletions).toBe(1)
  })

  test("a mode-only change has a path and no hunks", () => {
    const files = parseUnifiedDiff(`diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755`)
    const file = files[0]!
    expect(file.path).toBe("run.sh")
    expect(file.status).toBe("modified")
    expect(file.hunks).toEqual([])
    expect(file.additions).toBe(0)
  })

  test("reads a pure rename with no hunks", () => {
    const files = parseUnifiedDiff(`diff --git a/a.txt b/b.txt
similarity index 100%
rename from a.txt
rename to b.txt`)
    expect(files[0]!.status).toBe("renamed")
    expect(files[0]!.previousPath).toBe("a.txt")
    expect(files[0]!.path).toBe("b.txt")
    expect(files[0]!.hunks).toEqual([])
  })

  test("reads a copy", () => {
    const files = parseUnifiedDiff(`diff --git a/x.txt b/y.txt
similarity index 90%
copy from x.txt
copy to y.txt
--- a/x.txt
+++ b/y.txt
@@ -1,2 +1,3 @@
 keep
+extra
 tail`)
    const file = files[0]!
    expect(file.status).toBe("copied")
    expect(file.previousPath).toBe("x.txt")
    expect(file.path).toBe("y.txt")
  })

  test("reads a binary file marker", () => {
    const files = parseUnifiedDiff(`diff --git a/img.png b/img.png
index 1111111..2222222 100644
Binary files a/img.png and b/img.png differ`)
    expect(files[0]!.binary).toBe(true)
    expect(files[0]!.hunks).toEqual([])
    expect(files[0]!.path).toBe("img.png")
  })

  test("reads a GIT binary patch", () => {
    const files = parseUnifiedDiff(`diff --git a/blob.dat b/blob.dat
index 1111111..2222222 100644
GIT binary patch
literal 4
LcmZ?wbhEHbWMp7uXkc5`)
    expect(files[0]!.binary).toBe(true)
  })

  test("unquotes a path with escapes and non-ASCII bytes", () => {
    const files = parseUnifiedDiff(`diff --git "a/dir/caf\\303\\251.txt" "b/dir/caf\\303\\251.txt"
index 1111111..2222222 100644
--- "a/dir/caf\\303\\251.txt"
+++ "b/dir/caf\\303\\251.txt"
@@ -1 +1 @@
-a
+b`)
    expect(files[0]!.path).toBe("dir/café.txt")
    expect(files[0]!.additions).toBe(1)
  })

  test("unquotes a quoted path holding a space and a quote", () => {
    const files = parseUnifiedDiff(`diff --git "a/pa th/\\"quoted\\".txt" "b/pa th/\\"quoted\\".txt"
--- "a/pa th/\\"quoted\\".txt"
+++ "b/pa th/\\"quoted\\".txt"
@@ -1 +1 @@
-a
+b`)
    expect(files[0]!.path).toBe('pa th/"quoted".txt')
  })

  test("a hunk header without counts means one line", () => {
    const files = parseUnifiedDiff(`diff --git a/x b/x
--- a/x
+++ b/x
@@ -5 +5 @@
-a
+b`)
    const hunk = files[0]!.hunks[0]!
    expect(hunk.oldLines).toBe(1)
    expect(hunk.newLines).toBe(1)
    expect(hunk.lines[0]).toEqual({ kind: "del", oldLine: 5, newLine: null, text: "a" })
    expect(hunk.lines[1]).toEqual({ kind: "add", oldLine: null, newLine: 5, text: "b" })
  })

  test("a zero-count side is honoured", () => {
    const files = parseUnifiedDiff(`diff --git a/x b/x
--- a/x
+++ b/x
@@ -3,0 +4,2 @@
+x
+y`)
    const hunk = files[0]!.hunks[0]!
    expect(hunk.oldLines).toBe(0)
    expect(hunk.newLines).toBe(2)
    expect(hunk.lines.map((line) => line.newLine)).toEqual([4, 5])
  })

  test("skips no-newline markers and keeps both files of a two-file diff", () => {
    const files = parseUnifiedDiff(`diff --git a/one.txt b/one.txt
--- a/one.txt
+++ b/one.txt
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
diff --git a/two.txt b/two.txt
--- a/two.txt
+++ b/two.txt
@@ -1,2 +1,2 @@
 keep
-gone
+added`)
    expect(files).toHaveLength(2)
    expect(files[0]!.path).toBe("one.txt")
    expect(files[0]!.hunks[0]!.lines).toHaveLength(2)
    expect(files[1]!.path).toBe("two.txt")
    expect(files[1]!.additions).toBe(1)
    expect(files[1]!.deletions).toBe(1)
  })

  test("a file section with no recognised body still yields the file", () => {
    const files = parseUnifiedDiff("diff --git a/empty.txt b/empty.txt")
    expect(files).toHaveLength(1)
    expect(files[0]!.path).toBe("empty.txt")
    expect(files[0]!.hunks).toEqual([])
  })

  test("a modified file whose name holds a space keeps its whole path", () => {
    const files = parseUnifiedDiff(`diff --git a/with space.txt b/with space.txt
index 1111111..2222222 100644
--- a/with space.txt\t
+++ b/with space.txt\t
@@ -1,2 +1,3 @@
 one
+TWO
 two`)
    expect(files).toHaveLength(1)
    expect(files[0]!.path).toBe("with space.txt")
    expect(files[0]!.additions).toBe(1)
  })

  test("a name holding spaces around another ` b/` keeps its whole path", () => {
    const files = parseUnifiedDiff(`diff --git a/dir b/g.txt b/dir b/g.txt
--- a/dir b/g.txt\t
+++ b/dir b/g.txt\t
@@ -1 +1 @@
-a
+B`)
    expect(files[0]!.path).toBe("dir b/g.txt")
  })

  test("an added file whose name holds a space takes its path from the new side marker", () => {
    const files = parseUnifiedDiff(`diff --git a/added file.txt b/added file.txt
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/added file.txt\t
@@ -0,0 +1 @@
+new`)
    const file = files[0]!
    expect(file.path).toBe("added file.txt")
    expect(file.status).toBe("added")
    expect(file.previousPath).toBeNull()
  })

  test("a deleted file whose name holds a space takes its path from the old side marker", () => {
    const files = parseUnifiedDiff(`diff --git a/gone file.txt b/gone file.txt
deleted file mode 100644
index 2222222..0000000
--- a/gone file.txt\t
+++ /dev/null
@@ -1 +0,0 @@
-gone`)
    const file = files[0]!
    expect(file.path).toBe("gone file.txt")
    expect(file.status).toBe("removed")
    expect(file.deletions).toBe(1)
  })

  test("a pure rename between names holding spaces has no hunks and both paths", () => {
    const files = parseUnifiedDiff(`diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt`)
    const file = files[0]!
    expect(file.path).toBe("new name.txt")
    expect(file.previousPath).toBe("old name.txt")
    expect(file.status).toBe("renamed")
    expect(file.hunks).toEqual([])
  })

  test("a renamed file with hunks and spaces in both names keeps both paths", () => {
    const files = parseUnifiedDiff(`diff --git a/old name.md b/new name.md
similarity index 80%
rename from old name.md
rename to new name.md
index aaaaaaa..bbbbbbb 100644
--- a/old name.md\t
+++ b/new name.md\t
@@ -1 +1 @@
-old
+new`)
    expect(files[0]!.path).toBe("new name.md")
    expect(files[0]!.previousPath).toBe("old name.md")
  })

  test("a binary file whose name holds a space keeps its whole path", () => {
    const files = parseUnifiedDiff(`diff --git a/img space.bin b/img space.bin
index 1111111..2222222 100644
Binary files a/img space.bin and b/img space.bin differ`)
    expect(files[0]!.path).toBe("img space.bin")
    expect(files[0]!.binary).toBe(true)
  })

  test("a mode-only change whose name holds a space keeps its whole path", () => {
    const files = parseUnifiedDiff(`diff --git a/run script.sh b/run script.sh
old mode 100644
new mode 100755`)
    expect(files[0]!.path).toBe("run script.sh")
    expect(files[0]!.hunks).toEqual([])
  })

  test("every file of a real git diff with spaces in six names parses", () => {
    // Captured from `git diff --cached` with default config: unquoted headers and a TAB after each marker.
    const files = parseUnifiedDiff(`diff --git a/added file.txt b/added file.txt
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/added file.txt\t
@@ -0,0 +1 @@
+new
diff --git a/dir b/g.txt b/dir b/g.txt
index 1111111..2222222 100644
--- a/dir b/g.txt\t
+++ b/dir b/g.txt\t
@@ -1 +1 @@
-a
+B
diff --git a/gone file.txt b/gone file.txt
deleted file mode 100644
index 2222222..0000000
--- a/gone file.txt\t
+++ /dev/null
@@ -1 +0,0 @@
-gone
diff --git a/img space.bin b/img space.bin
index 1111111..2222222 100644
Binary files a/img space.bin and b/img space.bin differ
diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt
diff --git a/run script.sh b/run script.sh
old mode 100644
new mode 100755
diff --git a/with space.txt b/with space.txt
index 1111111..2222222 100644
--- a/with space.txt\t
+++ b/with space.txt\t
@@ -1,2 +1,3 @@
 one
+TWO
 two`)
    expect(files.map((file) => [file.path, file.status])).toEqual([
      ["added file.txt", "added"],
      ["dir b/g.txt", "modified"],
      ["gone file.txt", "removed"],
      ["img space.bin", "modified"],
      ["new name.txt", "renamed"],
      ["run script.sh", "modified"],
      ["with space.txt", "modified"],
    ])
    expect(files[3]!.binary).toBe(true)
    expect(files[0]!.additions + files[1]!.additions + files[6]!.additions).toBe(3)
  })
})

describe("patchToFile", () => {
  test("maps a files-API row and numbers its hunks", () => {
    const file = patchToFile({
      filename: "src/a.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: "@@ -1,2 +1,3 @@\n keep\n+added\n tail",
    })
    expect(file.path).toBe("src/a.ts")
    expect(file.previousPath).toBeNull()
    expect(file.status).toBe("modified")
    expect(file.withheld).toBe(false)
    expect(file.binary).toBe(false)
    expect(file.hunks[0]!.lines.map((line) => [line.kind, line.oldLine, line.newLine])).toEqual([
      ["context", 1, 1],
      ["add", null, 2],
      ["context", 2, 3],
    ])
  })

  test("maps every status and a renamed row's previous path", () => {
    expect(patchToFile({ filename: "a", status: "added" }).status).toBe("added")
    expect(patchToFile({ filename: "a", status: "removed" }).status).toBe("removed")
    expect(patchToFile({ filename: "a", status: "copied" }).status).toBe("copied")
    expect(patchToFile({ filename: "a", status: "changed" }).status).toBe("modified")
    const renamed = patchToFile({ filename: "b", previous_filename: "a", status: "renamed" })
    expect(renamed.status).toBe("renamed")
    expect(renamed.previousPath).toBe("a")
    expect(patchToFile({ filename: "a", previous_filename: "b" }).status).toBe("renamed")
  })

  test("a patchless row with line counts is a withheld patch", () => {
    const file = patchToFile({ filename: "big.json", status: "modified", additions: 400, deletions: 200 })
    expect(file.withheld).toBe(true)
    expect(file.binary).toBe(false)
    expect(file.hunks).toEqual([])
  })

  test("a patchless row with no line counts is binary", () => {
    const file = patchToFile({ filename: "img.png", status: "modified", additions: 0, deletions: 0 })
    expect(file.binary).toBe(true)
    expect(file.withheld).toBe(false)
  })

  test("a pure rename or copy with no patch is not binary and not withheld", () => {
    const renamed = patchToFile({
      filename: "new name.md",
      previous_filename: "old name.md",
      status: "renamed",
      additions: 0,
      deletions: 0,
    })
    expect(renamed).toMatchObject({
      path: "new name.md",
      previousPath: "old name.md",
      status: "renamed",
      binary: false,
      withheld: false,
      hunks: [],
    })

    const copied = patchToFile({
      filename: "b.md",
      previous_filename: "a.md",
      status: "copied",
      additions: 0,
      deletions: 0,
    })
    expect(copied).toMatchObject({ binary: false, withheld: false, hunks: [] })
  })

  test("a rename with line counts but no patch is a withheld patch", () => {
    const file = patchToFile({
      filename: "b.md",
      previous_filename: "a.md",
      status: "renamed",
      additions: 40,
      deletions: 2,
    })
    expect(file).toMatchObject({ binary: false, withheld: true, hunks: [] })
  })
})
