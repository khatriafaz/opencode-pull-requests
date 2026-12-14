/**
 * English strings of the "common" module. Every key starts with "common.".
 *
 * Shared words live here so every view module reads the same copy. `ctx.t` reads this catalog first, then the app's
 * own shared keys, so these names never clash with the host's.
 */
export const common = {
  // --- generic words -----------------------------------------------------------------------------------------------
  "common.retry": "Retry",
  "common.refresh": "Refresh",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.saving": "Saving…",
  "common.apply": "Apply",
  "common.confirm": "Confirm",
  "common.close": "Close",
  "common.dismiss": "Dismiss",
  "common.copy": "Copy",
  "common.copied": "Copied",
  "common.open": "Open",
  "common.openOnGitHub": "Open on GitHub",
  "common.copyLink": "Copy link",
  "common.loading": "Loading…",
  "common.none": "None",
  "common.search": "Search",
  "common.error": "Something went wrong",
  "common.bot": "bot",
  "common.ghost": "ghost",
  "common.conflicts": "Has conflicts",
  "common.additions": "{{count}} additions",
  "common.deletions": "{{count}} deletions",
  /** Placeholder for a Markdown block with no text. */
  "common.emptyMarkdown": "_empty_",

  // --- display states ----------------------------------------------------------------------------------------------
  "common.state.open": "Open",
  "common.state.draft": "Draft",
  "common.state.closed": "Closed",
  "common.state.merged": "Merged",

  // --- check statuses ----------------------------------------------------------------------------------------------
  "common.check.running": "Running",
  "common.check.awaiting": "Awaiting action",
  "common.check.passed": "Passed",
  "common.check.failed": "Failed",
  "common.check.cancelled": "Cancelled",
  "common.check.skipped": "Skipped",
  "common.check.neutral": "Neutral",

  // --- checks summaries --------------------------------------------------------------------------------------------
  "common.checks.none": "No checks reported",
  "common.checks.pending": "Some checks haven't completed yet",
  "common.checks.passing": "All checks have passed",
  "common.checks.failing": "Some checks were not successful",

  // --- why a pull request is linked --------------------------------------------------------------------------------
  "common.source.manual": "Linked by you",
  "common.source.created": "Created from this session",
  "common.source.agent": "Linked by the agent",
  "common.source.stack": "Found in the stack",
  "common.source.stack-dismissed": "Dismissed",

  // --- reviewer verdicts -------------------------------------------------------------------------------------------
  "common.verdict.approved": "Approved",
  "common.verdict.approved.stale": "Approved earlier changes",
  "common.verdict.changes_requested": "Changes requested",
  "common.verdict.changes_requested.stale": "Changes requested earlier changes",
  "common.verdict.commented": "Commented",
  "common.verdict.commented.stale": "Commented earlier changes",
  "common.verdict.dismissed": "Review dismissed",
  "common.verdict.dismissed.stale": "Review dismissed earlier changes",
  "common.verdict.pending": "Awaiting review",
  "common.verdict.pending.stale": "Awaiting review on earlier changes",

  // --- review decision ---------------------------------------------------------------------------------------------
  "common.review.approved": "Approved",
  "common.review.changes_requested": "Changes requested",
  "common.review.review_required": "Review required",

  // --- merge methods -----------------------------------------------------------------------------------------------
  "common.merge.merge": "Merge",
  "common.merge.squash": "Squash and merge",
  "common.merge.rebase": "Rebase and merge",

  // --- why the panel cannot work -----------------------------------------------------------------------------------
  "common.unavailable.notAuthenticated.title": "Sign in to GitHub",
  "common.unavailable.notAuthenticated.description":
    "Run `gh auth login` in a terminal, or set GH_TOKEN, then retry.",
  "common.unavailable.noRepository.title": "Not a GitHub repository",
  "common.unavailable.noRepository.description":
    "This directory has no GitHub remote. Add one with `git remote add origin <url>`, then retry.",
  "common.unavailable.rateLimited.title": "GitHub rate limit reached",
  "common.unavailable.rateLimited.description":
    "GitHub is limiting requests for a while. Wait a few minutes, then retry.",
  "common.unavailable.serverMissing.title": "The pull requests server part is not running for this project.",
  "common.unavailable.serverMissing.description": "Reload the window, or restart OpenCode, then retry.",
  "common.toast.failed": "The action failed",
  "common.toast.handoffFailed": "Could not prepare the hand-off",
  "common.toast.sendFailed": "Could not send the prompt",
  "common.toast.addedToComposer": "Added to the composer",
  "common.toast.sentToAgent": "Sent to the agent",
  "common.toast.sessionFailed": "Could not start the session",
  "common.toast.promptFailed": "The session started, but the prompt could not be sent",
  "common.toast.sessionStarted": "Session started",
  "common.toast.sessionOpened": "Session opened",
} as const
