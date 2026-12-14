import { Rpc } from "@opencode/plugin/rpc"
import type {
  Candidate,
  CheckoutMode,
  CheckoutResult,
  ChecksSummary,
  HandoffInput,
  HandoffResult,
  LinkedSession,
  PrActivity,
  PrDetail,
  PrDiff,
  PrKey,
  PrListPage,
  PrListQuery,
  PrSummary,
  ReactionContent,
  RunActionInput,
  RunActionResult,
  SessionLinks,
  Status,
  SubmitReviewInput,
  WatchUntil,
} from "./types"

/**
 * Every RPC method: its input and output. The server part implements this table and the GUI part calls it through
 * `gui/api.ts`. The JSON Schemas below only say "an object"; this table is the real contract.
 */
export interface Methods {
  // --- availability -------------------------------------------------------------------------------------------------
  /** Repository, branch and sign-in state for a directory. Never fails. */
  status: { input: { directory: string }; output: Status }

  // --- session links ------------------------------------------------------------------------------------------------
  linksGet: { input: { sessionID: string }; output: SessionLinks }
  /** Links from what the user typed: a URL, `123`, `#123`, or a checkout command such as `gh pr checkout 123`. */
  linksAdd: { input: { sessionID: string; text: string }; output: SessionLinks }
  /** Links a known pull request. */
  linksLink: { input: { sessionID: string; key: PrKey; url?: string }; output: SessionLinks }
  linksUnlink: { input: { sessionID: string; key: PrKey }; output: SessionLinks }
  /** Re-reads every linked pull request's snapshot now. */
  linksRefresh: { input: { sessionID: string }; output: SessionLinks }
  /** Sessions a pull request is linked to. */
  linksSessions: { input: { key: PrKey }; output: { sessions: LinkedSession[] } }
  watchStart: { input: { sessionID: string; key: PrKey; until?: WatchUntil }; output: SessionLinks }
  watchStop: { input: { sessionID: string; key: PrKey }; output: SessionLinks }

  // --- reads --------------------------------------------------------------------------------------------------------
  /** Resolves what the user typed to a pull request, without linking it. */
  prResolve: { input: { directory: string; text: string }; output: PrSummary }
  prDetail: { input: { key: PrKey; fresh?: boolean }; output: PrDetail }
  prActivity: { input: { key: PrKey; fresh?: boolean }; output: PrActivity }
  prChecks: { input: { key: PrKey; fresh?: boolean }; output: ChecksSummary }
  /** `commit` narrows the diff to one commit. */
  prDiff: { input: { key: PrKey; commit?: string | null; fresh?: boolean }; output: PrDiff }
  prList: { input: { directory: string; query: PrListQuery; fresh?: boolean }; output: PrListPage }
  labelCandidates: { input: { key: PrKey; search?: string }; output: { candidates: Candidate[] } }
  reviewerCandidates: { input: { key: PrKey; search?: string }; output: { candidates: Candidate[] } }

  // --- writes -------------------------------------------------------------------------------------------------------
  prRunAction: { input: RunActionInput; output: RunActionResult }
  prUpdate: { input: { key: PrKey; title?: string; body?: string; maintainerCanModify?: boolean }; output: { ok: true } }
  prComment: { input: { key: PrKey; body: string }; output: { ok: true } }
  prUpdateComment: {
    input: { key: PrKey; commentId: string; kind: "issue" | "review" | "review-comment"; body: string }
    output: { ok: true }
  }
  prReplyToThread: { input: { key: PrKey; threadId: string; body: string }; output: { ok: true } }
  prResolveThread: { input: { key: PrKey; threadId: string; resolved: boolean }; output: { ok: true } }
  prSubmitReview: { input: SubmitReviewInput; output: { ok: true } }
  prSetReaction: { input: { key: PrKey; subjectId: string; content: ReactionContent; on: boolean }; output: { ok: true } }
  /** `labels` is the full wanted set of label names. */
  prSetLabels: { input: { key: PrKey; labels: string[] }; output: { ok: true } }
  /** `add` and `remove` hold reviewer candidate ids. */
  prRequestReviewers: {
    input: { key: PrKey; add: { id: string; kind: "user" | "team" }[]; remove: { id: string; kind: "user" | "team" }[] }
    output: { ok: true }
  }
  prSetViewed: { input: { key: PrKey; paths: string[]; viewed: boolean }; output: { ok: true } }

  // --- local work ---------------------------------------------------------------------------------------------------
  /** Checks the pull request out in `directory` (local) or in a new worktree of it. Does not create a session. */
  prCheckout: { input: { directory: string; key: PrKey; mode: CheckoutMode }; output: CheckoutResult }
  /** Builds the prompt for an agent hand-off. Reads the pull request as needed. */
  prHandoff: { input: HandoffInput; output: HandoffResult }
}

export type MethodName = keyof Methods
export type MethodInput<K extends MethodName> = Methods[K]["input"]
export type MethodOutput<K extends MethodName> = Methods[K]["output"]

/** Typed errors every method may fail with. `message` is safe to show. */
export type FailureType =
  | "not_found"
  | "not_authenticated"
  | "no_repository"
  | "rate_limited"
  | "invalid_input"
  /** The head moved since the caller read it. */
  | "stale_head"
  /** The host refused: no permission, checks required, conflicts and so on. `message` is the host's. */
  | "refused"
  | "failed"

/** Events the server part emits so windows refresh. */
export interface Events {
  /** A session's links changed (linked, unlinked, snapshot synced, watch changed). */
  links: { sessionID: string }
  /** A pull request changed through this plugin or a sync saw it change. */
  pr: { host: string; repository: string; number: number }
}

const anyObject = { type: "object", additionalProperties: true } as const
const failure = { type: "object", additionalProperties: true } as const
const errors = {
  not_found: failure,
  not_authenticated: failure,
  no_repository: failure,
  rate_limited: failure,
  invalid_input: failure,
  stale_head: failure,
  refused: failure,
  failed: failure,
} as const

const method = { input: anyObject, output: anyObject, errors } as const

const names = [
  "status",
  "linksGet",
  "linksAdd",
  "linksLink",
  "linksUnlink",
  "linksRefresh",
  "linksSessions",
  "watchStart",
  "watchStop",
  "prResolve",
  "prDetail",
  "prActivity",
  "prChecks",
  "prDiff",
  "prList",
  "labelCandidates",
  "reviewerCandidates",
  "prRunAction",
  "prUpdate",
  "prComment",
  "prUpdateComment",
  "prReplyToThread",
  "prResolveThread",
  "prSubmitReview",
  "prSetReaction",
  "prSetLabels",
  "prRequestReviewers",
  "prSetViewed",
  "prCheckout",
  "prHandoff",
] as const satisfies readonly MethodName[]

// Fails to compile when a method is missing from `names`.
type Missing = Exclude<MethodName, (typeof names)[number]>
const complete: Missing extends never ? true : never = true
void complete

export const METHOD_NAMES: readonly MethodName[] = names

export const PLUGIN_ID = "pull-requests"

export const PullRequests = Rpc.define({
  id: PLUGIN_ID,
  methods: Object.fromEntries(names.map((name) => [name, method])) as { readonly [K in MethodName]: typeof method },
  events: {
    links: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
    },
    pr: {
      schema: {
        type: "object",
        properties: { host: { type: "string" }, repository: { type: "string" }, number: { type: "number" } },
        required: ["host", "repository", "number"],
        additionalProperties: false,
      },
    },
  },
})
