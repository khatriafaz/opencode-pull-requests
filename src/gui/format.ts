import type { CheckStatus, LinkSource, MergeMethod, PrDisplayState, ReviewVerdict } from "../types"

/**
 * Formatting helpers for the GUI part. Pure functions only: no Solid, no DOM, no clock reads except the documented
 * `now` defaults, so every caller and test can pin the time.
 */

/** Epoch ms for an ISO time or epoch ms; null when the value is missing or unparsable. */
function toMillis(time: string | number | null | undefined): number | null {
  if (time === null || time === undefined) return null
  if (typeof time === "number") return Number.isFinite(time) ? time : null
  const text = time.trim()
  if (text === "") return null
  const parsed = Date.parse(text)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * "now", "5m", "3h", "2d", "4w", "8mo", "2y" since an ISO time or epoch ms. Empty string for null/invalid, and "now"
 * for a time in the future.
 */
export function ago(time: string | number | null | undefined, now: number = Date.now()): string {
  const millis = toMillis(time)
  if (millis === null) return ""
  const minutes = Math.floor(Math.max(0, now - millis) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  if (days < 30) return `${Math.max(1, Math.floor(days / 7))}w`
  // Months use the mean Gregorian month (30.44 days) so a label never runs to "13mo"; years use 365.25 days.
  const months = Math.floor(days / 30.44)
  if (months < 12) return `${Math.max(1, months)}mo`
  return `${Math.floor(days / 365.25)}y`
}

/** Full local date-time for tooltips. Empty for null/invalid. */
export function fullTime(time: string | number | null | undefined): string {
  const millis = toMillis(time)
  if (millis === null) return ""
  return new Date(millis).toLocaleString()
}

/** First 7 characters of a sha. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestIcons.tsx
/** Colour tone and i18n key of a display state: open emerald, draft zinc, closed red, merged violet. */
export function statePresentation(state: PrDisplayState): {
  tone: "open" | "draft" | "closed" | "merged"
  labelKey: `common.state.${PrDisplayState}`
} {
  return { tone: state, labelKey: `common.state.${state}` }
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestPresentation.tsx
/** i18n key of a check status ("Running", "Awaiting action", "Passed", "Failed", "Cancelled", "Skipped", "Neutral"). */
export function checkStatusKey(status: CheckStatus): `common.check.${CheckStatus}` {
  return `common.check.${status}`
}

/** i18n key of why a pull request is linked to a session. */
export function sourceKey(source: LinkSource): `common.source.${LinkSource}` {
  return `common.source.${source}`
}

/**
 * i18n key of a reviewer verdict. A stale verdict was given on an older head, so it reads differently
 * ("Approved earlier changes").
 */
export function verdictKey(verdict: ReviewVerdict, stale: boolean): string {
  return stale ? `common.verdict.${verdict}.stale` : `common.verdict.${verdict}`
}

/** i18n key of a merge method label. */
export function mergeMethodKey(method: MergeMethod): `common.merge.${MergeMethod}` {
  return `common.merge.${method}`
}

/** Linear RGB channel (0..1) for one 8-bit channel, per WCAG relative luminance. */
function linearChannel(value: number): number {
  const channel = value / 255
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

/** The three RGB channels of a hex colour with or without `#`, or null when it is not a hex colour. */
function parseHex(hex: string): [number, number, number] | null {
  const text = hex.trim().replace(/^#/, "")
  if (!/^[0-9a-f]+$/i.test(text)) return null
  if (text.length === 3) {
    return [0, 1, 2].map((index) => Number.parseInt(text[index]! + text[index]!, 16)) as [
      number,
      number,
      number,
    ]
  }
  if (text.length === 6) {
    return [0, 2, 4].map((index) => Number.parseInt(text.slice(index, index + 2), 16)) as [
      number,
      number,
      number,
    ]
  }
  return null
}

/**
 * Readable text colour (#000 or #fff) for a hex label colour. Picks whichever of black and white has the higher WCAG
 * contrast ratio; an unreadable colour falls back to white text.
 */
export function contrastColor(hex: string): string {
  const rgb = parseHex(hex)
  if (rgb === null) return "#fff"
  const [r, g, b] = rgb
  const luminance = 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)
  // Black wins above L = 0.1791, where (L + 0.05) / 0.05 overtakes 1.05 / (L + 0.05).
  return luminance > 0.1791 ? "#000" : "#fff"
}

/**
 * Whether a value is a 3- or 6-digit hex colour, with or without the leading `#`. Labels come from a remote host, so a
 * colour is only used after this check: anything else would be a CSS injection into a style attribute.
 */
export function isHexColor(value: string): boolean {
  return /^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(value.trim().replace(/^#/, ""))
}

/**
 * `value` when it is a real translation, else the English fallback. The host's window `t` returns `undefined` for a key
 * that neither catalog has, and its main `t` returns the key itself; both must fall back rather than show nothing.
 */
export function translationOr(value: unknown, key: string, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" && value !== key ? value : fallback
}

/** Splits a path at the last "/" → [dir (with trailing slash, may be ""), file]. */
export function splitPath(path: string): [string, string] {
  const index = path.lastIndexOf("/")
  if (index < 0) return ["", path]
  return [path.slice(0, index + 1), path.slice(index + 1)]
}

/** What a changed file counts as in the change breakdown. */
export type PathKind = "code" | "tests" | "mocks" | "generated" | "docs"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/shared/src/changedFileKind.ts
const GENERATED_FILES = new Set([
  ".terraform.lock.hcl",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "deno.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "gradle.lockfile",
  "mix.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "package.resolved",
  "packages.lock.json",
  "pdm.lock",
  "pipfile.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
])
const GENERATED_NAME =
  /(^zz_generated\.|\.generated\.|\.gen\.|\.(g|freezed)\.dart$|\.pb\.(gw\.)?go$|\.(pb|grpc)\.swift$|\.pb(grpc|enum|json|server)?\.dart$|_pb2(_grpc)?\.pyi?$|_pb\.(js|ts|d\.ts)$|\.pb\.(cc|h)$|\.min\.(js|css)$|\.([cm]?js|jsx|d\.[cm]?ts|css)\.map$)/i
const GENERATED_DIRS = new Set(["__generated__", "_generated", "generated"])

const MOCK_NAME = /(\.snap$|\.(mocks?|fixtures?|stubs?|fakes?)\.[^.]+$)/i
// Case-sensitive after the prefix: `MockClock.ts` is a mock, `Mockup.ts` is not.
const MOCK_PREFIX = /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/
const MOCK_DIRS = new Set([
  "__fixtures__",
  "__mocks__",
  "__snapshots__",
  "fakes",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
  "stubs",
  "testdata",
])

const TEST_NAME =
  /(\.(test|spec|e2e|eval|stories)\.[^.]+$|\.(test|spec)-d\.[cm]?[jt]sx?$|\.cy\.[cm]?[jt]sx?$|_(tests?|spec)\.[^.]+$|^test_.+\.py$|^tests\.py$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$)/i
// Case-sensitive: `FooTest.java` is a test class, `Latest.java` is not.
const CLASS_TEST_NAME = /(Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)$/
const TEST_DIRS = new Set(["__tests__", "__test__", "cypress", "e2e", "evals", "spec", "specs", "test", "tests"])

const DOCS_NAME = /\.(md|mdx|markdown|rst|adoc|txt)$/i
// Plain-text files that tools read as config or input, not prose.
const NOT_DOCS_NAME = /^(requirements.*|constraints.*|CMakeLists|robots|llms)\.txt$/i

/**
 * T3's change breakdown: classifies a path as code / tests / mocks / generated / docs by naming convention alone, so a
 * reviewer can see how much of a change is logic. Lockfiles and build output count as generated, test support (mocks,
 * fixtures, snapshots) stays apart from the tests themselves, and prose is its own kind.
 */
export function classifyPath(path: string): PathKind {
  // Paths come from Git, where `/` is the only separator and `\` is a legal filename character.
  const segments = path.split("/")
  const name = segments.pop() ?? ""
  const dirs = segments.map((segment) => segment.toLowerCase())
  const inDir = (set: ReadonlySet<string>) => dirs.some((dir) => set.has(dir))
  if (GENERATED_FILES.has(name.toLowerCase()) || GENERATED_NAME.test(name) || inDir(GENERATED_DIRS)) {
    return "generated"
  }
  if (MOCK_NAME.test(name) || MOCK_PREFIX.test(name) || inDir(MOCK_DIRS)) return "mocks"
  if (TEST_NAME.test(name) || CLASS_TEST_NAME.test(name) || inDir(TEST_DIRS)) return "tests"
  if (DOCS_NAME.test(name) && !NOT_DOCS_NAME.test(name)) return "docs"
  return "code"
}

/** Whether a path is a test file (for the Code tab's "hide tests"): the tests themselves and their mocks. */
export function isTestPath(path: string): boolean {
  const kind = classifyPath(path)
  return kind === "tests" || kind === "mocks"
}
