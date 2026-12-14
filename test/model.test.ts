import { describe, expect, test } from "bun:test"
import type {
  Actor,
  LinkSnapshot,
  PrKey,
  PrLink,
  PrState,
  PrSummary,
  RepoRef,
} from "../src/types"
import {
  addLink,
  aggregateState,
  applySnapshot,
  findLink,
  orderLinks,
  primaryLink,
  removeLink,
  sameSnapshot,
  setWatch,
  snapshotFromSummary,
  toSessionLinks,
  visibleLinks,
} from "../src/server/links/model"

const NOW = "2026-12-11T12:00:00.000Z"

const actor: Actor = { login: "octocat", name: "Octo Cat", avatarUrl: null }

const keyOf = (number: number, repository = "octo/widgets", host = "github.com"): PrKey => ({
  host,
  repository,
  number,
})

const snapshotOf = (overrides: Partial<LinkSnapshot> = {}): LinkSnapshot => ({
  state: "open",
  title: "Add widgets",
  headBranch: "feat/widgets",
  baseBranch: "main",
  isDraft: false,
  updatedAt: "2026-12-11T10:00:00.000Z",
  syncedAt: "2026-12-11T11:00:00.000Z",
  closedAt: null,
  mergedAt: null,
  author: actor,
  checks: "passing",
  reviewDecision: null,
  mergeability: "mergeable",
  additions: 10,
  deletions: 2,
  headSha: "aaaaaaa",
  ...overrides,
})

/** A link with a snapshot on the given branches, so chain tests read like a stack. */
const linkOf = (
  number: number,
  head: string,
  base: string,
  options: {
    updatedAt?: string
    linkedAt?: string
    state?: PrState
    isDraft?: boolean
    repository?: string
  } = {},
): PrLink => ({
  ...keyOf(number, options.repository ?? "octo/widgets"),
  url: `https://github.com/${options.repository ?? "octo/widgets"}/pull/${number}`,
  source: "manual",
  linkedAt: options.linkedAt ?? NOW,
  snapshot: snapshotOf({
    headBranch: head,
    baseBranch: base,
    state: options.state ?? "open",
    isDraft: options.isDraft ?? false,
    updatedAt: options.updatedAt ?? NOW,
  }),
})

const summaryOf = (number: number, overrides: Partial<PrSummary> = {}): PrSummary => ({
  ...keyOf(number),
  url: `https://github.com/octo/widgets/pull/${number}`,
  title: "Add widgets",
  state: "open",
  isDraft: false,
  author: actor,
  headBranch: "feat/widgets",
  baseBranch: "main",
  headSha: "aaaaaaa",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-11T10:00:00.000Z",
  closedAt: null,
  mergedAt: null,
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  commentCount: 1,
  labels: [],
  checks: "passing",
  reviewDecision: "approved",
  mergeability: "mergeable",
  ...overrides,
})

describe("visibleLinks", () => {
  test("returns the same array when nothing is hidden", () => {
    const links = [linkOf(1, "a", "main"), linkOf(2, "b", "main")]
    expect(visibleLinks(links)).toBe(links)
  })

  test("filters tombstones and keeps the stored order", () => {
    const links = [linkOf(1, "a", "main"), { ...linkOf(2, "b", "main"), source: "stack-dismissed" as const }]
    const visible = visibleLinks(links)
    expect(visible.map((link) => link.number)).toEqual([1])
    expect(visible).not.toBe(links)
  })
})

