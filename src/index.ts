/**
 * The plugin entry: adapts the OpenCode server API to the ports the server modules expect, registers the RPC surface,
 * the agent tools and the shell auto-link hook, and keeps snapshots fresh while the server runs.
 *
 * Setup does no network: `gh` missing or GitHub unreachable is a state the panel draws, not a reason to fail loading.
 */
import path from "node:path"
import { Plugin } from "@opencode/plugin"
import { normalizeKey, sameKey } from "./key"
import type { PrKey } from "./types"
import { METHOD_NAMES, PLUGIN_ID, PullRequests } from "./rpc"
import { isPrCreateCommand } from "./server/parse"
import type { FailureType, MethodName } from "./rpc"
import { createCheckout } from "./server/checkout"
import { createExec } from "./server/exec"
import { createTokenProvider } from "./server/github/auth"
import { createGitHubClient } from "./server/github/client"
import { createWrites } from "./server/github/mutations"
import { createReads } from "./server/github/reads"
import { createHandoff } from "./server/handoff"
import { createAutoLink } from "./server/links/autolink"
import { createLinkStore } from "./server/links/store"
import { createSync } from "./server/links/sync"
import { PrError, isPrError } from "./server/ports"
import type { Exec, KeyValue, SessionInfo, SessionPort, WorktreePort } from "./server/ports"
import { createRepoResolver } from "./server/repo"
import { createService } from "./server/service"
import { buildTools, TOOL_NAMESPACE } from "./server/tools"
import { createWatcher } from "./server/watch"

/** The shell tool's name in the core tool set (`packages/core/src/tool/plugin/shell.ts`). */
const SHELL_TOOL = "shell"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The `command` a shell call ran, or null for anything else. */
function commandOf(input: unknown): string | null {
  if (!isRecord(input)) return null
  const command = input.command
  return typeof command === "string" && command.trim() !== "" ? command : null
}

/** The text of a tool result's content, however it was shaped. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const entry of content) {
    if (isRecord(entry) && entry.type === "text" && typeof entry.text === "string") parts.push(entry.text)
  }
  return parts.join("\n")
}

/** The exit code a shell result reports: the structured output's number, or null when it said nothing. */
function exitCodeOf(output: unknown): number | null {
  if (!isRecord(output)) return null
  return typeof output.exitCode === "number" ? output.exitCode : null
}

/** The port's session shape from the API's. */
function sessionInfoOf(info: {
  readonly id: string
  readonly parentID?: string
  readonly title?: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly location: { readonly directory: string }
}): SessionInfo {
  return {
    id: info.id,
    title: info.title ?? null,
    directory: info.location.directory,
    parentID: info.parentID === undefined || info.parentID === "" ? null : info.parentID,
    metadata: (info.metadata ?? {}) as Record<string, unknown>,
  }
}

/** `/some/parent/repo` → `/some/parent`, and the bare name; used by the git worktree fallback. */
function siblingOf(directory: string): { parent: string; name: string } {
  const trimmed = directory.replace(/\/+$/u, "")
  return { parent: path.dirname(trimmed), name: path.basename(trimmed) }
}

