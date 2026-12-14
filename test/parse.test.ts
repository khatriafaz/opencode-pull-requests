import { describe, expect, test } from "bun:test"
import {
  createdPrUrls,
  isPrCreateCommand,
  parsePrReference,
  parseRemoteUrl,
  type PrReference,
} from "../src/server/parse"

const number = (value: number): PrReference => ({ kind: "number", number: value })

const url = (host: string, repository: string, prNumber: number): PrReference => ({
  kind: "url",
  key: { host, repository, number: prNumber },
  url: `https://${host}/${repository}/pull/${prNumber}`,
})

describe("parsePrReference — accepted forms", () => {
  const accepted: [string, PrReference][] = [
    ["https://github.com/octo/widgets/pull/12", url("github.com", "octo/widgets", 12)],
    ["http://github.com/octo/widgets/pull/12", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12/files", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12/commits/abc1234", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12/checks", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12?diff=split", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12#issuecomment-1", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12#discussion_r1", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12/files#diff-abc", url("github.com", "octo/widgets", 12)],
    ["https://github.com/octo/widgets/pull/12/", url("github.com", "octo/widgets", 12)],
    ["github.com/octo/widgets/pull/12", url("github.com", "octo/widgets", 12)],
    ["https://gh.example.com/Octo/Widgets/pull/7", url("gh.example.com", "octo/widgets", 7)],
    ["https://gh.example.com:8443/octo/widgets/pull/7", url("gh.example.com:8443", "octo/widgets", 7)],
    ["  https://github.com/octo/widgets/pull/12  ", url("github.com", "octo/widgets", 12)],
    ["12", number(12)],
    ["#12", number(12)],
    ["  42  ", number(42)],
    ["#1", number(1)],
    ["gh pr checkout 12", number(12)],
    ["gh pr checkout #12", number(12)],
    ["gh pr checkout https://github.com/octo/widgets/pull/12", url("github.com", "octo/widgets", 12)],
    ["gh pr checkout github.com/octo/widgets/pull/12", url("github.com", "octo/widgets", 12)],
    ["gh pr checkout 12 --recurse-submodules", number(12)],
    ["gh pr view 12", number(12)],
    ["gh pr view #12", number(12)],
    ["gh pr view 12 --web", number(12)],
    ["gh pr view https://github.com/octo/widgets/pull/12 --json title", url("github.com", "octo/widgets", 12)],
    ["GH PR CHECKOUT 12", number(12)],
    ["gh  pr   view   12", number(12)],
    ["gh pr checkout 12\n", number(12)],
  ]

  for (const [input, expected] of accepted) {
    test(`accepts ${JSON.stringify(input)}`, () => {
      expect(parsePrReference(input)).toEqual(expected)
    })
  }
})

describe("parsePrReference — rejected forms", () => {
  const rejected = [
    "",
    "   ",
    "octo/widgets#12",
    "octo/widgets#12 ",
    "https://github.com/octo/widgets/issues/12",
    "https://github.com/octo/widgets/issues/12/files",
    // Userinfo would end up inside the stored key and in every API URL built from it.
    "https://user@github.com/octo/widgets/pull/12",
    "https://user:pass@github.com/octo/widgets/pull/12",
    "user:pass@github.com/octo/widgets/pull/12",
    "https://github.com:8443:99/octo/widgets/pull/12",
    "https://github.com/octo/widgets/pull/",
    "https://github.com/octo/pull/12",
    "https://github.com/octo/widgets/pull/12extra",
    "https://github.com/octo/widgets/pull/0",
    "12abc",
    "abc",
    "0",
    "#0",
    "012",
    "#012",
    "-1",
    "+1",
    "12.5",
    "#1 2",
    "99999999999999999999",
    "gh pr checkout",
    "gh pr checkout --recurse-submodules",
    "gh pr checkout abc",
    "gh pr create --fill",
    "gh pr list",
    "git@github.com:octo/widgets.git",
  ]

  for (const input of rejected) {
    test(`rejects ${JSON.stringify(input)}`, () => {
      expect(parsePrReference(input)).toBeNull()
    })
  }
})

describe("parseRemoteUrl", () => {
  const accepted: [string, { host: string; repository: string }][] = [
    ["https://github.com/octo/widgets", { host: "github.com", repository: "octo/widgets" }],
    ["https://github.com/octo/widgets.git", { host: "github.com", repository: "octo/widgets" }],
    ["https://github.com/octo/widgets.git/", { host: "github.com", repository: "octo/widgets" }],
    ["http://github.com/Octo/Widgets.git", { host: "github.com", repository: "octo/widgets" }],
    ["http://user@host.example/octo/widgets.git", { host: "host.example", repository: "octo/widgets" }],
    ["git@github.com:octo/widgets.git", { host: "github.com", repository: "octo/widgets" }],
    ["git@github.com:octo/widgets", { host: "github.com", repository: "octo/widgets" }],
    ["git@GitHub.com:Octo/Widgets.git", { host: "github.com", repository: "octo/widgets" }],
    ["ssh://git@host.example/octo/widgets.git", { host: "host.example", repository: "octo/widgets" }],
    ["ssh://git@host.example:2222/octo/widgets.git", { host: "host.example", repository: "octo/widgets" }],
    ["git://host.example/octo/widgets.git", { host: "host.example", repository: "octo/widgets" }],
    ["https://ghe.example.com:8443/octo/widgets.git", { host: "ghe.example.com:8443", repository: "octo/widgets" }],
  ]

  for (const [input, expected] of accepted) {
    test(`parses ${input}`, () => {
      expect(parseRemoteUrl(input)).toEqual(expected)
    })
  }

  const rejected = [
    "",
    "   ",
    "not a url",
    "https://github.com/octo",
    "https://github.com/octo/",
    "https://github.com/a/b/c.git",
    "https://github.com/octo/widgets/tree/main",
    "ftp://host.example/octo/widgets.git",
    "file:///tmp/widgets",
    "git@github.com:octo/widgets/extra.git",
    // A query, a fragment, an encoded character, whitespace or a dot segment would end up inside the repository
    // name, where every REST path built from it is either truncated or reinterpreted.
    "https://github.com/octo/widgets?tab=readme",
    "https://github.com/octo/widgets.git#foo",
    "https://github.com/octo/widgets#updates",
    "https://github.com/octo/widget%20s.git",
    "git@github.com:octo/wid gets.git",
    "https://github.com/octo/..",
    "https://github.com/./widgets",
    "https://github.com/octo/.git",
  ]

  for (const input of rejected) {
    test(`rejects ${JSON.stringify(input)}`, () => {
      expect(parseRemoteUrl(input)).toBeNull()
    })
  }
})

describe("isPrCreateCommand", () => {
  const positives = [
    "gh pr create",
    "gh pr create --fill",
    "gh pr create --title \"Add widgets\" --body \"Why\"",
    "cd /tmp/widgets && gh pr create",
    "git push -u origin HEAD && gh pr create --fill",
    "foo; gh pr create",
    "gh pr create | tee out.txt",
    "(gh pr create)",
    "git status\ngh pr create --fill\n",
    "FOO=1 gh pr create --fill",
    "FOO=1 BAR=2 gh pr create",
    "env gh pr create",
    "timeout 60 gh pr create",
    "gh pr create --title \"$(date)\"",
    "gh pr create --help || gh pr create --fill",
  ]

  for (const command of positives) {
    test(`matches ${JSON.stringify(command)}`, () => {
      expect(isPrCreateCommand(command)).toBe(true)
    })
  }

  const negatives = [
    "",
    "gh pr list",
    "gh pr view 12",
    "echo \"gh pr create\"",
    "printf 'gh pr create'",
    "git commit -m \"run gh pr create\"",
    "gh pr create --help",
    "gh pr create -h",
    "gh pr create#x",
    "gh pr createx",
    "gh  pr  view 12",
    "# gh pr create",
    "echo hi # gh pr create",
    "sudo gh pr create",
  ]

  for (const command of negatives) {
    test(`does not match ${JSON.stringify(command)}`, () => {
      expect(isPrCreateCommand(command)).toBe(false)
    })
  }
})

describe("createdPrUrls", () => {
  const create = "gh pr create --fill"

  test("single printed URL", () => {
    expect(createdPrUrls(create, "https://github.com/octo/widgets/pull/12\n")).toEqual([
      "https://github.com/octo/widgets/pull/12",
    ])
  })

  test("URL amid other output", () => {
    const output = [
      "Creating pull request for feature into main in octo/widgets",
      "",
      "https://github.com/octo/widgets/pull/12",
      "",
    ].join("\n")
    expect(createdPrUrls(create, output)).toEqual(["https://github.com/octo/widgets/pull/12"])
  })

  test("duplicates collapse to one canonical URL", () => {
    const output =
      "https://github.com/Octo/Widgets/pull/12\nhttps://github.com/octo/widgets/pull/12/files\n"
    expect(createdPrUrls(create, output)).toEqual(["https://github.com/octo/widgets/pull/12"])
  })

  test("two different pull requests keep output order", () => {
    const output = "https://github.com/octo/widgets/pull/13\nhttps://github.com/octo/widgets/pull/12\n"
    expect(createdPrUrls(create, output)).toEqual([
      "https://github.com/octo/widgets/pull/13",
      "https://github.com/octo/widgets/pull/12",
    ])
  })

  test("enterprise host", () => {
    expect(createdPrUrls(create, "https://ghe.example.com/Octo/Widgets/pull/7")).toEqual([
      "https://ghe.example.com/octo/widgets/pull/7",
    ])
  })

  test("drops trailing punctuation from a URL on a line of its own", () => {
    expect(createdPrUrls(create, "https://github.com/octo/widgets/pull/12.")).toEqual([
      "https://github.com/octo/widgets/pull/12",
    ])
  })

  test("ignores a URL inside a sentence or a table", () => {
    // Only a line that is nothing but the URL is how `gh pr create` prints its own pull request.
    expect(createdPrUrls(create, "Opened https://github.com/octo/widgets/pull/12 in octo/widgets")).toEqual([])
    expect(createdPrUrls(create, "Opened (https://github.com/octo/widgets/pull/12).")).toEqual([])
    expect(createdPrUrls(create, "| octo | https://github.com/octo/widgets/pull/12 |")).toEqual([])
  })

  test("a listing command beside the create proves nothing", () => {
    const output = "https://github.com/octo/widgets/pull/12\n"
    for (const command of [
      "gh pr create --fill; gh pr list",
      "gh pr create --fill && gh pr status",
      "gh pr create --fill && gh pr view --json url",
      "gh search prs --author me; gh pr create --fill",
      "gh api repos/octo/widgets/pulls; gh pr create --fill",
    ]) {
      expect(createdPrUrls(command, output)).toEqual([])
    }
  })

  test("a listing command quoted in a body is not a listing command", () => {
    expect(createdPrUrls("gh pr create --body 'see gh pr list'", "https://github.com/octo/widgets/pull/12\n")).toEqual([
      "https://github.com/octo/widgets/pull/12",
    ])
  })

  test("drops a fragment", () => {
    expect(createdPrUrls(create, "https://github.com/octo/widgets/pull/12#issuecomment-1")).toEqual([
      "https://github.com/octo/widgets/pull/12",
    ])
  })

  test("non-create command gives nothing", () => {
    expect(createdPrUrls("echo \"gh pr create\"", "https://github.com/octo/widgets/pull/12")).toEqual([])
  })

  test("`gh pr create --help` gives nothing", () => {
    expect(createdPrUrls("gh pr create --help", "https://github.com/octo/widgets/pull/12")).toEqual([])
  })

  test("issue URLs are not pull requests", () => {
    expect(createdPrUrls(create, "https://github.com/octo/widgets/issues/12")).toEqual([])
  })

  test("empty output", () => {
    expect(createdPrUrls(create, "")).toEqual([])
  })
})
