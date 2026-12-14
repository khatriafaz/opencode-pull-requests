/**
 * The process runner every server module uses to reach `git` and `gh`.
 *
 * A child process is started without a shell, in its own process group on POSIX (so a timeout can stop credential
 * helpers and ssh along with the command), and with the prompts of git and gh switched off: a server has no terminal
 * to answer them, so they must fail instead of waiting.
 */
import { spawn, type ChildProcess } from "node:child_process"
import type { Exec, ExecResult } from "./ports"

/** A command that takes longer than this is stuck. */
const DEFAULT_TIMEOUT_MS = 15_000
/** More output than this is a runaway command, not a result. */
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024

/** Environment every child gets, so git and gh never print colour codes or wait for an answer. */
const BASE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  NO_COLOR: "1",
}

/** Overrides for the defaults, mainly so a test does not have to wait 15 seconds to see a timeout. */
export interface ExecDefaults {
  timeoutMs: number
  maxBytes: number
}

/** Creates the process runner. Every call resolves; `ok` says whether the child exited 0 within the limits. */
export function createExec(defaults: Partial<ExecDefaults> = {}): Exec {
  const defaultTimeout = positiveMs(defaults.timeoutMs) ?? DEFAULT_TIMEOUT_MS
  const maxBytes = defaults.maxBytes ?? MAX_OUTPUT_BYTES

  return (command, args, options = {}) =>
    new Promise<ExecResult>((resolve) => {
      // Zero, a negative or a non-finite timeout cannot mean "no limit": a read must always come back.
      const timeoutMs = positiveMs(options.timeoutMs) ?? defaultTimeout
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      const state = { settled: false, stopped: false, size: 0 }
      let child: ChildProcess

      // The child's own group is killed, not just the process: `git` spawns ssh and credential helpers itself.
      const stop = () => {
        if (state.stopped) return
        state.stopped = true
        killTree(child)
        // `close` waits for the stdio pipes, which a grandchild that left the group can hold open forever, so the
        // answer does not wait for it: the run is already a failure.
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish(null)
      }

      const finish = (code: number | null) => {
        if (state.settled) return
        state.settled = true
        clearTimeout(timer)
        resolve({
          ok: !state.stopped && code === 0,
          code,
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
        })
      }

      const collect = (into: Buffer[]) => (chunk: Buffer) => {
        state.size += chunk.length
        if (state.size > maxBytes) {
          stop()
          return
        }
        into.push(chunk)
      }

      try {
        child = spawn(command, [...args], {
          cwd: options.cwd,
          env: { ...process.env, ...BASE_ENV, ...options.env },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          detached: process.platform !== "win32",
        })
      } catch {
        // A spawn that throws synchronously (bad cwd, for example) is a failed run like any other.
        state.stopped = true
        resolve({ ok: false, code: null, stdout: "", stderr: "" })
        return
      }

      const timer = setTimeout(stop, timeoutMs)

      child.stdout?.on("data", collect(stdout))
      child.stderr?.on("data", collect(stderr))
      // A child that closes its input early is not an error here.
      child.stdin?.on("error", () => undefined)
      child.on("error", () => finish(null))
      child.on("close", (code) => finish(code))
    })
}

/** A timeout a caller gave in a shape a timer accepts, or undefined when it cannot be one. */
function positiveMs(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Kills a child and everything it started; falls back to the child alone when the group is gone. */
function killTree(child: ChildProcess | undefined): void {
  const pid = child?.pid
  if (child === undefined || pid === undefined) return
  try {
    if (process.platform === "win32") child.kill("SIGKILL")
    else process.kill(-pid, "SIGKILL")
  } catch {
    try {
      child.kill("SIGKILL")
    } catch {
      // Already gone.
    }
  }
}
