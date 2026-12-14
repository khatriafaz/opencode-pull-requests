/** English strings of the "code" module. Every key starts with "code.". */
export const code = {
  // --- toolbar -------------------------------------------------------------------------------------------------------
  "code.scope.label": "Diff scope",
  "code.scope.all": "All commits",
  "code.scope.more": "Show older commits ({{count}} left)",
  "code.files.one": "{{count}} file",
  "code.files.other": "{{count}} files",
  "code.viewed.progress": "{{viewed}} of {{total}} viewed",
  "code.filter": "Filter files",
  "code.viewOptions": "View options",
  "code.wrap": "Wrap long lines",
  "code.layout.label": "Diff layout",
  "code.layout.unified": "Unified",
  "code.layout.split": "Split",
  "code.collapseAll": "Collapse all",
  "code.expandAll": "Expand all",
  "code.hideTests": "Hide tests",
  "code.showTests": "Show tests",
  "code.tree.show": "Show file tree",
  "code.tree.hide": "Hide file tree",
  "code.tree.title": "Files",

  // --- file card -----------------------------------------------------------------------------------------------------
  "code.status.added": "Added",
  "code.status.removed": "Removed",
  "code.status.modified": "Modified",
  "code.status.renamed": "Renamed",
  "code.status.copied": "Copied",
  "code.expandFile": "Expand file",
  "code.collapseFile": "Collapse file",
  "code.rename": "{{from}} → {{to}}",
  "code.viewed": "Viewed",
  "code.addToChat": "Add to chat",
  "code.binary": "Binary file not shown.",
  "code.withheld": "Diff too large to display.",
  "code.noPatch": "No text diff for this file.",
  "code.truncated.one": "This diff is too large to load completely. {{count}} file is shown.",
  "code.truncated.other": "This diff is too large to load completely. {{count}} files are shown.",
  "code.moreLines.one": "Show {{count}} more line",
  "code.moreLines.other": "Show {{count}} more lines",
  "code.noFiles": "No changed files.",
  "code.noFiles.description": "This pull request changes no files.",
  "code.noMatch": "No files match the filter.",
  "code.outdated": "Outdated or moved comments",

  // --- chips ---------------------------------------------------------------------------------------------------------
  "code.threads.one": "{{count}} conversation",
  "code.threads.other": "{{count}} conversations",
  "code.drafts.one": "{{count}} pending comment",
  "code.drafts.other": "{{count}} pending comments",

  // --- inline comment editor -----------------------------------------------------------------------------------------
  "code.gutter": "Add a comment",
  "code.editor.placeholder": "Add a comment…",
  "code.editor.label": "Comment on lines {{range}}",
  "code.editor.addToReview": "Add to review",
  "code.editor.addToAgent": "Add to agent",
  "code.editor.hint": "to send",
  "code.pending.chip": "Pending",
  "code.pending.edit": "Edit pending comment",
  "code.pending.remove": "Discard this comment",

  // --- pending review footer -----------------------------------------------------------------------------------------
  "code.pendingFooter.one": "{{count}} pending comment",
  "code.pendingFooter.other": "{{count}} pending comments",
  "code.pendingFooter.hint": "Open the review box (bottom right) to submit.",

  // --- toasts --------------------------------------------------------------------------------------------------------
  "code.toast.viewedFailed": "Could not update viewed files",
} as const
