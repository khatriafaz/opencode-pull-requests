import { describe, expect, test } from "bun:test"
import {
  ago,
  checkStatusKey,
  classifyPath,
  contrastColor,
  fullTime,
  isHexColor,
  isTestPath,
  mergeMethodKey,
  shortSha,
  sourceKey,
  splitPath,
  statePresentation,
  translationOr,
  verdictKey,
} from "../src/gui/format"
import type { CheckStatus, LinkSource, MergeMethod, PrDisplayState, ReviewVerdict } from "../src/types"
import type { Context, MountedSession } from "@opencode/plugin/gui"
import { common } from "../src/gui/i18n/common"
import { createPrStore, failureTitle, text } from "../src/gui/state"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const keys: readonly string[] = Object.keys(common)

describe("ago", () => {
  const now = Date.parse("2026-01-01T12:00:00.000Z")

  test("empty for missing or invalid time", () => {
    expect(ago(null, now)).toBe("")
    expect(ago(undefined, now)).toBe("")
    expect(ago("", now)).toBe("")
    expect(ago("not a time", now)).toBe("")
    expect(ago(Number.NaN, now)).toBe("")
  })

  test("now under a minute, including the future", () => {
    expect(ago(now, now)).toBe("now")
    expect(ago(now - 59_000, now)).toBe("now")
    expect(ago(now + 5 * MINUTE, now)).toBe("now")
  })

  test("minutes, hours and days", () => {
    expect(ago(now - MINUTE, now)).toBe("1m")
    expect(ago(now - 5 * MINUTE, now)).toBe("5m")
    expect(ago(now - 59 * MINUTE, now)).toBe("59m")
    expect(ago(now - HOUR, now)).toBe("1h")
    expect(ago(now - 3 * HOUR, now)).toBe("3h")
    expect(ago(now - 23 * HOUR, now)).toBe("23h")
    expect(ago(now - DAY, now)).toBe("1d")
    expect(ago(now - 2 * DAY, now)).toBe("2d")
    expect(ago(now - 6 * DAY, now)).toBe("6d")
  })

  test("weeks, months and years", () => {
    expect(ago(now - 7 * DAY, now)).toBe("1w")
    expect(ago(now - 29 * DAY, now)).toBe("4w")
    expect(ago(now - 30 * DAY, now)).toBe("1mo")
    expect(ago(now - 244 * DAY, now)).toBe("8mo")
    expect(ago(now - 366 * DAY, now)).toBe("1y")
    expect(ago(now - 800 * DAY, now)).toBe("2y")
  })

  test("accepts an ISO string and epoch ms alike", () => {
    expect(ago(new Date(now - 2 * MINUTE).toISOString(), now)).toBe("2m")
    expect(ago(now - 2 * MINUTE, now)).toBe("2m")
  })
})

describe("fullTime", () => {
  test("empty for missing or invalid time", () => {
    expect(fullTime(null)).toBe("")
    expect(fullTime(undefined)).toBe("")
    expect(fullTime("nope")).toBe("")
  })

  test("local date-time for a valid time", () => {
    expect(fullTime("2026-01-01T12:00:00.000Z")).not.toBe("")
    expect(fullTime(Date.parse("2026-01-01T12:00:00.000Z"))).toBe(fullTime("2026-01-01T12:00:00.000Z"))
  })
})

describe("shortSha", () => {
  test("first seven characters", () => {
    expect(shortSha("0123456789abcdef")).toBe("0123456")
    expect(shortSha("abc")).toBe("abc")
    expect(shortSha("")).toBe("")
  })
})

describe("contrastColor", () => {
  test("dark text on light colours", () => {
    expect(contrastColor("#ffffff")).toBe("#000")
    expect(contrastColor("FFFFFF")).toBe("#000")
    expect(contrastColor("#fff")).toBe("#000")
    expect(contrastColor("#f0f7d6")).toBe("#000")
  })

  test("light text on dark colours", () => {
    expect(contrastColor("#000000")).toBe("#fff")
    expect(contrastColor("#000")).toBe("#fff")
    expect(contrastColor("#3f2d8c")).toBe("#fff")
    expect(contrastColor("#0d1117")).toBe("#fff")
  })

  test("unparsable colours fall back to white text", () => {
    expect(contrastColor("chartreuse")).toBe("#fff")
    expect(contrastColor("#12345")).toBe("#fff")
    expect(contrastColor("")).toBe("#fff")
  })
})

