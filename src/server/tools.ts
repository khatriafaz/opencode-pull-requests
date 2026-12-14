/**
 * Agent tools in the `pull_requests` namespace.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/mcp/toolkits/pullRequests/tools.ts and
 * handlers.ts (the 18 MCP tools, trimmed to the ones this plugin exposes). T3 defaults a tool's target to "this
 * thread's branch's pull request"; here it is the session's primary link, and a subagent acts on its root session.
 */
import { displayState, keyString, prUrl, sameKey } from "../key"
import type {
  ChecksSummary,
  PrComment,
  PrDetail,
  PrDiff,
  PrKey,
  PrListQuery,
  ReviewDraftComment,
  ReviewThread,
  SessionLinks,
  WatchUntil,
} from "../types"
import { PrError, isPrError } from "./ports"
import type { Exec, LinkStore, PrReads, PrWrites, RepoResolver, SessionPort } from "./ports"

/** One agent tool: a name, a description, a JSON Schema and a handler that returns plain text. */
export interface ToolDef {
  name: string
  description: string
  /** JSON Schema, `type: "object"`, `additionalProperties: false`. */
  input: Record<string, unknown>
  execute(input: unknown, context: { sessionID: string }): Promise<string>
}

/** Everything the tools need. `resolve` and `view` are the session-link surface, injected by the server part. */
export interface ToolDeps {
  store: LinkStore
  reads: PrReads
  writes: PrWrites
  repos: RepoResolver
  sessions: SessionPort
  exec: Exec
  watcher: {
    start(sessionID: string, key: PrKey, until?: WatchUntil): Promise<void>
    stop(sessionID: string, key: PrKey): Promise<void>
  }
  /** Resolves what was typed (URL, number, checkout command) for a session to a pull request. Throws PrError. */
  resolve(sessionID: string, text: string): Promise<{ key: PrKey; url: string }>
  /** The session's links as the UI sees them. */
  view(sessionID: string): Promise<SessionLinks>
}

/** The tool namespace: every tool is `pull_requests.<name>`. */
export const TOOL_NAMESPACE = "pull_requests"

/** The diff included by `read` is cut at this many characters, so one huge pull request cannot flood the context. */
const DIFF_LIMIT = 60_000
/** `list_linked` shows at most this many links, like T3's page size. */
const LINKED_LIMIT = 50
/** A review carries at most this many line comments. */
const REVIEW_COMMENT_LIMIT = 50

type Fields = Record<string, unknown>

const fieldsOf = (input: unknown): Fields =>
  typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Fields) : {}

const str = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  return text === "" ? undefined : text
}

/**
 * A present value of the wrong type is an error, never a silent default: a tool must not do something other than what
 * it was asked, and must not write anything when an argument cannot be read.
 */
const invalid: (message: string) => never = (message) => {
  throw new PrError("invalid_input", message)
}

/** A present string. A non-string is an error; an empty string counts as absent. */
const textOf = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "string") return invalid(`\`${name}\` must be a string.`)
  const text = value.trim()
  return text === "" ? undefined : text
}

const boolOf = (value: unknown, name: string): boolean | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") return invalid(`\`${name}\` must be true or false.`)
  return value
}

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

const oneOf = <T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
  message?: string,
): T | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    return invalid(message ?? `\`${name}\` accepts only: ${allowed.join(", ")}.`)
  }
  return value as T
}

/**
 * A present array of strings, trimmed, empty entries dropped. A non-array (or a non-string item) is an error:
 * `{labels: "bug"}` must never be read as "remove every label".
 */
const stringArrayOf = (value: unknown, name: string): string[] | undefined => {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return invalid(`\`${name}\` must be an array of strings.`)
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== "string") return invalid(`\`${name}\` must be an array of strings.`)
    const text = item.trim()
    if (text !== "") items.push(text)
  }
  return items
}

/**
 * A tool's `pr`: a URL or a positive number, sent as either a string or a JSON number. Any other present value is an
 * error, so a `pr` that was supplied never falls back to the session's primary pull request.
 */
