import { describe, expect, test } from "bun:test"
import type { ChecksState, Mergeability, PrSummary, ListState, ReviewDecision } from "../src/types"
import {
  DEFAULT_PREFS,
  MAX_SAVED_VIEWS,
  applyPrefs,
  groupItems,
  isConflicted,
  isRecentlyUpdated,
  mergePages,
  pageKey,
  pageLoadOptions,
  parsePrefs,
  readiness,
  removeView,
  saveView,
  sortItems,
  speedActions,
  type ListPrefs,
} from "../src/gui/list-logic"

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = Date.parse("2026-03-10T12:00:00.000Z")

/** A list row; only the fields a test cares about are overridden. */
function pr(overrides: Partial<PrSummary> & { number: number }): PrSummary {
  return {
    host: "github.com",
    repository: "octo/widgets",
    url: `https://github.com/octo/widgets/pull/${overrides.number}`,
    title: `Pull request ${overrides.number}`,
    state: "open",
    isDraft: false,
    author: { login: "octocat", name: null, avatarUrl: null },
    headBranch: "feature",
    baseBranch: "main",
    headSha: "0123456789abcdef",
    headRepository: "octo/widgets",
    isCrossRepository: false,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-09T00:00:00.000Z",
    closedAt: null,
    mergedAt: null,
    additions: 10,
    deletions: 4,
    changedFiles: 2,
    commentCount: 0,
    labels: [],
    checks: "none" as ChecksState,
    reviewDecision: null as ReviewDecision,
    mergeability: "unknown" as Mergeability,
    ...overrides,
  }
}

const numbers = (items: PrSummary[]) => items.map((item) => item.number)

describe("sortItems", () => {
  test("ready ranks approved and passing first, then passing, then the rest", () => {
    const ready = pr({ number: 1, checks: "passing", reviewDecision: "approved", mergeability: "mergeable" })
    const passing = pr({ number: 2, checks: "passing" })
    const other = pr({ number: 3, updatedAt: "2026-03-08T00:00:00.000Z" })
    // T3 gives drafts the same tier as any other open row, so recency decides between them.
    const draft = pr({ number: 4, isDraft: true, updatedAt: "2026-03-01T00:00:00.000Z" })
    expect(numbers(sortItems([draft, other, passing, ready], "ready", false))).toEqual([1, 2, 3, 4])
  })

  test("ready puts conflicting and closed rows last", () => {
    const conflicting = pr({ number: 1, mergeability: "conflicting", checks: "passing" })
    const closed = pr({ number: 2, state: "closed" })
    const ready = pr({ number: 3, checks: "passing", reviewDecision: "approved" })
    expect(numbers(sortItems([conflicting, closed, ready], "ready", false))).toEqual([3, 2, 1])
  })

  test("blocked puts conflicts, requested changes and failing checks first, and closed last", () => {
    const conflict = pr({ number: 1, mergeability: "conflicting" })
    const changes = pr({ number: 2, reviewDecision: "changes_requested" })
    const failing = pr({ number: 3, checks: "failing" })
    const draft = pr({ number: 4, isDraft: true })
    const plain = pr({ number: 5 })
    const approved = pr({ number: 6, checks: "passing", reviewDecision: "approved" })
    const closed = pr({ number: 7, state: "merged" })
    expect(numbers(sortItems([closed, approved, plain, draft, failing, changes, conflict], "blocked", false))).toEqual(
      [1, 2, 3, 4, 5, 6, 7],
    )
  })

  test("ready and blocked are inert while a search runs, keeping the host order", () => {
    const items = [
      pr({ number: 3 }),
      pr({ number: 1, checks: "passing", reviewDecision: "approved" }),
      pr({ number: 2 }),
    ]
    expect(numbers(sortItems(items, "ready", true))).toEqual([3, 1, 2])
    expect(numbers(sortItems(items, "blocked", true))).toEqual([3, 1, 2])
  })

  test("updated keeps the host order", () => {
    const items = [pr({ number: 2, updatedAt: "2026-03-01T00:00:00.000Z" }), pr({ number: 1 })]
    expect(numbers(sortItems(items, "updated", false))).toEqual([2, 1])
  })

  test("ties in ready and blocked break on the newest update", () => {
    const older = pr({ number: 1, updatedAt: "2026-03-01T00:00:00.000Z" })
    const newer = pr({ number: 2, updatedAt: "2026-03-08T00:00:00.000Z" })
    expect(numbers(sortItems([older, newer], "ready", false))).toEqual([2, 1])
    expect(numbers(sortItems([older, newer], "blocked", false))).toEqual([2, 1])
  })

  test("newest and oldest sort by creation time", () => {
    const old = pr({ number: 1, createdAt: "2026-01-01T00:00:00.000Z" })
    const mid = pr({ number: 2, createdAt: "2026-02-01T00:00:00.000Z" })
    const recent = pr({ number: 3, createdAt: "2026-03-01T00:00:00.000Z" })
    expect(numbers(sortItems([mid, old, recent], "newest", false))).toEqual([3, 2, 1])
    expect(numbers(sortItems([mid, old, recent], "oldest", false))).toEqual([1, 2, 3])
  })

  test("largest and smallest compare changed lines, and rows with none go last", () => {
    const small = pr({ number: 1, additions: 1, deletions: 0 })
    const large = pr({ number: 2, additions: 40, deletions: 20 })
    const unmeasured = pr({ number: 3, additions: 0, deletions: 0 })
    expect(numbers(sortItems([small, unmeasured, large], "largest", false))).toEqual([2, 1, 3])
    expect(numbers(sortItems([small, unmeasured, large], "smallest", false))).toEqual([1, 2, 3])
  })

  test("does not mutate the input order", () => {
    const items = [pr({ number: 2 }), pr({ number: 1 })]
    sortItems(items, "newest", false)
    expect(numbers(items)).toEqual([2, 1])
  })

  test("an empty list stays empty", () => {
    expect(sortItems([], "ready", false)).toEqual([])
  })

  test("a row with no updated or created time sorts last instead of throwing", () => {
    const undated = pr({ number: 1, updatedAt: "", createdAt: "" })
    const dated = pr({ number: 2 })
    expect(numbers(sortItems([undated, dated], "newest", false))).toEqual([2, 1])
  })
})

