/**
 * English strings of the "list" module. Every key starts with "list.".
 *
 * Copy follows T3 Code's Pull Requests page where the brief quotes it; shared words come from `common.*`.
 */
export const list = {
  // --- header --------------------------------------------------------------------------------------------------------
  "list.title": "Pull requests",
  "list.repository.open": "Open {{repository}} on GitHub",
  "list.count.one": "{{count}} pull request",
  "list.count.other": "{{count}} pull requests",

  // --- controls ------------------------------------------------------------------------------------------------------
  "list.state.label": "State",
  "list.involvement.label": "Involvement",
  "list.involvement.authored": "Authored",
  "list.involvement.reviewing": "Reviewing",
  "list.involvement.all": "All",
  "list.search.label": "Search pull requests",
  "list.search.placeholder": "Search pull requests",
  "list.sort.label": "Sort",
  "list.sort.ready": "Ready first",
  "list.sort.blocked": "Blocked first",
  "list.sort.updated": "Recently updated",
  "list.sort.newest": "Newest",
  "list.sort.oldest": "Oldest",
  "list.sort.largest": "Largest",
  "list.sort.smallest": "Smallest",
  "list.sort.inert": "Ready first and Blocked first are ignored while a search is active.",

  // --- filter and sort menu -------------------------------------------------------------------------------------------
  "list.filter.button": "Filter and sort",
  "list.filter.buttonCount": "Filter and sort · {{count}}",

  // --- saved views ---------------------------------------------------------------------------------------------------
  "list.views.button": "Saved views",
  "list.views.save": "Save current view…",
  "list.views.save.title": "Save current view",
  "list.views.save.description": "Save your search, filters and sort order on this device.",
  "list.views.save.placeholder": "PRs Requesting My Review",
  "list.views.group": "Saved views",
  "list.views.removeGroup": "Remove a saved view",
  "list.views.removeOne": "Remove “{{name}}”",
  "list.views.empty": "No saved views yet",
  "list.views.toast.saved": "View saved",
  "list.views.toast.removed": "View removed",

  // --- groups --------------------------------------------------------------------------------------------------------
  "list.group.authored": "Authored",
  "list.group.reviewRequested": "Review requested",
  "list.group.others": "Others",
  "list.group.collapse": "Collapse {{group}}",
  "list.group.expand": "Expand {{group}}",

  // --- rows ----------------------------------------------------------------------------------------------------------
  "list.row.label": "#{{number}}, {{title}}",
  "list.row.linked": "Linked to this session",
  "list.row.branches": "{{head}} → {{base}}",
  "list.row.comments.one": "{{count}} comment",
  "list.row.comments.other": "{{count}} comments",
  "list.row.checks": "Checks: {{summary}}",
  "list.row.menu": "Actions for #{{number}}",

  // --- row menu ------------------------------------------------------------------------------------------------------
  "list.action.copyNumber": "Copy PR number",
  "list.action.link": "Link to this session",
  "list.action.unlink": "Unlink from this session",
  "list.toast.linked": "Linked to this session",
  "list.toast.unlinked": "Unlinked from this session",
  "list.toast.copied": "Copied",

  // --- checks dialog -------------------------------------------------------------------------------------------------
  "list.checks.title": "Checks",
  "list.checks.showAll": "Show all",
  "list.checks.empty": "No checks reported",
  "list.checks.approvals": "Workflows awaiting approval: {{count}}",
  "list.checks.open": "Open {{name}}",

  // --- speed actions -------------------------------------------------------------------------------------------------
  "list.speed.label": "Quick actions for #{{number}}",
  "list.speed.close": "Close",
  "list.speed.closeConfirm": "Close now",
  "list.speed.merge": "Merge",
  "list.speed.mergeConfirm": "Merge now",
  "list.speed.ready": "Ready for review",
  "list.speed.readyConfirm": "Mark ready now",
  "list.speed.reopen": "Reopen",
  "list.speed.reopenConfirm": "Reopen now",
  "list.toast.closed": "Pull request closed",
  "list.toast.merged": "Pull request merged",
  "list.toast.ready": "Pull request marked ready for review",
  "list.toast.reopened": "Pull request reopened",

  // --- paging and empty states ---------------------------------------------------------------------------------------
  "list.more": "Load more pull requests",
  "list.more.loading": "Loading more…",
  "list.empty.filtered.title": "No pull requests match",
  "list.empty.filtered.description": "Widen the state or involvement filter, clear the search, or search with label:bug or author:name.",
  "list.empty.filtered.clear": "Clear filters",
  "list.empty.none.title": "No pull requests yet",
  "list.empty.none.description": "Pull requests in this repository appear here",
  "list.network.title": "Could not reach GitHub",
  "list.network.description": "Check your connection, then retry.",
} as const