const prOf = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value <= 0) return invalid("`pr` must be a URL or a number.")
    return String(value)
  }
  const text = typeof value === "string" ? value.trim() : ""
  if (text === "") return invalid("`pr` must be a URL or a number.")
  return text
}

/** Git prints remote URLs in its fatal messages; a token in the user-info part must never reach a caller. */
const redact = (text: string): string => text.replace(/\/\/[^/@\s]+@/g, "//***@")

const firstLine = (text: string): string => {
  const line = redact(text)
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  return line ?? "git failed"
}

const shortSha = (sha: string): string => sha.slice(0, 7)

const clipped = (text: string, max: number): string => {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max).trimEnd()}…`
}

const READ_SECTIONS = ["body", "checks", "threads", "comments", "diff"] as const
type ReadSection = (typeof READ_SECTIONS)[number]

const LIST_STATES = ["open", "closed", "merged", "all"] as const
const LIST_INVOLVEMENTS = ["authored", "reviewing", "all"] as const

const untilOf = (value: unknown): WatchUntil | undefined =>
  oneOf(value, "until", ["checks", "merged"] as const, '`until` must be "checks" or "merged".')

const includeOf = (value: unknown): ReadSection[] => {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new PrError("invalid_input", "`include` must be an array of section names.")
  const wanted: ReadSection[] = []
  for (const item of value) {
    if (typeof item !== "string" || !(READ_SECTIONS as readonly string[]).includes(item)) {
      throw new PrError("invalid_input", `\`include\` accepts only: ${READ_SECTIONS.join(", ")}.`)
    }
    // Checked against READ_SECTIONS just above.
    wanted.push(item as ReadSection)
  }
  return wanted
}