describe("readiness", () => {
  test("ready for an open, mergeable, approved pull request with passing checks", () => {
    expect(
      readiness(pr({ number: 1, mergeability: "mergeable", checks: "passing", reviewDecision: "approved" })),
    ).toBe("ready")
  })

  test("blocked by conflicts, failing checks or requested changes", () => {
    expect(readiness(pr({ number: 1, mergeability: "conflicting" }))).toBe("blocked")
    expect(readiness(pr({ number: 1, checks: "failing" }))).toBe("blocked")
    expect(readiness(pr({ number: 1, reviewDecision: "changes_requested" }))).toBe("blocked")
    expect(readiness(pr({ number: 1, state: "merged" }))).toBe("blocked")
  })

  test("waiting for drafts and for checks or reviews that are still running", () => {
    expect(readiness(pr({ number: 1, isDraft: true, checks: "passing", reviewDecision: "approved" }))).toBe("waiting")
    expect(readiness(pr({ number: 1, checks: "pending", reviewDecision: "approved" }))).toBe("waiting")
    expect(readiness(pr({ number: 1, checks: "passing", reviewDecision: "review_required" }))).toBe("waiting")
    expect(readiness(pr({ number: 1, mergeability: "unknown", checks: "passing", reviewDecision: "approved" }))).toBe(
      "waiting",
    )
  })
})

