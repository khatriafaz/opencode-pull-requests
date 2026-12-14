/**
 * English strings of the "detail" module: the pull request panel's header, primary action, "…" menu,
 * checkout menu and hand-off toasts. Every key starts with "detail.".
 */
export const detail = {
  // --- crumbs ------------------------------------------------------------------------------------------------------
  "detail.repo.open": "Open {{repository}} repository",
  "detail.number.open": "Open #{{number}} on GitHub",
  "detail.private": "Private",

  // --- linked sessions ---------------------------------------------------------------------------------------------
  "detail.linked.one": "Linked from {{count}} session",
  "detail.linked.other": "Linked from {{count}} sessions",
  "detail.linked.session": "Session",

  // --- title -------------------------------------------------------------------------------------------------------
  "detail.title.edit": "Edit title",
  "detail.title.label": "Pull request title",
  "detail.title.failed": "The title could not be saved",
  "detail.updated": "updated",

  // --- header facts ------------------------------------------------------------------------------------------------
  "detail.copy.checkoutCommand": "Copy checkout command",
  "detail.copy.checkoutCommandDone": "Checkout command copied",
  "detail.copy.checkoutCommandFailed": "Failed to copy the checkout command",
  "detail.copy.branch": "Copy pull request branch",
  "detail.copy.branchDone": "Branch name copied",
  "detail.copy.branchFailed": "Failed to copy the branch name",
  "detail.branch.receives": "receives changes from",
  "detail.fork": "fork",
  "detail.files.one": "{{count}} file",
  "detail.files.other": "{{count}} files",
  "detail.stacked": "Stacked pull request",
  "detail.behind.one": "{{count}} commit behind",
  "detail.behind.other": "{{count}} commits behind",
  "detail.update.merge": "Update branch",
  "detail.update.rebase": "Update with rebase",
  "detail.update.rebaseHint":
    "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.",

  // --- new commits banner ------------------------------------------------------------------------------------------
  "detail.newCommits.title": "New commits were pushed.",
  "detail.newCommits.description": "A merge or review still applies to {{sha}}.",
  "detail.newCommits.load": "Load new commits",

  // --- tabs --------------------------------------------------------------------------------------------------------
  "detail.tabs": "Pull request tabs",
  "detail.tab.summary": "Summary",
  "detail.tab.timeline": "Timeline",
  "detail.tab.code": "Code",

  // --- primary action ----------------------------------------------------------------------------------------------
  "detail.merge.confirm": "Confirm merge?",
  "detail.ready": "Ready for review",
  "detail.resolveConflicts": "Resolve conflicts",
  "detail.autoMerge.merge": "Auto-merge (merge)",
  "detail.autoMerge.squash": "Auto-merge (squash and merge)",
  "detail.autoMerge.rebase": "Auto-merge (rebase and merge)",
  "detail.autoMerge.confirm": "Confirm auto-merge?",

  // --- approve -----------------------------------------------------------------------------------------------------
  "detail.approve": "Approve",
  "detail.approve.confirm": "Confirm approve?",
  "detail.approve.done": "Pull request approved",
  "detail.approve.failed": "The review could not be submitted",
  "detail.approved": "Approved",
  "detail.finishReview": "Finish review",

  // --- checkout ----------------------------------------------------------------------------------------------------
  "detail.checkout": "Check out",
  "detail.checkout.worktree": "In a separate worktree",
  "detail.checkout.worktreeHint": "Its own folder and session. Nothing you open moves.",
  "detail.checkout.local": "In this repository",
  "detail.checkout.localHint": "Switches the branch you are working in.",
  "detail.checkout.preparing": "Preparing the pull request checkout…",
  "detail.checkout.failed": "Could not check out this pull request",
  "detail.checkout.done": "Checked out {{branch}}",

  // --- "…" menu ----------------------------------------------------------------------------------------------------
  "detail.actions": "More pull request actions",
  "detail.menu.ask": "Ask a question",
  "detail.menu.askHint": "Adds the pull request to this session's composer.",
  "detail.menu.explain": "Explain this PR",
  "detail.menu.explainHint": "A walk through the diff and what to read closely.",
  "detail.menu.fixFindings": "Fix findings in this session",
  "detail.menu.ready": "Ready for review",
  "detail.menu.draft": "Convert to draft",
  "detail.menu.mergeNow": "Merge now",
  "detail.menu.mergeMethod": "Merge method",
  "detail.menu.enableAutoMerge": "Enable auto-merge",
  "detail.menu.disableAutoMerge": "Disable auto-merge",
  "detail.menu.close": "Close pull request",
  "detail.menu.closeTitle": "Close this pull request?",
  "detail.menu.closeConfirm": "Confirm close",
  "detail.menu.reopen": "Reopen pull request",
  "detail.menu.revert": "Revert changes",
  "detail.menu.revertTitle": "Revert this pull request?",
  "detail.menu.revertConfirm": "Confirm revert",
  "detail.menu.deleteBranch": "Delete branch",
  "detail.menu.maintainerEdits": "Allow edits from maintainers",
  "detail.menu.maintainerEditsHint":
    "Maintainers can push to this branch. If your fork has workflows, this can also give access to its secrets.",
  "detail.menu.link": "Link to this session",
  "detail.menu.unlink": "Unlink from this session",
  "detail.menu.copyNumber": "Copy PR number",

  // --- delete branch dialog ----------------------------------------------------------------------------------------
  "detail.deleteBranch.title": "Delete branch {{branch}}?",
  "detail.deleteBranch.description":
    "This deletes {{branch}} from {{repository}}. Local branches and worktrees are not changed.",
  "detail.deleteBranch.confirm": "Delete branch",

  // --- copy --------------------------------------------------------------------------------------------------------
  "detail.copy.linkFailed": "Failed to copy PR link",
  "detail.copy.numberFailed": "Failed to copy PR number",

  // --- success toasts ----------------------------------------------------------------------------------------------
  "detail.toast.merge": "Merge requested",
  "detail.toast.ready": "Marked ready for review",
  "detail.toast.draft": "Converted to draft",
  "detail.toast.closed": "Pull request closed",
  "detail.toast.reopened": "Pull request reopened",
  "detail.toast.branchUpdated": "Branch updated",
  "detail.toast.branchDeleted": "Branch deleted",
  "detail.toast.autoMergeEnabled": "Auto-merge enabled",
  "detail.toast.autoMergeDisabled": "Auto-merge disabled",
  "detail.toast.revertOpened": "Revert pull request opened",

  // --- failure titles ----------------------------------------------------------------------------------------------
  "detail.failed.merge": "Could not merge this pull request",
  "detail.failed.ready": "Could not mark this ready for review",
  "detail.failed.draft": "Could not convert this to a draft",
  "detail.failed.close": "Could not close this pull request",
  "detail.failed.reopen": "Could not reopen this pull request",
  "detail.failed.update-branch": "Could not update this branch",
  "detail.failed.enable-auto-merge": "Could not turn on auto-merge",
  "detail.failed.disable-auto-merge": "Could not turn off auto-merge",
  "detail.failed.revert": "Could not open a revert pull request",
  "detail.failed.delete-branch": "Could not delete this branch",
  "detail.failed.approve-workflows": "Could not approve workflows",
  "detail.failed.maintainerEdits": "Could not save maintainer access",
  "detail.failed.link": "Could not link the pull request",
  "detail.failed.unlink": "Could not unlink the pull request",
} as const
