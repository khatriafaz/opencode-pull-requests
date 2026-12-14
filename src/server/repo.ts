/**
 * Resolves a session directory to its git top level, current branch and GitHub remote. Shells out to `git` through the
 * injected `Exec` port so it can be tested without a repository on disk.
 */
import type { RepoRef } from "../types"
import { parseRemoteUrl } from "./parse"
import type { Clock, DirectoryRepo, Exec, RepoResolver } from "./ports"

/** How long one directory's answer is reused; branches move slowly compared with a panel refresh. */
const CACHE_MS = 5_000
/** Directories remembered at once; a long-running server sees many sessions and worktrees. The oldest one goes. */
const CACHE_MAX = 200

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

/** A remote this repository has, already parsed into a host and `owner/name`. */
interface RemoteCandidate {
  name: string
  host: string
  repository: string
}

/** The fetch URLs of `git remote -v`, parsed; push-only lines are ignored so a fork's push URL cannot win. */
function parseRemotes(stdout: string): RemoteCandidate[] {
  const remotes: RemoteCandidate[] = []
  for (const line of stdout.split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/u.exec(line.trim())
    if (match === null) continue
    const parsed = parseRemoteUrl(match[2]!)
    if (parsed === null) continue
    remotes.push({ name: match[1]!, host: parsed.host, repository: parsed.repository })
  }
  return remotes
}

/** `origin`, else `upstream`, else the first remote that parsed; null when none is a GitHub checkout. */
function preferredRemote(all: readonly RemoteCandidate[]): RemoteCandidate | null {
  // A GitHub remote wins over any other host (a GitLab mirror as `origin` beside a GitHub `upstream`).
  const trusted = all.filter((remote) => isGitHubHost(remote.host))
  const remotes = trusted.length > 0 ? trusted : all
  return (
    remotes.find((remote) => remote.name === "origin") ??
    remotes.find((remote) => remote.name === "upstream") ??
    remotes[0] ??
    null
  )
}

/** `github.com`, or the host `GH_HOST` names: the only hosts the token provider serves. */
function isGitHubHost(host: string): boolean {
  const named = (process.env.GH_HOST ?? "").trim().toLowerCase()
  return host === "github.com" || (named !== "" && host === named)
}

async function readDirectory(exec: Exec, directory: string): Promise<DirectoryRepo> {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: directory })
  const root = top.ok ? top.stdout.trim() : ""
  if (root.length === 0) return { root: null, repo: null, branch: null }
  const [head, remotes] = await Promise.all([
    exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: directory }),
    exec("git", ["remote", "-v"], { cwd: directory }),
  ])
  const branch = head.ok ? head.stdout.trim() || null : null
  const remote = preferredRemote(remotes.ok ? parseRemotes(remotes.stdout) : [])
  const repo: RepoRef | null =
    remote === null
      ? null
      : {
          host: remote.host,
          repository: remote.repository,
          remote: remote.name,
          webUrl: `https://${remote.host}/${remote.repository}`,
        }
  return { root, repo, branch }
}

/** Repository, branch and top level of a directory, cached briefly. All git calls run with `cwd: directory`. */
export function createRepoResolver(deps: { exec: Exec; clock?: Clock }): RepoResolver {
  const clock = deps.clock ?? SYSTEM_CLOCK
  const cache = new Map<string, { at: number; value: DirectoryRepo }>()
  return {
    async forDirectory(directory: string): Promise<DirectoryRepo> {
      const now = clock.now()
      const cached = cache.get(directory)
      if (cached !== undefined && now - cached.at < CACHE_MS) return cached.value
      const value = await readDirectory(deps.exec, directory)
      // Re-inserting moves the entry to the young end, so the oldest directory is the one dropped when full.
      cache.delete(directory)
      cache.set(directory, { at: now, value })
      while (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next()
        if (oldest.done === true) break
        cache.delete(oldest.value)
      }
      return value
    },
  }
}