describe("groupItems", () => {
  test("splits authored, review requested and others in that order", () => {
    const mine = pr({ number: 1, author: { login: "octocat", name: null, avatarUrl: null } })
    const review = pr({
      number: 2,
      reviewDecision: "review_required",
      author: { login: "hubot", name: null, avatarUrl: null },
    })
    const other = pr({ number: 3, author: { login: "monalisa", name: null, avatarUrl: null } })
    const groups = groupItems([other, review, mine], "octocat")
    expect(groups.map((group) => group.id)).toEqual(["authored", "reviewRequested", "others"])
    expect(numbers(groups[0]!.items)).toEqual([1])
    expect(numbers(groups[1]!.items)).toEqual([2])
    expect(numbers(groups[2]!.items)).toEqual([3])
  })

  test("matches the viewer case-insensitively", () => {
    const mine = pr({ number: 1, author: { login: "OctoCat", name: null, avatarUrl: null } })
    expect(groupItems([mine], "octocat")).toEqual([{ id: "authored", items: [mine] }])
  })

  test("an authored pull request asked for review is authored, not review requested", () => {
    const mine = pr({ number: 1, reviewDecision: "review_required" })
    const groups = groupItems([mine], "octocat")
    expect(groups.map((group) => group.id)).toEqual(["authored"])
  })

  test("omits empty groups", () => {
    const other = pr({ number: 1, author: { login: "hubot", name: null, avatarUrl: null } })
    expect(groupItems([other], "octocat")).toEqual([{ id: "others", items: [other] }])
  })

  test("without a known viewer nothing is authored", () => {
    const plain = pr({ number: 1, author: { login: "hubot", name: null, avatarUrl: null } })
    const review = pr({
      number: 2,
      reviewDecision: "review_required",
      author: { login: "monalisa", name: null, avatarUrl: null },
    })
    const groups = groupItems([plain, review], null)
    expect(groups.map((group) => group.id)).toEqual(["reviewRequested", "others"])
    expect(numbers(groups[0]!.items)).toEqual([2])
    expect(numbers(groups[1]!.items)).toEqual([1])
  })
})

describe("speedActions", () => {
  test("open offers close and merge", () => {
    expect(speedActions(pr({ number: 1 }))).toEqual(["close", "merge"])
  })

  test("draft offers close and ready for review", () => {
    expect(speedActions(pr({ number: 1, isDraft: true }))).toEqual(["close", "ready"])
  })

  test("closed offers reopen", () => {
    expect(speedActions(pr({ number: 1, state: "closed" }))).toEqual(["reopen"])
    expect(speedActions(pr({ number: 1, state: "closed", isDraft: true }))).toEqual(["reopen"])
  })

  test("merged offers nothing", () => {
    expect(speedActions(pr({ number: 1, state: "merged" }))).toEqual([])
  })
})

describe("mergePages", () => {
  test("concatenates pages in order", () => {
    expect(numbers(mergePages([[pr({ number: 1 })], [pr({ number: 2 }), pr({ number: 3 })]])).map(String)).toEqual([
      "1",
      "2",
      "3",
    ])
  })

  test("a later duplicate replaces the earlier one in its first position", () => {
    const older = pr({ number: 1, title: "old" })
    const newer = pr({ number: 1, title: "new" })
    const merged = mergePages([[older, pr({ number: 2 })], [newer]])
    expect(merged.map((item) => item.title)).toEqual(["new", "Pull request 2"])
    expect(merged).toHaveLength(2)
  })

  test("dedupes across hosts and repositories by full identity", () => {
    const one = pr({ number: 1, repository: "octo/widgets" })
    const two = pr({ number: 1, repository: "octo/gadgets" })
    expect(mergePages([[one], [two]])).toHaveLength(2)
  })

  test("no pages is an empty list", () => {
    expect(mergePages([])).toEqual([])
  })
})

describe("pageKey", () => {
  const query = { state: "open" as const, involvement: "authored" as const, limit: 30 }

  test("the same server, directory and filter are the same page set", () => {
    expect(pageKey("local", "/work/widgets", query)).toBe(pageKey("local", "/work/widgets", { ...query }))
  })

  test("another directory is another page set, so its rows and cursor are never merged in", () => {
    expect(pageKey("local", "/work/widgets", query)).not.toBe(pageKey("local", "/work/gadgets", query))
  })

  test("another server is another page set", () => {
    expect(pageKey("local", "/work/widgets", query)).not.toBe(pageKey("remote", "/work/widgets", query))
  })

  test("every filter that changes the list changes the key", () => {
    const base = pageKey("local", "/work/widgets", query)
    expect(pageKey("local", "/work/widgets", { ...query, state: "closed" })).not.toBe(base)
    expect(pageKey("local", "/work/widgets", { ...query, involvement: "all" })).not.toBe(base)
    expect(pageKey("local", "/work/widgets", { ...query, text: "flaky" })).not.toBe(base)
    expect(pageKey("local", "/work/widgets", { ...query, limit: 50 })).not.toBe(base)
  })

  test("the cursor is not part of the key: it says where a page starts, not which list it belongs to", () => {
    expect(pageKey("local", "/work/widgets", { ...query, cursor: "page-2" })).toBe(
      pageKey("local", "/work/widgets", query),
    )
  })
})