describe("addLink", () => {
  test("appends a new link with a normalised key and no snapshot", () => {
    const result = addLink(
      [],
      { key: { host: "GitHub.com", repository: "Octo/Widgets", number: 7 }, url: "url", source: "manual" },
      NOW,
    )
    expect(result.added).toBe(true)
    expect(result.links).toEqual([
      {
        host: "github.com",
        repository: "octo/widgets",
        number: 7,
        url: "url",
        source: "manual",
        linkedAt: NOW,
        snapshot: null,
      },
    ])
  })

  test("keeps the original source, url and linkedAt when relinking a visible link", () => {
    const existing: PrLink = {
      ...keyOf(7),
      url: "https://github.com/octo/widgets/pull/7",
      source: "agent",
      linkedAt: "2026-12-01T00:00:00.000Z",
      snapshot: snapshotOf(),
    }
    const result = addLink(
      [existing],
      { key: keyOf(7, "OCTO/WIDGETS"), url: "https://other/pull/7", source: "manual" },
      NOW,
    )
    expect(result.added).toBe(false)
    expect(result.links[0]).toEqual(existing)
  })

  test("revives a tombstone when the user links it again", () => {
    const tombstone: PrLink = {
      ...keyOf(7),
      url: "https://github.com/octo/widgets/pull/7",
      source: "stack-dismissed",
      linkedAt: "2026-12-01T00:00:00.000Z",
      snapshot: snapshotOf({ title: "Kept" }),
    }
    const result = addLink(
      [tombstone],
      { key: keyOf(7), url: "https://github.com/octo/widgets/pull/7", source: "manual" },
      NOW,
    )
    expect(result.added).toBe(true)
    expect(result.links[0]).toMatchObject({ source: "manual", linkedAt: NOW, snapshot: { title: "Kept" } })
  })

  test("does not revive a tombstone for an automatic link", () => {
    const tombstone: PrLink = { ...keyOf(7), url: "u", source: "stack-dismissed", linkedAt: NOW, snapshot: null }
    const result = addLink([tombstone], { key: keyOf(7), url: "u", source: "created", auto: true }, NOW)
    expect(result.added).toBe(false)
    expect(result.links[0]!.source).toBe("stack-dismissed")
  })

  test("does not revive a tombstone for a stack link", () => {
    const tombstone: PrLink = { ...keyOf(7), url: "u", source: "stack-dismissed", linkedAt: NOW, snapshot: null }
    const result = addLink([tombstone], { key: keyOf(7), url: "u", source: "stack" }, NOW)
    expect(result.added).toBe(false)
  })

  test("revives a tombstone for an agent link", () => {
    const tombstone: PrLink = { ...keyOf(7), url: "u", source: "stack-dismissed", linkedAt: NOW, snapshot: null }
    const result = addLink([tombstone], { key: keyOf(7), url: "u", source: "agent" }, NOW)
    expect(result.added).toBe(true)
    expect(result.links[0]!.source).toBe("agent")
  })
})

describe("removeLink", () => {
  test("deletes an ordinary link", () => {
    const links = [linkOf(1, "a", "main"), linkOf(2, "b", "main")]
    const result = removeLink(links, keyOf(1))
    expect(result.removed).toBe(true)
    expect(result.links.map((link) => link.number)).toEqual([2])
  })

  test("reports nothing for a key that is not stored", () => {
    const links = [linkOf(1, "a", "main")]
    const result = removeLink(links, keyOf(9))
    expect(result.removed).toBe(false)
    expect(result.links as readonly PrLink[]).toBe(links)
  })

  test("reports nothing for an existing tombstone", () => {
    const links: PrLink[] = [{ ...linkOf(1, "a", "main"), source: "stack-dismissed" }]
    const result = removeLink(links, keyOf(1))
    expect(result.removed).toBe(false)
    expect(result.links[0]!.source).toBe("stack-dismissed")
  })

  test("leaves a tombstone for a stack link, dropping the watch and keeping the snapshot", () => {
    const stack: PrLink = {
      ...linkOf(1, "a", "main"),
      source: "stack",
      watch: { until: "checks", startedAt: NOW, fingerprint: null, commentWakes: 0, failures: 0 },
    }
    const result = removeLink([stack], keyOf(1))
    expect(result.removed).toBe(true)
    expect(result.links).toHaveLength(1)
    expect(result.links[0]!.source).toBe("stack-dismissed")
    expect(result.links[0]!.watch).toBeUndefined()
    expect("watch" in result.links[0]!).toBe(false)
    expect(result.links[0]!.snapshot).toEqual(stack.snapshot)
  })

  test("leaves a tombstone when the caller knows it is the branch pull request", () => {
    const result = removeLink([linkOf(1, "a", "main")], keyOf(1), { keepTombstone: true })
    expect(result.links[0]!.source).toBe("stack-dismissed")
  })

  test("deletes a created link rather than tombstoning it", () => {
    const created: PrLink = { ...linkOf(1, "a", "main"), source: "created" }
    const result = removeLink([created], keyOf(1))
    expect(result.links).toHaveLength(0)
  })
})

