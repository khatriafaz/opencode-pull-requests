import { describe, expect, test } from "bun:test"
import { TAB_LINKED, TAB_LIST, parseTabId, prKeyFromUrl, prTabId } from "../src/gui/nav"
import type { PrKey } from "../src/types"

const key = (repository: string, number: number): PrKey => ({ host: "github.com", repository, number })

describe("prTabId", () => {
  test("uses normalized host and repository, with dots and dashes intact", () => {
    expect(prTabId({ host: "GitHub.com", repository: "Octo/Widget.Name", number: 12 })).toBe(
      "pr:github.com/octo/widget.name#12",
    )
    expect(prTabId(key("acme/my-app.services", 3))).toBe("pr:github.com/acme/my-app.services#3")
  })
})

describe("parseTabId", () => {
  test("round trips every pr tab id", () => {
    const keys: PrKey[] = [key("octo/widgets", 1), key("octo/widget.name", 42), key("a-b/c-d.e", 7)]
    for (const value of keys) {
      expect(parseTabId(prTabId(value))).toEqual({ kind: "pr", key: value })
    }
  })

  test("reads the fixed pages", () => {
    expect(parseTabId(TAB_LINKED)).toEqual({ kind: "linked" })
    expect(parseTabId(TAB_LIST)).toEqual({ kind: "list" })
  })

  test("rejects unknown and malformed ids", () => {
    for (const id of [
      "",
      "main",
      "linkedx",
      " list",
      "pr",
      "pr:",
      "pr:github.com/octo#12",
      "pr:github.com/octo/widgets",
      "pr:github.com/octo/widgets#0",
      "pr:github.com/octo/widgets#-1",
      "pr:github.com/octo/widgets#abc",
      "pr:github.com/octo/widgets#12/",
    ]) {
      expect(parseTabId(id)).toBeUndefined()
    }
  })
})

describe("prKeyFromUrl", () => {
  test("accepts the shapes GitHub links take", () => {
    const expected = key("octo/widgets", 12)
    for (const url of [
      "https://github.com/octo/widgets/pull/12",
      "http://github.com/octo/widgets/pull/12",
      "https://github.com/octo/widgets/pull/12/",
      "https://github.com/octo/widgets/pull/12/files",
      "https://github.com/octo/widgets/pull/12/commits",
      "https://github.com/octo/widgets/pull/12/commits/abc1234",
      "https://github.com/octo/widgets/pull/12/checks",
      "https://github.com/octo/widgets/pull/12?diff=split",
      "https://github.com/octo/widgets/pull/12#issuecomment-1",
      "https://github.com/octo/widgets/pull/12/files#diff-abc",
      "https://github.com/octo/widgets/pull/12/files?w=1#diff-abc",
      "  https://github.com/octo/widgets/pull/12  ",
      "github.com/octo/widgets/pull/12",
    ]) {
      expect(prKeyFromUrl(url)).toEqual(expected)
    }
  })

  test("lower-cases the host and repository", () => {
    expect(prKeyFromUrl("https://GitHub.com/Octo/Widgets/pull/7")).toEqual({
      host: "github.com",
      repository: "octo/widgets",
      number: 7,
    })
  })

  test("accepts GitHub Enterprise hosts and dotted or dashed names", () => {
    expect(prKeyFromUrl("https://gh.example.com/acme/web-app/pull/99")).toEqual({
      host: "gh.example.com",
      repository: "acme/web-app",
      number: 99,
    })
    expect(prKeyFromUrl("https://github.com/acme/my.app/pull/5")).toEqual({
      host: "github.com",
      repository: "acme/my.app",
      number: 5,
    })
  })

  test("rejects everything that is not a pull request url", () => {
    for (const url of [
      "",
      "   ",
      "not a url",
      "github.com",
      "https://github.com",
      "https://github.com/octo/widgets",
      "https://github.com/octo/widgets/issues/12",
      "https://github.com/octo/widgets/pull",
      "https://github.com/octo/widgets/pull/",
      "https://github.com/octo/widgets/pull/abc",
      "https://github.com/octo/widgets/pull/0",
      "https://github.com/octo/widgets/pull/-1",
      "https://github.com/octo/widgets/pull/12abc",
      "https://github.com/octo/widgets/pull/99999999999999999999",
      "ftp://github.com/octo/widgets/pull/12",
      "file:///octo/widgets/pull/12",
    ]) {
      expect(prKeyFromUrl(url)).toBeUndefined()
    }
  })
})
