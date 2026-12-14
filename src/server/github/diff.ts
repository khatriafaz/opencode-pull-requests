/**
 * Unified diff parsing. Two shapes arrive: the whole patch from `Accept: application/vnd.github.diff` (file sections
 * with headers), and one file's `patch` from the REST files API (hunks only). Both become `DiffFile`.
 */
import type { DiffFile, DiffFileStatus, DiffHunk, DiffLineKind } from "../../types"

interface HunkState {
  file: DiffFile
  hunk: DiffHunk
  oldLine: number
  newLine: number
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/** A whole unified diff, one entry per file. Unknown metadata lines are ignored; an empty input has no files. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const source = text.replace(/\r\n/g, "\n")
  if (source.trim().length === 0) return []
  const files: DiffFile[] = []
  let file: DiffFile | null = null
  let hunk: HunkState | null = null

  const finish = () => {
    if (file !== null) files.push(file)
    file = null
    hunk = null
  }

  for (const line of source.split("\n")) {
    if (line.startsWith("diff --git ")) {
      finish()
      file = startFile(line)
      continue
    }
    if (file === null) continue
    if (hunk !== null) {
      const marker = line.charAt(0)
      if (marker === "+") {
        appendLine(hunk, "add", line.slice(1))
        continue
      }
      if (marker === "-") {
        appendLine(hunk, "del", line.slice(1))
        continue
      }
      if (marker === " ") {
        appendLine(hunk, "context", line.slice(1))
        continue
      }
      if (marker === "\\") continue
      // Anything else ends the hunk; the line is then read as the next header.
      hunk = null
    }
    if (line.startsWith("@@")) {
      hunk = startHunk(file, line)
      continue
    }
    applyMetadata(file, line)
  }
  finish()
  return files
}

export interface FilesApiFile {
  filename: string
  previous_filename?: string | null
  status?: string | null
  additions?: number | null
  deletions?: number | null
  patch?: string | null
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/server/gitHubPullRequestJson.ts
/**
 * One row of `GET /pulls/{n}/files` as a `DiffFile`. The files API has no binary flag: a file it reports as 0/0 with
 * no patch is binary, and one that has line counts but no patch is a patch the host withheld. A rename or copy with
 * no line counts is neither: it was moved without a content change.
 */
export function patchToFile(file: FilesApiFile): DiffFile {
  const additions = file.additions ?? 0
  const deletions = file.deletions ?? 0
  const patch = file.patch ?? null
  const hasPatch = typeof patch === "string" && patch.trim().length > 0
  const status = toFileStatus(file.status, file.previous_filename ?? null)
  // A move with no content change shows nothing and withholds nothing: only a bare 0/0 row that stayed put is binary.
  const moved = (status === "renamed" || status === "copied") && additions === 0 && deletions === 0
  const binary = !hasPatch && additions === 0 && deletions === 0 && !moved
  return {
    path: file.filename,
    previousPath: file.previous_filename ?? null,
    status,
    additions,
    deletions,
    binary,
    withheld: !hasPatch && !binary && !moved,
    hunks: hasPatch ? parsePatchHunks(patch) : [],
    viewed: false,
  }
}

function toFileStatus(status: string | null | undefined, previous: string | null): DiffFileStatus {
  switch (status?.trim().toLowerCase()) {
    case "added":
      return "added"
    case "removed":
      return "removed"
    case "renamed":
      return "renamed"
    case "copied":
      return "copied"
    case "modified":
    case "changed":
      return "modified"
    default:
      return previous === null ? "modified" : "renamed"
  }
}

function emptyFile(path: string): DiffFile {
  return {
    path,
    previousPath: null,
    status: "modified",
    additions: 0,
    deletions: 0,
    binary: false,
    withheld: false,
    hunks: [],
    viewed: false,
  }
}

/** A file's section header (`diff --git a/x b/y`); the second path is the current one. */
function startFile(line: string): DiffFile {
  const rest = line.slice("diff --git ".length)
  return emptyFile(stripPrefix(headerPath(rest) ?? rest))
}

function startHunk(file: DiffFile, header: string): HunkState | null {
  const match = HUNK_HEADER.exec(header)
  if (match === null) return null
  const oldStart = Number(match[1])
  const oldLines = match[2] === undefined ? 1 : Number(match[2])
  const newStart = Number(match[3])
  const newLines = match[4] === undefined ? 1 : Number(match[4])
  const hunk: DiffHunk = { header, oldStart, oldLines, newStart, newLines, lines: [] }
  file.hunks.push(hunk)
  return { file, hunk, oldLine: oldStart, newLine: newStart }
}

/** One body line, numbering it from the hunk's starts and counting it on the file. */
function appendLine(state: HunkState, kind: DiffLineKind, text: string): void {
  if (kind === "context") {
    state.hunk.lines.push({ kind, oldLine: state.oldLine, newLine: state.newLine, text })
    state.oldLine += 1
    state.newLine += 1
    return
  }
  if (kind === "add") {
    state.hunk.lines.push({ kind, oldLine: null, newLine: state.newLine, text })
    state.newLine += 1
    state.file.additions += 1
    return
  }
  state.hunk.lines.push({ kind, oldLine: state.oldLine, newLine: null, text })
  state.oldLine += 1
  state.file.deletions += 1
}

/** File-level metadata lines. A mode-only change has no hunks and stays "modified". */
function applyMetadata(file: DiffFile, line: string): void {
  if (line.startsWith("new file mode ")) {
    file.status = "added"
    return
  }
  if (line.startsWith("deleted file mode ")) {
    file.status = "removed"
    return
  }
  if (line.startsWith("rename from ")) {
    file.status = "renamed"
    file.previousPath = unquotePath(line.slice("rename from ".length))
    return
  }
  if (line.startsWith("rename to ")) {
    file.status = "renamed"
    file.path = unquotePath(line.slice("rename to ".length))
    return
  }
  if (line.startsWith("copy from ")) {
    file.status = "copied"
    file.previousPath = unquotePath(line.slice("copy from ".length))
    return
  }
  if (line.startsWith("copy to ")) {
    file.status = "copied"
    file.path = unquotePath(line.slice("copy to ".length))
    return
  }
  if (line.startsWith("--- ")) {
    const oldPath = markerPath(line.slice(4))
    if (oldPath === null) {
      // `/dev/null` on the old side is a file that did not exist: a new file (unless a rename already said so).
      if (file.status !== "renamed" && file.status !== "copied") file.status = "added"
    } else if (file.status === "removed") {
      // A deleted file's new side is `/dev/null`, so only this marker still carries the name.
      file.path = oldPath
    }
    return
  }
  if (line.startsWith("+++ ")) {
    const newPath = markerPath(line.slice(4))
    if (newPath === null) {
      if (file.status !== "added") file.status = "removed"
    } else {
      // The markers are authoritative: a `diff --git` header with spaces in the name cannot be split reliably.
      file.path = newPath
    }
    return
  }
  if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
    file.binary = true
  }
}

