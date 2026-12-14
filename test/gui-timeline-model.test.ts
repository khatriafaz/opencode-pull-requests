import { describe, expect, test } from "bun:test"
import type { Actor, PrActivity, PrComment, PrCommit, PrDetail, ReviewDraftComment, ReviewThread } from "../src/types"
import {
  COMMIT_RUN_MIN,
  GROUP_MIN,
  buildTimeline,
  foldTimeline,
  isStaleReview,
  reconcileTimelineRows,
  reviewOutcome,
  savedCommentBody,
  settleReview,
  submittableComments,
  timelineCounts,
  timelineFocusMatches,
  timelineRowID,
  type TimelineEvent,
  type TimelineRow,
} from "../src/gui/detail/timeline-model"

// --- fixtures --------------------------------------------------------------------------------------------------------

const OCTO: Actor = { login: "octo-reviewer", name: null, avatarUrl: null }
const RIVAL: Actor = { login: "river-maintainer", name: null, avatarUrl: null }

/** ISO times one hour apart, so ordering failures read clearly. */
const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour, 0, 0)).toISOString()

function comment(id: string, createdAt: string, overrides: Partial<PrComment> = {}): PrComment {
  return {
    id,
    databaseId: null,
    kind: "issue",
    author: OCTO,
    body: `body of ${id}`,
    createdAt,
    updatedAt: null,
    url: `https://github.com/octo/widgets/pull/7#${id}`,
    reactions: [],
    viewerCanEdit: false,
    ...overrides,
  }
}

function review(id: string, createdAt: string, overrides: Partial<PrComment> = {}): PrComment {
  return comment(id, createdAt, {
    kind: "review",
    verdict: "commented",
    commitSha: "aaaa1111",
    ...overrides,
  })
}

function commit(sha: string, committedAt: string, overrides: Partial<PrCommit> = {}): PrCommit {
  return {
    sha,
    headline: `work on ${sha}`,
    message: `work on ${sha}`,
    author: OCTO,
    committedAt,
    url: `https://github.com/octo/widgets/commit/${sha}`,
    ...overrides,
  }
}

function thread(id: string, comments: PrComment[], overrides: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id,
    path: "src/widget.ts",
    line: 12,
    startLine: null,
    side: "RIGHT",
    isResolved: false,
    isOutdated: false,
    viewerCanResolve: true,
    viewerCanReply: true,
    diffHunk: null,
    comments,
    ...overrides,
  }
}

function detail(overrides: Partial<PrDetail> = {}): PrDetail {
  return {
    host: "github.com",
    repository: "octo/widgets",
    number: 7,
    url: "https://github.com/octo/widgets/pull/7",
    title: "Add a widget",
    state: "open",
    isDraft: false,
    author: OCTO,
    headBranch: "feature",
    baseBranch: "main",
    headSha: "head9999",
    headRepository: "octo/widgets",
    isCrossRepository: false,
    createdAt: at(0),
    updatedAt: at(9),
    closedAt: null,
    mergedAt: null,
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    commentCount: 0,
    labels: [],
    checks: "passing",
    reviewDecision: null,
    mergeability: "mergeable",
    id: "PR_node",
    body: "",
    isPrivate: false,
    repositoryUrl: "https://github.com/octo/widgets",
    defaultBranch: "main",
    behindBy: 0,
    autoMergeEnabled: false,
    autoMergeMethod: null,
    maintainerCanModify: null,
    allowedMergeMethods: ["merge"],
    deleteBranchOnMerge: false,
    headBranchExists: true,
    reviewers: [],
    commitCount: 0,
    viewer: {
      login: "octo-reviewer",
      canMerge: true,
      canClose: true,
      canReopen: true,
      canEdit: false,
      canComment: true,
      canReview: true,
      canApprove: true,
      canLabel: false,
      canRequestReviewers: false,
      canUpdateBranch: false,
      canDeleteBranch: false,
      isAuthor: false,
    },
    fetchedAt: at(9),
    ...overrides,
  }
}

