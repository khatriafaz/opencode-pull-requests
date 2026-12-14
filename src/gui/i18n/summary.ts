/** English strings of the "summary" module. Every key starts with "summary.". */
export const summary = {
  // --- reviewers and labels -----------------------------------------------------------------------------------------
  "summary.reviewers.label": "Reviewers",
  "summary.reviewers.none": "None",
  "summary.reviewers.request": "Request a review",
  "summary.reviewers.verdict": "{{name}}: {{verdict}}",
  "summary.labels.label": "Labels",
  "summary.labels.none": "None",
  "summary.labels.change": "Change labels",

  // --- description ---------------------------------------------------------------------------------------------------
  "summary.description.title": "Description",
  "summary.description.empty": "_No description provided._",
  "summary.description.edit": "Edit description",
  "summary.description.placeholder": "Describe this pull request",
  "summary.description.saveFailed": "Could not save the description",

  // --- checks -------------------------------------------------------------------------------------------------------
  "summary.checks.title": "Checks",
  "summary.checks.empty": "No checks reported.",
  "summary.checks.fix": "Fix",
  "summary.checks.approve": "Approve workflows to run",
  "summary.checks.approveConfirm": "Confirm approve?",
  "summary.checks.passed.one": "{{count}} passed",
  "summary.checks.passed.other": "{{count}} passed",
  "summary.checks.failed.one": "{{count}} failed",
  "summary.checks.failed.other": "{{count}} failed",
  "summary.checks.running.one": "{{count}} running",
  "summary.checks.running.other": "{{count}} running",

  // --- comments -----------------------------------------------------------------------------------------------------
  "summary.comments.heading": "Comments",
  "summary.comments.title": "Comments ({{count}})",
  "summary.comments.newest": "Newest first",
  "summary.comments.oldest": "Oldest first",
  "summary.comments.filter": "Filter",
  "summary.comments.filterHidden.one": "{{count}} hidden",
  "summary.comments.filterHidden.other": "{{count}} hidden",
  "summary.comments.filter.bots": "Bot comments",
  "summary.comments.filter.resolved": "Resolved or dismissed",
  "summary.comments.more.one": "Show {{shown}} older conversation ({{count}} hidden)",
  "summary.comments.more.other": "Show {{shown}} older conversations ({{count}} hidden)",
  "summary.comments.fewer": "Show only {{count}} recent conversations",
  "summary.comments.truncated.one":
    "This conversation is only partially loaded. {{count}} comment is loaded; open it on GitHub to read the rest.",
  "summary.comments.truncated.other":
    "This conversation is only partially loaded. {{count}} comments are loaded; open it on GitHub to read the rest.",
  "summary.comments.empty": "No comments yet.",
  "summary.comments.hidden.one": "The only comment is hidden by the filter.",
  "summary.comments.hidden.other": "All {{count}} comments are hidden by the filter.",

  // --- one comment or thread ----------------------------------------------------------------------------------------
  "summary.comment.edit": "Edit comment",
  "summary.comment.fix": "Fix",
  "summary.comment.addToChat": "Add to chat",
  "summary.comment.saveFailed": "Could not save the comment",
  "summary.thread.outdated": "Outdated",
  "summary.thread.resolved": "Resolved",
  "summary.thread.resolve": "Resolve",
  "summary.thread.unresolve": "Unresolve",
  "summary.thread.resolveFailed": "The conversation could not be updated",
  "summary.thread.replies.one": "{{count}} reply",
  "summary.thread.replies.other": "{{count}} replies",
  "summary.thread.reply": "Reply",
  "summary.thread.replying": "Replying…",
  "summary.thread.replyPlaceholder": "Reply to this conversation",
  "summary.thread.replyFailed": "Could not post the reply",
  "summary.thread.expand": "Expand conversation",
  "summary.thread.collapse": "Collapse conversation",

  // --- reactions ----------------------------------------------------------------------------------------------------
  "summary.reaction.add": "Add a reaction",
  "summary.reaction.failed": "The reaction could not be saved",
  "summary.reaction.label": "{{name}}, {{count}}",
  "summary.reaction.thumbsUp": "Thumbs up",
  "summary.reaction.thumbsDown": "Thumbs down",
  "summary.reaction.laugh": "Laugh",
  "summary.reaction.hooray": "Hooray",
  "summary.reaction.confused": "Confused",
  "summary.reaction.heart": "Heart",
  "summary.reaction.rocket": "Rocket",
  "summary.reaction.eyes": "Eyes",

  // --- markdown editor ----------------------------------------------------------------------------------------------
  "summary.editor.mode": "Markdown editor mode",
  "summary.editor.write": "Write",
  "summary.editor.preview": "Preview",
  "summary.editor.nothing": "Nothing to preview.",
} as const
