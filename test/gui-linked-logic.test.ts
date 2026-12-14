import { describe, expect, test } from "bun:test"
import type { LinkSnapshot, PrKey, PrLink, RepoRef, SessionLinks } from "../src/types"
import {
  LINKED_ITEMS_PREVIEW_LIMIT,
  aggregateDisplayState,
  badgeText,
  linkChecks,
  linkDisplayState,
  linkState,
  openCount,
  pillTone,
  previewRows,
  primaryLink,
  publishedCommandId,
  rowsWithDepth,
  showsRepository,
} from "../src/gui/linked-logic"

const snapshot = (overrides: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  state: "open",
  title: "Widgets work",
  headBranch: "feat/widgets",
  baseBranch: "main",
  isDraft: false,
  updatedAt: "2026-12-02T10:00:00.000Z",
  syncedAt: "2026-12-02T10:00:00.000Z",
  ...overrides,
})

const link = (number: number, overrides: Partial<PrLink> = {}): PrLink => ({
  host: "github.com",
  repository: "octo/widgets",
  number,
  url: `https://github.com/octo/widgets/pull/${number}`,
  source: "manual",
  linkedAt: "2026-12-01T10:00:00.000Z",
  snapshot: snapshot(),
  ...overrides,
})

/** A link whose chain position is set by its branch names. */
const chained = (number: number, headBranch: string, baseBranch: string): PrLink =>
  link(number, { snapshot: snapshot({ headBranch, baseBranch }) })

const key = (number: number, repository = "octo/widgets"): PrKey => ({
  host: "github.com",
  repository,
  number,
})

/** The repository of a session's directory. */
const repo = (overrides: Partial<RepoRef> = {}): RepoRef => ({
  host: "github.com",
  repository: "octo/widgets",
  remote: "origin",
  webUrl: "https://github.com/octo/widgets",
  ...overrides,
})

/** What `linksGet` returns for a session, over two links. */
const sessionLinks = (aggregate: SessionLinks["aggregate"]): SessionLinks => ({
  sessionID: "ses_1",
  links: [link(12, { snapshot: snapshot({ state: "merged" }) }), link(13)],
  primary: key(12),
  aggregate,
  repo: repo(),
  branch: "feat/widgets",
  syncedAt: "2026-12-02T10:00:00.000Z",
})

describe("linkState and linkDisplayState", () => {
  test("a link without a snapshot counts as open", () => {
    const pending = link(1, { snapshot: null })
    expect(linkState(pending)).toBe("open")
    expect(linkDisplayState(pending)).toBe("open")
  })

  test("draft wins over open", () => {
    const draft = link(1, { snapshot: snapshot({ isDraft: true }) })
    expect(linkState(draft)).toBe("open")
    expect(linkDisplayState(draft)).toBe("draft")
  })

  test("closed and merged pass through", () => {
    expect(linkDisplayState(link(1, { snapshot: snapshot({ state: "closed" }) }))).toBe("closed")
    expect(linkDisplayState(link(2, { snapshot: snapshot({ state: "merged" }) }))).toBe("merged")
  })

  test("checks default to none", () => {
    expect(linkChecks(link(1))).toBe("none")
    expect(linkChecks(link(1, { snapshot: null }))).toBe("none")
    expect(linkChecks(link(1, { snapshot: snapshot({ checks: "failing" }) }))).toBe("failing")
  })
})

describe("openCount", () => {
  test("counts open and draft links, not closed or merged ones", () => {
    const links = [
      link(1),
      link(2, { snapshot: snapshot({ isDraft: true }) }),
      link(3, { snapshot: snapshot({ state: "closed" }) }),
      link(4, { snapshot: snapshot({ state: "merged" }) }),
      link(5, { snapshot: null }),
    ]
    expect(openCount(links)).toBe(3)
  })

  test("is zero for no links", () => {
    expect(openCount([])).toBe(0)
  })
})

describe("rowsWithDepth", () => {
  test("keeps input order and gives unchained links depth zero", () => {
    const links = [link(3), link(1), link(2)]
    expect(rowsWithDepth(links).map((row) => row.link.number)).toEqual([3, 1, 2])
    expect(rowsWithDepth(links).map((row) => row.depth)).toEqual([0, 0, 0])
  })

  test("a link whose base is another link's head sits one level down", () => {
    const rows = rowsWithDepth([chained(1, "feat/a", "main"), chained(2, "feat/b", "feat/a")])
    expect(rows.map((row) => row.depth)).toEqual([0, 1])
  })

  test("a three layer chain indents each layer one deeper", () => {
    const rows = rowsWithDepth([
      chained(1, "feat/a", "main"),
      chained(2, "feat/b", "feat/a"),
      chained(3, "feat/c", "feat/b"),
    ])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2])
  })

  test("branches in another repository never chain", () => {
    const rows = rowsWithDepth([
      chained(1, "feat/a", "main"),
      link(2, { repository: "octo/gadgets", snapshot: snapshot({ headBranch: "feat/b", baseBranch: "feat/a" }) }),
    ])
    expect(rows.map((row) => row.depth)).toEqual([0, 0])
  })

  test("a link whose base names its own head is no child", () => {
    const rows = rowsWithDepth([chained(1, "feat/a", "feat/a"), chained(2, "feat/a", "feat/a")])
    expect(rows.map((row) => row.depth)).toEqual([0, 0])
  })

  test("links without snapshots never chain", () => {
    const rows = rowsWithDepth([link(1, { snapshot: null }), link(2, { snapshot: null })])
    expect(rows.map((row) => row.depth)).toEqual([0, 0])
  })

  test("a chain of sibling branches under one base stays flat", () => {
    const rows = rowsWithDepth([
      chained(1, "feat/a", "main"),
      chained(2, "feat/b", "main"),
      chained(3, "feat/c", "main"),
    ])
    expect(rows.map((row) => row.depth)).toEqual([0, 0, 0])
  })
})