function activity(overrides: Partial<PrActivity> = {}): PrActivity {
  return {
    key: { host: "github.com", repository: "octo/widgets", number: 7 },
    comments: [],
    threads: [],
    commits: [],
    truncated: false,
    fetchedAt: at(9),
    ...overrides,
  }
}

const kinds = (events: TimelineEvent[]) => events.map((event) => event.kind)

// --- buildTimeline ---------------------------------------------------------------------------------------------------

describe("buildTimeline", () => {
  test("orders opened, commits, comments, reviews and merged oldest first", () => {
    const events = buildTimeline(
      detail({ mergedAt: at(5) }),
      activity({
        commits: [commit("c1", at(1))],
        comments: [comment("com1", at(2)), review("rev1", at(3))],
      }),
    )
    expect(kinds(events)).toEqual(["opened", "commit", "comment", "review", "merged"])
    expect(events.map((event) => event.at)).toEqual([at(0), at(1), at(2), at(3), at(5)])
  })

  test("uses the pull request author and creation time for the opened row", () => {
    const [opened] = buildTimeline(detail({ createdAt: at(4) }), activity())
    expect(opened).toEqual({ kind: "opened", at: at(4), actor: OCTO })
  })

  test("a merged pull request gets no closed row even when both times are set", () => {
    const events = buildTimeline(detail({ mergedAt: at(4), closedAt: at(4) }), activity())
    expect(kinds(events)).toEqual(["opened", "merged"])
  })

  test("a closed pull request gets a closed row at closedAt", () => {
    const events = buildTimeline(detail({ state: "closed", closedAt: at(6) }), activity())
    expect(kinds(events)).toEqual(["opened", "closed"])
    expect(events.at(-1)).toEqual({ kind: "closed", at: at(6) })
  })

  test("an open pull request gets neither a merged nor a closed row", () => {
    expect(kinds(buildTimeline(detail(), activity()))).toEqual(["opened"])
  })

  test("dates a commit row by committedAt, not by load order", () => {
    const events = buildTimeline(
      detail(),
      activity({ commits: [commit("late", at(6)), commit("early", at(1))] }),
    )
    expect(kinds(events)).toEqual(["opened", "commit", "commit"])
    expect(events.slice(1).map((event) => (event.kind === "commit" ? event.commit.sha : ""))).toEqual([
      "early",
      "late",
    ])
  })

  test("attaches a thread to the review that started it", () => {
    const root = comment("tc1", at(3), { kind: "review-comment", author: OCTO })
    const events = buildTimeline(
      detail(),
      activity({ comments: [review("rev1", at(3))], threads: [thread("t1", [root])] }),
    )
    const found = events.find((event) => event.kind === "review")
    expect(found?.kind).toBe("review")
    if (found?.kind !== "review") throw new Error("no review event")
    expect(found.threads.map((entry) => entry.id)).toEqual(["t1"])
    expect(kinds(events)).toEqual(["opened", "review"])
  })

  test("a thread answered by another author stays loose", () => {
    const root = comment("tc1", at(3), { kind: "review-comment", author: RIVAL })
    const events = buildTimeline(
      detail(),
      activity({ comments: [review("rev1", at(3))], threads: [thread("t1", [root])] }),
    )
    expect(kinds(events)).toEqual(["opened", "review", "thread"])
  })

  test("a thread started long after the review stays loose", () => {
    const root = comment("tc1", at(5), { kind: "review-comment", author: OCTO })
    const events = buildTimeline(
      detail(),
      activity({ comments: [review("rev1", at(0))], threads: [thread("t1", [root])] }),
    )
    expect(kinds(events)).toEqual(["opened", "review", "thread"])
  })

  test("a thread with no review stays loose and sorts by its first comment", () => {
    const root = comment("tc2", at(4), { kind: "review-comment" })
    const earlier = comment("tc1", at(2), { kind: "review-comment" })
    const events = buildTimeline(
      detail(),
      activity({ threads: [thread("t1", [root, earlier])] }),
    )
    expect(kinds(events)).toEqual(["opened", "thread"])
    const loose = events[1]
    expect(loose?.kind === "thread" ? loose.at : "").toBe(at(2))
  })

  test("an empty activity still has the opened row", () => {
    expect(buildTimeline(detail(), activity())).toHaveLength(1)
  })
})