/** Creates a detached worktree with git, for a directory the server's worktree service cannot place. */
async function gitWorktree(exec: Exec, directory: string, name?: string): Promise<{ directory: string }> {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: directory })
  const root = top.ok && top.stdout.trim() !== "" ? top.stdout.trim() : directory
  const { parent, name: repository } = siblingOf(root)
  const slug = (name ?? "pull-request").replace(/[^\w.-]+/gu, "-")
  const target = path.join(parent, `${repository}-worktrees`, `${slug}-${Date.now()}`)
  const added = await exec("git", ["worktree", "add", "--detach", "--", target, "HEAD"], { cwd: root })
  if (!added.ok) {
    const line = added.stderr.split("\n").map((part) => part.trim()).find((part) => part.length > 0)
    throw new PrError("failed", line ?? "git could not create a worktree.")
  }
  return { directory: target }
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const exec = createExec()
    const tokens = createTokenProvider({ exec })
    const client = createGitHubClient({ tokens })
    const reads = createReads({ client })
    const writes = createWrites({ client, reads })
    const repos = createRepoResolver({ exec })

    // --- host ports --------------------------------------------------------------------------------------------------

    const sessions: SessionPort = {
      async get(sessionID) {
        try {
          return sessionInfoOf(await ctx.session.get({ sessionID }))
        } catch {
          // The server answers 404 with a thrown error; a caller only needs "no such session".
          return null
        }
      },
      async setMetadata(sessionID, metadata) {
        // SAFETY: the link store mirrors plain JSON values, which is what session metadata holds.
        await ctx.session.update({ sessionID, metadata: metadata as never })
      },
      async prompt(sessionID, text) {
        // Queued, so a wake never cuts into a turn the agent is already running.
        await ctx.session.prompt({ sessionID, text, delivery: "queue" })
      },
    }

    const storage: KeyValue = {
      get: (key) => ctx.storage.get(key),
      set: async (key, value) => {
        // SAFETY: every value written here is plain JSON built by the link store.
        await ctx.storage.set(key, value as never)
      },
      remove: (key) => ctx.storage.remove(key),
      scan: (options) => ctx.storage.scan(options),
    }

    /** Whether a pull request is the session branch's own, so unlinking leaves a tombstone instead of a gap. */
    const isBranchPr = async (sessionID: string, key: PrKey): Promise<boolean> => {
      // A failed lookup rejects on purpose: the store then keeps a tombstone, the recoverable choice.
      const info = await sessions.get(sessionID)
      if (info === null) return false
      const resolved = await repos.forDirectory(info.directory)
      if (resolved.repo === null || resolved.branch === null) return false
      const summaries = await reads.forBranch(resolved.repo, resolved.branch)
      return summaries.some((summary) => sameKey(summary, key))
    }

    /**
     * The project a directory belongs to: a session there names it, and otherwise the plugin's own location does, since
     * one plugin instance serves one project.
     */
    const projectFor = async (directory: string): Promise<string> => {
      try {
        const page = await ctx.session.list({ directory, limit: 20 })
        const match = page.data.find((session) => typeof session.projectID === "string" && session.projectID !== "")
        if (match !== undefined) return match.projectID
      } catch {
        // The location's project is the fallback.
      }
      return ctx.location.project.id
    }

    const worktree: WorktreePort = {
      async create(directory, name) {
        try {
          const projectID = await projectFor(directory)
          // The server makes a detached worktree at the source's HEAD; the checkout module then materializes the head.
          const created = await ctx.worktree.create({ projectID, from: directory, name })
          return { directory: created.directory }
        } catch {
          // A directory this project does not own, or a server without a strategy: git can always make one.
          return gitWorktree(exec, directory, name)
        }
      },
    }

    const store = createLinkStore({ storage, sessions, isBranchPr })

    /** Set once the RPC registration exists; every event before that is dropped. */
    let announce: (key: PrKey) => void = () => {}

    const sync = createSync({ store, reads, onPrChanged: (key) => announce(key) })
    const autolink = createAutoLink({ store, reads, repos, sessions })
    const watcher = createWatcher({ store, reads, sessions })
    const checkout = createCheckout({ exec, reads, repos, worktree })
    const handoff = createHandoff({ reads })

    const service = createService({
      store,
      reads,
      writes,
      repos,
      sessions,
      client,
      tokens,
      sync,
      watcher,
      autolink,
      checkout,
      handoff,
      emitPr: (key) => announce(key),
    })

    // --- RPC surface -------------------------------------------------------------------------------------------------

    /** One handler's error mapping: expected failures keep their type, anything else is a failure. */
    const handle = (name: MethodName) => async (input: unknown, context: HandlerContext) => {
      try {
        // SAFETY: the RPC definition only says "an object"; `Methods` in rpc.ts is the real contract, and the service
        // validates each field it reads.
        const run = service[name] as (value: unknown) => Promise<unknown>
        return await run(input)
      } catch (error) {
        if (isPrError(error)) return context.error(error.type, error.message, error.data)
        const message =
          error instanceof Error && error.message !== "" ? error.message : "The pull request request failed."
        return context.error("failed", message, {})
      }
    }

    const handlers: Record<MethodName, ReturnType<typeof handle>> = Object.fromEntries(
      METHOD_NAMES.map((name) => [name, handle(name)]),
    ) as Record<MethodName, ReturnType<typeof handle>>

    // A failed setup takes every session of the location down with it, so nothing here may reject. The usual cause
    // is the plugin being listed twice (the RPC id is then taken): the second copy stays inert.
    const registered = await ctx.rpc.register(PullRequests, handlers).catch(() => undefined)
    if (registered === undefined) return async () => {}
    const registration = registered

    announce = (key) => {
      try {
        const normal = normalizeKey(key)
        void registration.events
          .emit("pr", { host: normal.host, repository: normal.repository, number: normal.number })
          .catch(() => undefined)
      } catch {
        // An event is a hint to open windows; it must never fail the work that caused it.
      }
    }

    const unsubscribe = store.onChange((sessionID) => {
      try {
        void registration.events.emit("links", { sessionID }).catch(() => undefined)
      } catch {
        // Same as above: a failed event is not a failed link.
      }
    })

    // --- agent surface -----------------------------------------------------------------------------------------------

    const tools = buildTools({
      store,
      reads,
      writes,
      repos,
      sessions,
      exec,
      watcher,
      resolve: service.resolveForSession,
      view: service.view,
    })

    let toolRegistration: { dispose(): Promise<void> } | undefined
    try {
      toolRegistration = await ctx.tool.transform((editor) => {
        editor.namespace({
          name: TOOL_NAMESPACE,
          description: "Pull requests linked to this session: link, list, read, watch, create, update, review.",
        })
        for (const tool of tools) {
          editor.add({
            name: tool.name,
            description: tool.description,
            // SAFETY: `ToolDef.input` is a JSON Schema object; the editor accepts wider schema kinds structurally.
            input: tool.input as unknown as Parameters<typeof editor.add>[0]["input"],
            options: { namespace: TOOL_NAMESPACE, codemode: true },
            execute: async (input, context) => ({
              content: await tool.execute(input, { sessionID: context.sessionID }),
            }),
          })
        }
      })
    } catch {
      // The RPC panel still works when a tool name is taken; tools are an addition, not the surface.
    }

    let hookRegistration: { dispose(): Promise<void> } | undefined
    try {
      hookRegistration = await ctx.tool.hook("execute.after", async (event) => {
        try {
          if (event.status !== "completed" || event.tool !== SHELL_TOOL) return
          const command = commandOf(event.input)
          if (command === null || !isPrCreateCommand(command)) return
          // A finished `gh pr create` names its pull request on stdout; link it without being asked.
          await autolink.onShellResult({
            sessionID: event.sessionID,
            command,
            output: textOf(event.result.content),
            exitCode: exitCodeOf(event.result.output),
          })
        } catch {
          // Auto-linking is a convenience: a hook must never fail the tool call that produced it.
        }
      })
    } catch {
      // Without the hook a created pull request is still linked by the panel or the agent tool.
    }

    // --- events and timers -------------------------------------------------------------------------------------------

    const controller = new AbortController()

    /** Sessions with a refresh queued or running, so a burst of events costs one refresh per session. */
    const refreshing = new Set<string>()

    /** Branch discovery, then a snapshot refresh, for one session (a child reports to its root). Never rejects. */
    const refreshSession = (sessionID: string): void => {
      if (refreshing.has(sessionID) || refreshing.size >= 32) return
      refreshing.add(sessionID)
      void (async () => {
        const root = await service.rootSession(sessionID)
        await autolink.onBranch(root)
        await sync.syncSession(root)
      })()
        .catch(() => undefined)
        .finally(() => refreshing.delete(sessionID))
    }

    // The loop only dispatches: awaiting GitHub here would let the event queue overflow and end the subscription.
    void (async () => {
      const types = ["session.deleted", "session.execution.succeeded"] as const
      for await (const event of ctx.event.subscribe({ types: [...types], signal: controller.signal })) {
        try {
          if (event.type === "session.deleted") {
            void store.forget(event.data.sessionID).catch(() => undefined)
            continue
          }
          // A turn may have switched or created branches.
          refreshSession(event.data.sessionID)
        } catch {
          // Background work: one bad event must not end the subscription.
        }
      }
    })().catch(() => undefined)

    const stopSync = sync.start()
    const stopWatch = watcher.run()

    return async () => {
      controller.abort()
      stopSync()
      stopWatch()
      unsubscribe()
      await Promise.all(
        [registration, toolRegistration, hookRegistration]
          .filter((entry): entry is { dispose(): Promise<void> } => entry !== undefined)
          .map((entry) => entry.dispose().catch(() => undefined)),
      )
    }
  },
})

/** The RPC call context the handlers need: the typed error factory. */
interface HandlerContext {
  error(type: FailureType, message: string, data: unknown): unknown
}