describe("primaryLink and badgeText", () => {
  test("the primary key picks the link it names", () => {
    const links = [link(1), link(2), link(3)]
    expect(primaryLink(links, key(2))?.number).toBe(2)
    expect(badgeText(links, key(2))).toBe("#2 +2")
  })

  test("an unknown primary falls back to the first link", () => {
    const links = [link(1), link(2)]
    expect(primaryLink(links, key(9))?.number).toBe(1)
    expect(badgeText(links, null)).toBe("#1 +1")
  })

  test("one link has no extra count, and no links have no text", () => {
    expect(badgeText([link(7)], key(7))).toBe("#7")
    expect(badgeText([], null)).toBe("")
  })
})

describe("pillTone", () => {
  test("open is success, closed is danger, the rest stays plain", () => {
    expect(pillTone("open")).toBe("success")
    expect(pillTone("closed")).toBe("danger")
    expect(pillTone("merged")).toBeUndefined()
    expect(pillTone("draft")).toBeUndefined()
    expect(pillTone(null)).toBeUndefined()
  })
})

describe("previewRows", () => {
  const links = Array.from({ length: 11 }, (_, index) => link(index + 1))

  test("keeps the limit T3 uses", () => {
    expect(LINKED_ITEMS_PREVIEW_LIMIT).toBe(8)
  })

  test("returns everything under the limit", () => {
    const preview = previewRows(links.slice(0, 3))
    expect(preview.rows).toHaveLength(3)
    expect(preview.more).toBe(0)
  })

  test("cuts at the limit and reports the rest", () => {
    const preview = previewRows(links)
    expect(preview.rows.map((row) => row.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(preview.more).toBe(3)
  })

  test("an exact limit leaves nothing over", () => {
    const preview = previewRows(links.slice(0, 8))
    expect(preview.rows).toHaveLength(8)
    expect(preview.more).toBe(0)
  })

  test("honours a caller's limit, including zero", () => {
    expect(previewRows(links, 2).more).toBe(9)
    expect(previewRows(links, 0)).toEqual({ rows: [], more: 11 })
    expect(previewRows(links, -3)).toEqual({ rows: [], more: 11 })
  })
})

describe("showsRepository", () => {
  test("hides the repository of a link in the session's own repository", () => {
    expect(showsRepository(repo(), link(5))).toBe(false)
  })

  test("compares host and slug case-insensitively, as the host does", () => {
    expect(showsRepository(repo({ host: "GitHub.com", repository: "Octo/Widgets" }), link(5))).toBe(false)
    expect(showsRepository(repo(), link(5, { host: "GITHUB.COM" }))).toBe(false)
  })

  test("names the repository of a link in another repository of the same host", () => {
    expect(showsRepository(repo(), link(5, { repository: "octo/gadgets" }))).toBe(true)
  })

  test("names a same-named repository on another host", () => {
    const enterprise = link(5, { host: "ghe.example.com", url: "https://ghe.example.com/octo/widgets/pull/5" })
    expect(showsRepository(repo(), enterprise)).toBe(true)
  })

  test("names the repository when the session's own repository is unknown", () => {
    expect(showsRepository(null, link(5))).toBe(true)
  })
})

describe("aggregateDisplayState", () => {
  test("follows the aggregate even when the primary link's state differs", () => {
    const links = sessionLinks("open")
    expect(linkDisplayState(primaryLink(links.links, links.primary) as PrLink)).toBe("merged")
    expect(aggregateDisplayState(links)).toBe("open")
  })

  test("passes draft, merged and closed through", () => {
    expect(aggregateDisplayState(sessionLinks("draft"))).toBe("draft")
    expect(aggregateDisplayState(sessionLinks("merged"))).toBe("merged")
    expect(aggregateDisplayState(sessionLinks("closed"))).toBe("closed")
  })

  test("reads as open before the links load and while the session has none", () => {
    expect(aggregateDisplayState(undefined)).toBe("open")
    expect(aggregateDisplayState(sessionLinks(null))).toBe("open")
  })
})

describe("publishedCommandId", () => {
  test("joins plugin and command with a dot, the form keybinds take", () => {
    expect(publishedCommandId("opencode-pull-requests", "toggle-linked")).toBe(
      "opencode-pull-requests.toggle-linked",
    )
    expect(publishedCommandId("opencode-pull-requests", "open-list")).toBe("opencode-pull-requests.open-list")
  })

  test("is not the layout key form, which uses a colon", () => {
    expect(publishedCommandId("opencode-pull-requests", "toggle-linked")).not.toContain(":")
  })
})
