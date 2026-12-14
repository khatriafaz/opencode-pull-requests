import { describe, expect, it } from "bun:test"
import { createExec } from "../src/server/exec"
import { createTokenProvider, environmentToken, isGitHubHost, isTrustedHost } from "../src/server/github/auth"
import type { Clock, Exec, ExecOptions, ExecResult } from "../src/server/ports"

/** A clock the test moves by hand, so no TTL depends on real time. */
const makeClock = (start = 1_700_000_000_000): Clock & { advance(ms: number): void } => {
  let now = start
  return {
    now: () => now,
    advance: (ms) => {
      now += ms
    },
  }
}

interface Recorded {
  command: string
  args: readonly string[]
  options?: ExecOptions
}

/** An `Exec` that records its calls and answers from a queue; the last answer repeats. */
const makeExec = (answers: ExecResult[]) => {
  const calls: Recorded[] = []
  const exec: Exec = async (command, args, options) => {
    calls.push({ command, args, options })
    return answers.length > 1 ? answers.shift()! : answers[0]!
  }
  return { exec, calls }
}

const token = (value: string): ExecResult => ({ ok: true, code: 0, stdout: value, stderr: "" })
const missing: ExecResult = { ok: false, code: 1, stdout: "", stderr: "not logged in" }

const GH_ARGV = ["auth", "token", "--hostname", "github.com"]

describe("environmentToken", () => {
  it("reads GH_TOKEN before GITHUB_TOKEN on github.com", () => {
    expect(environmentToken("github.com", { GH_TOKEN: "a", GITHUB_TOKEN: "b" })).toBe("a")
    expect(environmentToken("github.com", { GITHUB_TOKEN: "b" })).toBe("b")
    // Whitespace around a copied token is not part of it.
    expect(environmentToken("GitHub.com", { GH_TOKEN: "  a  " })).toBe("a")
  })

  it("reads the enterprise variables only on the host GH_HOST names", () => {
    const env = {
      GH_HOST: "ghe.example.com",
      GH_TOKEN: "personal",
      GH_ENTERPRISE_TOKEN: "work",
      GITHUB_ENTERPRISE_TOKEN: "other",
    }
    expect(environmentToken("ghe.example.com", env)).toBe("work")
    expect(environmentToken("GHE.Example.com", env)).toBe("work")
    const onlyGitHubName = { GH_HOST: "ghe.example.com", GITHUB_ENTERPRISE_TOKEN: "other" }
    expect(environmentToken("ghe.example.com", onlyGitHubName)).toBe("other")
    // A personal token is never sent to a host that is not github.com.
    expect(environmentToken("ghe.example.com", { GH_HOST: "ghe.example.com", GH_TOKEN: "personal" })).toBeNull()
    // And an enterprise token is never sent to github.com.
    const enterpriseOnly = { GH_HOST: "ghe.example.com", GH_ENTERPRISE_TOKEN: "work", GITHUB_ENTERPRISE_TOKEN: "other" }
    expect(environmentToken("github.com", enterpriseOnly)).toBeNull()
    // github.com still answers with the personal variables when both are set.
    expect(environmentToken("github.com", env)).toBe("personal")
  })

  it("keeps an enterprise token off every host GH_HOST does not name", () => {
    const env = { GH_HOST: "ghe.example.com", GH_ENTERPRISE_TOKEN: "work" }
    // Another enterprise host, and a lookalike of the named one, get nothing.
    expect(environmentToken("ghe.other.test", env)).toBeNull()
    expect(environmentToken("ghe.example.com.attacker.test", env)).toBeNull()
    expect(environmentToken("attacker.test", env)).toBeNull()
    // Without GH_HOST no enterprise host is trusted at all.
    expect(environmentToken("ghe.example.com", { GH_ENTERPRISE_TOKEN: "work" })).toBeNull()
  })

  it("refuses a host that is not a bare hostname", () => {
    // A token is only ever handed out for text an API URL can be built from.
    expect(isGitHubHost("ghe.example.com")).toBe(true)
    expect(isGitHubHost("ghe.example.com:8443")).toBe(true)
    expect(isGitHubHost("ghe.example.com/path")).toBe(false)
    expect(isGitHubHost("user@github.com")).toBe(false)
    expect(isGitHubHost("ghe.example.com.")).toBe(false)
    const env = { GH_HOST: "ghe.example.com/path", GH_ENTERPRISE_TOKEN: "work" }
    expect(environmentToken("ghe.example.com/path", env)).toBeNull()
    expect(isTrustedHost("ghe.example.com", { GH_HOST: "GHE.example.com" })).toBe(true)
    expect(isTrustedHost("github.com", {})).toBe(true)
    expect(isTrustedHost("ghe.example.com", {})).toBe(false)
  })

  it("treats an empty value as unset", () => {
    expect(environmentToken("github.com", { GH_TOKEN: "   ", GITHUB_TOKEN: "b" })).toBe("b")
    expect(environmentToken("github.com", { GH_TOKEN: "" })).toBeNull()
  })
})

