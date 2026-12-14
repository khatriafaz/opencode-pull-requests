import { describe, expect, test } from "bun:test"
import {
  CONVERSATION_PAGE,
  DEFAULT_CONVERSATION_FILTER,
  checksLine,
  conversationItems,
  filterConversation,
  pageConversation,
  quoteForChat,
  reviewerDiff,
  reviewerRows,
  setMarkdownTaskChecked,
} from "../src/gui/detail/summary-logic"
import type {
  Actor,
  ChecksSummary,
  PrActivity,
  PrComment,
  PrDetail,
  Reviewer,
  ReviewThread,
} from "../src/types"

// --- fixtures --------------------------------------------------------------------------------------------------------

const actor = (login: string, isBot: boolean = false): Actor => ({ login, name: null, avatarUrl: null, isBot })

let counter = 0

const comment = (input: Partial<PrComment> & { createdAt: string }): PrComment => {
  counter += 1
  return {
    id: `comment-${counter}`,
    databaseId: counter,
    kind: "issue",
    author: actor("octo"),
    body: "hello",
    updatedAt: null,
    url: `https://github.com/octo/widgets/pull/1#issuecomment-${counter}`,
    reactions: [],
    viewerCanEdit: false,
    ...input,
  }
}

const thread = (input: Partial<ReviewThread> & { comments: PrComment[] }): ReviewThread => {
  counter += 1
  return {
    id: `thread-${counter}`,
    path: "src/a.ts",
    line: 12,
    startLine: null,
    side: "RIGHT",
    isResolved: false,
    isOutdated: false,
    viewerCanResolve: true,
    viewerCanReply: true,
    diffHunk: "@@ -1,2 +1,2 @@\n-old\n+new",
    ...input,
  }
}

const activity = (parts: { comments?: PrComment[]; threads?: ReviewThread[]; truncated?: boolean }): PrActivity => ({
  key: { host: "github.com", repository: "octo/widgets", number: 1 },
  comments: parts.comments ?? [],
  threads: parts.threads ?? [],
  commits: [],
  truncated: parts.truncated ?? false,
  fetchedAt: "2026-01-01T00:00:00.000Z",
})

const reviewer = (login: string, input: Partial<Reviewer> = {}): Reviewer => ({
  actor: actor(login),
  verdict: null,
  stale: false,
  requested: true,
  id: login,
  kind: "user",
  ...input,
})

// `reviewerRows` takes a detail, of which it only reads `reviewers`; the rest is filled so the type holds.
const detail = (reviewers: Reviewer[]): PrDetail => ({
  host: "github.com",
  repository: "octo/widgets",
  number: 1,
  url: "https://github.com/octo/widgets/pull/1",
  title: "Add a widget",
  state: "open",
  isDraft: false,
  author: actor("octo"),
  headBranch: "feature",
  baseBranch: "main",
  headSha: "abc1234",
  headRepository: "octo/widgets",
  isCrossRepository: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  closedAt: null,
  mergedAt: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  commentCount: 0,
  labels: [],
  checks: "none",
  reviewDecision: null,
  mergeability: "mergeable",
  id: "PR_1",
  body: "",
  isPrivate: false,
  repositoryUrl: "https://github.com/octo/widgets",
  defaultBranch: "main",
  behindBy: 0,
  autoMergeEnabled: false,
  autoMergeMethod: null,
  maintainerCanModify: true,
  allowedMergeMethods: ["merge"],
  deleteBranchOnMerge: false,
  headBranchExists: true,
  reviewers,
  commitCount: 1,
  viewer: {
    login: "octo",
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
    isAuthor: true,
  },
  fetchedAt: "2026-01-02T00:00:00.000Z",
})

const checks = (input: Partial<ChecksSummary> = {}): ChecksSummary => ({
  state: "passing",
  total: 0,
  passed: 0,
  failed: 0,
  pending: 0,
  checks: [],
  workflowApprovalsRequired: 0,
  ...input,
})

// --- conversationItems -----------------------------------------------------------------------------------------------