// --- foldTimeline ----------------------------------------------------------------------------------------------------

describe("foldTimeline", () => {
  const comments = (count: number, start = 1) =>
    Array.from({ length: count }, (_, index) => comment(`c${index}`, at(start + index)))

  test("two adjacent comments stay separate rows", () => {
    const rows = foldTimeline(buildTimeline(detail(), activity({ comments: comments(2) })), "oldest")
    expect(rows.map((row) => row.kind)).toEqual(["event", "event", "event"])
  })

  test("three adjacent comments fold into one group row with counts", () => {
    const rows = foldTimeline(buildTimeline(detail(), activity({ comments: comments(GROUP_MIN) })), "oldest")
    expect(rows.map((row) => row.kind)).toEqual(["event", "group"])
    const group = rows[1]
    if (group?.kind !== "group") throw new Error("no group row")
    expect(group.comments).toBe(3)
    expect(group.authors).toBe(1)
    expect(group.events).toHaveLength(3)
  })

  test("a group counts distinct authors only", () => {
    const events: TimelineEvent[] = [
      { kind: "comment", at: at(1), comment: comment("a", at(1), { author: OCTO }) },
      { kind: "comment", at: at(2), comment: comment("b", at(2), { author: RIVAL }) },
      { kind: "comment", at: at(3), comment: comment("c", at(3), { author: OCTO }) },
      { kind: "comment", at: at(4), comment: comment("d", at(4), { author: null }) },
    ]
    const rows = foldTimeline(events, "oldest")
    const group = rows[0]
    if (group?.kind !== "group") throw new Error("no group row")
    expect(group.authors).toBe(2)
  })

  test("a commit between comments breaks the run", () => {
    const events: TimelineEvent[] = [
      ...comments(2).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item })),
      { kind: "commit", at: at(3), commit: commit("c1", at(3)) },
      ...comments(2, 4).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item })),
    ]
    const rows = foldTimeline(events, "oldest")
    expect(rows.map((row) => row.kind)).toEqual(["event", "event", "event", "event", "event"])
  })

  test("a review between comments breaks the run", () => {
    const events: TimelineEvent[] = [
      ...comments(2).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item })),
      { kind: "review", at: at(3), review: review("r1", at(3)), threads: [] },
      ...comments(2, 4).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item })),
    ]
    expect(foldTimeline(events, "oldest").map((row) => row.kind)).toEqual([
      "event",
      "event",
      "event",
      "event",
      "event",
    ])
  })

  test("two adjacent commits fold into one commits row, a single commit does not", () => {
    const pair = foldTimeline(
      [
        { kind: "commit", at: at(1), commit: commit("a", at(1)) },
        { kind: "commit", at: at(2), commit: commit("b", at(2)) },
      ],
      "oldest",
    )
    expect(pair.map((row) => row.kind)).toEqual(["commits"])
    const single = foldTimeline([{ kind: "commit", at: at(1), commit: commit("a", at(1)) }], "oldest")
    expect(single.map((row) => row.kind)).toEqual(["event"])
    expect(COMMIT_RUN_MIN).toBe(2)
  })

  test("a commits row lists the run in time order", () => {
    const rows = foldTimeline(
      [
        { kind: "commit", at: at(2), commit: commit("b", at(2)) },
        { kind: "commit", at: at(1), commit: commit("a", at(1)) },
      ],
      "oldest",
    )
    const row = rows[0]
    if (row?.kind !== "commits") throw new Error("no commits row")
    expect(row.commits.map((entry) => entry.sha)).toEqual(["a", "b"])
  })

  test("newest reverses the rows and keeps runs adjacent", () => {
    const events: TimelineEvent[] = [
      { kind: "opened", at: at(0), actor: OCTO },
      ...comments(3).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item })),
    ]
    expect(foldTimeline(events, "oldest").map((row) => row.kind)).toEqual(["event", "group"])
    expect(foldTimeline(events, "newest").map((row) => row.kind)).toEqual(["group", "event"])
  })

  test("a folded group keeps the same id under either order", () => {
    const events = comments(4).map((item): TimelineEvent => ({ kind: "comment", at: item.createdAt, comment: item }))
    const oldest = foldTimeline(events, "oldest")[0]
    const newest = foldTimeline(events, "newest")[0]
    if (oldest?.kind !== "group" || newest?.kind !== "group") throw new Error("no group row")
    expect(oldest.id).toBe(newest.id)
  })
})