/** The hunks of one file's files-API `patch` (no `diff --git` section header). */
function parsePatchHunks(patch: string): DiffHunk[] {
  const file = emptyFile("")
  let hunk: HunkState | null = null
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    if (hunk !== null) {
      const marker = line.charAt(0)
      if (marker === "+") {
        appendLine(hunk, "add", line.slice(1))
        continue
      }
      if (marker === "-") {
        appendLine(hunk, "del", line.slice(1))
        continue
      }
      if (marker === " ") {
        appendLine(hunk, "context", line.slice(1))
        continue
      }
      if (marker === "\\") continue
      hunk = null
    }
    if (line.startsWith("@@")) hunk = startHunk(file, line)
  }
  return file.hunks
}

/**
 * The path of a `---`/`+++` marker, or null for `/dev/null` (or a marker with no name). A marker may carry a TAB and
 * a timestamp after the name, which are not part of the path.
 */
function markerPath(value: string): string | null {
  const tab = value.indexOf("\t")
  const text = (tab < 0 ? value : value.slice(0, tab)).trim()
  if (text.length === 0 || text === "/dev/null") return null
  return stripPrefix(unquotePath(text))
}

/** Drops git's `a/` or `b/` side prefix. */
function stripPrefix(path: string): string {
  return path.startsWith("a/") || path.startsWith("b/") ? path.slice(2) : path
}

