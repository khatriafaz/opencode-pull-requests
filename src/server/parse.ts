/**
 * Pure text parsing: what a user may type to name a pull request, what a git remote URL means, and which pull requests
 * a finished `gh pr create` created. No I/O, so every rule is unit-tested directly.
 */
import { normalizeKey, prUrl } from "../key"
import type { PrKey } from "../types"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/client-runtime/src/pullRequestLinkInput.ts
/** What a user may type to name a pull request. Null when it is none of these. */
export type PrReference =
  | { kind: "url"; key: PrKey; url: string }
  | { kind: "number"; number: number }

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-github/src/shared/definition.ts
// `https://host/owner/name/pull/12`, with an optional scheme and any `/files`, `/commits/<sha>`, `/checks`, `?query`
// or `#fragment` tail. The host is not restricted: GitHub Enterprise hosts look the same.
const PULL_URL = /^(?:https?:\/\/)?([^/?#\s]+)\/([^/\s?#]+)\/([^/\s?#]+)\/pull\/(\d+)(?:[/?#]\S*)?$/iu
/** A host with at most one port. Userinfo (`user@`, `user:pass@`) would become part of the key and of every API URL. */
const PULL_HOST = /^[^\s@:]+(?::\d{1,5})?$/u
/** `12` or `#12`; no leading zero, no sign, no decimal. */
const NUMBER = /^#?([1-9]\d*)$/u
/** T3 unwraps the checkout command of each host; GitHub's is `gh pr checkout <argument>`. `view` is accepted too. */
const CHECKOUT_COMMAND = /^gh\s+pr\s+(?:checkout|view)\s+(.+)$/iu

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
// apps/server/src/orchestration-v2/PullRequestSyncReactor.ts:64-70 (COMMAND_START, CREATE_COMMANDS).
// A create command must start a shell command: at the start, after a separator, or after env assignments and wrappers.
const COMMAND_START =
  "(?:^|[;&|({`\\n]|\\b(?:do|then|else)\\s)\\s*(?:(?:\\w+=\\S*|env|time|nohup|timeout\\s+\\S+)\\s+)*"
const CREATE_COMMAND = new RegExp(`${COMMAND_START}gh\\s+pr\\s+create(?=$|[\\s;&|)])`, "gu")
/** Ends the command word under test, so `--help` belongs to the create that precedes it and nothing further. */
const COMMAND_END = /[;&|\n)]/u
/** `--help` (or `-h`) makes gh print usage instead of opening a pull request. */
const HELP_FLAG = /(^|\s)(?:--help|-h)(\s|$)/u
/**
 * A line of output that is nothing but a URL: how `gh pr create` prints the one it opened. A URL inside a sentence or
 * a table may name somebody else's pull request.
 */
const URL_LINE = /^[ \t]*(https?:\/\/\S+)[ \t]*$/gmu
/** A command beside the create that lists or views other pull requests, so a URL in the output proves nothing. */
const LISTS_PULL_REQUESTS = /\bgh\s+(?:pr\s+(?:list|status|view)|search\s+prs|api)\b/u
/** Punctuation a shell or a sentence may put right after a printed URL. */
const TRAILING_PUNCTUATION = /[).,;:!?]+$/u

function parsePullUrl(text: string): { key: PrKey; url: string } | null {
  const match = PULL_URL.exec(text.trim())
  if (!match) return null
  if (!PULL_HOST.test(match[1]!)) return null
  const number = Number(match[4])
  if (!Number.isSafeInteger(number) || number < 1) return null
  const key = normalizeKey({ host: match[1]!, repository: `${match[2]}/${match[3]}`, number })
  return { key, url: prUrl(key) }
}

/** The first non-flag argument of a checkout or view command, or null when there is none. */
function commandArgument(tail: string): string | null {
  for (const token of tail.trim().split(/\s+/u)) {
    if (token.length > 0 && !token.startsWith("-")) return token
  }
  return null
}

/** What a user may type to name a pull request: a URL, `12`, `#12`, or a `gh pr checkout`/`view` command. */
export function parsePrReference(text: string): PrReference | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const command = CHECKOUT_COMMAND.exec(trimmed)
  const candidate = command ? commandArgument(command[1]!) : trimmed
  if (candidate === null) return null
  const url = parsePullUrl(candidate)
  if (url !== null) return { kind: "url", key: url.key, url: url.url }
  const number = NUMBER.exec(candidate)
  if (number === null) return null
  const value = Number(number[1])
  return Number.isSafeInteger(value) ? { kind: "number", number: value } : null
}

