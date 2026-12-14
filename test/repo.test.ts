import { describe, expect, test } from "bun:test"
import { createRepoResolver } from "../src/server/repo"
import type { Exec, ExecResult } from "../src/server/ports"

function ok(stdout: string): ExecResult {
  return { ok: true, code: 0, stdout, stderr: "" }
}

function fail(stderr = ""): ExecResult {
  return { ok: false, code: 1, stdout: "", stderr }
}

interface Call {
  command: string
  args: string[]
  cwd: string | undefined
}

/** An `Exec` that answers from a table keyed by `git <args…>` and records every call. */
function scriptedExec(script: Record<string, ExecResult | (() => ExecResult)>) {
  const calls: Call[] = []
  const exec: Exec = async (command, args, options) => {
    calls.push({ command, args: [...args], cwd: options?.cwd })
    const reply = script[`${command} ${args.join(" ")}`]
    if (reply === undefined) throw new Error(`unexpected call: ${command} ${args.join(" ")}`)
    return typeof reply === "function" ? reply() : reply
  }
  return { exec, calls }
}

const TOP = "/tmp/widgets"
const baseScript = (remoteLines: string) => ({
  "git rev-parse --show-toplevel": ok(`${TOP}\n`),
  "git symbolic-ref --quiet --short HEAD": ok("feature/widgets\n"),
  "git remote -v": ok(remoteLines),
})

