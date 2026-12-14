import { For, Show, createEffect, createMemo, createSignal, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { Actor, PrComment, PrCommit, ReviewThread } from "../../types"
import { keyString } from "../../key"
import { shortSha } from "../format"
import { Empty, ErrorNote, RelativeTime, Skeleton, StateIcon } from "../parts"
import type { definition } from "../definition"
import { CommentCard, ThreadCard } from "./comment-card"
import type { DetailTabProps } from "./types"
import {
  buildTimeline,
  foldTimeline,
  isStaleReview,
  reconcileTimelineRows,
  reviewOutcome,
  timelineCounts,
  timelineFocusMatches,
  type ReviewOutcome,
  type TimelineEvent,
  type TimelineRow,
} from "./timeline-model"

/**
 * The pull request's conversation, newest or oldest first: the six event kinds T3 Code draws, with runs of comments and
 * commits folded, plus deep links from the rest of the panel. Activity is read only while this tab is visible.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestTimelineTab.tsx
 */

/** Group and commit-run disclosure is remembered for this app run only, per session and pull request (T3 Code). */
const disclosures = new Map<string, Map<string, boolean>>()

/** The icon a review verdict shows in the row's marker column. */
function verdictIcon(outcome: ReviewOutcome): "circle-check" | "circle-x" | "circle-ban-sign" | "comment" {
  switch (outcome) {
    case "approved":
      return "circle-check"
    case "changes_requested":
      return "circle-x"
    case "dismissed":
      return "circle-ban-sign"
    case "commented":
      return "comment"
  }
}

/** The i18n key of the lower-case word T3 Code prints after a reviewer's name. */
function verdictKey(outcome: ReviewOutcome): string {
  return `timeline.verdict.${outcome}`
}

/** A row's marker: an avatar for a person, an icon for the rest. Decorative: the row's own text says the same. */
function Marker(props: { children: JSX.Element; muted?: boolean }): JSX.Element {
  return (
    <span class="oprs-timeline-marker" classList={{ "oprs-timeline-marker-muted": props.muted }} aria-hidden="true">
      {props.children}
    </span>
  )
}

/** A person's login in the row's text, as T3 Code's `ActorName` prints it (the marker carries the avatar or glyph). */
function ActorName(props: { actor: Actor | null }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return <span class="oprs-timeline-actor">{props.actor?.login ?? ctx.t("common.ghost")}</span>
}

/** `<author> opened this pull request` (T3 Code's event title for the synthetic `opened` row). */
function OpenedRow(props: { actor: Actor | null; at: string }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="oprs-timeline-row">
      <Marker>
        <StateIcon state="open" size="small" />
      </Marker>
      <p class="oprs-timeline-life">
        <ActorName actor={props.actor} />{" "}
        <span class="oprs-timeline-life-text">{ctx.t("timeline.opened")}</span>
      </p>
      <div class="oprs-timeline-meta">
        <RelativeTime time={props.at} />
      </div>
    </div>
  )
}

/** `Merged` or `Closed`: T3 Code gives these rows no actor. */
function LifecycleRow(props: { kind: "merged" | "closed"; at: string }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="oprs-timeline-row">
      <Marker>
        <StateIcon state={props.kind} size="small" />
      </Marker>
      <p class="oprs-timeline-life">
        <span class="oprs-timeline-life-text oprs-timeline-life-label">
          {ctx.t(props.kind === "merged" ? "timeline.merged" : "timeline.closed")}
        </span>
      </p>
      <div class="oprs-timeline-meta">
        <RelativeTime time={props.at} />
      </div>
    </div>
  )
}