describe("findLink", () => {
  test("finds a link by case-insensitive identity", () => {
    const link = linkOf(1, "a", "main")
    expect(findLink([link], { host: "GITHUB.com", repository: "Octo/Widgets", number: 1 })).toBe(link)
  })

  test("returns undefined when the pull request is not stored", () => {
    expect(findLink([linkOf(1, "a", "main")], keyOf(2))).toBeUndefined()
  })
})

describe("snapshotFromSummary", () => {
  test("copies the summary fields and stamps the sync time", () => {
    const summary = summaryOf(4, {
      state: "merged",
      isDraft: true,
      checks: "failing",
      mergedAt: "2026-12-10T00:00:00.000Z",
    })
    expect(snapshotFromSummary(summary, NOW)).toEqual({
      state: "merged",
      title: summary.title,
      headBranch: summary.headBranch,
      baseBranch: summary.baseBranch,
      isDraft: true,
      updatedAt: summary.updatedAt,
      syncedAt: NOW,
      closedAt: summary.closedAt,
      mergedAt: summary.mergedAt,
      author: summary.author,
      checks: "failing",
      reviewDecision: "approved",
      mergeability: "mergeable",
      additions: 10,
      deletions: 2,
      headSha: "aaaaaaa",
    })
  })
})

describe("sameSnapshot", () => {
  test("treats two nulls as equal and null against a snapshot as different", () => {
    expect(sameSnapshot(null, null)).toBe(true)
    expect(sameSnapshot(null, snapshotOf())).toBe(false)
    expect(sameSnapshot(snapshotOf(), null)).toBe(false)
  })

  test("ignores syncedAt", () => {
    expect(sameSnapshot(snapshotOf(), snapshotOf({ syncedAt: "2026-12-11T12:00:00.000Z" }))).toBe(true)
  })

  test("detects a title change", () => {
    expect(sameSnapshot(snapshotOf(), snapshotOf({ title: "Other" }))).toBe(false)
  })

  test("detects a draft change", () => {
    expect(sameSnapshot(snapshotOf(), snapshotOf({ isDraft: true }))).toBe(false)
  })

  test("detects a nested author change", () => {
    expect(sameSnapshot(snapshotOf(), snapshotOf({ author: { ...actor, name: "Other" } }))).toBe(false)
  })
})

describe("applySnapshot", () => {
  test("replaces only the matching link", () => {
    const links = [linkOf(1, "a", "main"), linkOf(2, "b", "main")]
    const next = applySnapshot(links, keyOf(2), snapshotOf({ title: "New" }))
    expect(next[0]).toBe(links[0]!)
    expect(next[1]!.snapshot!.title).toBe("New")
  })

  test("returns the same array for an unknown key", () => {
    const links = [linkOf(1, "a", "main")]
    expect(applySnapshot(links, keyOf(9), snapshotOf()) as readonly PrLink[]).toBe(links)
  })
})