describe("conversationItems", () => {
  test("merges comments and threads oldest first", () => {
    const early = comment({ createdAt: "2026-01-01T09:00:00.000Z" })
    const late = comment({ createdAt: "2026-01-01T11:00:00.000Z" })
    const middle = thread({
      comments: [
        comment({ createdAt: "2026-01-01T10:00:00.000Z" }),
        comment({ createdAt: "2026-01-01T10:05:00.000Z", body: "reply" }),
      ],
    })
    const items = conversationItems(activity({ comments: [late, early], threads: [middle] }))
    expect(items.map((item) => (item.kind === "comment" ? item.comment.id : item.thread.id))).toEqual([
      early.id,
      middle.id,
      late.id,
    ])
  })

  test("dates a thread by its first comment", () => {
    const root = comment({ createdAt: "2026-01-01T09:30:00.000Z" })
    const reply = comment({ createdAt: "2026-01-01T12:00:00.000Z" })
    const items = conversationItems(activity({ threads: [thread({ comments: [root, reply] })] }))
    expect(items).toHaveLength(1)
    expect(items[0]!.at).toBe("2026-01-01T09:30:00.000Z")
  })

  test("unknown or missing times go last, keeping their input order", () => {
    const dated = comment({ createdAt: "2026-01-01T09:00:00.000Z" })
    const undatedA = comment({ createdAt: "not a time" })
    const undatedThread = thread({ comments: [] })
    const items = conversationItems(activity({ comments: [undatedA, dated], threads: [undatedThread] }))
    expect(items.map((item) => item.kind)).toEqual(["comment", "comment", "thread"])
    expect(items[0]!.kind === "comment" && items[0].comment.id).toBe(dated.id)
    expect(items[1]!.kind === "comment" && items[1].comment.id).toBe(undatedA.id)
    expect(items[2]!.kind === "thread" && items[2].thread.id).toBe(undatedThread.id)
  })

  test("equal times keep comments before threads", () => {
    const at = "2026-01-01T09:00:00.000Z"
    const first = comment({ createdAt: at })
    const second = thread({ comments: [comment({ createdAt: at })] })
    const items = conversationItems(activity({ comments: [first], threads: [second] }))
    expect(items[0]!.kind).toBe("comment")
    expect(items[1]!.kind).toBe("thread")
  })

  test("an empty conversation is empty", () => {
    expect(conversationItems(activity({}))).toEqual([])
  })
})

// --- filterConversation ----------------------------------------------------------------------------------------------

describe("filterConversation", () => {
  test("the default hides bot comments, resolved threads and dismissed reviews", () => {
    const human = comment({ createdAt: "2026-01-01T09:00:00.000Z" })
    const bot = comment({ createdAt: "2026-01-01T10:00:00.000Z", author: actor("botty", true) })
    const resolved = thread({
      isResolved: true,
      comments: [comment({ createdAt: "2026-01-01T11:00:00.000Z" })],
    })
    const dismissed = comment({
      createdAt: "2026-01-01T12:00:00.000Z",
      kind: "review",
      verdict: "dismissed",
    })
    const items = conversationItems(activity({ comments: [human, bot, dismissed], threads: [resolved] }))
    const filtered = filterConversation(items, DEFAULT_CONVERSATION_FILTER)
    expect(filtered.shown).toHaveLength(1)
    expect(filtered.shown[0]!.kind === "comment" && filtered.shown[0].comment.id).toBe(human.id)
    expect(filtered.hidden).toBe(3)
  })

  test("bots: true keeps bot comments", () => {
    const bot = comment({ createdAt: "2026-01-01T10:00:00.000Z", author: actor("botty", true) })
    const filtered = filterConversation(conversationItems(activity({ comments: [bot] })), {
      bots: true,
      resolved: false,
    })
    expect(filtered.shown).toHaveLength(1)
    expect(filtered.hidden).toBe(0)
  })

  test("resolved: true keeps resolved threads", () => {
    const resolved = thread({ isResolved: true, comments: [comment({ createdAt: "2026-01-01T09:00:00.000Z" })] })
    const filtered = filterConversation(conversationItems(activity({ threads: [resolved] })), {
      bots: false,
      resolved: true,
    })
    expect(filtered.shown).toHaveLength(1)
    expect(filtered.hidden).toBe(0)
  })

  test("a hidden thread counts every comment it holds", () => {
    const resolved = thread({
      isResolved: true,
      comments: [
        comment({ createdAt: "2026-01-01T09:00:00.000Z" }),
        comment({ createdAt: "2026-01-01T09:05:00.000Z" }),
        comment({ createdAt: "2026-01-01T09:10:00.000Z" }),
      ],
    })
    const filtered = filterConversation(conversationItems(activity({ threads: [resolved] })), {
      bots: false,
      resolved: false,
    })
    expect(filtered.hidden).toBe(3)
  })

  test("a commented review and a human thread stay", () => {
    const review = comment({ createdAt: "2026-01-01T09:00:00.000Z", kind: "review", verdict: "commented" })
    const open = thread({ comments: [comment({ createdAt: "2026-01-01T10:00:00.000Z" })] })
    const filtered = filterConversation(
      conversationItems(activity({ comments: [review], threads: [open] })),
      DEFAULT_CONVERSATION_FILTER,
    )
    expect(filtered.shown).toHaveLength(2)
    expect(filtered.hidden).toBe(0)
  })

  test("a thread whose authors are all bots follows the bot toggle", () => {
    const botThread = thread({
      comments: [comment({ createdAt: "2026-01-01T09:00:00.000Z", author: actor("botty", true) })],
    })
    const items = conversationItems(activity({ threads: [botThread] }))
    expect(filterConversation(items, DEFAULT_CONVERSATION_FILTER).shown).toHaveLength(0)
    expect(filterConversation(items, { bots: true, resolved: false }).shown).toHaveLength(1)
  })
})

