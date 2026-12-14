import type { ChecksState, MergeMethod, PrAction, PrDetail } from "../../types"

/**
 * Pure rules of the detail panel's header: which control is the primary one, which merge method applies, which rows
 * the "…" menu offers, and the failure copy of each action. No Solid, no DOM, no plugin imports, so the table is
 * unit-tested directly.
 */

/** The header's one prominent control. `none` means nothing stands out (no permission, nothing to do). */
export type PrimaryControl =
  | "merge"
  | "ready"
  | "resolve"
  | "enable-auto-merge"
  | "auto-merge-armed"
  | "merged"
  | "closed"
  | "none"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts
// `resolvePullRequestPrimaryControl`, adapted to this plugin's flat `PrDetail` (no capabilities map, so the viewer's
// flags are the only permission source, and enabling auto-merge rides on `canMerge`).
/**
 * Which control the header shows: merged/closed chips, "Resolve conflicts" for a conflicting open pull request, "Ready
 * for review" for a draft the viewer may edit, then auto-merge (armed or offered) and merge, depending on the checks.
 * A merge is only ever offered when the pull request is open, not a draft, not conflicting and the viewer may merge.
 */
export function primaryControl(detail: PrDetail, checks: ChecksState): PrimaryControl {
  if (detail.state === "merged") return "merged"
  if (detail.state === "closed") return "closed"
  if (detail.state !== "open") return "none"
  if (detail.mergeability === "conflicting") return "resolve"
  if (detail.isDraft) return detail.viewer.canEdit ? "ready" : "none"
  // An armed auto-merge is the state the host is in, whatever the checks say.
  if (detail.autoMergeEnabled) return "auto-merge-armed"
  const methods = detail.allowedMergeMethods.length
  if (methods === 0 || !detail.viewer.canMerge) return "none"
  // Pending or failing checks are exactly what auto-merge waits for; anything else can merge now.
  return checks === "passing" || checks === "none" ? "merge" : "enable-auto-merge"
}

/**
 * The merge method to use: the user's remembered choice while the repository allows it, else the first the repository
 * allows. Null when the repository allows none.
 */
export function effectiveMergeMethod(detail: PrDetail, preferred: MergeMethod | null): MergeMethod | null {
  const allowed = detail.allowedMergeMethods
  if (preferred !== null && allowed.includes(preferred)) return preferred
  return allowed[0] ?? null
}