describe("pageLoadOptions", () => {
  test("a later page is never served from the client cache", () => {
    expect(pageLoadOptions(false).staleMs).toBe(0)
  })

  test("after a refresh or a write the pages also bypass the server cache", () => {
    expect(pageLoadOptions(true)).toEqual({ fresh: true, staleMs: 0 })
    expect(pageLoadOptions(false)).toEqual({ fresh: false, staleMs: 0 })
  })
})

describe("parsePrefs", () => {
  test("missing storage gets the defaults", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS)
    expect(parsePrefs("   ")).toEqual(DEFAULT_PREFS)
  })

  test("garbage JSON and non-objects get the defaults", () => {
    expect(parsePrefs("{not json")).toEqual(DEFAULT_PREFS)
    expect(parsePrefs("[]")).toEqual(DEFAULT_PREFS)
    expect(parsePrefs('"text"')).toEqual(DEFAULT_PREFS)
    expect(parsePrefs("null")).toEqual(DEFAULT_PREFS)
  })

  test("reads a stored value", () => {
    const stored = JSON.stringify({
      state: "merged",
      involvement: "reviewing",
      sort: "largest",
      text: "label:bug",
      views: [{ name: "Mine", state: "closed", involvement: "all", sort: "oldest", text: "draft:true" }],
    })
    expect(parsePrefs(stored)).toEqual({
      state: "merged",
      involvement: "reviewing",
      sort: "largest",
      text: "label:bug",
      views: [{ name: "Mine", state: "closed", involvement: "all", sort: "oldest", text: "draft:true" }],
    })
  })

  test("unknown enum values fall back field by field", () => {
    const parsed = parsePrefs(JSON.stringify({ state: "bogus", involvement: 7, sort: "sideways", text: 42 }))
    expect(parsed).toEqual(DEFAULT_PREFS)
  })

  test("drops views without a name and keeps the rest", () => {
    const parsed = parsePrefs(
      JSON.stringify({
        views: [{ state: "open" }, { name: "  " }, { name: "Keep", state: "open" }, "junk"],
      }),
    )
    expect(parsed.views.map((view) => view.name)).toEqual(["Keep"])
  })

  test("a view with an unknown filter keeps its name and defaults that field", () => {
    const parsed = parsePrefs(JSON.stringify({ views: [{ name: "Odd", state: "nope", sort: "nope" }] }))
    expect(parsed.views).toEqual([
      {
        name: "Odd",
        state: DEFAULT_PREFS.state,
        involvement: DEFAULT_PREFS.involvement,
        sort: DEFAULT_PREFS.sort,
        text: "",
      },
    ])
  })

  test("dedupes saved views by name case-insensitively", () => {
    const parsed = parsePrefs(
      JSON.stringify({
        views: [
          { name: "Mine", state: "open" },
          { name: "mine", state: "closed" },
        ],
      }),
    )
    expect(parsed.views).toHaveLength(1)
    expect(parsed.views[0]!.state).toBe("open")
  })

  test("caps the number of saved views", () => {
    const views = Array.from({ length: MAX_SAVED_VIEWS + 5 }, (_, index) => ({ name: `View ${index}` }))
    expect(parsePrefs(JSON.stringify({ views })).views).toHaveLength(MAX_SAVED_VIEWS)
  })

  test("keeps every state the control offers and falls back for \"all\", which it cannot show", () => {
    const offered: ListState[] = ["open", "closed", "merged"]
    for (const state of offered) expect(parsePrefs(JSON.stringify({ state })).state).toBe(state)
    // A stored "all" (hand-edited, or saved by an older build) would leave every segment unpressed; the default it is.
    expect(parsePrefs(JSON.stringify({ state: "all" })).state).toBe(DEFAULT_PREFS.state)
    expect(parsePrefs(JSON.stringify({ views: [{ name: "Old", state: "all" }] })).views[0]!.state).toBe(
      DEFAULT_PREFS.state,
    )
  })
})