// --- timelineCounts --------------------------------------------------------------------------------------------------

describe("timelineCounts", () => {
  test("counts conversation comments, thread comments, commits and approvals", () => {
    const counts = timelineCounts(
      activity({
        comments: [
          comment("c1", at(1)),
          comment("c2", at(2)),
          review("r1", at(3), { verdict: "approved" }),
          review("r2", at(4), { verdict: "changes_requested" }),
        ],
        threads: [thread("t1", [comment("tc1", at(5)), comment("tc2", at(6))])],
        commits: [commit("a", at(1)), commit("b", at(2)), commit("c", at(3))],
      }),
    )
    expect(counts).toEqual({ comments: 4, commits: 3, approvals: 1 })
  })

  test("reads zero for an empty activity", () => {
    expect(timelineCounts(activity())).toEqual({ comments: 0, commits: 0, approvals: 0 })
  })
})

// --- isStaleReview ---------------------------------------------------------------------------------------------------

describe("isStaleReview", () => {
  test("a review on another commit is stale", () => {
    expect(isStaleReview(review("r1", at(1), { commitSha: "old1111" }), "head9999")).toBe(true)
  })

  test("a review on the head is not stale", () => {
    expect(isStaleReview(review("r1", at(1), { commitSha: "head9999" }), "head9999")).toBe(false)
  })

  test("a review without a recorded commit is never stale", () => {
    expect(isStaleReview(review("r1", at(1), { commitSha: null }), "head9999")).toBe(false)
    expect(isStaleReview(review("r1", at(1), { commitSha: undefined }), "head9999")).toBe(false)
  })

  test("an unknown head leaves the review as it is", () => {
    expect(isStaleReview(review("r1", at(1), { commitSha: "old1111" }), "")).toBe(false)
  })

  test("a plain comment is never a stale review", () => {
    expect(isStaleReview(comment("c1", at(1), { commitSha: "old1111" }), "head9999")).toBe(false)
  })
})

// --- reviewOutcome and focus -----------------------------------------------------------------------------------------

describe("reviewOutcome", () => {
  test("maps each host verdict to the Timeline's word", () => {
    expect(reviewOutcome(review("r", at(1), { verdict: "approved" }))).toBe("approved")
    expect(reviewOutcome(review("r", at(1), { verdict: "changes_requested" }))).toBe("changes_requested")
    expect(reviewOutcome(review("r", at(1), { verdict: "dismissed" }))).toBe("dismissed")
    expect(reviewOutcome(review("r", at(1), { verdict: "commented" }))).toBe("commented")
    expect(reviewOutcome(review("r", at(1), { verdict: "pending" }))).toBe("commented")
    expect(reviewOutcome(review("r", at(1), { verdict: undefined }))).toBe("commented")
  })
})