/** Which rows the "…" menu offers, and which merge actions it carries. */
export interface MenuModel {
  /** "Merge now": the primary button is busy waiting on something else (auto-merge offered or armed). */
  mergeNow: boolean
  /** The merge-method choice's options: the allowed methods while more than one exists, else empty. */
  mergeMethods: MergeMethod[]
  enableAutoMerge: boolean
  disableAutoMerge: boolean
  /** The "Ready for review" row (the primary button may say the same for a draft). */
  ready: boolean
  draft: boolean
  close: boolean
  reopen: boolean
  revert: boolean
  deleteBranch: boolean
  updateBranch: boolean
  maintainerEdits: boolean
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx
// `showsDraftToggle` / `showsMergeNow` / `showsAutoMerge` / `showsMergeMethods`, plus the menu's own state and action
// conditions in PullRequestActionsMenu.tsx. `deleteBranch` follows `canDeletePullRequestBranch`.
/** The rows of the "…" menu for this pull request and checks state (see the P7 actions table). */
export function menuModel(detail: PrDetail, checks: ChecksState): MenuModel {
  const open = detail.state === "open"
  const conflicting = detail.mergeability === "conflicting"
  const methods = detail.allowedMergeMethods.length
  const canMerge = detail.viewer.canMerge && methods > 0
  const primary = primaryControl(detail, checks)
  const editable = open && detail.viewer.canEdit
  const mergeable = open && canMerge && !detail.isDraft && !conflicting
  return {
    mergeNow: mergeable && (primary === "enable-auto-merge" || primary === "auto-merge-armed"),
    mergeMethods: mergeable && methods > 1 ? [...detail.allowedMergeMethods] : [],
    // Offered while the primary button does not already offer it; allowed even when the checks have passed.
    enableAutoMerge: mergeable && !detail.autoMergeEnabled && primary !== "enable-auto-merge",
    disableAutoMerge: open && detail.autoMergeEnabled && detail.viewer.canMerge,
    ready: editable && detail.isDraft,
    draft: editable && !detail.isDraft,
    close: open && detail.viewer.canClose,
    reopen: detail.state === "closed" && detail.viewer.canReopen,
    revert: detail.state === "merged" && detail.viewer.canMerge,
    deleteBranch: detail.state !== "open" && detail.headBranchExists && detail.viewer.canDeleteBranch,
    updateBranch:
      open &&
      (detail.behindBy ?? 0) > 0 &&
      detail.mergeability === "mergeable" &&
      detail.viewer.canUpdateBranch,
    maintainerEdits: open && detail.viewer.canEdit && detail.maintainerCanModify !== null,
  }
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx
// `viewerReview !== null` plus the viewer's approve capability and authorship.
/** Whether the header may offer "Approve": open, the viewer may approve, and it is not their own pull request. */
export function canApprove(detail: PrDetail): boolean {
  return detail.state === "open" && detail.viewer.canApprove && !detail.viewer.isAuthor
}

/** One row of the "…" menu, by its job. */
export type MenuRow =
  | "refresh"
  | "ask"
  | "explain"
  | "fixFindings"
  | "ready"
  | "draft"
  | "mergeNow"
  | "enableAutoMerge"
  | "disableAutoMerge"
  | "mergeMethods"
  | "updateMerge"
  | "updateRebase"
  | "open"
  | "copyLink"
  | "copyNumber"
  | "close"
  | "reopen"
  | "revert"
  | "deleteBranch"
  | "maintainerEdits"
  | "link"

/** An entry of the "…" menu: one row, or the line between two groups of rows. */
export type MenuEntry = MenuRow | "separator"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): the row order of
// apps/web/src/components/pullRequest/PullRequestActionsMenu.tsx as tabulated in the G3 brief.
/**
 * The "…" menu's entries in draw order: Refresh, the session hand-offs, the pull request's own state rows, the
 * branch's merge rows, Open/Copy, then each state change on its own (close / reopen / revert / delete branch), the
 * maintainer switch, and the session link last. Empty groups leave no orphan separator behind.
 */
export function menuEntries(detail: PrDetail, checks: ChecksState): MenuEntry[] {
  const model = menuModel(detail, checks)
  const stateRows: MenuRow[] = []
  if (model.ready) stateRows.push("ready")
  if (model.draft) stateRows.push("draft")
  if (model.mergeNow) stateRows.push("mergeNow")
  if (model.enableAutoMerge) stateRows.push("enableAutoMerge")
  if (model.disableAutoMerge) stateRows.push("disableAutoMerge")
  if (model.mergeMethods.length > 0) stateRows.push("mergeMethods")
  if (model.updateBranch) stateRows.push("updateMerge", "updateRebase")
  const groups: MenuRow[][] = [["refresh", "ask", "explain", "fixFindings"], stateRows]
  groups.push(["open", "copyLink", "copyNumber"])
  if (model.close) groups.push(["close"])
  if (model.reopen) groups.push(["reopen"])
  if (model.revert) groups.push(["revert"])
  if (model.deleteBranch) groups.push(["deleteBranch"])
  if (model.maintainerEdits) groups.push(["maintainerEdits"])
  groups.push(["link"])
  const entries: MenuEntry[] = []
  for (const group of groups) {
    if (group.length === 0) continue
    if (entries.length > 0) entries.push("separator")
    entries.push(...group)
  }
  return entries
}

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): the per-action titles of
// apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx `actionFailureLabels`.
/** The i18n key of the toast title shown when an action fails (e.g. `detail.failed.merge`). */
export function failureHint(action: PrAction): string {
  return `detail.failed.${action}`
}
