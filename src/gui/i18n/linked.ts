/**
 * English strings of the "linked" module. Every key starts with "linked.".
 *
 * The Linked items tab, its rows and footer, the link dialog, the composer pill and the session-header chip read these;
 * the words T3 Code uses are kept, with "thread" replaced by "session".
 */
export const linked = {
  // --- tabs, menu items and commands --------------------------------------------------------------------------------
  "linked.tab.linked": "Linked items",
  "linked.tab.list": "Pull requests",
  "linked.menu.count.one": "{{count}} link",
  "linked.menu.count.other": "{{count}} links",
  "linked.command.group": "Pull requests",
  "linked.command.toggle": "Toggle linked items",
  "linked.command.list": "Show pull requests",
  "linked.command.link": "Link pull request",
  "linked.command.refresh": "Refresh linked pull requests",
  "linked.command.current": "Open current pull request",
  "linked.command.linksInApp": "Open pull request links in the app: {{state}}",
  "linked.on": "on",
  "linked.off": "off",

  // --- the Linked items view ----------------------------------------------------------------------------------------
  "linked.empty.title": "No linked pull requests",
  "linked.empty.description":
    "Pull requests the agent opens from this session land here. Link one yourself from a URL or a number.",
  "linked.empty.action": "Link pull request",
  /** The header title of the tab when the session has no repository: the tab's own name, as a panel head reads. */
  "linked.head.title": "Linked pull requests",
  "linked.waiting": "Waiting for host state",
  "linked.why": "{{source}} · {{time}}",
  "linked.watching":
    "Watching: the agent wakes when checks finish, someone comments, or the branch conflicts",
  "linked.watching.label": "Watching",
  /** Tooltip of a repository name in a row's meta line: the full `host/repository`. */
  "linked.repository": "{{host}}/{{repository}}",
  "linked.footer.open.one": "{{count}} open",
  "linked.footer.open.other": "{{count}} open",
  "linked.footer.linked.one": "{{count}} linked",
  "linked.footer.linked.other": "{{count}} linked",
  "linked.footer.synced": "synced",
  "linked.footer.refresh": "Refresh linked pull requests",
  "linked.footer.link": "Link pull request",

  // --- a row's menu -------------------------------------------------------------------------------------------------
  "linked.action.more": "Actions for #{{number}}",
  "linked.action.copyLink": "Copy link",
  "linked.action.open": "Open",
  "linked.action.openOnGitHub": "Open on GitHub",
  "linked.action.watch": "Watch for changes",
  "linked.action.unwatch": "Stop watching",
  "linked.action.unlink": "Unlink from session",
  "linked.action.dismiss": "Dismiss from session",

  // --- toasts -------------------------------------------------------------------------------------------------------
  "linked.toast.linked": "Pull request linked",
  "linked.toast.unlinked": "Pull request unlinked",
  "linked.toast.watching": "Watching the pull request",
  "linked.toast.unwatched": "Stopped watching the pull request",
  "linked.toast.refreshed": "Linked pull requests refreshed",
  "linked.toast.copied": "Link copied",
  "linked.toast.copyFailed": "Could not copy the link",
  "linked.toast.noCurrent": "No linked pull request",

  // --- the link dialog ----------------------------------------------------------------------------------------------
  "linked.dialog.title": "Link pull request",
  "linked.dialog.description":
    "Attach a pull request to this session by its URL, or by its number for this session's repository.",
  "linked.dialog.field": "Pull request URL or number",
  "linked.dialog.placeholder": "https://github.com/owner/repo/pull/123",
  "linked.dialog.helper": "Paste a URL, a number such as #123, or a",
  /** The command the helper quotes, drawn as inline code after `linked.dialog.helper`. */
  "linked.dialog.helper.code": "gh pr checkout",
  /** The words that close the helper's sentence after the code. */
  "linked.dialog.helper.tail": "command.",
  "linked.dialog.invalid": "Enter a pull request URL or number.",
  "linked.dialog.link": "Link",
  "linked.dialog.linking": "Linking…",
  "linked.dialog.resolving": "Resolving…",
  "linked.dialog.alreadyLinked": "Already linked",

  // --- the composer pill --------------------------------------------------------------------------------------------
  "linked.pill.title": "Pull requests",
  "linked.pill.more": "+{{count}} more in Linked items",
  "linked.pill.open": "Open linked items",
  "linked.pill.link": "Link pull request…",

  // --- the session-header chip --------------------------------------------------------------------------------------
  "linked.header.title": "Pull requests",
  "linked.header.row": "#{{number}} {{title}} — {{state}}",
  "linked.header.openMany": "{{summary}}, {{count}} linked pull requests. Open Linked items.",
  "linked.header.openOne": "#{{number}} {{title}}. Open the pull request.",
} as const
