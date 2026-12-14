import type { MountedSession, SessionScreen } from "@opencode/plugin/gui"
import type { Drafts } from "../drafts"
import type { PrStore } from "../state"
import type { HandoffKind, PrDetail, PrKey } from "../../types"

/** What every view of this plugin's panel receives. Never destructure props: they are reactive getters. */
export interface ViewProps {
  readonly store: PrStore
  readonly drafts: Drafts
  /** The session whose side panel shows the view. */
  readonly session: MountedSession
  readonly screen: SessionScreen
}

/** The pull request tab. */
export interface DetailProps extends ViewProps {
  readonly prKey: PrKey
}

/** The detail panel's tabs, in T3 Code's order (its Guide tab is not built). */
export type DetailTab = "summary" | "timeline" | "code"

/** Where to go inside the detail panel. */
export interface DetailFocus {
  tab: DetailTab
  /** Open the Summary tab's Checks section. */
  checks?: boolean
  /** Scroll to a comment or review thread (GraphQL node id). */
  commentId?: string
  threadId?: string
  /** Scroll the Code tab to a file and line. */
  path?: string
  line?: number
  /** Which side `line` is on: LEFT = old file (deleted lines), RIGHT = new file. Default RIGHT. */
  side?: "LEFT" | "RIGHT"
  /** Narrow the Code tab to one commit (sha). */
  commit?: string
  /** Open the floating composer in this mode. Works with any `tab`. */
  composer?: "comment" | "review"
}

/** A review comment, thread or failing check handed to the agent. */
export interface Finding {
  path?: string | null
  line?: number | null
  author?: string | null
  body: string
  url?: string | null
}

/** Agent hand-offs the detail shell gives its tabs. */
export interface DetailActions {
  /** Whether a hand-off can run now (false while one is being prepared). */
  readonly ready: boolean
  /** Quotes text into this session's composer ("Add to chat"). */
  addToChat(text: string): void
  /** "Fix" on one comment or thread: puts the fix prompt in this session's composer. */
  fixFinding(finding: Finding): void
  /** "Fix" on a failing check. */
  fixCheck(checkName: string): void
  /** Ask a question, Explain, Fix findings, Resolve conflicts. */
  handoff(kind: Extract<HandoffKind, "ask" | "explain" | "fix-findings" | "resolve-conflicts">): void
}

/** What the Summary, Timeline and Code tabs and the composer receive. */
export interface DetailTabProps extends DetailProps {
  /** Loaded detail. Reactive. */
  readonly detail: PrDetail
  /** This tab is the selected one. Reactive. Load heavy data only when true. */
  readonly visible: boolean
  /** The last navigation request aimed at this tab, or undefined. Reactive. */
  readonly focus: DetailFocus | undefined
  /** Switches tab and scrolls. */
  go(focus: DetailFocus): void
  /** Refetches detail, checks and activity from GitHub. */
  refresh(): void
  readonly act: DetailActions
}