// --- pageConversation ------------------------------------------------------------------------------------------------

describe("pageConversation", () => {
  const many = (count: number) =>
    conversationItems({
      ...activity({}),
      comments: Array.from({ length: count }, (_, index) =>
        comment({ createdAt: new Date(Date.UTC(2026, 0, 1, 9, index)).toISOString(), body: `#${index}` }),
      ),
    })

  test("a page holds the most recent comments, newest first", () => {
    const items = many(25)
    const paged = pageConversation(items, "newest", 1)
    expect(paged.shown).toHaveLength(CONVERSATION_PAGE)
    expect(paged.shown[0]!.kind === "comment" && paged.shown[0].comment.body).toBe("#24")
    expect(paged.shown[9]!.kind === "comment" && paged.shown[9].comment.body).toBe("#15")
    expect(paged.hidden).toBe(15)
  })

  test("the oldest order keeps the chronological order", () => {
    const items = many(25)
    const paged = pageConversation(items, "oldest", 1)
    expect(paged.shown[0]!.kind === "comment" && paged.shown[0].comment.body).toBe("#15")
    expect(paged.shown[9]!.kind === "comment" && paged.shown[9].comment.body).toBe("#24")
  })

  test("three pages show everything", () => {
    const paged = pageConversation(many(25), "oldest", 3)
    expect(paged.shown).toHaveLength(25)
    expect(paged.hidden).toBe(0)
  })

  test("a custom page size is honoured", () => {
    const paged = pageConversation(many(7), "oldest", 1, 3)
    expect(paged.shown).toHaveLength(3)
    expect(paged.hidden).toBe(4)
  })

  test("zero or fractional pages still show one page", () => {
    expect(pageConversation(many(12), "oldest", 0).shown).toHaveLength(CONVERSATION_PAGE)
    expect(pageConversation(many(12), "oldest", 1.8).shown).toHaveLength(CONVERSATION_PAGE)
  })

  test("fewer items than a page are all shown", () => {
    const paged = pageConversation(many(3), "newest", 1)
    expect(paged.shown).toHaveLength(3)
    expect(paged.hidden).toBe(0)
  })
})

// --- checksLine ------------------------------------------------------------------------------------------------------

describe("checksLine", () => {
  test("lists passed, failed and running parts with non-zero counts", () => {
    expect(checksLine(checks({ passed: 3, failed: 1, pending: 2 }))).toEqual([
      { key: "summary.checks.passed", count: 3 },
      { key: "summary.checks.failed", count: 1 },
      { key: "summary.checks.running", count: 2 },
    ])
  })

  test("leaves out empty parts", () => {
    expect(checksLine(checks({ passed: 2 }))).toEqual([{ key: "summary.checks.passed", count: 2 }])
  })

  test("no checks is no parts", () => {
    expect(checksLine(checks())).toEqual([])
  })
})

// --- setMarkdownTaskChecked ------------------------------------------------------------------------------------------