describe("isHexColor", () => {
  test("accepts 3- and 6-digit hex colours, with or without the hash", () => {
    expect(isHexColor("abc")).toBe(true)
    expect(isHexColor("ABC")).toBe(true)
    expect(isHexColor("#abc")).toBe(true)
    expect(isHexColor("1a7f37")).toBe(true)
    expect(isHexColor("#1A7F37")).toBe(true)
  })

  test("rejects anything that could break out of a declaration", () => {
    expect(isHexColor("")).toBe(false)
    expect(isHexColor("abcd")).toBe(false)
    expect(isHexColor("12345")).toBe(false)
    expect(isHexColor("abc;position:fixed;inset:0")).toBe(false)
    expect(isHexColor("fff}/**/")).toBe(false)
    expect(isHexColor("url(https://example.test/x)")).toBe(false)
    expect(isHexColor("currentColor")).toBe(false)
  })
})

describe("translationOr", () => {
  test("keeps a real translation", () => {
    expect(translationOr("Retry", "common.retry", "Fallback")).toBe("Retry")
  })

  test("falls back for undefined, empty and the key itself", () => {
    expect(translationOr(undefined, "common.retry", "Fallback")).toBe("Fallback")
    expect(translationOr("", "common.retry", "Fallback")).toBe("Fallback")
    expect(translationOr("   ", "common.retry", "Fallback")).toBe("Fallback")
    expect(translationOr("common.retry", "common.retry", "Fallback")).toBe("Fallback")
    expect(translationOr(null, "common.retry", "Fallback")).toBe("Fallback")
  })
})

describe("splitPath", () => {
  test("splits at the last slash", () => {
    expect(splitPath("src/gui/parts.tsx")).toEqual(["src/gui/", "parts.tsx"])
    expect(splitPath("parts.tsx")).toEqual(["", "parts.tsx"])
    expect(splitPath("a/b/c")).toEqual(["a/b/", "c"])
    expect(splitPath("")).toEqual(["", ""])
  })
})

describe("classifyPath", () => {
  test("generated: lockfiles and build output", () => {
    expect(classifyPath("bun.lock")).toBe("generated")
    expect(classifyPath("packages/ui/package-lock.json")).toBe("generated")
    expect(classifyPath("dist/app.min.js")).toBe("generated")
    expect(classifyPath("src/api/schema.generated.ts")).toBe("generated")
    expect(classifyPath("proto/thing_pb2.py")).toBe("generated")
    expect(classifyPath("src/__generated__/types.ts")).toBe("generated")
  })

  test("mocks: fixtures, snapshots and mock directories", () => {
    expect(classifyPath("src/__mocks__/fetch.ts")).toBe("mocks")
    expect(classifyPath("test/fixtures/user.json")).toBe("mocks")
    expect(classifyPath("src/clock.mocks.ts")).toBe("mocks")
    expect(classifyPath("store/state.snap")).toBe("mocks")
    expect(classifyPath("testdata/seed.sql")).toBe("mocks")
    expect(classifyPath("src/MockClock.ts")).toBe("mocks")
    // Case-sensitive prefix: a "Mockup" is not a mock.
    expect(classifyPath("src/Mockup.ts")).toBe("code")
  })

  test("tests: test files, test classes and test directories", () => {
    expect(classifyPath("src/a.test.ts")).toBe("tests")
    expect(classifyPath("src/b.spec.tsx")).toBe("tests")
    expect(classifyPath("tests/helpers.ts")).toBe("tests")
    expect(classifyPath("src/test_widgets.py")).toBe("tests")
    expect(classifyPath("src/ClockTest.java")).toBe("tests")
    expect(classifyPath("e2e/login.cy.ts")).toBe("tests")
    // Case-sensitive class rule: "Latest.java" is not a test class.
    expect(classifyPath("src/Latest.java")).toBe("code")
  })

  test("docs: prose only", () => {
    expect(classifyPath("README.md")).toBe("docs")
    expect(classifyPath("docs/adr/0001-record.md")).toBe("docs")
    expect(classifyPath("CHANGELOG.txt")).toBe("docs")
    // Plain-text files tools read as input are not prose.
    expect(classifyPath("requirements.txt")).toBe("code")
  })

  test("code: everything else", () => {
    expect(classifyPath("src/gui/parts.tsx")).toBe("code")
    expect(classifyPath("Makefile")).toBe("code")
    expect(classifyPath("src/index.ts")).toBe("code")
  })
})

