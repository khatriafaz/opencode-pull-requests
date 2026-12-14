import { For, Show, Switch, Match, createMemo, createSignal, type JSX } from "solid-js"
import { usePlugin, type MountedSession, type UiMenuEntry } from "@opencode/plugin/gui"
import type { PrLink, RepoRef, SessionLinks, Unavailable } from "../types"
import type { PrStore } from "./state"
import { LINKS_POLL_MS } from "./state"
import type { ViewProps } from "./detail/types"
import type { definition } from "./definition"
import {
  ActorLabel,
  ChecksIcon,
  Chip,
  DiffStat,
  Empty,
  ErrorNote,
  RelativeTime,
  ReviewIcon,
  Skeleton,
  StateIcon,
} from "./parts"
import { ago, sourceKey } from "./format"
import { openPr } from "./nav"
import { openLinkDialog } from "./link-dialog"
import { linkChecks, linkDisplayState, linkState, openCount, rowsWithDepth, showsRepository } from "./linked-logic"

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/ThreadPullRequestsPanel.tsx
 * The Linked items tab: every pull request linked to the session, in server order, with the chain indent and one row
 * menu of per-link actions. The header row names the repository, counts the links and holds refresh and link; the footer
 * only reports the counts.
 */
export function LinkedItemsView(props: ViewProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const links = props.store.use(() => props.session, "linksGet", () => ({ sessionID: props.session.id }), {
    pollMs: LINKS_POLL_MS,
  })
  const status = props.store.use(() => props.session, "status", () => ({ directory: props.session.directory }))
  const [refreshing, setRefreshing] = createSignal(false)

  const snapshot = (): SessionLinks | undefined => links().data
  const visible = (): PrLink[] => snapshot()?.links ?? []
  const rows = createMemo(() => rowsWithDepth(visible()))
  const openTotal = () => openCount(visible())
  const syncedAt = () => snapshot()?.syncedAt ?? null

  const reload = () => {
    void props.store.load(props.session, "linksGet", { sessionID: props.session.id }, { fresh: true })
    // The notice this retries explains the *host* read, so its own state has to be re-read too, or a recovered GitHub
    // connection leaves the red block on screen.
    void props.store.load(props.session, "status", { directory: props.session.directory }, { fresh: true })
  }

  const refresh = async () => {
    setRefreshing(true)
    try {
      await props.store.mutate(
        props.session,
        "linksRefresh",
        { sessionID: props.session.id },
        { success: ctx.t("linked.toast.refreshed") },
      )
    } finally {
      setRefreshing(false)
    }
  }

  const openDialog = () => openLinkDialog(ctx, props.store, props.session)

  /** The copy that explains why the panel cannot read the host, while its stored links still draw. */
  const unavailable = (): { type: string; message: string } | undefined => {
    const data = status().data
    if (!data?.unavailable) return undefined
    return { type: failureType(data.unavailable), message: data.message ?? "" }
  }

  return (
    <div class="oprs-linked-view">
      <header class="oprs-head">
        <span class="oprs-head-title">{snapshot()?.repo?.repository ?? ctx.t("linked.head.title")}</span>
        <Show when={snapshot()}>
          <Chip>{`${visible().length}`}</Chip>
        </Show>
        <span class="oprs-head-actions">
          <ui.Tooltip value={ctx.t("linked.footer.refresh")}>
            <ui.IconButton
              icon="refresh"
              label={ctx.t("linked.footer.refresh")}
              variant="ghost-muted"
              size="normal"
              busy={refreshing()}
              onClick={() => void refresh()}
            />
          </ui.Tooltip>
          <ui.Tooltip value={ctx.t("linked.footer.link")}>
            <ui.IconButton
              icon="plus"
              label={ctx.t("linked.footer.link")}
              variant="ghost-muted"
              size="normal"
              onClick={openDialog}
            />
          </ui.Tooltip>
        </span>
      </header>
      <Show when={unavailable()}>
        {(failure) => (
          <div class="oprs-linked-notice">
            <ErrorNote error={failure()} onRetry={() => void reload()} compact />
          </div>
        )}
      </Show>
      <Show when={snapshot() ? links().error : undefined}>
        {(failure) => (
          <div class="oprs-linked-notice">
            <ErrorNote error={failure()} onRetry={() => void reload()} compact />
          </div>
        )}
      </Show>

      <Switch>
        <Match when={!snapshot() && !links().error}>
          <div class="oprs-linked-scroll">
            <Skeleton rows={4} />
          </div>
        </Match>
        <Match when={snapshot() ? undefined : links().error}>
          {(failure) => (
            <div class="oprs-linked-scroll">
              <ErrorNote error={failure()} onRetry={() => void reload()} />
            </div>
          )}
        </Match>
        <Match when={visible().length === 0}>
          <div class="oprs-linked-empty">
            <Empty
              icon={<ui.Icon name="link" size="normal" />}
              title={ctx.t("linked.empty.title")}
              description={ctx.t("linked.empty.description")}
              action={
                <ui.Button variant="neutral" size="normal" icon="plus" onClick={openDialog}>
                  {ctx.t("linked.empty.action")}
                </ui.Button>
              }
            />
          </div>
        </Match>
        <Match when={true}>
          <div class="oprs-linked-scroll">
            <For each={rows()}>
              {(row) => (
                <LinkRow
                  link={row.link}
                  depth={row.depth}
                  store={props.store}
                  session={props.session}
                  repo={snapshot()?.repo ?? null}
                />
              )}
            </For>
          </div>
          <footer class="oprs-footer oprs-linked-footer">
            <span class="oprs-linked-footer-count">
              <span>{ctx.plural("linked.footer.open", openTotal())}</span>
              <span class="oprs-linked-dot" aria-hidden="true">
                ·
              </span>
              <span>{ctx.plural("linked.footer.linked", visible().length)}</span>
              <Show when={syncedAt()}>
                <span class="oprs-linked-dot" aria-hidden="true">
                  ·
                </span>
                <span>{ctx.t("linked.footer.synced")}</span>
                <RelativeTime time={syncedAt()} />
              </Show>
            </span>
          </footer>
        </Match>
      </Switch>
    </div>
  )
}

