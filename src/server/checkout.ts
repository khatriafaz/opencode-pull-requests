/**
 * Checking a pull request out locally, either in the session's own folder or in a fresh worktree.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/git/GitManager.ts
 * (`preparePullRequestThread`, reuse of an existing worktree, dirty-tree refusal) and
 * packages/source-control-github/src/server/GitHubSourceControlProvider.ts (`checkoutChangeRequest`: fetch the head,
 * fall back to `refs/pull/<n>/head`, add a fork remote). Git is always spawned without a shell.
 */
import type { CheckoutMode, CheckoutResult, PrKey, PrSummary, RepoRef } from "../types"
import type { Exec, PrReads, RepoResolver, WorktreePort } from "./ports"
import { PrError } from "./ports"

interface CheckoutDeps {
  exec: Exec
  reads: PrReads
  repos: RepoResolver
  worktree: WorktreePort
}

/** Pure: local branch name for a pull request. Same repository: the head branch. Fork: `<owner>/<head branch>`. */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
// packages/source-control-github/src/server/GitHubSourceControlProvider.ts (`pullRequestCheckoutBranchName`)
export function localBranchName(summary: PrSummary): string {
  const headRepository = summary.headRepository
  const sameRepository =
    headRepository === null || headRepository.toLowerCase() === summary.repository.toLowerCase()
  if (!summary.isCrossRepository && sameRepository) return summary.headBranch
  const owner = (headRepository ?? "").split("/")[0]?.trim() ?? ""
  return owner === "" ? summary.headBranch : `${owner}/${summary.headBranch}`
}

const isFork = (summary: PrSummary): boolean => {
  const headRepository = summary.headRepository
  return (
    summary.isCrossRepository ||
    (headRepository !== null && headRepository.toLowerCase() !== summary.repository.toLowerCase())
  )
}

/** Git prints remote URLs in its fatal messages; a token in the user-info part must never reach a caller. */
const redact = (text: string): string => text.replace(/\/\/[^/@\s]+@/g, "//***@")

const firstLine = (stderr: string): string => {
  const line = redact(stderr)
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  return line ?? "git failed"
}

/** The path a branch is checked out at, from `git worktree list --porcelain` output. */
const worktreePathForBranch = (porcelain: string, branchRef: string): string | undefined => {
  let path: string | undefined
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length)
    else if (line.startsWith("branch ") && path !== undefined && line.slice("branch ".length) === branchRef) {
      return path
    }
  }
  return undefined
}

/** Remotes compare case-insensitively, without a `.git` suffix and a trailing slash. */
const normalizeRemote = (url: string): string =>
  url
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")

/**
 * Checks a pull request out. Reuses a worktree that already has the branch, refuses a dirty tree for `local`, and
 * throws `PrError` for every expected failure.
 */
// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/server/src/git/GitManager.ts (`preparePullRequestThread`)
export function createCheckout(deps: CheckoutDeps) {
  const git = (cwd: string, args: string[], timeoutMs?: number) =>
    deps.exec("git", args, timeoutMs === undefined ? { cwd } : { cwd, timeoutMs })

  const runOrFail = async (cwd: string, args: string[]): Promise<void> => {
    const result = await git(cwd, args)
    if (!result.ok) throw new PrError("failed", firstLine(result.stderr))
  }

  const branchExists = async (cwd: string, branch: string): Promise<boolean> => {
    const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
    return result.ok
  }

  const remoteUrl = async (cwd: string, name: string): Promise<string | undefined> => {
    const result = await git(cwd, ["remote", "get-url", name])
    return result.ok ? result.stdout.trim() : undefined
  }

  /** Same-repository head: fetch the head branch, fall back to the pull ref, then switch or fast-forward. */
  const materializeSameRepository = async (
    cwd: string,
    repo: RepoRef,
    key: PrKey,
    summary: PrSummary,
    branch: string,
  ) => {
    const remote = repo.remote
    const head = summary.headBranch
    const fetched = await git(cwd, [
      "fetch",
      "--no-tags",
      "--",
      remote,
      `+refs/heads/${head}:refs/remotes/${remote}/${head}`,
    ])
    let startPoint = `${remote}/${head}`
    let pullRef = false
    if (!fetched.ok) {
      // A branch deleted from the host is still reachable as the pull request's own ref.
      const fallback = await git(cwd, [
        "fetch",
        "--no-tags",
        "--",
        remote,
        `+refs/pull/${key.number}/head:refs/remotes/${remote}/pr/${key.number}`,
      ])
      if (!fallback.ok) throw new PrError("failed", firstLine(fallback.stderr))
      startPoint = `${remote}/pr/${key.number}`
      pullRef = true
    }
    if (await branchExists(cwd, branch)) {
      await runOrFail(cwd, ["switch", "--", branch])
      // A non-fast-forward merge is not an error: local commits stay, like T3.
      await git(cwd, ["merge", "--ff-only", "--", startPoint])
    } else if (pullRef) {
      await runOrFail(cwd, ["switch", "-c", branch, startPoint])
    } else {
      await runOrFail(cwd, ["switch", "-c", branch, "--track", startPoint])
    }
  }

  /** Picks or adds the fork's remote: the owner's name, else `pr-<owner>`. */
  const forkRemote = async (cwd: string, owner: string, url: string): Promise<string> => {
    const wanted = normalizeRemote(url)
    for (const candidate of [owner, `pr-${owner}`]) {
      const existing = await remoteUrl(cwd, candidate)
      if (existing === undefined) return candidate
      if (normalizeRemote(existing) === wanted) return candidate
    }
    return `pr-${owner}-2`
  }

  /** Fork head: fetch the fork, and when the fork is gone fall back to the base repository's pull ref. */
  const materializeFork = async (cwd: string, repo: RepoRef, key: PrKey, summary: PrSummary, branch: string) => {
    const headRepository = summary.headRepository ?? key.repository
    const owner = (headRepository.split("/")[0] ?? "").toLowerCase()
    const url = `https://${repo.host}/${headRepository}.git`
    const name = await forkRemote(cwd, owner, url)
    if ((await remoteUrl(cwd, name)) === undefined) await runOrFail(cwd, ["remote", "add", "--", name, url])

    const fetched = await git(cwd, [
      "fetch",
      "--no-tags",
      "--",
      name,
      `+refs/heads/${summary.headBranch}:refs/remotes/${name}/${summary.headBranch}`,
    ])
    if (!fetched.ok) {
      // The fork is gone: the base repository still serves the pull request's own ref. Fetch it to FETCH_HEAD and
      // build from the resolved commit, never overwrite a local branch the checkout may already have.
      const fallback = await git(cwd, ["fetch", "--no-tags", "--", repo.remote, `refs/pull/${key.number}/head`])
      if (!fallback.ok) throw new PrError("failed", firstLine(fallback.stderr))
      if (await branchExists(cwd, branch)) {
        await runOrFail(cwd, ["switch", "--", branch])
        // A non-fast-forward merge is not an error: local commits stay, like T3.
        await git(cwd, ["merge", "--ff-only", "--", "FETCH_HEAD"])
      } else {
        await runOrFail(cwd, ["switch", "-c", branch, "FETCH_HEAD"])
      }
      return
    }
    if (await branchExists(cwd, branch)) await runOrFail(cwd, ["switch", "--", branch])
    else await runOrFail(cwd, ["switch", "-c", branch, "--track", `${name}/${summary.headBranch}`])
  }

  const checkout = async (directory: string, key: PrKey, mode: CheckoutMode): Promise<CheckoutResult> => {
    const resolved = await deps.repos.forDirectory(directory)
    if (resolved.root === null) throw new PrError("no_repository", "This folder is not a git repository.")
    const root = resolved.root
    const repo = resolved.repo
    if (
      repo === null ||
      repo.host.toLowerCase() !== key.host.toLowerCase() ||
      repo.repository.toLowerCase() !== key.repository.toLowerCase()
    ) {
      const here = repo === null ? "not a GitHub checkout" : `${repo.host}/${repo.repository}`
      throw new PrError("refused", `This checkout is ${here}, the pull request is in ${key.host}/${key.repository}.`)
    }

    const summary = await deps.reads.summary(key)
    const branch = localBranchName(summary)

    // Reuse is preferred over recreation, like T3.
    const listed = await git(root, ["worktree", "list", "--porcelain"])
    const reused = listed.ok ? worktreePathForBranch(listed.stdout, `refs/heads/${branch}`) : undefined
    if (reused !== undefined) return { directory: reused, branch, mode }

    if (mode === "local") {
      const status = await git(root, ["status", "--porcelain"])
      if (!status.ok) throw new PrError("failed", firstLine(status.stderr))
      if (status.stdout.trim() !== "") {
        throw new PrError(
          "refused",
          "You have uncommitted changes. Commit or stash them, or check out in a separate worktree.",
        )
      }
      if (isFork(summary)) await materializeFork(root, repo, key, summary, branch)
      else await materializeSameRepository(root, repo, key, summary, branch)
      return { directory: root, branch, mode }
    }

    const created = await deps.worktree.create(root, `pr-${key.number}`)
    if (isFork(summary)) await materializeFork(created.directory, repo, key, summary, branch)
    else await materializeSameRepository(created.directory, repo, key, summary, branch)
    return { directory: created.directory, branch, mode }
  }

  return { checkout }
}
