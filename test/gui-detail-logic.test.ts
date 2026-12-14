import { describe, expect, test } from "bun:test"
import {
  canApprove,
  effectiveMergeMethod,
  failureHint,
  menuEntries,
  menuModel,
  primaryControl,
  type PrimaryControl,
} from "../src/gui/detail/logic"
import type { ChecksState, MergeMethod, PrDetail, ViewerPermissions } from "../src/types"

/** A pull request the viewer may merge, with passing checks and nothing unusual. */
function makeDetail(overrides: Partial<PrDetail> = {}, viewer: Partial<ViewerPermissions> = {}): PrDetail {
  const base: PrDetail = {
    host: "github.com",
    repository: "octo/widgets",
    number: 12,
    url: "https://github.com/octo/widgets/pull/12",
    title: "Add a widget",
    state: "open",
    isDraft: false,
    author: { login: "octocat", name: null, avatarUrl: null },
    headBranch: "feature/widget",
    baseBranch: "main",
    headSha: "0123456789abcdef0123456789abcdef01234567",
    headRepository: "octo/widgets",
    isCrossRepository: false,
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-02T10:00:00Z",
    closedAt: null,
    mergedAt: null,
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    commentCount: 0,
    labels: [],
    checks: "passing",
    reviewDecision: null,
    mergeability: "mergeable",
    id: "PR_node_1",
    body: "",
    isPrivate: false,
    repositoryUrl: "https://github.com/octo/widgets",
    defaultBranch: "main",
    behindBy: 0,
    autoMergeEnabled: false,
    autoMergeMethod: null,
    maintainerCanModify: null,
    allowedMergeMethods: ["merge", "squash", "rebase"],
    deleteBranchOnMerge: false,
    headBranchExists: true,
    reviewers: [],
    commitCount: 1,
    viewer: {
      login: "reviewer",
      canMerge: true,
      canClose: true,
      canReopen: true,
      canEdit: true,
      canComment: true,
      canReview: true,
      canApprove: true,
      canLabel: true,
      canRequestReviewers: true,
      canUpdateBranch: true,
      canDeleteBranch: true,
      isAuthor: false,
      ...viewer,
    },
    fetchedAt: "2026-01-02T10:00:00Z",
  }
  return { ...base, ...overrides, viewer: { ...base.viewer, ...viewer } }
}