/** The `FailureType` name of a status code, so the shared error block explains it with the right words. */
function failureType(code: Unavailable): string {
  switch (code) {
    case "not-authenticated":
      return "not_authenticated"
    case "no-repository":
      return "no_repository"
    case "rate-limited":
      return "rate_limited"
    case "network":
      return "network"
  }
}

/**
 * One linked pull request as two single lines: the state glyph, the title, its signals, the age and the row menu on the
 * first; the number, author, repository, branches and diff stat on the second. A plain click opens the pull request's tab
 * in this panel; a modified or middle click opens GitHub, as T3 does.
 */
function LinkRow(props: {
  readonly link: PrLink
  readonly depth: number
  readonly store: PrStore
  readonly session: MountedSession
  /** The repository of the session's directory, as the read returned it: host and slug both decide the repository. */
  readonly repo: RepoRef | null
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui

  const snapshot = () => props.link.snapshot
  const title = () => snapshot()?.title ?? props.link.repository
  // T3 reads a draft as open here, so its checks and review signals still draw.
  const open = () => linkState(props.link) === "open"
  const watching = () => props.link.watch !== undefined
  const why = () =>
    ctx.t("linked.why", { source: ctx.t(sourceKey(props.link.source)), time: ago(props.link.linkedAt) })
  const indent = () => `${8 + Math.min(props.depth, 3) * 12}px`
  const showsRepo = () => showsRepository(props.repo, props.link)
  const key = () => ({ host: props.link.host, repository: props.link.repository, number: props.link.number })

  const activate = (event: MouseEvent) => {
    event.preventDefault()
    const url = props.link.url
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) ctx.system.openExternal(url)
    else openPr(ctx, props.session, key())
  }

  const activateMiddle = (event: MouseEvent) => {
    if (event.button !== 1) return
    event.preventDefault()
    ctx.system.openExternal(props.link.url)
  }

  const copy = async () => {
    try {
      await ctx.system.copy(props.link.url)
      ctx.toast.show({ variant: "success", title: ctx.t("linked.toast.copied"), duration: 2000 })
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("linked.toast.copyFailed") })
    }
  }

  const unlink = () =>
    void props.store.mutate(
      props.session,
      "linksUnlink",
      { sessionID: props.session.id, key: key() },
      { invalidate: [key()], success: ctx.t("linked.toast.unlinked") },
    )

  const setWatching = (on: boolean) =>
    void props.store.mutate(
      props.session,
      on ? "watchStart" : "watchStop",
      { sessionID: props.session.id, key: key() },
      { invalidate: [key()], success: on ? ctx.t("linked.toast.watching") : ctx.t("linked.toast.unwatched") },
    )

  const items = (): UiMenuEntry[] => {
    const entries: UiMenuEntry[] = [
      { label: ctx.t("linked.action.copyLink"), icon: "link", onSelect: () => void copy() },
      {
        label: ctx.t("linked.action.open"),
        icon: "outline-arrow-up-right",
        onSelect: () => openPr(ctx, props.session, key()),
      },
      {
        label: ctx.t("linked.action.openOnGitHub"),
        icon: "github",
        onSelect: () => ctx.system.openExternal(props.link.url),
      },
    ]
    if (open()) {
      entries.push({
        label: watching() ? ctx.t("linked.action.unwatch") : ctx.t("linked.action.watch"),
        icon: watching() ? "outline-eye-slash" : "eye",
        onSelect: () => setWatching(!watching()),
      })
    }
    entries.push({ type: "separator" })
    entries.push({
      label: props.link.source === "stack" ? ctx.t("linked.action.dismiss") : ctx.t("linked.action.unlink"),
      icon: "circle-x",
      onSelect: () => void unlink(),
    })
    return entries
  }

  return (
    <div
      class="oprs-row oprs-linked-row"
      classList={{ "oprs-linked-row-child": props.depth > 0 }}
      style={{ "--oprs-indent": indent() }}
    >
      <span class="oprs-linked-glyph">
        <Show
          when={snapshot()}
          fallback={
            <span
              class="oprs-linked-waiting"
              role="img"
              aria-label={ctx.t("linked.waiting")}
              title={ctx.t("linked.waiting")}
            >
              <ui.Icon name="branch" size="normal" />
            </span>
          }
        >
          <StateIcon
            state={linkDisplayState(props.link)}
            conflict={snapshot()?.mergeability === "conflicting"}
          />
        </Show>
      </span>
      <a class="oprs-linked-main" href={props.link.url} onClick={activate} onAuxClick={activateMiddle}>
        <span class="oprs-linked-headline">
          <span class="oprs-linked-title oprs-truncate">{title()}</span>
          <Show when={open()}>
            <span class="oprs-linked-signals">
              <Show when={watching()}>
                <ui.Tooltip value={ctx.t("linked.watching")}>
                  <span class="oprs-linked-watch" role="img" aria-label={ctx.t("linked.watching.label")}>
                    <ui.Icon name="eye" size="small" />
                  </span>
                </ui.Tooltip>
              </Show>
              <ChecksIcon state={linkChecks(props.link)} />
              <ReviewIcon decision={snapshot()?.reviewDecision ?? null} />
            </span>
          </Show>
          <Show when={snapshot()?.updatedAt}>
            <span class="oprs-linked-age">
              <RelativeTime time={snapshot()?.updatedAt} />
            </span>
          </Show>
        </span>
        <span class="oprs-meta oprs-linked-meta">
          <ui.Tooltip value={why()}>
            <span class="oprs-linked-number">#{props.link.number}</span>
          </ui.Tooltip>
          <Show when={snapshot()?.author}>
            <ActorLabel actor={snapshot()?.author ?? null} />
          </Show>
          <Show when={showsRepo()}>
            <span
              class="oprs-linked-repo oprs-truncate"
              title={ctx.t("linked.repository", { host: props.link.host, repository: props.link.repository })}
            >
              {props.link.repository}
            </span>
          </Show>
          <Show
            when={snapshot()}
            fallback={
              <span class="oprs-linked-branches oprs-truncate">
                {props.link.host}/{props.link.repository}
              </span>
            }
          >
            <span
              class="oprs-linked-branches oprs-truncate"
              title={`${snapshot()?.headBranch} → ${snapshot()?.baseBranch}`}
            >
              {snapshot()?.headBranch} → {snapshot()?.baseBranch}
            </span>
          </Show>
          <span class="oprs-linked-stat">
            <DiffStat additions={snapshot()?.additions ?? 0} deletions={snapshot()?.deletions ?? 0} />
          </span>
        </span>
      </a>
      <span class="oprs-reveal oprs-linked-actions">
        <ui.Menu label={ctx.t("linked.action.more", { number: props.link.number })} items={items()} />
      </span>
    </div>
  )
}