describe("setMarkdownTaskChecked", () => {
  test("checks the first task item", () => {
    expect(setMarkdownTaskChecked("- [ ] a\n- [ ] b", 0, true)).toBe("- [x] a\n- [ ] b")
  })

  test("toggles the indexed item", () => {
    expect(setMarkdownTaskChecked("- [ ] a\n- [ ] b", 1, true)).toBe("- [ ] a\n- [x] b")
  })

  test("unchecks an already checked item", () => {
    expect(setMarkdownTaskChecked("- [x] a", 0, false)).toBe("- [ ] a")
  })

  test("accepts an upper-case X", () => {
    expect(setMarkdownTaskChecked("- [X] a", 0, false)).toBe("- [ ] a")
  })

  test("supports *, + and numbered bullets", () => {
    const body = "* [ ] star\n+ [ ] plus\n1. [ ] one\n2) [ ] two"
    expect(setMarkdownTaskChecked(body, 0, true).split("\n")[0]).toBe("* [x] star")
    expect(setMarkdownTaskChecked(body, 1, true).split("\n")[1]).toBe("+ [x] plus")
    expect(setMarkdownTaskChecked(body, 2, true).split("\n")[2]).toBe("1. [x] one")
    expect(setMarkdownTaskChecked(body, 3, true).split("\n")[3]).toBe("2) [x] two")
  })

  test("keeps indentation and the rest of the line", () => {
    expect(setMarkdownTaskChecked("  - [ ]  spaced  ", 0, true)).toBe("  - [x]  spaced  ")
  })

  test("skips items inside a fenced code block", () => {
    const body = "- [ ] real\n```md\n- [ ] fake\n```\n- [ ] other"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("- [x] real\n```md\n- [ ] fake\n```\n- [ ] other")
    expect(setMarkdownTaskChecked(body, 1, true)).toBe("- [ ] real\n```md\n- [ ] fake\n```\n- [x] other")
  })

  test("skips items inside a tilde fence", () => {
    const body = "~~~\n- [ ] fake\n~~~\n- [ ] real"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("~~~\n- [ ] fake\n~~~\n- [x] real")
  })

  test("an index past the end leaves the body alone", () => {
    const body = "- [ ] only"
    expect(setMarkdownTaskChecked(body, 1, true)).toBe(body)
    expect(setMarkdownTaskChecked(body, -1, true)).toBe(body)
  })

  test("a body with no task items is unchanged", () => {
    const body = "# Title\n\nSome prose."
    expect(setMarkdownTaskChecked(body, 0, true)).toBe(body)
  })

  test("toggles a task inside a blockquote", () => {
    expect(setMarkdownTaskChecked("> - [ ] quoted", 0, true)).toBe("> - [x] quoted")
  })

  test("finds a marker that sits on the next line of a bare bullet", () => {
    expect(setMarkdownTaskChecked("- \n  [ ] next", 0, true)).toBe("- \n  [x] next")
  })

  test("counts only task items, not plain bullets", () => {
    const body = "- plain\n- [ ] first\n- [ ] second"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("- plain\n- [x] first\n- [ ] second")
  })

  test("skips a 4-space indented code block before the real tasks", () => {
    const body = "Example:\n\n    - [ ] retry\n\n- [ ] first\n- [ ] second"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe(
      "Example:\n\n    - [ ] retry\n\n- [x] first\n- [ ] second",
    )
    expect(setMarkdownTaskChecked(body, 1, true)).toBe(
      "Example:\n\n    - [ ] retry\n\n- [ ] first\n- [x] second",
    )
    expect(setMarkdownTaskChecked(body, 2, true)).toBe(body)
  })

  test("skips a tab-indented code block", () => {
    const body = "\t- [ ] fake\n- [ ] real"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("\t- [ ] fake\n- [x] real")
  })

  test("skips task markers inside an HTML comment block", () => {
    const body = "<!--\n- [ ] hidden\n-->\n- [ ] real"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("<!--\n- [ ] hidden\n-->\n- [x] real")
  })

  test("skips a task marker inside an inline HTML comment", () => {
    const body = "text <!-- - [ ] hidden --> more\n- [ ] real"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("text <!-- - [ ] hidden --> more\n- [x] real")
  })

  test("toggles a nested task item inside a list", () => {
    const body = "- [ ] parent\n  - [ ] child"
    expect(setMarkdownTaskChecked(body, 1, true)).toBe("- [ ] parent\n  - [x] child")
  })

  test("handles a CRLF body", () => {
    const body = "- [ ] a\r\n- [ ] b"
    expect(setMarkdownTaskChecked(body, 0, true)).toBe("- [x] a\r\n- [ ] b")
    expect(setMarkdownTaskChecked(body, 1, true)).toBe("- [ ] a\r\n- [x] b")
    // A bare bullet whose marker sits on the next line, with Windows line endings.
    expect(setMarkdownTaskChecked("- \r\n  [ ] next", 0, true)).toBe("- \r\n  [x] next")
  })
})