describe("timelineFocusMatches", () => {
  const root = comment("tc1", at(3), { kind: "review-comment" })
  const events = buildTimeline(
    detail(),
    activity({
      comments: [comment("c1", at(1)), review("rev1", at(3))],
      threads: [thread("t1", [root])],
    }),
  )
  const event = (kind: TimelineEvent["kind"]) => {
    const found = events.find((entry) => entry.kind === kind)
    if (!found) throw new Error(`no ${kind} event`)
    return found
  }

  test("matches a plain comment by id", () => {
    expect(timelineFocusMatches(event("comment"), { commentId: "c1" })).toBe(true)
    expect(timelineFocusMatches(event("comment"), { commentId: "nope" })).toBe(false)
  })

  test("matches a review by its own id and by a comment in one of its threads", () => {
    expect(timelineFocusMatches(event("review"), { commentId: "rev1" })).toBe(true)
    expect(timelineFocusMatches(event("review"), { commentId: "tc1" })).toBe(true)
  })

  test("matches a review by thread id", () => {
    expect(timelineFocusMatches(event("review"), { threadId: "t1" })).toBe(true)
    expect(timelineFocusMatches(event("review"), { threadId: "other" })).toBe(false)
  })

  test("matches nothing without a target", () => {
    expect(timelineFocusMatches(event("review"), {})).toBe(false)
  })
})

// --- row identity ----------------------------------------------------------------------------------------------------

/** The rows of one activity, folded, as the tab builds them. */
const rowsOf = (overrides: Partial<PrActivity>, order: "newest" | "oldest" = "oldest") =>
  foldTimeline(buildTimeline(detail(), activity(overrides)), order)

describe("timelineRowID", () => {
  test("names the event a row was built from", () => {
    const events = buildTimeline(
      detail({ mergedAt: at(9) }),
      activity({ comments: [comment("c1", at(1)), review("rev1", at(2))] }),
    )
    expect(events.map(timelineRowID)).toEqual([
      "event:opened",
      "event:comment:c1",
      "event:review:rev1",
      "event:merged",
    ])
  })

  test("names commits by sha and loose threads by id", () => {
    const root = comment("tc1", at(2), { kind: "review-comment", author: RIVAL })
    const events = buildTimeline(
      detail(),
      activity({ commits: [commit("abc1234", at(1))], threads: [thread("t9", [root])] }),
    )
    expect(events.map(timelineRowID)).toEqual(["event:opened", "event:commit:abc1234", "event:thread:t9"])
  })

  test("gives every row of a folded list an id", () => {
    const rows = rowsOf(
      {
        commits: [commit("c1", at(1)), commit("c2", at(2))],
        comments: [
          comment("a", at(3)),
          comment("b", at(4)),
          comment("c", at(5)),
          review("r1", at(6)),
        ],
      },
    )
    expect(rows.map((row) => row.id)).toEqual([
      "event:opened",
      "commits:c1",
      "group:a",
      "event:review:r1",
    ])
  })
})

