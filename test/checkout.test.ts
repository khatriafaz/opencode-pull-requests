import { describe, expect, test } from "bun:test"
import { createCheckout, localBranchName } from "../src/server/checkout"
import { isPrError } from "../src/server/ports"
import type { Exec, ExecResult, PrReads, RepoResolver, WorktreePort } from "../src/server/ports"
import type { DirectoryRepo } from "../src/server/ports"
import type { PrKey, PrSummary, RepoRef } from "../src/types"

const KEY: PrKey = { host: "github.com", repository: "octo/widgets", number: 12 }
const REPO: RepoRef = {
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
}
const REPO_ROOT = "/repo"

const summaryOf = (overrides: Partial<PrSummary> = {}): PrSummary => ({
  host: "github.com",
  repository: "octo/widgets",
  number: 12,
  url: "https://github.com/octo/widgets/pull/12",
  title: "Fix the widget",
  state: "open",
  isDraft: false,
  author: null,
  headBranch: "fix/widget",
  baseBranch: "main",
  headSha: "1234567890abcdef",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  closedAt: null,
  mergedAt: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  commentCount: 0,
  labels: [],
  checks: "passing",
  reviewDecision: null,
  mergeability: "mergeable",
  ...overrides,
})

const okay = (stdout = ""): ExecResult => ({ ok: true, code: 0, stdout, stderr: "" })
const failed = (stderr = "fatal: nope"): ExecResult => ({ ok: false, code: 1, stdout: "", stderr })

interface Call {
  args: string[]
  cwd?: string
}

/**
 * A git stand-in: rules match a joined argv substring in order, then the defaults answer the probes this module makes.
 * Nothing touches a real repository.
 */
const createExec = (rules: { when: string; result: ExecResult }[] = []) => {
  const calls: Call[] = []
  const exec: Exec = async (_command, args, options) => {
    calls.push({ args: [...args], cwd: options?.cwd })
    const line = args.join(" ")
    for (const rule of rules) if (line.includes(rule.when)) return rule.result
    if (line.startsWith("worktree list")) return okay("")
    if (line.startsWith("status --porcelain")) return okay("")
    if (line.startsWith("rev-parse --verify")) return failed("")
    if (line.startsWith("remote get-url")) return failed("")
    return okay()
  }
  return { exec, calls }
}

const createRepos = (resolved: DirectoryRepo): RepoResolver => ({ forDirectory: async () => resolved })

const createReads = (summary: PrSummary): PrReads => ({
  summary: async () => summary,
  summaries: async () => new Map(),
  detail: async () => {
    throw new Error("not used by this test")
  },
  activity: async () => {
    throw new Error("not used by this test")
  },
  checks: async () => {
    throw new Error("not used by this test")
  },
  diff: async () => {
    throw new Error("not used by this test")
  },
  list: async () => {
    throw new Error("not used by this test")
  },
  forBranch: async () => [],
  labelCandidates: async () => [],
  reviewerCandidates: async () => [],
  invalidate: () => {},
})

const createWorktree = () => {
  const created: { directory: string; name?: string }[] = []
  const worktree: WorktreePort = {
    async create(directory, name) {
      created.push({ directory, name })
      return { directory: `/tmp/worktrees/${name ?? "unnamed"}` }
    },
  }
  return { worktree, created }
}

const nowhere = (): DirectoryRepo => ({ root: null, repo: null, branch: null })
const inRepo = (overrides: Partial<DirectoryRepo> = {}): DirectoryRepo => ({
  root: REPO_ROOT,
  repo: REPO,
  branch: "main",
  ...overrides,
})

const setup = (input: {
  summary?: PrSummary
  directory?: DirectoryRepo
  rules?: { when: string; result: ExecResult }[]
}) => {
  const git = createExec(input.rules)
  const worktree = createWorktree()
  const checkout = createCheckout({
    exec: git.exec,
    reads: createReads(input.summary ?? summaryOf()),
    repos: createRepos(input.directory ?? inRepo()),
    worktree: worktree.worktree,
  })
  return { checkout, calls: git.calls, worktree }
}

const argv = (calls: Call[]): string[] => calls.map((call) => call.args.join(" "))

const caught = async (run: () => Promise<unknown>): Promise<unknown> => run().catch((error: unknown) => error)

describe("localBranchName", () => {
  test("uses the head branch in the same repository", () => {
    expect(localBranchName(summaryOf())).toBe("fix/widget")
  })

  test("prefixes a fork's head with its owner", () => {
    const fork = summaryOf({ headRepository: "Octo-Dog/widgets", isCrossRepository: true })
    expect(localBranchName(fork)).toBe("Octo-Dog/fix/widget")
  })
})

