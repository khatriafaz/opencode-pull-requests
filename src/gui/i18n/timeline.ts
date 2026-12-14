/** English strings of the "timeline" module. Every key starts with "timeline.". */
export const timeline = {
  // --- tab top bar -------------------------------------------------------------------------------------------------
  "timeline.order.label": "Timeline order",
  "timeline.order.newest": "Newest",
  "timeline.order.oldest": "Oldest",
  "timeline.counts.comments.one": "{{count}} comment",
  "timeline.counts.comments.other": "{{count}} comments",
  "timeline.counts.commits.one": "{{count}} commit",
  "timeline.counts.commits.other": "{{count}} commits",
  "timeline.counts.approvals.one": "{{count}} approval",
  "timeline.counts.approvals.other": "{{count}} approvals",
  /** Joins the three figures of the top bar. */
  "timeline.counts.separator": " · ",

  // --- rows --------------------------------------------------------------------------------------------------------
  "timeline.opened": "opened this pull request",
  "timeline.merged": "Merged",
  "timeline.closed": "Closed",
  "timeline.commit.untitled": "Untitled commit",
  "timeline.commit.open": "Open commit {{sha}}",
  "timeline.commits.one": "{{count}} commit",
  "timeline.commits.other": "{{count}} commits",
  "timeline.commits.expand": "Show commits",
  "timeline.commits.collapse": "Hide commits",
  "timeline.group.comments.one": "{{count}} comment",
  "timeline.group.comments.other": "{{count}} comments",
  "timeline.group.authors.one": "{{count}} author",
  "timeline.group.authors.other": "{{count}} authors",
  "timeline.group.expand": "Show comments",
  "timeline.group.collapse": "Hide comments",

  // --- review verdicts ---------------------------------------------------------------------------------------------
  // The row renders "<author> <verdict>", so each value completes the reviewer's sentence.
  "timeline.verdict.approved": "approved",
  "timeline.verdict.changes_requested": "requested changes",
  "timeline.verdict.commented": "commented",
  "timeline.verdict.dismissed": "'s review was dismissed",
  /** Tooltip of a verdict given on an older head. */
  "timeline.verdict.stale": "On an earlier version",

  // --- states ------------------------------------------------------------------------------------------------------
  "timeline.empty.title": "No activity yet.",
  "timeline.empty.description": "Comments, reviews and commits appear here.",
  "timeline.truncated.one":
    "This conversation is only partially loaded. {{count}} comment is loaded; open it on GitHub to read the rest.",
  "timeline.truncated.other":
    "This conversation is only partially loaded. {{count}} comments are loaded; open it on GitHub to read the rest.",
  "timeline.focusMissing": "The linked item is not in the loaded activity.",

  // --- composer: trigger and frame ---------------------------------------------------------------------------------
  "timeline.composer.trigger.comment": "Comment on pull request",
  "timeline.composer.trigger.review": "Review pull request",
  "timeline.composer.trigger.pending.one": "Review pull request, {{count}} comment pending",
  "timeline.composer.trigger.pending.other": "Review pull request, {{count}} comments pending",
  "timeline.composer.mode.label": "Composer mode",
  "timeline.composer.mode.comment": "Comment",
  "timeline.composer.mode.review": "Review",
  "timeline.composer.title.comment": "Comment on pull request",
  "timeline.composer.title.review": "Review pull request",
  "timeline.composer.close": "Close composer",

  // --- composer: comment form --------------------------------------------------------------------------------------
  "timeline.composer.comment.placeholder": "Leave a comment",
  "timeline.composer.comment.label": "Comment on pull request",
  "timeline.composer.comment.submit": "Comment",
  "timeline.composer.comment.posting": "Posting…",
  "timeline.composer.comment.closeWith": "Close with comment",
  "timeline.composer.comment.confirmClose": "Confirm close?",
  "timeline.composer.comment.closing": "Closing…",
  "timeline.composer.comment.reopenWith": "Reopen with comment",
  "timeline.composer.comment.reopening": "Reopening…",
  "timeline.composer.comment.failed": "Could not post the comment",
  "timeline.composer.comment.closed": "Pull request closed",
  "timeline.composer.comment.reopened": "Pull request reopened",
  "timeline.composer.comment.closeFailed": "Could not close this pull request",
  "timeline.composer.comment.reopenFailed": "Could not reopen this pull request",

  // --- composer: review form ---------------------------------------------------------------------------------------
  "timeline.composer.review.summaryLabel": "Review summary",
  "timeline.composer.review.summaryPlaceholder": "Summarize your review (optional)",
  "timeline.composer.review.summaryPlaceholderNeeded": "Summarize your review or add line comments",
  "timeline.composer.review.verdictLabel": "Review verdict",
  "timeline.composer.review.verdict.comment": "Comment",
  "timeline.composer.review.verdict.approve": "Approve",
  "timeline.composer.review.verdict.request_changes": "Request changes",
  "timeline.composer.review.ownPullRequest": "Not on your own pull request",
  "timeline.composer.review.pendingTitle.one": "{{count}} pending line comment",
  "timeline.composer.review.pendingTitle.other": "{{count}} pending line comments",
  "timeline.composer.review.edit": "Edit pending comment",
  "timeline.composer.review.remove": "Remove pending comment",
  "timeline.composer.review.discard": "Discard pending line comments",
  "timeline.composer.review.submit": "Submit review",
  "timeline.composer.review.submitting": "Submitting…",
  "timeline.composer.review.failedTitle": "The review could not be submitted",
  "timeline.composer.review.staleHint":
    "The pull request has new commits since this review was started. Submit it on the new commits to try again.",
  "timeline.composer.review.retryNewCommits": "Submit on the new commits",
  "timeline.composer.review.submitted": "Review submitted",
  "timeline.composer.review.approved": "Pull request approved",
  "timeline.composer.review.changesRequested": "Changes requested",
} as const