describe("setWatch", () => {
  const watch: NonNullable<PrLink["watch"]> = {
    until: "merged",
    startedAt: NOW,
    fingerprint: null,
    commentWakes: 0,
    failures: 0,
  }

  test("sets a watch on one link", () => {
    const links = [linkOf(1, "a", "main")]
    expect(setWatch(links, keyOf(1), watch)[0]!.watch).toEqual(watch)
  })

  test("clears a watch by removing the key", () => {
    const watched: PrLink = { ...linkOf(1, "a", "main"), watch }
    const next = setWatch([watched], keyOf(1), undefined)
    expect(next[0]!.watch).toBeUndefined()
    expect("watch" in next[0]!).toBe(false)
  })

  test("returns the same array when there is nothing to do", () => {
    const links = [linkOf(1, "a", "main")]
    expect(setWatch(links, keyOf(1), undefined) as readonly PrLink[]).toBe(links)
    expect(setWatch(links, keyOf(9), watch) as readonly PrLink[]).toBe(links)
  })
})

describe("orderLinks", () => {
  test("a lone link has depth 0", () => {
    expect(orderLinks([linkOf(1, "feat", "main")]).map((entry) => [entry.link.number, entry.depth])).toEqual([[1, 0]])
  })

  test("orders a chain bottom to top with increasing depth", () => {
    const parent = linkOf(1, "feat-a", "main")
    const child = linkOf(2, "feat-b", "feat-a")
    const grandchild = linkOf(3, "feat-c", "feat-b")
    const ordered = orderLinks([grandchild, child, parent])
    expect(ordered.map((entry) => [entry.link.number, entry.depth])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ])
  })

  test("keeps sibling branches at depth 1", () => {
    const root = linkOf(1, "feat", "main")
    const left = linkOf(2, "left", "feat")
    const right = linkOf(3, "right", "feat")
    const ordered = orderLinks([root, left, right])
    expect(ordered.map((entry) => [entry.link.number, entry.depth])).toEqual([
      [1, 0],
      [2, 1],
      [3, 1],
    ])
  })

  test("sorts chains by their newest change, descending", () => {
    const older = linkOf(1, "one", "main", { updatedAt: "2026-12-11T09:00:00.000Z" })
    const newer = linkOf(2, "two", "main", { updatedAt: "2026-12-11T11:00:00.000Z" })
    expect(orderLinks([older, newer]).map((entry) => entry.link.number)).toEqual([2, 1])
  })

  test("a chain is ordered by its newest layer, not its base", () => {
    const base = linkOf(1, "one", "main", { updatedAt: "2026-12-11T08:00:00.000Z" })
    const top = linkOf(2, "two", "one", { updatedAt: "2026-12-11T11:00:00.000Z" })
    const other = linkOf(3, "three", "main", { updatedAt: "2026-12-11T10:00:00.000Z" })
    expect(orderLinks([base, top, other]).map((entry) => entry.link.number)).toEqual([1, 2, 3])
  })

  test("breaks a tie by the original index", () => {
    const first = linkOf(1, "one", "main", { updatedAt: NOW })
    const second = linkOf(2, "two", "main", { updatedAt: NOW })
    expect(orderLinks([first, second]).map((entry) => entry.link.number)).toEqual([1, 2])
  })

  test("falls back to linkedAt when a snapshot has no update time", () => {
    const stale: PrLink = {
      ...linkOf(1, "one", "main", { linkedAt: "2026-12-11T09:00:00.000Z" }),
      snapshot: snapshotOf({ updatedAt: null }),
    }
    const fresh = linkOf(2, "two", "main", { linkedAt: "2026-12-11T11:30:00.000Z" })
    expect(orderLinks([stale, fresh]).map((entry) => entry.link.number)).toEqual([2, 1])
  })

  test("hides tombstones", () => {
    const links: PrLink[] = [linkOf(1, "one", "main"), { ...linkOf(2, "two", "main"), source: "stack-dismissed" }]
    expect(orderLinks(links).map((entry) => entry.link.number)).toEqual([1])
  })

  test("never chains across repositories", () => {
    const base = linkOf(1, "feat", "main", { repository: "octo/widgets" })
    const child = linkOf(2, "other", "feat", { repository: "octo/other" })
    expect(orderLinks([base, child]).map((entry) => entry.depth)).toEqual([0, 0])
  })

  test("never chains a link with no snapshot", () => {
    const bare: PrLink = { ...linkOf(1, "feat", "main"), snapshot: null }
    const child = linkOf(2, "child", "feat")
    expect(orderLinks([bare, child]).map((entry) => entry.depth)).toEqual([0, 0])
  })

  test("survives a base branch cycle without repeating a link", () => {
    const left = linkOf(1, "a", "b")
    const right = linkOf(2, "b", "a")
    const ordered = orderLinks([left, right])
    expect(ordered.map((entry) => entry.link.number).sort()).toEqual([1, 2])
    expect(ordered).toHaveLength(2)
  })

  test("does not guess a parent when two links share a head branch", () => {
    const one = linkOf(1, "same", "main")
    const two = linkOf(2, "same", "main")
    const child = linkOf(3, "child", "same")
    expect(orderLinks([one, two, child]).every((entry) => entry.depth === 0)).toBe(true)
  })

  test("treats a link based on its own head as a chain root", () => {
    const self = linkOf(1, "feat", "feat")
    expect(orderLinks([self]).map((entry) => entry.depth)).toEqual([0])
  })
})