/** One commit: short sha, headline, author and time. A plain click opens the Code tab; a modifier click the host. */
function CommitRow(props: { commit: PrCommit; onOpen: (commit: PrCommit, event: MouseEvent) => void }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const label = () => ctx.t("timeline.commit.open", { sha: shortSha(props.commit.sha) })
  return (
    <button
      type="button"
      class="oprs-timeline-row oprs-timeline-commit"
      aria-label={label()}
      title={label()}
      onClick={(event) => props.onOpen(props.commit, event)}
      onAuxClick={(event) => {
        if (event.button !== 1) return
        event.preventDefault()
        ctx.system.openExternal(props.commit.url)
      }}
    >
      <Marker>
        <ctx.ui.Icon name="branch" size="small" />
      </Marker>
      <span class="oprs-timeline-commit-body">
        <span class="oprs-timeline-commit-head oprs-truncate">
          {props.commit.headline.trim() === "" ? ctx.t("timeline.commit.untitled") : props.commit.headline}
        </span>
        <span class="oprs-timeline-meta">
          <span class="oprs-mono">{shortSha(props.commit.sha)}</span>
          <Show when={props.commit.author}>
            {(author) => (
              <>
                <span class="oprs-timeline-dot">·</span>
                <span class="oprs-actor-login">{author().login}</span>
              </>
            )}
          </Show>
          <span class="oprs-timeline-dot">·</span>
          <RelativeTime time={props.commit.committedAt} />
        </span>
      </span>
    </button>
  )
}

