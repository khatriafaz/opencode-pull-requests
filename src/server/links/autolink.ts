/**
 * Automatic linking: a pull request an agent's shell command created, or one found on the session branch, becomes a
 * link of the session without the user asking. Failures are silent; linking is a convenience, never a blocker.
 */
import { normalizeKey, prUrl } from "../../key"
import type { PrKey } from "../../types"
import { createdPrUrls, parsePrReference } from "../parse"
import { isPrError } from "../ports"
import type { Clock, LinkStore, PrReads, RepoResolver, SessionInfo, SessionPort } from "../ports"

/** Branches a pull request is rarely opened from, so scanning them would only find someone else's work. */
const DEFAULT_BRANCHES = new Set(["main", "master", "develop", "trunk"])
/** The host is asked about one session's branch at most this often. */
const THROTTLE_MS = 60_000
/** Sessions × branches remembered at once; a long-running server sees many. The oldest one goes. */
const THROTTLE_MAX = 500
/** A session chain deeper than this is treated as broken rather than followed forever. */
const MAX_PARENT_DEPTH = 16

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

/** Automatic linking of created and branch-discovered pull requests. */
export function createAutoLink(deps: {
  store: LinkStore
  reads: PrReads
  repos: RepoResolver
  sessions: SessionPort
  clock?: Clock
}): {
  /** Call after the agent's shell tool finished: link every pull request a `gh pr create` printed, source "created". */
  onShellResult(input: {
    sessionID: string
    command: string
    output: string
    exitCode: number | null
  }): Promise<PrKey[]>
  /** Links the open pull request(s) of the session directory's current branch, source "created", `auto: true`. */
  onBranch(sessionID: string): Promise<PrKey[]>
} {
  const clock = deps.clock ?? SYSTEM_CLOCK
  /** `rootSessionID\0branch` → when the host was last asked. */
  const lookups = new Map<string, number>()

  /**
   * The top-most session a subagent reports into, so links land where the user sees them. Null when a session on the
   * chain no longer exists: linking there would write into a session nobody can see.
   */
  async function rootSession(sessionID: string): Promise<SessionInfo | null> {
    let current = sessionID
    let last: SessionInfo | null = null
    const visited = new Set<string>()
    for (let depth = 0; depth < MAX_PARENT_DEPTH; depth += 1) {
      if (visited.has(current)) return last
      visited.add(current)
      const session = await deps.sessions.get(current)
      if (session === null) return null
      last = session
      if (session.parentID === null || session.parentID.length === 0) return session
      current = session.parentID
    }
    return last
  }

  async function onShellResult(input: {
    sessionID: string
    command: string
    output: string
    exitCode: number | null
  }): Promise<PrKey[]> {
    if (typeof input.exitCode === "number" && input.exitCode !== 0) return []
    const urls = createdPrUrls(input.command, input.output)
    if (urls.length === 0) return []
    try {
      const root = await rootSession(input.sessionID)
      if (root === null) return []
      const added: PrKey[] = []
      for (const url of urls) {
        const reference = parsePrReference(url)
        if (reference === null || reference.kind !== "url") continue
        const result = await deps.store.link(root.id, {
          key: reference.key,
          url: reference.url,
          source: "created",
        })
        if (result.added) added.push(reference.key)
      }
      return added
    } catch (error) {
      if (isPrError(error)) return []
      throw error
    }
  }

  async function onBranch(sessionID: string): Promise<PrKey[]> {
    try {
      const root = await rootSession(sessionID)
      if (root === null) return []
      const { repo, branch } = await deps.repos.forDirectory(root.directory)
      if (repo === null || branch === null || DEFAULT_BRANCHES.has(branch)) return []
      const throttleKey = `${root.id}\u0000${branch}`
      const now = clock.now()
      const previous = lookups.get(throttleKey)
      if (previous !== undefined && now - previous < THROTTLE_MS) return []
      remember(throttleKey, now)
      const summaries = await deps.reads.forBranch(repo, branch)
      const added: PrKey[] = []
      for (const summary of summaries) {
        if (summary.state !== "open") continue
        const key = normalizeKey(summary)
        const result = await deps.store.link(root.id, {
          key,
          url: prUrl(key),
          source: "created",
          auto: true,
        })
        if (result.added) added.push(key)
      }
      return added
    } catch (error) {
      if (isPrError(error)) return []
      throw error
    }
  }

  /** Records a lookup, dropping the oldest one when the map is full. */
  function remember(key: string, at: number): void {
    lookups.delete(key)
    lookups.set(key, at)
    while (lookups.size > THROTTLE_MAX) {
      const oldest = lookups.keys().next()
      if (oldest.done === true) break
      lookups.delete(oldest.value)
    }
  }

  return { onShellResult, onBranch }
}