describe("primaryLink", () => {
  test("is null with no links", () => {
    expect(primaryLink([])).toBeNull()
  })

  test("is the one open link", () => {
    const open = linkOf(1, "one", "main")
    const merged = linkOf(2, "two", "main", { state: "merged" })
    expect(primaryLink([merged, open])).toBe(open)
  })

  test("counts a link with no snapshot as open", () => {
    const bare: PrLink = { ...linkOf(1, "one", "main"), snapshot: null }
    expect(primaryLink([bare, linkOf(2, "two", "main", { state: "closed" })])).toBe(bare)
  })

  test("is the top-most open layer of a single chain", () => {
    const base = linkOf(1, "one", "main")
    const middle = linkOf(2, "two", "one")
    const top = linkOf(3, "three", "two", { state: "merged" })
    expect(primaryLink([base, middle, top])).toBe(middle)
  })

  test("is the top open layer of the first chain in display order", () => {
    const oldBase = linkOf(1, "a", "main", { updatedAt: "2026-12-11T08:00:00.000Z" })
    const newBase = linkOf(3, "c", "main", { updatedAt: "2026-12-11T11:00:00.000Z" })
    const newTop = linkOf(4, "d", "c", { updatedAt: "2026-12-11T11:30:00.000Z" })
    expect(primaryLink([oldBase, newBase, newTop])).toBe(newTop)
  })

  test("is the newest link when every link is terminal", () => {
    const old = linkOf(1, "one", "main", { state: "merged", updatedAt: "2026-12-01T00:00:00.000Z" })
    const recent = linkOf(2, "two", "main", { state: "closed", updatedAt: "2026-12-10T00:00:00.000Z" })
    expect(primaryLink([old, recent])).toBe(recent)
  })

  test("falls back to linkedAt when updatedAt is missing", () => {
    const older: PrLink = {
      ...linkOf(1, "one", "main", { state: "merged", linkedAt: "2026-12-01T00:00:00.000Z" }),
      snapshot: snapshotOf({ state: "merged", updatedAt: null }),
    }
    const newer: PrLink = {
      ...linkOf(2, "two", "main", { state: "merged", linkedAt: "2026-12-10T00:00:00.000Z" }),
      snapshot: snapshotOf({ state: "merged", updatedAt: null }),
    }
    expect(primaryLink([newer, older])).toBe(newer)
  })

  test("skips tombstones", () => {
    const tombstone: PrLink = { ...linkOf(1, "one", "main"), source: "stack-dismissed" }
    expect(primaryLink([tombstone])).toBeNull()
  })
})