/**
 * The new-side path token of a `diff --git` header remainder, quoted or bare, or null when there is nothing to read.
 * Git writes these headers unquoted unless a name holds a control character, a quote or a backslash, so spaces are
 * ambiguous; the header is only a fallback, since `---`/`+++` and `rename`/`copy` lines are authoritative.
 */
function headerPath(input: string): string | null {
  const text = input.trim()
  if (text.length === 0) return null
  if (text.startsWith('"')) {
    const end = closingQuote(text)
    if (end < 0) return text
    const first = unquotePath(text.slice(0, end + 1))
    const tail = text.slice(end + 1).trim()
    if (!tail.startsWith('"')) return tail.length === 0 ? first : tail
    const tailEnd = closingQuote(tail)
    return tailEnd < 0 ? first : unquotePath(tail.slice(0, tailEnd + 1))
  }
  // "a/<p> b/<p>": both paths are the same, so the remainder halves exactly.
  const shared = sharedPath(text)
  if (shared !== null) return text.slice(shared)
  // Otherwise the second path's ` b/` is the separator, taken from the right in case the name holds one too.
  const separator = text.lastIndexOf(" b/")
  if (separator > 0) return text.slice(separator + 1)
  const space = text.indexOf(" ")
  if (space < 0) return text
  return text.slice(space + 1)
}

/** Where the second path of an equal-halves `a/<p> b/<p>` header begins, or null when it is not one. */
function sharedPath(text: string): number | null {
  if (!text.startsWith("a/")) return null
  const size = (text.length - 5) / 2
  if (!Number.isInteger(size) || size < 0) return null
  const cut = 2 + size
  if (text.charAt(cut) !== " " || !text.startsWith("b/", cut + 1)) return null
  return text.slice(2, cut) === text.slice(cut + 3) ? cut + 1 : null
}

function closingQuote(text: string): number {
  for (let index = 1; index < text.length; index++) {
    const character = text[index]
    if (character === "\\") {
      index += 1
      continue
    }
    if (character === '"') return index
  }
  return -1
}

/** Git's C-style quoted path, including octal UTF-8 bytes, back to the path itself. */
function unquotePath(value: string): string {
  const text = value.trim()
  if (!text.startsWith('"')) return text
  const body = text.length > 1 && text.endsWith('"') ? text.slice(1, -1) : text.slice(1)
  const decoder = new TextDecoder()
  const characters: string[] = []
  let bytes: number[] = []
  const flush = () => {
    if (bytes.length === 0) return
    characters.push(decoder.decode(new Uint8Array(bytes)))
    bytes = []
  }
  for (let index = 0; index < body.length; index++) {
    const character = body[index]!
    if (character !== "\\") {
      flush()
      characters.push(character)
      continue
    }
    const next = body[++index]
    if (next === undefined) break
    if (/[0-7]/.test(next)) {
      let digits = next
      while (digits.length < 3 && /[0-7]/.test(body[index + 1] ?? "")) digits += body[++index]
      bytes.push(Number.parseInt(digits, 8) & 0xff)
      continue
    }
    flush()
    switch (next) {
      case "n":
        characters.push("\n")
        break
      case "t":
        characters.push("\t")
        break
      case "r":
        characters.push("\r")
        break
      case "b":
        characters.push("\b")
        break
      case "f":
        characters.push("\f")
        break
      case "v":
        characters.push("\v")
        break
      case "a":
        characters.push("\u0007")
        break
      default:
        characters.push(next)
    }
  }
  flush()
  return characters.join("")
}