describe("checkout", () => {
  test("creates and tracks a new local branch for a same-repository pull request", async () => {
    const { checkout, calls, worktree } = setup({})
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(result).toEqual({ directory: REPO_ROOT, branch: "fix/widget", mode: "local" })
    expect(worktree.created).toEqual([])
    expect(argv(calls)).toEqual([
      "worktree list --porcelain",
      "status --porcelain",
      "fetch --no-tags -- origin +refs/heads/fix/widget:refs/remotes/origin/fix/widget",
      "rev-parse --verify --quiet refs/heads/fix/widget",
      "switch -c fix/widget --track origin/fix/widget",
    ])
    for (const call of calls) expect(call.cwd).toBe(REPO_ROOT)
  })

  test("switches an existing branch and fast-forwards it, ignoring a non-fast-forward", async () => {
    const { checkout, calls } = setup({
      rules: [
        { when: "rev-parse --verify --quiet refs/heads/fix/widget", result: okay("sha\n") },
        { when: "merge --ff-only --", result: failed("fatal: Not possible to fast-forward") },
      ],
    })
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(result.branch).toBe("fix/widget")
    expect(argv(calls)).toContain("switch -- fix/widget")
    expect(argv(calls)).toContain("merge --ff-only -- origin/fix/widget")
  })

  test("falls back to the pull request's own ref when the branch fetch fails", async () => {
    const { checkout, calls } = setup({
      rules: [{ when: "+refs/heads/fix/widget", result: failed("fatal: couldn't find remote ref") }],
    })
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(result.mode).toBe("local")
    expect(argv(calls)).toContain(
      "fetch --no-tags -- origin +refs/pull/12/head:refs/remotes/origin/pr/12",
    )
    expect(argv(calls)).toContain("switch -c fix/widget origin/pr/12")
  })

  test("fails with git's first stderr line when both fetches fail", async () => {
    const { checkout } = setup({
      rules: [
        { when: "+refs/heads/fix/widget", result: failed("fatal: first line\nsecond line") },
        { when: "+refs/pull/12/head", result: failed("remote: not found\nmore") },
      ],
    })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))
    expect(isPrError(error)).toBe(true)
    expect(isPrError(error) && error.type).toBe("failed")
    expect(isPrError(error) && error.message).toBe("remote: not found")
  })

  test("adds the fork's remote and tracks its head", async () => {
    const fork = summaryOf({ headRepository: "octo-dog/widgets", isCrossRepository: true })
    const { checkout, calls } = setup({ summary: fork })
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(result.branch).toBe("octo-dog/fix/widget")
    expect(argv(calls)).toContain("remote get-url octo-dog")
    expect(argv(calls)).toContain("remote add -- octo-dog https://github.com/octo-dog/widgets.git")
    expect(argv(calls)).toContain(
      "fetch --no-tags -- octo-dog +refs/heads/fix/widget:refs/remotes/octo-dog/fix/widget",
    )
    expect(argv(calls)).toContain("switch -c octo-dog/fix/widget --track octo-dog/fix/widget")
  })

  test("uses pr-<owner> when a remote of the owner's name points elsewhere", async () => {
    const fork = summaryOf({ headRepository: "octo-dog/widgets", isCrossRepository: true })
    const { checkout, calls } = setup({
      summary: fork,
      rules: [{ when: "remote get-url octo-dog", result: okay("https://github.com/someone-else/widgets.git\n") }],
    })
    await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(argv(calls)).toContain("remote add -- pr-octo-dog https://github.com/octo-dog/widgets.git")
    expect(argv(calls)).toContain(
      "fetch --no-tags -- pr-octo-dog +refs/heads/fix/widget:refs/remotes/pr-octo-dog/fix/widget",
    )
    expect(argv(calls)).toContain("switch -c octo-dog/fix/widget --track pr-octo-dog/fix/widget")
  })

  test("falls back to the base repository's pull ref when the fork is gone", async () => {
    const fork = summaryOf({ headRepository: "octo-dog/widgets", isCrossRepository: true })
    const { checkout, calls } = setup({
      summary: fork,
      rules: [{ when: "+refs/heads/fix/widget:refs/remotes/octo-dog", result: failed("fatal: not found") }],
    })
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    expect(result.branch).toBe("octo-dog/fix/widget")
    expect(argv(calls)).toContain("fetch --no-tags -- origin refs/pull/12/head")
    expect(argv(calls)).toContain("rev-parse --verify --quiet refs/heads/octo-dog/fix/widget")
    expect(argv(calls)).toContain("switch -c octo-dog/fix/widget FETCH_HEAD")
  })

  test("the deleted-fork fallback never forces an existing local branch", async () => {
    const fork = summaryOf({ headRepository: "octo-dog/widgets", isCrossRepository: true })
    const { checkout, calls } = setup({
      summary: fork,
      rules: [
        { when: "+refs/heads/fix/widget:refs/remotes/octo-dog", result: failed("fatal: not found") },
        { when: "rev-parse --verify --quiet refs/heads/octo-dog/fix/widget", result: okay("sha\n") },
        { when: "merge --ff-only -- FETCH_HEAD", result: failed("fatal: Not possible to fast-forward") },
      ],
    })
    const result = await checkout.checkout(REPO_ROOT, KEY, "local")

    // The local commits survive: a non-fast-forward merge is ignored and the local branch is the result.
    expect(result.branch).toBe("octo-dog/fix/widget")
    for (const line of argv(calls)) expect(line).not.toContain("+refs/pull/12/head:refs/heads/")
    expect(argv(calls)).toContain("switch -- octo-dog/fix/widget")
    expect(argv(calls)).toContain("merge --ff-only -- FETCH_HEAD")
  })

  test("redacts credentials from a remote URL in git's error", async () => {
    const leak =
      "fatal: unable to access 'https://x-access-token:ghp_secret@github.com/octo/widgets.git/': 403"
    const { checkout } = setup({
      rules: [
        { when: "+refs/heads/fix/widget", result: failed("fatal: couldn't find remote ref") },
        { when: "refs/pull/12/head", result: failed(`${leak}\nmore`) },
      ],
    })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))

    expect(isPrError(error) && error.type).toBe("failed")
    expect(isPrError(error) && error.message).toBe(
      "fatal: unable to access 'https://***@github.com/octo/widgets.git/': 403",
    )
    expect(isPrError(error) && error.message).not.toContain("ghp_secret")
  })

  test("refuses a dirty tree in local mode", async () => {
    const { checkout, calls } = setup({
      rules: [{ when: "status --porcelain", result: okay(" M src/widget.ts\n") }],
    })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))

    expect(isPrError(error) && error.type).toBe("refused")
    expect(isPrError(error) && error.message).toBe(
      "You have uncommitted changes. Commit or stash them, or check out in a separate worktree.",
    )
    expect(argv(calls)).toEqual(["worktree list --porcelain", "status --porcelain"])
  })

  test("refuses another repository", async () => {
    const other: RepoRef = { ...REPO, repository: "octo/gadgets" }
    const { checkout } = setup({ directory: inRepo({ repo: other }) })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))

    expect(isPrError(error) && error.type).toBe("refused")
    expect(isPrError(error) && error.message).toBe(
      "This checkout is github.com/octo/gadgets, the pull request is in github.com/octo/widgets.",
    )
  })

  test("refuses a folder that is not a git repository", async () => {
    const { checkout } = setup({ directory: nowhere() })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))

    expect(isPrError(error) && error.type).toBe("no_repository")
    expect(isPrError(error) && error.message).toBe("This folder is not a git repository.")
  })

  test("refuses a folder with no GitHub remote", async () => {
    const { checkout } = setup({ directory: inRepo({ repo: null }) })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))
    expect(isPrError(error) && error.type).toBe("refused")
    expect(isPrError(error) && error.message).toContain("This checkout is not a GitHub checkout")
  })

  test("reuses a worktree that already has the branch, touching nothing else", async () => {
    const { checkout, calls, worktree } = setup({
      rules: [
        {
          when: "worktree list --porcelain",
          result: okay(
            [
              `worktree ${REPO_ROOT}`,
              "HEAD 1111111111111111111111111111111111111111",
              "branch refs/heads/main",
              "",
              "worktree /tmp/worktrees/other",
              "HEAD 2222222222222222222222222222222222222222",
              "branch refs/heads/fix/widget",
              "",
            ].join("\n"),
          ),
        },
      ],
    })
    const result = await checkout.checkout(REPO_ROOT, KEY, "worktree")

    expect(result).toEqual({ directory: "/tmp/worktrees/other", branch: "fix/widget", mode: "worktree" })
    expect(worktree.created).toEqual([])
    expect(argv(calls)).toEqual(["worktree list --porcelain"])
  })

  test("creates a worktree and runs every git command in it", async () => {
    const { checkout, calls, worktree } = setup({})
    const result = await checkout.checkout(REPO_ROOT, KEY, "worktree")

    expect(worktree.created).toEqual([{ directory: REPO_ROOT, name: "pr-12" }])
    expect(result).toEqual({ directory: "/tmp/worktrees/pr-12", branch: "fix/widget", mode: "worktree" })
    expect(calls[0]!.cwd).toBe(REPO_ROOT)
    for (const call of calls.slice(1)) expect(call.cwd).toBe("/tmp/worktrees/pr-12")
  })

  test("reports a switch failure with the first line of stderr", async () => {
    const { checkout } = setup({
      rules: [{ when: "switch -c fix/widget", result: failed("error: pathspec 'fix/widget' did not match\n") }],
    })
    const error = await caught(() => checkout.checkout(REPO_ROOT, KEY, "local"))

    expect(isPrError(error) && error.type).toBe("failed")
    expect(isPrError(error) && error.message).toBe("error: pathspec 'fix/widget' did not match")
  })
})