// --- reviewerDiff ----------------------------------------------------------------------------------------------------

describe("reviewerDiff", () => {
  const team = (slug: string) =>
    reviewer("teams-" + slug, { id: slug, kind: "team" as const, requested: true })

  test("a requested team keeps its kind and is never sent as a user", () => {
    const diff = reviewerDiff([team("octo/reviewers"), reviewer("already")], [
      "octo/reviewers",
      "already",
      "newcomer",
    ])
    expect(diff.add).toEqual([{ id: "newcomer", kind: "user" }])
    expect(diff.remove).toEqual([])
  })

  test("a requested team that is still selected is left alone", () => {
    expect(reviewerDiff([team("octo/reviewers")], ["octo/reviewers"])).toEqual({ add: [], remove: [] })
  })

  test("a removed user is sent as a user and an unticked team as a team", () => {
    const diff = reviewerDiff([team("octo/reviewers"), reviewer("already")], ["octo/reviewers"])
    expect(diff.add).toEqual([])
    expect(diff.remove).toEqual([{ id: "already", kind: "user" }])
    expect(reviewerDiff([team("octo/reviewers")], [])).toEqual({
      add: [],
      remove: [{ id: "octo/reviewers", kind: "team" }],
    })
  })

  test("an added id the candidate list calls a team is requested as a team", () => {
    const kinds = new Map<string, "user" | "team">([["octo/reviewers", "team"]])
    expect(reviewerDiff([], ["octo/reviewers"], kinds).add).toEqual([
      { id: "octo/reviewers", kind: "team" },
    ])
  })

  test("only a currently requested reviewer can be removed", () => {
    expect(reviewerDiff([reviewer("past", { requested: false })], [])).toEqual({ add: [], remove: [] })
  })
})

// --- reviewerRows ----------------------------------------------------------------------------------------------------

describe("reviewerRows", () => {
  test("maps verdicts to tones", () => {
    const rows = reviewerRows(
      detail([
        reviewer("approved-by", { verdict: "approved", requested: false }),
        reviewer("changes-by", { verdict: "changes_requested", requested: false }),
        reviewer("dismissed-by", { verdict: "dismissed", requested: false }),
        reviewer("asked"),
        reviewer("commented-by", { verdict: "commented", requested: false }),
      ]),
    )
    expect(rows.map((row) => row.tone)).toEqual(["approved", "changes", "dismissed", "pending", "pending"])
  })

  test("deduplicates reviewers by lower-cased login", () => {
    const rows = reviewerRows(detail([reviewer("Octo"), reviewer("octo")]))
    expect(rows).toHaveLength(1)
  })

  test("no reviewers is no rows", () => {
    expect(reviewerRows(detail([]))).toEqual([])
  })
})

// --- quoteForChat ----------------------------------------------------------------------------------------------------

describe("quoteForChat", () => {
  test("names the author, the line and the link, quoting every line", () => {
    expect(
      quoteForChat({
        author: "octo",
        path: "src/a.ts",
        line: 12,
        body: "first\nsecond",
        url: "https://github.com/octo/widgets/pull/1#discussion_r1",
      }),
    ).toBe(
      [
        "> **@octo** wrote on `src/a.ts:12` (https://github.com/octo/widgets/pull/1#discussion_r1):",
        ">",
        "> first",
        "> second",
      ].join("\n"),
    )
  })

  test("blank lines stay inside the quote", () => {
    const quoted = quoteForChat({ author: "octo", body: "one\n\ntwo", url: "" })
    expect(quoted.split("\n")).toEqual(["> **@octo** wrote:", ">", "> one", ">", "> two"])
  })

  test("a missing author reads as someone", () => {
    expect(quoteForChat({ author: null, path: "src/a.ts", line: null, body: "words", url: "" })).toContain(
      "> **Someone** wrote on `src/a.ts`:",
    )
  })

  test("an empty body gives only the header", () => {
    const quoted = quoteForChat({ author: "octo", body: "   ", url: "https://example.com/x" })
    expect(quoted).toBe("> **@octo** wrote (https://example.com/x):")
  })
})