describe("applyPrefs", () => {
  const prefs: ListPrefs = { ...DEFAULT_PREFS, text: "", views: [] }

  test("a control change keeps the search text the debounce has not sent yet", () => {
    const next = applyPrefs(prefs, "flaky", { state: "closed" })
    expect(next).toMatchObject({ state: "closed", text: "flaky" })
  })

  test("an explicit text wins over the draft (saved views, Clear filters)", () => {
    expect(applyPrefs(prefs, "", { text: "label:bug" }).text).toBe("label:bug")
  })

  test("does not mutate the preferences it is given", () => {
    applyPrefs(prefs, "flaky", { state: "merged" })
    expect(prefs).toEqual({ ...DEFAULT_PREFS, text: "", views: [] })
  })

  test("a view saved while a search is pending stores that search", () => {
    expect(saveView(applyPrefs(prefs, "flaky"), "Flaky").views[0]!.text).toBe("flaky")
  })
})

describe("isConflicted", () => {
  test("only an open pull request that conflicts shows the badge", () => {
    expect(isConflicted(pr({ number: 1, mergeability: "conflicting" }))).toBe(true)
    expect(isConflicted(pr({ number: 1, mergeability: "mergeable" }))).toBe(false)
    expect(isConflicted(pr({ number: 1, mergeability: "unknown" }))).toBe(false)
    expect(isConflicted(pr({ number: 1, state: "closed", mergeability: "conflicting" }))).toBe(false)
    expect(isConflicted(pr({ number: 1, state: "merged", mergeability: "conflicting" }))).toBe(false)
  })
})

describe("saveView", () => {
  const prefs: ListPrefs = { ...DEFAULT_PREFS, state: "closed", text: "label:bug", views: [] }

  test("appends a new view with the current filters", () => {
    const saved = saveView(prefs, "  Bugs  ")
    expect(saved.views).toEqual([
      {
        name: "Bugs",
        state: "closed",
        involvement: DEFAULT_PREFS.involvement,
        sort: DEFAULT_PREFS.sort,
        text: "label:bug",
      },
    ])
    expect(prefs.views).toEqual([])
  })

  test("a blank name saves nothing", () => {
    expect(saveView(prefs, "   ")).toBe(prefs)
  })

  test("updates a view of the same name in place, case-insensitively", () => {
    const withView = saveView(prefs, "Bugs")
    const changed: ListPrefs = { ...withView, state: "merged", text: "" }
    const updated = saveView(changed, "bugs")
    expect(updated.views).toHaveLength(1)
    expect(updated.views[0]).toMatchObject({ name: "bugs", state: "merged", text: "" })
  })

  test("keeps the position of an updated view", () => {
    const first = saveView(saveView(prefs, "A"), "B")
    const updated = saveView({ ...first, state: "merged" }, "A")
    expect(updated.views.map((view) => view.name)).toEqual(["A", "B"])
  })

  test("drops the oldest view past the cap", () => {
    let current = prefs
    for (let index = 0; index < MAX_SAVED_VIEWS + 1; index += 1) current = saveView(current, `View ${index}`)
    expect(current.views).toHaveLength(MAX_SAVED_VIEWS)
    expect(current.views[0]!.name).toBe("View 1")
    expect(current.views[current.views.length - 1]!.name).toBe(`View ${MAX_SAVED_VIEWS}`)
  })
})

describe("removeView", () => {
  const prefs: ListPrefs = {
    ...DEFAULT_PREFS,
    views: [
      { name: "Mine", state: "open", involvement: "authored", sort: "updated", text: "" },
      { name: "Reviewing", state: "open", involvement: "reviewing", sort: "updated", text: "" },
    ],
  }

  test("removes a view by name, case-insensitively", () => {
    expect(removeView(prefs, "mine").views.map((view) => view.name)).toEqual(["Reviewing"])
  })

  test("leaves the preferences alone when no view matches", () => {
    expect(removeView(prefs, "Missing")).toBe(prefs)
  })
})

describe("isRecentlyUpdated", () => {
  test("recent within the day, not before it", () => {
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: new Date(NOW - HOUR).toISOString() }), NOW)).toBe(true)
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: new Date(NOW - DAY).toISOString() }), NOW)).toBe(true)
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: new Date(NOW - DAY - 1).toISOString() }), NOW)).toBe(false)
  })

  test("a future timestamp counts as recent", () => {
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: new Date(NOW + HOUR).toISOString() }), NOW)).toBe(true)
  })

  test("an unparsable time is never recent", () => {
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: "" }), NOW)).toBe(false)
    expect(isRecentlyUpdated(pr({ number: 1, updatedAt: "yesterday" }), NOW)).toBe(false)
  })
})