describe("isTestPath", () => {
  test("tests and their mocks", () => {
    expect(isTestPath("src/a.test.ts")).toBe(true)
    expect(isTestPath("test/fixtures/user.json")).toBe(true)
    expect(isTestPath("tests/helpers.ts")).toBe(true)
  })

  test("not code, docs or generated files", () => {
    expect(isTestPath("src/index.ts")).toBe(false)
    expect(isTestPath("README.md")).toBe(false)
    expect(isTestPath("yarn.lock")).toBe(false)
  })
})

describe("i18n keys", () => {
  test("statePresentation names an existing key", () => {
    const states: readonly PrDisplayState[] = ["open", "draft", "closed", "merged"]
    for (const state of states) {
      const presentation = statePresentation(state)
      expect(presentation.tone).toBe(state)
      expect(keys).toContain(presentation.labelKey)
    }
  })

  test("checkStatusKey names an existing key", () => {
    const statuses: readonly CheckStatus[] = [
      "running",
      "awaiting",
      "passed",
      "failed",
      "cancelled",
      "skipped",
      "neutral",
    ]
    for (const status of statuses) expect(keys).toContain(checkStatusKey(status))
  })

  test("sourceKey names an existing key", () => {
    const sources: readonly LinkSource[] = ["manual", "created", "agent", "stack", "stack-dismissed"]
    for (const source of sources) expect(keys).toContain(sourceKey(source))
  })

  test("verdictKey names an existing key, stale included", () => {
    const verdicts: readonly ReviewVerdict[] = [
      "approved",
      "changes_requested",
      "commented",
      "dismissed",
      "pending",
    ]
    for (const verdict of verdicts) {
      expect(keys).toContain(verdictKey(verdict, false))
      expect(keys).toContain(verdictKey(verdict, true))
    }
  })

  test("mergeMethodKey names an existing key", () => {
    const methods: readonly MergeMethod[] = ["merge", "squash", "rebase"]
    for (const method of methods) expect(keys).toContain(mergeMethodKey(method))
  })

  test("every string is non-empty", () => {
    for (const key of keys) expect(common[key as keyof typeof common].trim()).not.toBe("")
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// gui/state — the data layer. It lives in this file because these three gui test files are the ones this worker owns.
// ---------------------------------------------------------------------------------------------------------------------

describe("gui/state — translated toasts", () => {
  const host = (t: (key: string) => string | undefined): Context => ({ t } as unknown as Context)

  test("text falls back when the host returns undefined, an empty string or the key", () => {
    expect(text(host(() => undefined), "common.retry", "Retry")).toBe("Retry")
    expect(text(host(() => ""), "common.retry", "Retry")).toBe("Retry")
    expect(text(host((key) => key), "common.retry", "Retry")).toBe("Retry")
    expect(text(host(() => "Réessayer"), "common.retry", "Retry")).toBe("Réessayer")
  })

  test("failureTitle still names the failure when no catalog has the key", () => {
    expect(failureTitle(host(() => undefined), "not_authenticated", "Failed")).toBe("Sign in to GitHub")
    expect(failureTitle(host(() => undefined), "rate_limited", "Failed")).toBe("GitHub rate limit reached")
    // A type the data layer has no copy for keeps the caller's title.
    expect(failureTitle(host(() => undefined), "failed", "Failed")).toBe("Failed")
  })
})

describe("gui/state — mutate and load", () => {
  const prKey = { host: "github.com", repository: "octo/widgets", number: 12 }

  /** A host context that records the failure toasts it is asked to show. */
  function makeHost(): { ctx: Context; toasts: { title?: string; description?: string }[] } {
    const toasts: { title?: string; description?: string }[] = []
    const ctx = {
      t: (key: string) => key,
      toast: {
        show: (toast: { title?: string; description?: string }) => {
          toasts.push(toast)
          return { dismiss: () => undefined }
        },
      },
    } as unknown as Context
    return { ctx, toasts }
  }

  /** A session whose server answers every method with `answer`, recording the inputs it was called with. */
  function makeSession(answer: (method: string, input: unknown) => Promise<unknown>) {
    const calls: { method: string; input: unknown }[] = []
    const session = {
      key: "server\nsession",
      id: "session",
      tab: "tab",
      pending: false,
      directory: "/work",
      server: {
        id: "server",
        client: {
          rpc: () =>
            new Proxy(
              {},
              {
                get: (_target, method: string) => (input: unknown) => {
                  calls.push({ method, input })
                  return answer(method, input)
                },
              },
            ),
        },
      },
    } as unknown as MountedSession
    return { session, calls }
  }

  const failing = (failure: { type: string; message: string }) => () => Promise.reject(failure)

  test("onError sees the failure and its return value suppresses the toast", async () => {
    const { ctx, toasts } = makeHost()
    const store = createPrStore(ctx)
    const { session } = makeSession(failing({ type: "stale_head", message: "The head moved" }))
    const seen: { type: string; message: string }[] = []

    const output = await store.mutate(
      session,
      "prComment",
      { key: prKey, body: "Hi" },
      {
        onError: (error) => {
          seen.push(error)
          return true
        },
      },
    )

    expect(output).toBeUndefined()
    expect(seen).toEqual([{ type: "stale_head", message: "The head moved" }])
    expect(toasts).toHaveLength(0)
  })

  test("quiet suppresses the failure toast and still reports the failure to onError", async () => {
    const { ctx, toasts } = makeHost()
    const store = createPrStore(ctx)
    const { session } = makeSession(failing({ type: "refused", message: "Checks are required" }))
    const seen: string[] = []

    await store.mutate(
      session,
      "prComment",
      { key: prKey, body: "Hi" },
      { quiet: true, onError: (error) => void seen.push(error.message) },
    )

    expect(seen).toEqual(["Checks are required"])
    expect(toasts).toHaveLength(0)
  })

  test("without either option a failure still shows the generic toast", async () => {
    const { ctx, toasts } = makeHost()
    const store = createPrStore(ctx)
    const { session } = makeSession(failing({ type: "failed", message: "Boom" }))

    await store.mutate(session, "prComment", { key: prKey, body: "Hi" })

    expect(toasts).toHaveLength(1)
    expect(toasts[0]?.title).toBe("The action failed")
    expect(toasts[0]?.description).toBe("Boom")
  })

  test("load passes fresh through to prList, and not when it is absent", async () => {
    const { ctx } = makeHost()
    const store = createPrStore(ctx)
    const { session, calls } = makeSession(() => Promise.resolve({ items: [], total: 0 }))

    const query = { state: "open" as const, involvement: "all" as const }
    await store.load(session, "prList", { directory: "/work", query })
    await store.load(session, "prList", { directory: "/work", query }, { fresh: true })

    expect(calls.map((call) => call.method)).toEqual(["prList", "prList"])
    expect(calls[0]?.input).not.toHaveProperty("fresh")
    expect(calls[1]?.input).toMatchObject({ fresh: true })
  })

  test("a viewed toggle leaves the pull request's cached reads fresh", async () => {
    const { ctx } = makeHost()
    const store = createPrStore(ctx)
    const { session } = makeSession((method) =>
      Promise.resolve(method === "prSetViewed" ? { ok: true } : { title: "A pull request" }),
    )

    await store.load(session, "prDetail", { key: prKey })
    const before = store.read(session, "prDetail", { key: prKey }).fetchedAt
    expect(before).toBeGreaterThan(0)

    await store.mutate(session, "prSetViewed", { key: prKey, paths: ["src/a.ts"], viewed: true })
    expect(store.read(session, "prDetail", { key: prKey }).fetchedAt).toBe(before)

    // A write that really changes the pull request still invalidates it.
    await store.mutate(session, "prComment", { key: prKey, body: "Hi" })
    expect(store.read(session, "prDetail", { key: prKey }).fetchedAt).toBe(0)
  })
})