describe("primaryControl", () => {
  const table: { name: string; detail: PrDetail; checks: ChecksState; expected: PrimaryControl }[] = [
    {
      name: "merged",
      detail: makeDetail({ state: "merged", mergedAt: "2026-01-03T10:00:00Z" }),
      checks: "passing",
      expected: "merged",
    },
    {
      name: "closed",
      detail: makeDetail({ state: "closed", closedAt: "2026-01-03T10:00:00Z" }),
      checks: "none",
      expected: "closed",
    },
    {
      name: "closed and conflicting still reads closed",
      detail: makeDetail({ state: "closed", mergeability: "conflicting" }),
      checks: "none",
      expected: "closed",
    },
    {
      name: "merged beats a conflicting base",
      detail: makeDetail({ state: "merged", mergeability: "conflicting" }),
      checks: "failing",
      expected: "merged",
    },
    {
      name: "open with conflicts",
      detail: makeDetail({ mergeability: "conflicting" }),
      checks: "passing",
      expected: "resolve",
    },
    {
      name: "draft with conflicts resolves first",
      detail: makeDetail({ isDraft: true, mergeability: "conflicting" }),
      checks: "none",
      expected: "resolve",
    },
    {
      name: "draft the viewer may edit",
      detail: makeDetail({ isDraft: true }),
      checks: "pending",
      expected: "ready",
    },
    {
      name: "draft the viewer may not edit",
      detail: makeDetail({ isDraft: true }, { canEdit: false }),
      checks: "passing",
      expected: "none",
    },
    {
      name: "no merge method allowed",
      detail: makeDetail({ allowedMergeMethods: [] }),
      checks: "passing",
      expected: "none",
    },
    {
      name: "viewer cannot merge",
      detail: makeDetail({}, { canMerge: false }),
      checks: "passing",
      expected: "none",
    },
    {
      name: "passing checks merge now",
      detail: makeDetail(),
      checks: "passing",
      expected: "merge",
    },
    {
      name: "no checks merge now",
      detail: makeDetail({ checks: "none" }),
      checks: "none",
      expected: "merge",
    },
    {
      name: "pending checks offer auto-merge",
      detail: makeDetail({ checks: "pending" }),
      checks: "pending",
      expected: "enable-auto-merge",
    },
    {
      name: "failing checks offer auto-merge",
      detail: makeDetail({ checks: "failing" }),
      checks: "failing",
      expected: "enable-auto-merge",
    },
    {
      name: "auto-merge armed with failing checks",
      detail: makeDetail({ autoMergeEnabled: true }),
      checks: "failing",
      expected: "auto-merge-armed",
    },
    {
      name: "auto-merge armed with passing checks",
      detail: makeDetail({ autoMergeEnabled: true }),
      checks: "passing",
      expected: "auto-merge-armed",
    },
    {
      name: "auto-merge armed without merge permission",
      detail: makeDetail({ autoMergeEnabled: true }, { canMerge: false }),
      checks: "pending",
      expected: "auto-merge-armed",
    },
    {
      name: "open, not draft, no permission at all",
      detail: makeDetail({}, { canMerge: false }),
      checks: "failing",
      expected: "none",
    },
  ]
  for (const row of table) {
    test(row.name, () => {
      expect(primaryControl(row.detail, row.checks)).toBe(row.expected)
    })
  }
})

describe("effectiveMergeMethod", () => {
  test("keeps the remembered method while it is allowed", () => {
    expect(effectiveMergeMethod(makeDetail(), "rebase")).toBe("rebase")
  })

  test("falls back to the first allowed method", () => {
    const detail = makeDetail({ allowedMergeMethods: ["squash", "merge"] })
    expect(effectiveMergeMethod(detail, "rebase")).toBe("squash")
  })

  test("takes the first allowed method with no preference", () => {
    expect(effectiveMergeMethod(makeDetail(), null)).toBe("merge")
  })

  test("is null when the repository allows no method", () => {
    expect(effectiveMergeMethod(makeDetail({ allowedMergeMethods: [] }), "merge")).toBeNull()
  })
})