const renderDiff = (diff: PrDiff): string => {
  const parts: string[] = []
  for (const file of diff.files) {
    const from =
      file.previousPath === null || file.previousPath === file.path ? "" : ` (from ${file.previousPath})`
    const marks = `${from}${file.binary ? " (binary)" : ""}${file.withheld ? " (patch withheld by the host)" : ""}`
    parts.push(`--- ${file.status} ${file.path} +${file.additions} -${file.deletions}${marks}`)
    for (const hunk of file.hunks) {
      parts.push(hunk.header)
      for (const line of hunk.lines) {
        parts.push(`${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)
      }
    }
  }
  const text = parts.join("\n")
  if (text === "") return "(no changed files)"
  if (text.length <= DIFF_LIMIT) return text
  return `${text.slice(0, DIFF_LIMIT)}\n… diff trimmed at ${DIFF_LIMIT} characters; read it on GitHub for the rest.`
}

/**
 * Builds every tool. Each handler catches `PrError` and returns its message, so an agent sees a sentence instead of a
 * failed call for anything expected: a merged pull request, a missing link, a host refusal.
 */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/mcp/toolkits/pullRequests/tools.ts
export function buildTools(deps: ToolDeps): ToolDef[] {
  /** Subagents act on their root session's links, like a T3 child thread reports to its creator. */
  const rootOf = async (sessionID: string): Promise<string> => {
    let id = sessionID
    for (let depth = 0; depth < 32; depth += 1) {
      const info = await deps.sessions.get(id)
      if (info === null || info.parentID === null) return id
      id = info.parentID
    }
    return id
  }

  const named = (key: PrKey): string => `${key.repository}#${key.number}`

  /** A bare key, so a link's snapshot or a summary's title never travels into a write. */
  const bareKey = (key: PrKey): PrKey => ({ host: key.host, repository: key.repository, number: key.number })

  const primaryTarget = async (root: string): Promise<{ key: PrKey; url: string }> => {
    const view = await deps.view(root)
    const primary = view.primary
    if (primary === null) {
      throw new PrError(
        "invalid_input",
        "No pull request is linked to this session. Pass `pr` as a URL or number, or link one first.",
      )
    }
    const link = view.links.find((candidate) => sameKey(candidate, primary))
    return { key: bareKey(primary), url: link?.url ?? prUrl(primary) }
  }

  const targetOf = async (sessionID: string, pr: string | undefined) => {
    const root = await rootOf(sessionID)
    if (pr === undefined) return { root, ...(await primaryTarget(root)) }
    const resolved = await deps.resolve(root, pr)
    return { root, key: bareKey(resolved.key), url: resolved.url }
  }

  /** The repository's default branch from `<remote>/HEAD`; null when the remote has no such symref. */
  const defaultBranchOf = async (directory: string, remote: string): Promise<string | null> => {
    const result = await deps.exec(
      "git",
      ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`],
      { cwd: directory },
    )
    if (!result.ok) return null
    const ref = result.stdout.trim()
    const name = ref.startsWith(`${remote}/`) ? ref.slice(remote.length + 1) : ref
    return name === "" ? null : name
  }

  const renderChecks = (checks: ChecksSummary): string[] => [
    `${checks.total} checks: ${checks.passed} passed, ${checks.failed} failed, ${checks.pending} pending.`,
    ...checks.checks
      .slice(0, 60)
      .map((check) => `- ${check.name}: ${check.status}${check.url === null ? "" : ` ${check.url}`}`),
    ...(checks.workflowApprovalsRequired > 0
      ? [`${checks.workflowApprovalsRequired} workflow run(s) wait for a maintainer to approve them.`]
      : []),
  ]

  const renderRead = (
    detail: PrDetail,
    checks: ChecksSummary,
    input: {
      include: ReadSection[]
      includeResolved: boolean
      threads: ReviewThread[]
      comments: PrComment[]
      truncated: boolean
    },
  ): string => {
    const state = displayState(detail)
    const facts = [
      state,
      `${detail.headBranch} → ${detail.baseBranch}`,
      `head ${shortSha(detail.headSha)}`,
      detail.mergeability,
      detail.behindBy === null ? "behind by unknown" : `behind by ${detail.behindBy}`,
      detail.autoMergeEnabled ? `auto-merge on (${detail.autoMergeMethod ?? "default"})` : "auto-merge off",
      `checks ${detail.checks}`,
    ]
    const unresolved = input.threads.filter((thread) => !thread.isResolved).length
    const lines: string[] = [
      `${named(detail)} ${detail.title}`,
      facts.join(" · "),
      `Unresolved review threads: ${unresolved}`,
    ]
    if (input.include.includes("body")) {
      lines.push("", "Body:", detail.body.trim() === "" ? "(empty)" : detail.body.trim())
    }
    if (input.include.includes("checks")) lines.push("", "Checks:", ...renderChecks(checks))
    if (input.include.includes("threads")) {
      const shown = input.threads.filter((thread) => input.includeResolved || !thread.isResolved)
      lines.push("", shown.length === 0 ? "No review threads." : "Review threads:")
      for (const thread of shown) {
        const first = thread.comments[0]
        const author = first?.author?.login ?? "ghost"
        const where = thread.line === null ? thread.path : `${thread.path}:${thread.line}`
        const status = thread.isResolved ? "resolved" : "unresolved"
        const said = first === undefined ? "" : `: ${clipped(first.body, 300)}`
        lines.push(`- ${thread.id} ${where} by ${author} (${status})${said}`)
      }
    }
    if (input.include.includes("comments")) {
      const shown = input.comments.slice(-30)
      lines.push("", shown.length === 0 ? "No comments." : "Comments:")
      for (const comment of shown) {
        lines.push(`- ${comment.author?.login ?? "ghost"} (${comment.kind}): ${clipped(comment.body, 300)}`)
      }
      if (input.truncated) lines.push("The conversation was truncated; more exists on GitHub.")
    }
    return lines.join("\n")
  }

  const requires = (value: string | undefined, message: string): string => {
    if (value === undefined) throw new PrError("invalid_input", message)
    return value
  }

  const guarded =
    (run: (input: unknown, context: { sessionID: string }) => Promise<string>) =>
    async (input: unknown, context: { sessionID: string }): Promise<string> => {
      try {
        return await run(input, context)
      } catch (error) {
        if (isPrError(error)) return error.message
        return error instanceof Error && error.message !== "" ? error.message : "The pull request tool failed."
      }
    }

  /** The `pr` property every targeting tool shares: a URL string or a pull request number. */
  const prProperty = (): Record<string, unknown> => ({
    type: ["string", "integer"],
    minimum: 1,
    description: "Pull request URL or number. Default: the session's primary pull request.",
  })

  const prInput = (): Record<string, unknown> => ({
    type: "object",
    properties: { pr: prProperty() },
    additionalProperties: false,
  })

  return [
    {
      name: "link",
      description:
        "Link a pull request to this session so the panel shows its status. For several pull requests, " +
          "use `link_many`.",
      input: prInput(),
      execute: guarded(async (raw, context) => {
        const target = await targetOf(context.sessionID, prOf(fieldsOf(raw).pr))
        const before = await deps.view(target.root)
        const linked = before.links.some((link) => sameKey(link, target.key))
        const result = await deps.store.link(target.root, {
          key: target.key,
          url: target.url,
          source: "agent",
        })
        if (linked || !result.added) return `${named(target.key)} is already linked. ${target.url}`
        return `Linked ${named(target.key)}: ${target.url}`
      }),
    },
    {
      name: "link_many",
      description:
        "Link several pull requests to this session at once. Use it instead of one `link` per pull request. " +
          "Text that is not a pull request comes back unresolved.",
      input: {
        type: "object",
        properties: {
          urls: { type: "array", items: { type: "string" }, minItems: 1 },
        },
        required: ["urls"],
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const root = await rootOf(context.sessionID)
        const urls = stringArrayOf(fieldsOf(raw).urls, "urls") ?? []
        if (urls.length === 0) throw new PrError("invalid_input", "Pass `urls`: at least one pull request URL.")
        const added: string[] = []
        const already: string[] = []
        const unresolved: string[] = []
        const seen = new Set((await deps.view(root)).links.map((link) => keyString(link)))
        for (const text of urls) {
          try {
            const resolved = await deps.resolve(root, text)
            const key = keyString(resolved.key)
            const wasLinked = seen.has(key)
            const result = await deps.store.link(root, {
              key: bareKey(resolved.key),
              url: resolved.url,
              source: "agent",
            })
            seen.add(key)
            const line = `${named(resolved.key)} ${resolved.url}`
            if (wasLinked || !result.added) already.push(line)
            else added.push(line)
          } catch (error) {
            if (!isPrError(error)) throw error
            unresolved.push(`"${text}": ${error.message}`)
          }
        }
        return [
          `Linked ${added.length} of ${urls.length} pull request(s).`,
          ...added.map((line) => `- ${line}`),
          ...(already.length === 0 ? [] : ["Already linked:", ...already.map((line) => `- ${line}`)]),
          ...(unresolved.length === 0 ? [] : ["Could not resolve:", ...unresolved.map((line) => `- ${line}`)]),
        ].join("\n")
      }),
    },
    {
      name: "unlink",
      description: "Remove a pull request link from this session. Succeeds when it was not linked.",
      input: prInput(),
      execute: guarded(async (raw, context) => {
        const target = await targetOf(context.sessionID, prOf(fieldsOf(raw).pr))
        const result = await deps.store.unlink(target.root, target.key)
        if (!result.removed) return `${named(target.key)} was not linked.`
        return `Unlinked ${named(target.key)}. It stays on GitHub.`
      }),
    },
    {
      name: "unlink_many",
      description:
        "Unlink this session's pull requests whose last known state is one of `states`. Use it instead of one " +
          "`unlink` per pull request. Pull requests with no known state stay linked.",
      input: {
        type: "object",
        properties: {
          states: {
            type: "array",
            items: { type: "string", enum: ["merged", "closed"] },
            minItems: 1,
          },
        },
        required: ["states"],
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const root = await rootOf(context.sessionID)
        const wanted = stringArrayOf(fieldsOf(raw).states, "states") ?? []
        if (wanted.length === 0) throw new PrError("invalid_input", "Pass `states`: merged, closed, or both.")
        for (const state of wanted) {
          if (state !== "merged" && state !== "closed") {
            throw new PrError("invalid_input", "`states` accepts only: merged, closed.")
          }
        }
        const view = await deps.view(root)
        const doomed = view.links.filter(
          (link) => link.snapshot !== null && (wanted as string[]).includes(link.snapshot.state),
        )
        const unlinked: string[] = []
        for (const link of doomed) {
          const result = await deps.store.unlink(root, bareKey(link))
          if (result.removed) unlinked.push(named(link))
        }
        const remaining = view.links.length - unlinked.length
        return [
          `Unlinked ${unlinked.length} pull request(s).`,
          ...unlinked.map((name) => `- ${name}`),
          `${remaining} link(s) remain.`,
        ].join("\n")
      }),
    },
    {
      name: "list_linked",
      description:
        "List this session's linked pull requests with their last known state, head and base. " +
          "Not an end-of-work check.",
      input: { type: "object", properties: {}, additionalProperties: false },
      execute: guarded(async (_raw, context) => {
        const root = await rootOf(context.sessionID)
        const view = await deps.view(root)
        if (view.links.length === 0) return "No pull requests are linked to this session."
        const shown = view.links.slice(0, LINKED_LIMIT)
        const lines = shown.map((link) => {
          const snapshot = link.snapshot
          const state = snapshot === null ? "unknown" : displayState(snapshot)
          const title = snapshot === null ? "(not synced yet)" : snapshot.title
          const branches = snapshot === null ? "" : ` — ${snapshot.headBranch} → ${snapshot.baseBranch}`
          const watching = link.watch === undefined ? "" : `, watching until ${link.watch.until}`
          return `- ${named(link)} [${state}] ${title}${branches} (${link.source}${watching})`
        })
        const primary = view.primary === null ? "none" : named(view.primary)
        return [
          `${view.links.length} pull request(s) linked. Primary: ${primary}.`,
          ...lines,
          ...(view.links.length > shown.length ? [`… and ${view.links.length - shown.length} more.`] : []),
        ].join("\n")
      }),
    },
    {
      name: "watch",
      description:
        "Watch an open pull request for this session, linking it if needed. You are woken on failed checks, " +
          "passed checks, new comments or reviews, branch conflicts, and once on merge or close. After this call, " +
          "end your turn; you will be woken when checks finish, someone comments, or the branch conflicts. Do not " +
          "call this again on a wake. A wake is not a merge decision: check readiness yourself.",
      input: {
        type: "object",
        properties: {
          pr: prProperty(),
          until: {
            type: "string",
            enum: ["checks", "merged"],
            description:
              'How long to keep watching. Omit for "checks": until checks finish, for a pull request you hand ' +
              'back to the user. "merged": until it merges or closes, when you act on it yourself.',
          },
        },
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const target = await targetOf(context.sessionID, prOf(fields.pr))
        const until = untilOf(fields.until)
        await deps.watcher.start(target.root, target.key, until)
        const how = until === "merged" ? "until it merges or closes" : "until checks finish"
        return [
          `Watching ${named(target.key)} ${how}: ${target.url}`,
          "After this call, end your turn; you will be woken when checks finish, someone comments, or the branch " +
            "conflicts. Do not call this again on a wake.",
        ].join("\n")
      }),
    },
    {
      name: "unwatch",
      description: "Stop watching a pull request for this session. It stays linked.",
      input: prInput(),
      execute: guarded(async (raw, context) => {
        const target = await targetOf(context.sessionID, prOf(fieldsOf(raw).pr))
        await deps.watcher.stop(target.root, target.key)
        return `Stopped watching ${named(target.key)}. It stays linked.`
      }),
    },
    {
      name: "read",
      description: "Read a pull request's state and check counts. `include` adds detail.",
      input: {
        type: "object",
        properties: {
          pr: prProperty(),
          include: {
            type: "array",
            items: { type: "string", enum: [...READ_SECTIONS] },
            description: "Sections to add. threads: review threads (unresolved only unless includeResolved).",
          },
          includeResolved: { type: "boolean", description: "With threads: include resolved threads too." },
        },
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const target = await targetOf(context.sessionID, prOf(fields.pr))
        const include = includeOf(fields.include)
        const includeResolved = boolOf(fields.includeResolved, "includeResolved") === true
        const [detail, checks, activity] = await Promise.all([
          deps.reads.detail(target.key),
          deps.reads.checks(target.key),
          deps.reads.activity(target.key),
        ])
        const lines = [
          renderRead(detail, checks, {
            include,
            includeResolved,
            threads: activity.threads,
            comments: activity.comments,
            truncated: activity.truncated,
          }),
        ]
        if (include.includes("diff")) {
          const diff = await deps.reads.diff(target.key, null)
          lines.push("", "Diff:", renderDiff(diff))
        }
        return lines.join("\n")
      }),
    },
    {
      name: "list",
      description: "List pull requests in this session's repository, recently updated first.",
      input: {
        type: "object",
        properties: {
          state: { type: "string", enum: [...LIST_STATES], description: "Default: open." },
          involvement: { type: "string", enum: [...LIST_INVOLVEMENTS], description: "Default: all." },
          query: { type: "string", maxLength: 200 },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const root = await rootOf(context.sessionID)
        const view = await deps.view(root)
        if (view.repo === null) throw new PrError("no_repository", "This session's folder is not a GitHub repository.")
        const state = oneOf(fields.state, "state", LIST_STATES) ?? "open"
        const involvement = oneOf(fields.involvement, "involvement", LIST_INVOLVEMENTS) ?? "all"
        const asked = fields.limit === undefined ? 30 : num(fields.limit)
        if (asked === undefined) invalid("`limit` must be a whole number.")
        const query: PrListQuery = {
          state,
          involvement,
          text: textOf(fields.query, "query"),
          limit: Math.min(100, Math.max(1, Math.round(asked))),
        }
        const page = await deps.reads.list(view.repo, query)
        if (page.items.length === 0) return "No pull requests matched."
        return [
          `${page.items.length} pull request(s) in ${view.repo.repository}:`,
          ...page.items.map((item) => {
            const author = item.author === null ? "" : ` (${item.author.login})`
            const branches = `${item.headBranch} → ${item.baseBranch}`
            return `- ${named(item)} [${displayState(item)}] ${item.title} — ${branches}${author}`
          }),
          ...(page.nextCursor === null ? [] : ["More results exist; narrow the query or raise `limit`."]),
        ].join("\n")
      }),
    },
    {
      name: "create",
      description: "Push this session's branch, then open its pull request and link it.",
      input: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          base: { type: "string", description: "Default: the repository's default branch." },
          draft: { type: "boolean" },
        },
        required: ["title", "body"],
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const title = requires(str(fields.title), "Pass `title`.")
        if (fields.body !== undefined && typeof fields.body !== "string") invalid("`body` must be a string.")
        const body = typeof fields.body === "string" ? fields.body : ""
        const draft = boolOf(fields.draft, "draft")
        const root = await rootOf(context.sessionID)
        const info = await deps.sessions.get(root)
        if (info === null) return "This session no longer exists."
        const resolved = await deps.repos.forDirectory(info.directory)
        if (resolved.root === null || resolved.repo === null) {
          throw new PrError("no_repository", "This session's folder is not a GitHub repository.")
        }
        const repo = resolved.repo
        const branch = resolved.branch
        if (branch === null) {
          return "This session's folder is not on a branch. Switch to a feature branch and commit first."
        }
        // Resolved before `base`, which is caller-supplied, so a chosen base can never unlock the default branch.
        const fallback = await defaultBranchOf(info.directory, repo.remote)
        const protectedBranches = fallback === null ? ["main", "master"] : [fallback]
        if (protectedBranches.includes(branch)) {
          return (
            `Refusing to open a pull request from the default branch (${branch}). ` +
            "Switch to a feature branch and commit first."
          )
        }
        const base = textOf(fields.base, "base") ?? fallback ?? "main"
        const push = await deps.exec("git", ["push", "-u", repo.remote, "--", branch], {
          cwd: info.directory,
          timeoutMs: 120_000,
        })
        if (!push.ok) throw new PrError("failed", firstLine(push.stderr))
        const created = await deps.writes.create({
          repo,
          head: branch,
          base,
          title,
          body,
          draft,
        })
        await deps.store.link(root, { key: bareKey(created), url: created.url, source: "created" })
        return `Opened ${named(created)}: ${created.url}`
      }),
    },
    {
      name: "update",
      description:
        "Edit a pull request's title, body, labels or reviewers, close or reopen it, or set ready " +
          "(false: back to draft).",
      input: {
        type: "object",
        properties: {
          pr: prProperty(),
          title: { type: "string" },
          body: { type: "string" },
          ready: { type: "boolean", description: "true: ready for review. false: back to draft." },
          state: { type: "string", enum: ["open", "closed"] },
          labels: {
            type: "array",
            items: { type: "string" },
            description: "The full set of label names; omitted labels are removed.",
          },
          requestReviewers: {
            type: "array",
            items: { type: "string" },
            description: "Logins, or org/team for a team.",
          },
        },
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const target = await targetOf(context.sessionID, prOf(fields.pr))
        const title = textOf(fields.title, "title")
        if (fields.body !== undefined && typeof fields.body !== "string") invalid("`body` must be a string.")
        const body = typeof fields.body === "string" ? fields.body : undefined
        const ready = boolOf(fields.ready, "ready")
        const state = oneOf(fields.state, "state", ["open", "closed"] as const, "`state` must be open or closed.")
        const labels = stringArrayOf(fields.labels, "labels")
        const reviewerNames = stringArrayOf(fields.requestReviewers, "requestReviewers")
        if (reviewerNames !== undefined && reviewerNames.length === 0) {
          invalid("`requestReviewers` must name at least one login or team.")
        }
        const applied: string[] = []
        if (title !== undefined || body !== undefined) {
          await deps.writes.update({ key: target.key, title, body })
          applied.push(title === undefined ? "body" : body === undefined ? "title" : "title and body")
        }
        if (ready !== undefined) {
          await deps.writes.runAction({ key: target.key, action: ready ? "ready" : "draft" })
          applied.push(ready ? "ready for review" : "draft")
        }
        if (state !== undefined) {
          await deps.writes.runAction({ key: target.key, action: state === "closed" ? "close" : "reopen" })
          applied.push(state === "closed" ? "closed" : "reopened")
        }
        if (labels !== undefined) {
          await deps.writes.setLabels({ key: target.key, labels })
          applied.push(`${labels.length} label(s)`)
        }
        if (reviewerNames !== undefined && reviewerNames.length > 0) {
          const reviewers = reviewerNames.map((name) => {
            const id = name.replace(/^@/, "")
            return { id, kind: id.includes("/") ? ("team" as const) : ("user" as const) }
          })
          await deps.writes.requestReviewers({ key: target.key, add: reviewers, remove: [] })
          applied.push(`${reviewers.length} reviewer(s)`)
        }
        if (applied.length === 0) {
          throw new PrError(
            "invalid_input",
            "Nothing to change: pass a title, body, ready, state, labels or requestReviewers.",
          )
        }
        return `Updated ${named(target.key)}: ${applied.join(", ")}.`
      }),
    },
    {
      name: "respond",
      description: "Reply to, resolve, or reopen a review thread. Without reviewThreadId, comment on the pull request.",
      input: {
        type: "object",
        properties: {
          pr: prProperty(),
          reviewThreadId: { type: "string" },
          body: { type: "string" },
          resolved: { type: "boolean" },
        },
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const target = await targetOf(context.sessionID, prOf(fields.pr))
        const threadId = textOf(fields.reviewThreadId, "reviewThreadId")
        const body = textOf(fields.body, "body")
        const resolved = boolOf(fields.resolved, "resolved")
        if (threadId === undefined) {
          if (body === undefined) throw new PrError("invalid_input", "Pass `body` to comment on the pull request.")
          await deps.writes.comment({ key: target.key, body })
          return `Commented on ${named(target.key)}.`
        }
        if (body === undefined && resolved === undefined) {
          throw new PrError("invalid_input", "Pass `body`, `resolved`, or both for a review thread.")
        }
        const done: string[] = []
        if (body !== undefined) {
          await deps.writes.replyToThread({ key: target.key, threadId, body })
          done.push("replied")
        }
        if (resolved !== undefined) {
          await deps.writes.resolveThread({ key: target.key, threadId, resolved })
          done.push(resolved ? "resolved" : "reopened")
        }
        return `${done.join(" and ")} review thread on ${named(target.key)}.`
      }),
    },
    {
      name: "review",
      description:
        "Submit a review: approve, request changes, or comment, with optional line comments. " +
          "Refuses if the head moved from expectedHeadSha (headSha from `read`).",
      input: {
        type: "object",
        properties: {
          pr: prProperty(),
          verdict: { type: "string", enum: ["approve", "request_changes", "comment"] },
          body: { type: "string" },
          comments: {
            type: "array",
            maxItems: REVIEW_COMMENT_LIMIT,
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                line: { type: "integer", minimum: 1 },
                startLine: { type: "integer", minimum: 1 },
                side: {
                  type: "string",
                  enum: ["new", "old"],
                  description: "Default new. old: line numbers in the base.",
                },
                body: { type: "string" },
              },
              required: ["path", "line", "body"],
              additionalProperties: false,
            },
          },
          expectedHeadSha: { type: "string" },
        },
        required: ["verdict"],
        additionalProperties: false,
      },
      execute: guarded(async (raw, context) => {
        const fields = fieldsOf(raw)
        const target = await targetOf(context.sessionID, prOf(fields.pr))
        const verdict = oneOf(
          fields.verdict,
          "verdict",
          ["approve", "request_changes", "comment"] as const,
          "`verdict` must be approve, request_changes or comment.",
        )
        if (verdict === undefined) invalid("`verdict` must be approve, request_changes or comment.")
        if (fields.comments !== undefined && !Array.isArray(fields.comments)) {
          invalid("`comments` must be an array of line comments.")
        }
        const rawComments: unknown[] = Array.isArray(fields.comments) ? fields.comments : []
        if (rawComments.length > REVIEW_COMMENT_LIMIT) {
          throw new PrError("invalid_input", `A review may carry at most ${REVIEW_COMMENT_LIMIT} line comments.`)
        }
        const comments: ReviewDraftComment[] = rawComments.map((entry, index) => {
          const comment = fieldsOf(entry)
          const path = requires(str(comment.path), `Comment ${index + 1} needs \`path\`.`)
          const line = num(comment.line)
          if (line === undefined || !Number.isInteger(line) || line < 1) {
            throw new PrError("invalid_input", `Comment ${index + 1} needs a positive integer \`line\`.`)
          }
          const side = oneOf(
            comment.side,
            "side",
            ["new", "old"] as const,
            `Comment ${index + 1}: \`side\` must be new or old.`,
          )
          return {
            id: `comment-${index + 1}`,
            path,
            line,
            startLine: num(comment.startLine) ?? null,
            side: side === "old" ? "LEFT" : "RIGHT",
            body: requires(str(comment.body), `Comment ${index + 1} needs a \`body\`.`),
          }
        })
        const current = await deps.reads.summary(target.key, { fresh: true })
        const expected = textOf(fields.expectedHeadSha, "expectedHeadSha")
        if (expected !== undefined && expected !== current.headSha) {
          throw new PrError(
            "stale_head",
            `The head is now ${shortSha(current.headSha)}, not ${shortSha(expected)}. ` +
              "Read the pull request again before reviewing.",
          )
        }
        if (fields.body !== undefined && typeof fields.body !== "string") invalid("`body` must be a string.")
        await deps.writes.submitReview({
          key: target.key,
          verdict,
          body: typeof fields.body === "string" ? fields.body : "",
          comments,
          expectedHeadSha: current.headSha,
        })
        const extra = comments.length === 0 ? "" : ` with ${comments.length} line comment(s)`
        return `Submitted a ${verdict.replace("_", " ")} review on ${named(target.key)}${extra}.`
      }),
    },
  ]
}