/** A run of adjacent commits as one collapsible row; open by default so history reads as it does in T3 Code. */
function CommitsRow(props: {
  commits: PrCommit[]
  open: boolean
  onToggle: () => void
  onOpen: (commit: PrCommit, event: MouseEvent) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const toggleLabel = () => ctx.t(props.open ? "timeline.commits.collapse" : "timeline.commits.expand")
  return (
    <div class="oprs-timeline-fold">
      <button
        type="button"
        class="oprs-timeline-row oprs-timeline-fold-head"
        aria-expanded={props.open}
        aria-label={toggleLabel()}
        title={toggleLabel()}
        onClick={() => props.onToggle()}
      >
        <Marker>
          <ctx.ui.Icon name="branch" size="small" />
        </Marker>
        <span class="oprs-timeline-fold-title">{ctx.plural("timeline.commits", props.commits.length)}</span>
        <span class="oprs-timeline-chevron" classList={{ "oprs-timeline-chevron-open": props.open }}>
          <ctx.ui.Icon name="chevron-down" size="small" />
        </span>
      </button>
      <Show when={props.open}>
        <div class="oprs-timeline-fold-body">
          <For each={props.commits}>
            {(commit) => <CommitRow commit={commit} onOpen={props.onOpen} />}
          </For>
        </div>
      </Show>
    </div>
  )
}

/** `CommentCard` with the tab props forwarded without copying away their reactivity. */
function TimelineComment(props: { base: DetailTabProps; comment: PrComment; compact?: boolean }): JSX.Element {
  return (
    <CommentCard
      store={props.base.store}
      drafts={props.base.drafts}
      session={props.base.session}
      screen={props.base.screen}
      prKey={props.base.prKey}
      detail={props.base.detail}
      visible={props.base.visible}
      focus={props.base.focus}
      go={(focus) => props.base.go(focus)}
      refresh={() => props.base.refresh()}
      act={props.base.act}
      comment={props.comment}
      compact={props.compact}
    />
  )
}

/** `ThreadCard` with the tab props forwarded without copying away their reactivity. */
function TimelineThread(props: { base: DetailTabProps; thread: ReviewThread }): JSX.Element {
  return (
    <ThreadCard
      store={props.base.store}
      drafts={props.base.drafts}
      session={props.base.session}
      screen={props.base.screen}
      prKey={props.base.prKey}
      detail={props.base.detail}
      visible={props.base.visible}
      focus={props.base.focus}
      go={(focus) => props.base.go(focus)}
      refresh={() => props.base.refresh()}
      act={props.base.act}
      thread={props.thread}
      defaultCollapsed={props.thread.isResolved}
    />
  )
}

/** A run of adjacent plain comments, folded into "N comments / N authors · time" until expanded (T3 Code). */
function GroupRow(props: {
  row: Extract<TimelineRow, { kind: "group" }>
  base: DetailTabProps
  open: boolean
  onToggle: (id: string, open: boolean) => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const first = () => props.row.events[0]
  const toggleLabel = () => ctx.t(props.open ? "timeline.group.collapse" : "timeline.group.expand")
  return (
    <div class="oprs-timeline-fold">
      <button
        type="button"
        class="oprs-timeline-row oprs-timeline-fold-head"
        classList={{ "oprs-timeline-fold-closed": !props.open }}
        aria-expanded={props.open}
        aria-label={toggleLabel()}
        title={toggleLabel()}
        onClick={() => props.onToggle(props.row.id, !props.open)}
      >
        <Marker muted={!props.open}>
          <ctx.ui.Icon name="comment" size="small" />
        </Marker>
        <span class="oprs-timeline-fold-text">
          <span class="oprs-timeline-fold-title">{ctx.plural("timeline.group.comments", props.row.comments)}</span>
          <span class="oprs-timeline-meta">
            {ctx.plural("timeline.group.authors", props.row.authors)}
            <span class="oprs-timeline-dot">·</span>
            <Show when={first()}>{(event) => <RelativeTime time={event().at} />}</Show>
          </span>
        </span>
        <span class="oprs-timeline-chevron" classList={{ "oprs-timeline-chevron-open": props.open }}>
          <ctx.ui.Icon name="chevron-down" size="small" />
        </span>
      </button>
      <Show when={props.open}>
        <div class="oprs-timeline-fold-body">
          <For each={props.row.events}>
            {(event) => (
              <Show when={event.kind === "comment" ? event : undefined}>
                {(commentEvent) => <TimelineComment base={props.base} comment={commentEvent().comment} />}
              </Show>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

/** A review: the author with its lower-case verdict, the body, then the threads the review started. */
function ReviewRow(props: { event: Extract<TimelineEvent, { kind: "review" }>; base: DetailTabProps }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const outcome = () => reviewOutcome(props.event.review)
  const stale = () => isStaleReview(props.event.review, props.base.detail.headSha)
  const verdict = () => (
    <span
      class="oprs-timeline-verdict"
      classList={{ "oprs-timeline-dim": stale() }}
      data-oprs-timeline-verdict={outcome()}
    >
      {ctx.t(verdictKey(outcome()))}
    </span>
  )
  return (
    <div class="oprs-timeline-fold">
      <div class="oprs-timeline-row">
        <Marker>
          <ctx.ui.Icon name={verdictIcon(outcome())} size="small" />
        </Marker>
        <p class="oprs-timeline-life">
          <ActorName actor={props.event.review.author} />
          {outcome() === "dismissed" ? null : " "}
          <Show when={stale()} fallback={verdict()}>
            <ctx.ui.Tooltip value={ctx.t("timeline.verdict.stale")}>{verdict()}</ctx.ui.Tooltip>
          </Show>
        </p>
        <div class="oprs-timeline-meta">
          <RelativeTime time={props.event.at} />
        </div>
      </div>
      <Show when={props.event.review.body.trim() !== ""}>
        <div class="oprs-timeline-review-body">
          <TimelineComment base={props.base} comment={props.event.review} compact />
        </div>
      </Show>
      <Show when={props.event.threads.length > 0}>
        <div class="oprs-timeline-threads">
          <For each={props.event.threads}>{(thread) => <TimelineThread base={props.base} thread={thread} />}</For>
        </div>
      </Show>
    </div>
  )
}

/** A thread no loaded review claimed, drawn on its own. */
function LooseThreadRow(props: {
  event: Extract<TimelineEvent, { kind: "thread" }>
  base: DetailTabProps
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <div class="oprs-timeline-row oprs-timeline-loose">
      <Marker>
        <ctx.ui.Icon name="comment" size="small" />
      </Marker>
      <div class="oprs-timeline-threads">
        <TimelineThread base={props.base} thread={props.event.thread} />
      </div>
    </div>
  )
}

/** One row, narrowed by the model's event or fold kind. */
function Row(props: {
  row: TimelineRow
  base: DetailTabProps
  open: boolean
  onToggle: (id: string, open: boolean) => void
  onOpen: (commit: PrCommit, event: MouseEvent) => void
}): JSX.Element {
  const row = props.row
  if (row.kind === "group") {
    return <GroupRow row={row} base={props.base} open={props.open} onToggle={props.onToggle} />
  }
  if (row.kind === "commits") {
    return (
      <CommitsRow
        commits={row.commits}
        open={props.open}
        onToggle={() => props.onToggle(row.id, !props.open)}
        onOpen={props.onOpen}
      />
    )
  }
  const event = row.event
  switch (event.kind) {
    case "opened":
      return <OpenedRow actor={event.actor} at={event.at} />
    case "merged":
      return <LifecycleRow kind="merged" at={event.at} />
    case "closed":
      return <LifecycleRow kind="closed" at={event.at} />
    case "commit":
      return <CommitRow commit={event.commit} onOpen={props.onOpen} />
    case "comment":
      return (
        <div class="oprs-timeline-row oprs-timeline-loose oprs-timeline-card-row">
          <TimelineComment base={props.base} comment={event.comment} />
        </div>
      )
    case "review":
      return <ReviewRow event={event} base={props.base} />
    case "thread":
      return <LooseThreadRow event={event} base={props.base} />
  }
}

/** The Timeline tab: its top bar with counts and ordering, then the folded conversation. */
export function TimelineTab(props: DetailTabProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [order, setOrder] = createSignal<"newest" | "oldest">("newest")
  const [version, setVersion] = createSignal(0)
  const activity = props.store.use(
    () => props.session,
    "prActivity",
    () => (props.visible ? { key: props.prKey } : undefined),
  )

  // The rows are rebuilt on every activity refresh, but a row whose content did not change keeps its object, so the
  // cards hold their state (a half-typed reply, a thread the reader expanded) instead of remounting.
  let shownRows: TimelineRow[] = []
  const rows = createMemo(() => {
    const data = activity().data
    const next = data ? foldTimeline(buildTimeline(props.detail, data), order()) : []
    shownRows = reconcileTimelineRows(shownRows, next)
    return shownRows
  })
  const counts = createMemo(() => {
    const data = activity().data
    return data ? timelineCounts(data) : null
  })

  /** "3 comments · 12 commits · 1 approval", joined so a narrow panel wraps between figures. */
  const countsLine = () => {
    const figures = counts()
    if (!figures) return ""
    return [
      ctx.plural("timeline.counts.comments", figures.comments),
      ctx.plural("timeline.counts.commits", figures.commits),
      ctx.plural("timeline.counts.approvals", figures.approvals),
    ].join(ctx.t("timeline.counts.separator"))
  }

  const scopeKey = () => `${props.session.key}:${keyString(props.prKey)}`
  const savedOpen = (id: string): boolean | undefined => {
    version()
    return disclosures.get(scopeKey())?.get(id)
  }
  const rememberOpen = (id: string, open: boolean) => {
    const saved = disclosures.get(scopeKey()) ?? new Map<string, boolean>()
    saved.set(id, open)
    disclosures.set(scopeKey(), saved)
    setVersion(version() + 1)
  }

  const focus = () => {
    const target = props.focus
    if (!target || target.tab !== "timeline") return undefined
    if (!target.commentId && !target.threadId) return undefined
    return { commentId: target.commentId, threadId: target.threadId }
  }
  const rowMatchesFocus = (row: TimelineRow): boolean => {
    const target = focus()
    if (!target) return false
    if (row.kind === "event") return timelineFocusMatches(row.event, target)
    if (row.kind === "group") return row.events.some((event) => timelineFocusMatches(event, target))
    return false
  }
  const isOpen = (row: TimelineRow): boolean => {
    if (row.kind === "group") return savedOpen(row.id) ?? rowMatchesFocus(row)
    if (row.kind === "commits") return savedOpen(row.id) ?? true
    return false
  }

  const openCommit = (commit: PrCommit, event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault()
      ctx.system.openExternal(commit.url)
      return
    }
    props.go({ tab: "code", commit: commit.sha })
  }

  let scroller: HTMLDivElement | undefined
  let shown = ""
  createEffect(() => {
    const target = focus()
    const marker = target ? `${target.commentId ?? ""}|${target.threadId ?? ""}` : ""
    if (marker === "") {
      shown = ""
      return
    }
    if (marker === shown || !activity().data || rows().length === 0) return
    shown = marker
    // A folded group holding the target opens, so the linked comment is on screen rather than hidden behind a summary.
    for (const row of rows()) {
      if (row.kind === "group" && rowMatchesFocus(row) && savedOpen(row.id) !== true) rememberOpen(row.id, true)
    }
    queueMicrotask(() => {
      const node = scroller?.querySelector<HTMLElement>('[data-oprs-timeline-target="true"]')
      node?.scrollIntoView({ block: "center" })
    })
  })

  const focusMissing = () => {
    const target = focus()
    return target !== undefined && !rows().some(rowMatchesFocus)
  }

  return (
    <div class="oprs-timeline-tab">
      <div class="oprs-subhead oprs-timeline-bar">
        <p class="oprs-timeline-counts oprs-meta">{countsLine()}</p>
        <ctx.ui.Tooltip value={ctx.t("timeline.order.label")}>
          <ctx.ui.Button
            variant="ghost"
            size="small"
            icon="sort"
            onClick={() => setOrder(order() === "newest" ? "oldest" : "newest")}
          >
            {order() === "newest" ? ctx.t("timeline.order.newest") : ctx.t("timeline.order.oldest")}
          </ctx.ui.Button>
        </ctx.ui.Tooltip>
      </div>
      <Show when={activity().data?.truncated}>
        <div class="oprs-timeline-banner">
          <span class="oprs-timeline-banner-text">
            {ctx.plural("timeline.truncated", activity().data?.comments.length ?? 0)}
          </span>
          <ctx.ui.Button
            variant="ghost"
            size="small"
            icon="outline-share"
            onClick={() => ctx.system.openExternal(props.detail.url)}
          >
            {ctx.t("common.openOnGitHub")}
          </ctx.ui.Button>
        </div>
      </Show>
      <div class="oprs-timeline-scroll" ref={(element) => (scroller = element)}>
        <Show
          when={activity().data}
          fallback={
            <Show
              when={activity().error}
              fallback={<Skeleton rows={6} variant="detail" />}
            >
              {(error) => <ErrorNote error={error()} onRetry={() => props.refresh()} />}
            </Show>
          }
        >
          <Show
            when={rows().length > 0}
            fallback={
              <Empty
                icon={<ctx.ui.Icon name="comment" size="normal" />}
                title={ctx.t("timeline.empty.title")}
                description={ctx.t("timeline.empty.description")}
              />
            }
          >
            <Show when={focusMissing()}>
              <p class="oprs-timeline-focus-missing" role="status">
                {ctx.t("timeline.focusMissing")}
              </p>
            </Show>
            <div class="oprs-timeline-list">
              <For each={rows()}>
                {(row) => (
                  <div
                    class="oprs-timeline-row-wrap"
                    classList={{ "oprs-timeline-target": rowMatchesFocus(row) }}
                    data-oprs-timeline-target={rowMatchesFocus(row) ? "true" : undefined}
                  >
                    <Row
                      row={row}
                      base={props}
                      open={isOpen(row)}
                      onToggle={rememberOpen}
                      onOpen={openCommit}
                    />
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}