describe("createTokenProvider", () => {
  it("uses the environment before asking gh", async () => {
    const { exec, calls } = makeExec([token("from-gh")])
    const provider = createTokenProvider({ exec, env: { GH_TOKEN: "from-env" }, clock: makeClock() })

    expect(await provider.get("github.com")).toEqual({ token: "from-env", source: "env" })
    expect(calls).toHaveLength(0)
  })

  it("falls back to gh auth token with the host on its command line", async () => {
    const { exec, calls } = makeExec([token("gh-token\n")])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    expect(await provider.get("github.com")).toEqual({ token: "gh-token", source: "gh" })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.command).toBe("gh")
    expect(calls[0]!.args).toEqual(GH_ARGV)
    // gh must not be able to print the token into a debug log or answer from an enterprise variable.
    expect(calls[0]!.options?.env?.GH_DEBUG).toBe("")
    expect(calls[0]!.options?.env?.GH_PROMPT_DISABLED).toBe("1")
    expect(calls[0]!.options?.env?.GH_TOKEN).toBeUndefined()
  })

  it("passes the host GH_HOST names to gh", async () => {
    const { exec, calls } = makeExec([token("gh-token")])
    const provider = createTokenProvider({ exec, env: { GH_HOST: "ghe.example.com" }, clock: makeClock() })

    expect(await provider.get("ghe.example.com")).toEqual({ token: "gh-token", source: "gh" })
    expect(calls[0]!.args).toEqual(["auth", "token", "--hostname", "ghe.example.com"])
  })

  it("answers null for a host that is neither github.com nor GH_HOST, without asking gh", async () => {
    const { exec, calls } = makeExec([token("leak")])
    const provider = createTokenProvider({
      exec,
      env: { GH_HOST: "ghe.example.com", GH_ENTERPRISE_TOKEN: "work", GH_TOKEN: "personal" },
      clock: makeClock(),
    })

    // A hostile or typosquatted remote must not reach a token, and must not even reach `gh`.
    expect(await provider.get("ghe.example.com.attacker.test")).toBeNull()
    expect(await provider.get("attacker.test")).toBeNull()
    expect(await provider.get("ghe.example.com/path")).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it("answers null when gh is missing or signed out", async () => {
    const { exec } = makeExec([missing])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    expect(await provider.get("github.com")).toBeNull()
  })

  it("treats a blank gh answer as no token", async () => {
    const { exec } = makeExec([token("  \n")])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    expect(await provider.get("github.com")).toBeNull()
  })

  it("caches a found token for thirty minutes", async () => {
    const clock = makeClock()
    const { exec, calls } = makeExec([token("first"), token("second")])
    const provider = createTokenProvider({ exec, env: {}, clock })

    expect((await provider.get("github.com"))?.token).toBe("first")
    clock.advance(29 * 60_000)
    expect((await provider.get("github.com"))?.token).toBe("first")
    expect(calls).toHaveLength(1)
    clock.advance(61_000)
    expect((await provider.get("github.com"))?.token).toBe("second")
    expect(calls).toHaveLength(2)
  })

  it("remembers being signed out for ten seconds only", async () => {
    const clock = makeClock()
    const { exec, calls } = makeExec([missing, token("later")])
    const provider = createTokenProvider({ exec, env: {}, clock })

    expect(await provider.get("github.com")).toBeNull()
    clock.advance(9_000)
    expect(await provider.get("github.com")).toBeNull()
    expect(calls).toHaveLength(1)
    clock.advance(1_001)
    expect((await provider.get("github.com"))?.token).toBe("later")
    expect(calls).toHaveLength(2)
  })

  it("caches per host, not across hosts", async () => {
    const { exec, calls } = makeExec([token("dotcom"), token("enterprise")])
    const provider = createTokenProvider({
      exec,
      env: { GH_HOST: "ghe.example.com" },
      clock: makeClock(),
    })

    expect((await provider.get("github.com"))?.token).toBe("dotcom")
    expect((await provider.get("ghe.example.com"))?.token).toBe("enterprise")
    expect(calls).toHaveLength(2)
    expect(calls[1]!.args).toEqual(["auth", "token", "--hostname", "ghe.example.com"])
  })

  it("drops the cached token when the host rejects it", async () => {
    const { exec, calls } = makeExec([token("stale"), token("fresh")])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    expect((await provider.get("github.com"))?.token).toBe("stale")
    provider.invalidate("github.com")
    expect((await provider.get("github.com"))?.token).toBe("fresh")
    expect(calls).toHaveLength(2)
  })

  it("asks gh once for two readers of the same host", async () => {
    const { exec, calls } = makeExec([token("shared")])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    const [first, second] = await Promise.all([provider.get("github.com"), provider.get("github.com")])
    expect(first).toEqual(second)
    expect(calls).toHaveLength(1)
  })

  it("normalises the host before caching and asking gh", async () => {
    const { exec, calls } = makeExec([token("gh-token")])
    const provider = createTokenProvider({ exec, env: {}, clock: makeClock() })

    expect((await provider.get(" GitHub.com "))?.token).toBe("gh-token")
    expect(calls[0]!.args).toEqual(GH_ARGV)
  })
})

// `exec.ts` has no test file of its own in the brief; it is covered here, next to its only consumers' tests.
describe("createExec", () => {
  const run = createExec()

  it("runs a program without a shell and reports its output and exit code", async () => {
    const script = "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"
    const result = await run(process.execPath, ["-e", script])
    expect(result.ok).toBe(false)
    expect(result.code).toBe(3)
    expect(result.stdout).toBe("out")
    expect(result.stderr).toBe("err")
  })

  it("passes the environment it is given and switches the prompts off", async () => {
    const script =
      "const env = process.env;" +
      "process.stdout.write([env.PR_VALUE, env.GIT_TERMINAL_PROMPT, env.GH_PROMPT_DISABLED].join('|'))"
    const result = await run(process.execPath, ["-e", script], { env: { PR_VALUE: "given" } })
    expect(result.ok).toBe(true)
    expect(result.stdout).toBe("given|0|1")
  })

  it("never rejects when the command does not exist", async () => {
    const result = await run("opencode-pull-requests-missing-command", [])
    expect(result.ok).toBe(false)
    expect(result.code).toBeNull()
  })

  it("stops a command that runs past its timeout", async () => {
    const result = await createExec({ timeoutMs: 200 })(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"])
    expect(result.ok).toBe(false)
  })

  it("answers even when a grandchild outlives the kill and holds the output pipes", async () => {
    // The grandchild leaves the process group, so the group kill misses it and its inherited stdout keeps `close`
    // from ever arriving. The call must still come back with a failure.
    const script =
      "const { spawn } = require('node:child_process');" +
      "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)']," +
      " { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref();" +
      "setTimeout(() => {}, 60_000)"
    const started = Date.now()
    const result = await createExec({ timeoutMs: 200 })(process.execPath, ["-e", script])
    expect(result.ok).toBe(false)
    expect(result.code).toBeNull()
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it("treats a timeout that cannot bound anything as the default", async () => {
    const run = createExec({ timeoutMs: 200 })
    const script = "setTimeout(() => {}, 6_000)"
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const started = Date.now()
      const result = await run(process.execPath, ["-e", script], { timeoutMs })
      expect(result.ok).toBe(false)
      expect(Date.now() - started).toBeLessThan(5_000)
    }
  })

  it("stops a command that prints more than the cap", async () => {
    const script = "process.stdout.write('x'.repeat(4096))"
    const result = await createExec({ maxBytes: 1024 })(process.execPath, ["-e", script])
    expect(result.ok).toBe(false)
  })
})