describe("menuModel", () => {
  test("open, passing checks, everything permitted", () => {
    expect(menuModel(makeDetail(), "passing")).toEqual({
      mergeNow: false,
      mergeMethods: ["merge", "squash", "rebase"],
      enableAutoMerge: true,
      disableAutoMerge: false,
      ready: false,
      draft: true,
      close: true,
      reopen: false,
      revert: false,
      deleteBranch: false,
      updateBranch: false,
      maintainerEdits: false,
    })
  })

  test("the merge-method choice carries the repository's allowed methods", () => {
    expect(menuModel(makeDetail({ allowedMergeMethods: ["squash", "rebase"] }), "passing").mergeMethods).toEqual(
      ["squash", "rebase"],
    )
  })

  test("pending checks: the primary button offers auto-merge, so the menu lets it merge now", () => {
    const model = menuModel(makeDetail({ checks: "pending" }), "pending")
    expect(model.mergeNow).toBe(true)
    expect(model.enableAutoMerge).toBe(false)
  })

  test("auto-merge armed: merge now and disable, never enable", () => {
    const model = menuModel(makeDetail({ autoMergeEnabled: true }), "failing")
    expect(model.mergeNow).toBe(true)
    expect(model.disableAutoMerge).toBe(true)
    expect(model.enableAutoMerge).toBe(false)
  })

  test("draft hides the merge rows and keeps the ready row", () => {
    const model = menuModel(makeDetail({ isDraft: true }), "none")
    expect(model.mergeNow).toBe(false)
    expect(model.mergeMethods).toEqual([])
    expect(model.enableAutoMerge).toBe(false)
    expect(model.draft).toBe(false)
    expect(model.ready).toBe(true)
  })

  test("a draft offers the ready row even though the primary button says it", () => {
    const model = menuModel(makeDetail({ isDraft: true }), "passing")
    expect(model.ready).toBe(true)
  })

  test("conflicting: no merge, no merge methods, no auto-merge; resolve is the primary", () => {
    const model = menuModel(makeDetail({ mergeability: "conflicting" }), "passing")
    expect(model.mergeNow).toBe(false)
    expect(model.mergeMethods).toEqual([])
    expect(model.enableAutoMerge).toBe(false)
    expect(model.draft).toBe(true)
  })

  test("merged offers revert and delete branch", () => {
    const model = menuModel(makeDetail({ state: "merged", mergedAt: "2026-01-03T10:00:00Z" }), "none")
    expect(model.revert).toBe(true)
    expect(model.deleteBranch).toBe(true)
    expect(model.close).toBe(false)
    expect(model.ready).toBe(false)
    expect(model.draft).toBe(false)
  })

  test("closed offers reopen, never revert or close", () => {
    const model = menuModel(makeDetail({ state: "closed", closedAt: "2026-01-03T10:00:00Z" }), "none")
    expect(model.reopen).toBe(true)
    expect(model.revert).toBe(false)
    expect(model.close).toBe(false)
    expect(model.deleteBranch).toBe(true)
  })

  test("a deleted head branch hides delete branch", () => {
    const model = menuModel(makeDetail({ state: "closed", headBranchExists: false }), "none")
    expect(model.deleteBranch).toBe(false)
  })

  test("no write permission: no merge, no close, no ready, no maintainer edits", () => {
    const model = menuModel(
      makeDetail(
        { isDraft: false, maintainerCanModify: false, behindBy: 3 },
        {
          canMerge: false,
          canClose: false,
          canReopen: false,
          canEdit: false,
          canUpdateBranch: false,
          canDeleteBranch: false,
        },
      ),
      "passing",
    )
    expect(model).toEqual({
      mergeNow: false,
      mergeMethods: [],
      enableAutoMerge: false,
      disableAutoMerge: false,
      ready: false,
      draft: false,
      close: false,
      reopen: false,
      revert: false,
      deleteBranch: false,
      updateBranch: false,
      maintainerEdits: false,
    })
  })

  test("a single allowed method hides the method choice", () => {
    const model = menuModel(makeDetail({ allowedMergeMethods: ["squash"] satisfies MergeMethod[] }), "passing")
    expect(model.mergeMethods).toEqual([])
  })

  test("a base behind the head on a mergeable pull request offers the update", () => {
    expect(menuModel(makeDetail({ behindBy: 4 }), "passing").updateBranch).toBe(true)
  })

  test("update is hidden when the mergeability is unknown or the viewer may not update", () => {
    expect(menuModel(makeDetail({ behindBy: 4, mergeability: "unknown" }), "passing").updateBranch).toBe(false)
    expect(menuModel(makeDetail({ behindBy: 4 }, { canUpdateBranch: false }), "passing").updateBranch).toBe(false)
  })

  test("maintainer edits show only when the host reported the flag", () => {
    expect(menuModel(makeDetail({ maintainerCanModify: true }), "passing").maintainerEdits).toBe(true)
    expect(menuModel(makeDetail({ maintainerCanModify: null }), "passing").maintainerEdits).toBe(false)
  })
})