describe("aggregateState", () => {
  test("is null with no visible links", () => {
    expect(aggregateState([])).toBeNull()
    expect(aggregateState([{ ...linkOf(1, "a", "main"), source: "stack-dismissed" }])).toBeNull()
  })

  test("is draft when every link is a draft", () => {
    const drafts = [linkOf(1, "a", "main", { isDraft: true }), linkOf(2, "b", "main", { isDraft: true })]
    expect(aggregateState(drafts)).toBe("draft")
  })

  test("is open when one link is open and another is not", () => {
    expect(aggregateState([linkOf(1, "a", "main", { isDraft: true }), linkOf(2, "b", "main")])).toBe("open")
  })

  test("is merged when every link is merged", () => {
    const merged = [linkOf(1, "a", "main", { state: "merged" }), linkOf(2, "b", "main", { state: "merged" })]
    expect(aggregateState(merged)).toBe("merged")
  })

  test("is closed when a merge and a close are mixed", () => {
    const mixed = [linkOf(1, "a", "main", { state: "merged" }), linkOf(2, "b", "main", { state: "closed" })]
    expect(aggregateState(mixed)).toBe("closed")
  })

  test("treats a link with no snapshot as open", () => {
    const bare: PrLink = { ...linkOf(1, "a", "main"), snapshot: null }
    const merged = { ...linkOf(2, "b", "main"), snapshot: snapshotOf({ state: "merged" }) }
    expect(aggregateState([merged, bare])).toBe("open")
  })
})

describe("toSessionLinks", () => {
  const repo: RepoRef = {
    host: "github.com",
    repository: "octo/widgets",
    remote: "origin",
    webUrl: "https://github.com/octo/widgets",
  }

  test("returns ordered links, the primary key, the badge and the newest sync time", () => {
    const base = linkOf(1, "one", "main", { updatedAt: "2026-12-11T08:00:00.000Z" })
    base.snapshot = snapshotOf({
      syncedAt: "2026-12-11T11:00:00.000Z",
      headBranch: "one",
      baseBranch: "main",
      updatedAt: "2026-12-11T08:00:00.000Z",
    })
    const top = linkOf(2, "two", "one", { updatedAt: "2026-12-11T11:00:00.000Z" })
    top.snapshot = snapshotOf({
      syncedAt: "2026-12-11T11:30:00.000Z",
      headBranch: "two",
      baseBranch: "one",
      updatedAt: "2026-12-11T11:00:00.000Z",
    })
    const view = toSessionLinks("ses_1", [top, base], { repo, branch: "two" })
    expect(view.sessionID).toBe("ses_1")
    expect(view.links.map((link) => link.number)).toEqual([1, 2])
    expect(view.primary).toEqual({ host: "github.com", repository: "octo/widgets", number: 2 })
    expect(view.aggregate).toBe("open")
    expect(view.syncedAt).toBe("2026-12-11T11:30:00.000Z")
    expect(view.repo).toBe(repo)
    expect(view.branch).toBe("two")
  })

  test("is empty when there is nothing visible", () => {
    const tombstone = { ...linkOf(1, "a", "main"), source: "stack-dismissed" as const }
    const view = toSessionLinks("ses_1", [tombstone], { repo: null, branch: null })
    expect(view).toEqual({
      sessionID: "ses_1",
      links: [],
      primary: null,
      aggregate: null,
      repo: null,
      branch: null,
      syncedAt: null,
    })
  })

  test("ignores snapshots without a readable sync time", () => {
    const link: PrLink = { ...linkOf(1, "a", "main"), snapshot: snapshotOf({ syncedAt: "not a time" }) }
    expect(toSessionLinks("ses_1", [link], { repo: null, branch: null }).syncedAt).toBeNull()
  })
})