/** `{host, repository}` (lower-case, `.git` stripped) from a git remote URL, or null. */
export function parseRemoteUrl(url: string): { host: string; repository: string } | null {
  const trimmed = url.trim()
  if (trimmed.length === 0) return null
  const scheme = /^(https?|git|ssh):\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+)$/iu.exec(trimmed)
  if (scheme !== null) {
    const protocol = scheme[1]!.toLowerCase()
    // An http(s) port is a web or api port worth keeping; on ssh and git it is only the transport port.
    const host = protocol === "https" || protocol === "http" ? scheme[2]! : scheme[2]!.replace(/:\d+$/u, "")
    return remoteRepository(host, scheme[3]!)
  }
  // The scp-like form `git@host:owner/name.git`, which has no scheme.
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u.exec(trimmed)
  if (scp !== null) return remoteRepository(scp[1]!, scp[2]!)
  return null
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/packages/source-control-github/src/shared/definition.ts:39-49
/** An owner or repository name GitHub allows. Nothing that `new URL` would read as a dot segment, query or fragment. */
const SEGMENT = /^[\w.-]+$/u

/** Builds the identity of a remote from its host and path, insisting on exactly `owner/name`. */
function remoteRepository(host: string, path: string): { host: string; repository: string } | null {
  const segments = path.replace(/\/+$/u, "").split("/")
  if (segments.length !== 2) return null
  if (!segments.every((segment) => SEGMENT.test(segment) && segment !== "." && segment !== "..")) return null
  // Only a `.git` at the very end is the transport suffix; one followed by anything is part of a longer path.
  const name = segments[1]!.replace(/\.git$/iu, "")
  if (name.length === 0) return null
  const cleanHost = host.trim().toLowerCase().replace(/\/+$/u, "")
  if (cleanHost.length === 0 || /[\s/?#@]/u.test(cleanHost)) return null
  return { host: cleanHost, repository: `${segments[0]}/${name}`.toLowerCase() }
}

/** The command with quoted strings and comments blanked, so text they hold is not read as something that runs. */
function shellCode(command: string): string {
  let result = ""
  let index = 0
  while (index < command.length) {
    const char = command[index]!
    if (char === "'") {
      const end = command.indexOf("'", index + 1)
      result += " "
      index = end === -1 ? command.length : end + 1
      continue
    }
    if (char === "\"") {
      let end = index + 1
      while (end < command.length && command[end] !== "\"") end += command[end] === "\\" ? 2 : 1
      result += " "
      index = Math.min(end + 1, command.length)
      continue
    }
    if (char === "#" && (index === 0 || /\s/u.test(command[index - 1]!))) {
      const end = command.indexOf("\n", index)
      result += " "
      index = end === -1 ? command.length : end
      continue
    }
    result += char
    index += 1
  }
  return result
}

/** Whether a shell command line creates a pull request with the GitHub CLI. */
export function isPrCreateCommand(command: string): boolean {
  const code = shellCode(command)
  for (const match of code.matchAll(CREATE_COMMAND)) {
    const rest = code.slice((match.index ?? 0) + match[0].length)
    const stop = rest.search(COMMAND_END)
    const tail = stop === -1 ? rest : rest.slice(0, stop)
    // `gh pr create --help` prints usage; a later `gh pr create` in the same line still counts.
    if (!HELP_FLAG.test(tail)) return true
  }
  return false
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): t3code/apps/server/src/orchestration-v2/PullRequestSyncReactor.ts:285-305
/**
 * Pull request URLs a finished `gh pr create` printed. Only a line that is nothing but a URL counts, and a command
 * line that also lists pull requests proves nothing: the URL may name somebody else's. Canonical, deduped, in order.
 */
export function createdPrUrls(command: string, output: string): string[] {
  if (!isPrCreateCommand(command)) return []
  if (LISTS_PULL_REQUESTS.test(shellCode(command))) return []
  const urls: string[] = []
  const seen = new Set<string>()
  for (const [, raw = ""] of output.matchAll(URL_LINE)) {
    const parsed = parsePullUrl(raw.replace(TRAILING_PUNCTUATION, ""))
    if (parsed === null || seen.has(parsed.url)) continue
    seen.add(parsed.url)
    urls.push(parsed.url)
  }
  return urls
}