describe("menuEntries", () => {
  test("open, passing checks: hand-offs, the draft/auto-merge rows, Open/Copy, Close, Link", () => {
    expect(menuEntries(makeDetail(), "passing")).toEqual([
      "refresh",
      "ask",
      "explain",
      "fixFindings",
      "separator",
      "draft",
      "enableAutoMerge",
      "mergeMethods",
      "separator",
      "open",
      "copyLink",
      "copyNumber",
      "separator",
      "close",
      "separator",
      "link",
    ])
  })

  test("merged: no state rows, Revert then Delete branch, then Link", () => {
    expect(
      menuEntries(makeDetail({ state: "merged", mergedAt: "2026-01-03T10:00:00Z" }), "none"),
    ).toEqual([
      "refresh",
      "ask",
      "explain",
      "fixFindings",
      "separator",
      "open",
      "copyLink",
      "copyNumber",
      "separator",
      "revert",
      "separator",
      "deleteBranch",
      "separator",
      "link",
    ])
  })

  test("the maintainer switch comes after the state rows, the link last", () => {
    const entries = menuEntries(makeDetail({ maintainerCanModify: true }), "passing")
    expect(entries.slice(-3)).toEqual(["maintainerEdits", "separator", "link"])
    expect(entries.indexOf("maintainerEdits")).toBeGreaterThan(entries.indexOf("copyNumber"))
    expect(entries.indexOf("maintainerEdits")).toBeGreaterThan(entries.indexOf("close"))
  })

  test("pending checks: Merge now comes before the merge-method choice", () => {
    expect(menuEntries(makeDetail({ checks: "pending" }), "pending")).toEqual([
      "refresh",
      "ask",
      "explain",
      "fixFindings",
      "separator",
      "draft",
      "mergeNow",
      "mergeMethods",
      "separator",
      "open",
      "copyLink",
      "copyNumber",
      "separator",
      "close",
      "separator",
      "link",
    ])
  })

  test("a draft offers Ready but not Convert to draft", () => {
    const entries = menuEntries(makeDetail({ isDraft: true }), "none")
    expect(entries).toContain("ready")
    expect(entries).not.toContain("draft")
    expect(entries).not.toContain("mergeNow")
  })

  test("a behind branch puts its update rows after the merge rows, before Open", () => {
    expect(menuEntries(makeDetail({ behindBy: 4 }), "passing")).toEqual([
      "refresh",
      "ask",
      "explain",
      "fixFindings",
      "separator",
      "draft",
      "enableAutoMerge",
      "mergeMethods",
      "updateMerge",
      "updateRebase",
      "separator",
      "open",
      "copyLink",
      "copyNumber",
      "separator",
      "close",
      "separator",
      "link",
    ])
  })

  test("no empty group leaves a separator behind", () => {
    const entries = menuEntries(makeDetail({ state: "closed", closedAt: "2026-01-03T10:00:00Z" }), "none")
    expect(entries.filter((entry) => entry === "separator")).toHaveLength(4)
    expect(entries[0]).toBe("refresh")
    expect(entries[entries.length - 1]).toBe("link")
  })
})

describe("canApprove", () => {  test("open, permitted and not the author", () => {
    expect(canApprove(makeDetail())).toBe(true)
  })

  test("the author cannot approve their own pull request", () => {
    expect(canApprove(makeDetail({}, { isAuthor: true }))).toBe(false)
  })

  test("no approve permission", () => {
    expect(canApprove(makeDetail({}, { canApprove: false }))).toBe(false)
  })

  test("merged and closed pull requests offer no approve", () => {
    expect(canApprove(makeDetail({ state: "merged" }))).toBe(false)
    expect(canApprove(makeDetail({ state: "closed" }))).toBe(false)
  })
})

describe("failureHint", () => {
  test("names the per-action failure title", () => {
    expect(failureHint("merge")).toBe("detail.failed.merge")
    expect(failureHint("update-branch")).toBe("detail.failed.update-branch")
    expect(failureHint("delete-branch")).toBe("detail.failed.delete-branch")
    expect(failureHint("enable-auto-merge")).toBe("detail.failed.enable-auto-merge")
    expect(failureHint("approve-workflows")).toBe("detail.failed.approve-workflows")
  })
})