describe("createRepoResolver", () => {
  test("prefers origin", async () => {
    const { exec } = scriptedExec(
      baseScript(
        [
          "upstream\tgit@github.com:octo/widgets.git (fetch)",
          "upstream\tgit@github.com:octo/widgets.git (push)",
          "origin\thttps://github.com/octo/widgets-fork.git (fetch)",
          "origin\thttps://github.com/octo/widgets-fork.git (push)",
        ].join("\n"),
      ),
    )
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo).toEqual({
      root: TOP,
      branch: "feature/widgets",
      repo: {
        host: "github.com",
        repository: "octo/widgets-fork",
        remote: "origin",
        webUrl: "https://github.com/octo/widgets-fork",
      },
    })
  })

  test("prefers a GitHub remote over an origin on another host", async () => {
    const { exec } = scriptedExec(
      baseScript(
        [
          "origin\tgit@gitlab.example.com:team/app.git (fetch)",
          "upstream\tgit@github.com:octo/widgets.git (fetch)",
        ].join("\n"),
      ),
    )
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo?.host).toBe("github.com")
    expect(repo.repo?.repository).toBe("octo/widgets")
    expect(repo.repo?.remote).toBe("upstream")
  })

  test("falls back to upstream without origin", async () => {
    const { exec } = scriptedExec(baseScript("upstream\tgit://github.com/octo/widgets.git (fetch)"))
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toEqual({
      host: "github.com",
      repository: "octo/widgets",
      remote: "upstream",
      webUrl: "https://github.com/octo/widgets",
    })
  })

  test("falls back to the first parsable remote", async () => {
    const { exec } = scriptedExec(
      baseScript(
        [
          "beta\thttps://github.com/octo/beta.git (fetch)",
          "alpha\thttps://github.com/octo/alpha.git (fetch)",
        ].join("\n"),
      ),
    )
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo?.remote).toBe("beta")
    expect(repo.repo?.repository).toBe("octo/beta")
  })

  test("ssh remote", async () => {
    const { exec } = scriptedExec(baseScript("origin\tgit@github.com:octo/widgets.git (fetch)"))
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toEqual({
      host: "github.com",
      repository: "octo/widgets",
      remote: "origin",
      webUrl: "https://github.com/octo/widgets",
    })
  })

  test("push-only remote lines are ignored", async () => {
    const { exec } = scriptedExec(baseScript("origin\thttps://github.com/octo/widgets.git (push)"))
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toBeNull()
  })

  test("not a repository", async () => {
    const { exec, calls } = scriptedExec({
      "git rev-parse --show-toplevel": fail("fatal: not a git repository"),
    })
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo).toEqual({ root: null, repo: null, branch: null })
    expect(calls.map((call) => call.args.join(" "))).toEqual(["rev-parse --show-toplevel"])
  })

  test("detached HEAD has no branch but keeps the repository", async () => {
    const { exec } = scriptedExec({
      "git rev-parse --show-toplevel": ok(`${TOP}\n`),
      "git symbolic-ref --quiet --short HEAD": fail(),
      "git remote -v": ok("origin\thttps://github.com/octo/widgets.git (fetch)"),
    })
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.branch).toBeNull()
    expect(repo.repo?.repository).toBe("octo/widgets")
  })

  test("an enterprise host is kept as it is", async () => {
    const { exec } = scriptedExec(baseScript("origin\thttps://ghe.example.com/octo/widgets.git (fetch)"))
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toEqual({
      host: "ghe.example.com",
      repository: "octo/widgets",
      remote: "origin",
      webUrl: "https://ghe.example.com/octo/widgets",
    })
  })

  test("an unparsable remote URL leaves repo null", async () => {
    const { exec } = scriptedExec(baseScript("origin\thttps://host.example/group/sub/widgets.git (fetch)"))
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toBeNull()
    expect(repo.branch).toBe("feature/widgets")
  })

  test("a failed remote read leaves repo null", async () => {
    const { exec } = scriptedExec({
      "git rev-parse --show-toplevel": ok(`${TOP}\n`),
      "git symbolic-ref --quiet --short HEAD": ok("main\n"),
      "git remote -v": fail(),
    })
    const repo = await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(repo.repo).toBeNull()
    expect(repo.branch).toBe("main")
  })

  test("every git call runs in the directory", async () => {
    const { exec, calls } = scriptedExec(baseScript("origin\thttps://github.com/octo/widgets.git (fetch)"))
    await createRepoResolver({ exec }).forDirectory("/tmp/widgets")
    expect(calls.length).toBe(3)
    for (const call of calls) {
      expect(call.command).toBe("git")
      expect(call.cwd).toBe("/tmp/widgets")
    }
  })

  test("caches for five seconds and re-reads after", async () => {
    let now = 0
    const clock = { now: () => now }
    const { exec, calls } = scriptedExec(baseScript("origin\thttps://github.com/octo/widgets.git (fetch)"))
    const resolver = createRepoResolver({ exec, clock })
    const first = await resolver.forDirectory("/tmp/widgets")
    now = 4_999
    const second = await resolver.forDirectory("/tmp/widgets")
    expect(second).toBe(first)
    expect(calls.length).toBe(3)
    now = 5_000
    const third = await resolver.forDirectory("/tmp/widgets")
    expect(third).toEqual(first)
    expect(calls.length).toBe(6)
  })

  test("caches each directory separately", async () => {
    const { exec, calls } = scriptedExec(baseScript("origin\thttps://github.com/octo/widgets.git (fetch)"))
    const resolver = createRepoResolver({ exec })
    await resolver.forDirectory("/tmp/widgets")
    await resolver.forDirectory("/tmp/other")
    expect(calls.length).toBe(6)
    expect(calls[3]?.cwd).toBe("/tmp/other")
  })

  test("keeps at most 200 directories, dropping the oldest", async () => {
    const { exec, calls } = scriptedExec(baseScript("origin\thttps://github.com/octo/widgets.git (fetch)"))
    const resolver = createRepoResolver({ exec, clock: { now: () => 0 } })
    for (let index = 0; index < 200; index += 1) await resolver.forDirectory(`/tmp/w${index}`)
    expect(calls.length).toBe(600)
    // The 201st directory pushes the first one out.
    await resolver.forDirectory("/tmp/w200")
    expect(calls.length).toBe(603)
    await resolver.forDirectory("/tmp/w0")
    expect(calls.length).toBe(606)
    // The newest one is still cached.
    await resolver.forDirectory("/tmp/w200")
    expect(calls.length).toBe(606)
  })
})