describe("reconcileTimelineRows", () => {
  // Every row used to be a fresh object, so a keyed list disposed and remounted all of them on each activity refresh
  // and a half-typed reply in a thread was lost.
  test("keeps the rows of an unchanged activity", () => {
    const data = {
      commits: [commit("c1", at(1))],
      comments: [comment("c1", at(2)), comment("c2", at(3)), comment("c3", at(4))],
    }
    const first = rowsOf(data, "newest")
    const second = reconcileTimelineRows(first, rowsOf(data, "newest"))
    expect(second).toBe(first)
    expect(first.map((row) => row.id).length).toBeGreaterThan(1)
  })

  test("keeps the rows it can and replaces the one that changed", () => {
    const first = rowsOf({ comments: [comment("c1", at(1))] })
    const second = reconcileTimelineRows(first, rowsOf({ comments: [comment("c1", at(1), { body: "edited" })] }))
    expect(second[0]).toBe(first[0])
    expect(second[1]).not.toBe(first[1])
    const edited = second[1]
    if (edited?.kind !== "event" || edited.event.kind !== "comment") throw new Error("no comment row")
    expect(edited.event.comment.body).toBe("edited")
  })

  test("mounts only the row a new comment brought in", () => {
    const first = rowsOf({ comments: [comment("c1", at(1))] })
    const second = reconcileTimelineRows(first, rowsOf({ comments: [comment("c1", at(1)), comment("c2", at(2))] }))
    expect(second).toHaveLength(3)
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
    expect(second[2]).not.toBe(first[1])
  })

  test("keeps every row object when the order flips", () => {
    const comments = [comment("c1", at(1)), comment("c2", at(2))]
    const first = rowsOf({ comments }, "oldest")
    const flipped = reconcileTimelineRows(first, rowsOf({ comments }, "newest"))
    const originals = new Set<TimelineRow>(first)
    expect(flipped.every((row) => originals.has(row))).toBe(true)
    expect(flipped[0]).toBe(first[first.length - 1])
  })

  test("never hands one previous row to two rows", () => {
    const row: TimelineRow = {
      kind: "event",
      id: "event:opened",
      event: { kind: "opened", at: at(0), actor: OCTO },
    }
    const merged = reconcileTimelineRows([row], [{ ...row }, { ...row }])
    expect(merged[0]).toBe(row)
    expect(merged[1]).not.toBe(row)
  })

  test("starts from a copy when there was nothing before", () => {
    const next = rowsOf({})
    expect(reconcileTimelineRows([], next)).toBe(next)
  })
})

// --- composer drafts -------------------------------------------------------------------------------------------------

const pendingComment = (id: string, body = `note ${id}`): ReviewDraftComment => ({
  id,
  path: "src/widget.ts",
  line: 12,
  side: "RIGHT",
  body,
})

describe("submittableComments", () => {
  test("drops the pending comments without words in them", () => {
    const kept = submittableComments([pendingComment("a"), pendingComment("b", "   "), pendingComment("c", "")])
    expect(kept.map((entry) => entry.id)).toEqual(["a"])
  })

  test("keeps words that only have surrounding space", () => {
    expect(submittableComments([pendingComment("a", "  needs a test  ")])[0]?.body).toBe("  needs a test  ")
  })
})

describe("savedCommentBody", () => {
  test("refuses to empty a pending comment", () => {
    expect(savedCommentBody("")).toBeNull()
    expect(savedCommentBody("   \n ")).toBeNull()
  })

  test("trims what it saves", () => {
    expect(savedCommentBody("  needs a test  ")).toBe("needs a test")
  })
})

describe("settleReview", () => {
  test("drops exactly the comments that were sent", () => {
    expect(
      settleReview({ comments: [pendingComment("a"), pendingComment("b")], body: "summary" }, ["a", "b"], "summary"),
    ).toEqual({ remove: ["a", "b"], clearBody: true, clearAll: true })
  })

  test("keeps a line comment added while the review was in flight", () => {
    const settlement = settleReview(
      { comments: [pendingComment("a"), pendingComment("late")], body: "summary" },
      ["a"],
      "summary",
    )
    expect(settlement.remove).toEqual(["a"])
    expect(settlement.clearBody).toBe(true)
    expect(settlement.clearAll).toBe(false)
  })

  test("keeps a summary rewritten while the review was in flight", () => {
    const settlement = settleReview({ comments: [], body: "new words" }, [], "sent words")
    expect(settlement).toEqual({ remove: [], clearBody: false, clearAll: false })
  })

  test("drops a summary-only review once it is sent", () => {
    expect(settleReview({ comments: [], body: "summary" }, [], "summary")).toEqual({
      remove: [],
      clearBody: true,
      clearAll: true,
    })
  })

  test("drops an empty draft", () => {
    expect(settleReview({ comments: [], body: "" }, [], "")).toEqual({ remove: [], clearBody: true, clearAll: true })
  })
})
