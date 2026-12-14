import { Show, createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { keyString } from "../../key"
import { addToChat, startHandoff } from "../handoff"
import { ErrorNote, Segmented, Skeleton } from "../parts"
import { shortSha } from "../format"
import type { definition } from "../definition"
import type { HandoffKind } from "../../types"
import { CodeTab } from "./code"
import { Composer } from "./composer"
import { DetailHeader } from "./header"
import { SummaryTab } from "./summary"
import { TimelineTab } from "./timeline"
import type { DetailActions, DetailFocus, DetailProps, DetailTab } from "./types"

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx
 * (header, new-commits warning, kept-mounted tabs, floating composer, head pinning and the copy-number shortcut).
 *
 * The pull request panel: its header, the tab bar, one scrollable body per visited tab, and the floating composer.
 */

/** The panel's tabs, in T3 Code's order (its Guide tab is not built). */
const TABS: readonly DetailTab[] = ["summary", "timeline", "code"]

/** The tab each pull request last showed, for this app run; T3 Code keeps it per surface the same way. */
const rememberedTabs = new Map<string, DetailTab>()

/** The detail shell: reads the pull request, wires the hand-offs and keeps visited tabs mounted. */
export function PrDetailView(props: DetailProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const detail = props.store.use(() => props.session, "prDetail", () => ({ key: props.prKey }), {
    pollMs: 5 * 60_000,
  })

  const tabKey = () => keyString(props.prKey)
  const [tab, setTab] = createSignal<DetailTab>(rememberedTabs.get(tabKey()) ?? "summary")
  const [visited, setVisited] = createSignal<ReadonlySet<DetailTab>>(new Set([tab()]))
  const [focus, setFocus] = createSignal<DetailFocus | undefined>(undefined)
  const [busy, setBusy] = createSignal(false)
  // The head the user was first shown; a background refresh does not move it, so actions keep applying to it.
  const [seenHead, setSeenHead] = createSignal<string | null>(null)
  let root: HTMLDivElement | undefined

  const markVisited = (next: DetailTab) => {
    setVisited((current) => (current.has(next) ? current : new Set([...current, next])))
  }

  /** Selects a tab. A click starts from the top, so it forgets the last navigation target. */
  const selectTab = (next: DetailTab, byUser: boolean) => {
    if (byUser) setFocus(undefined)
    setTab(next)
    rememberedTabs.set(tabKey(), next)
    markVisited(next)
  }

  const go = (next: DetailFocus) => {
    selectTab(next.tab, false)
    setFocus(next)
  }

  const refresh = () => {
    void props.store.load(props.session, "prDetail", { key: props.prKey }, { fresh: true })
    void props.store.load(props.session, "prChecks", { key: props.prKey }, { fresh: true })
    void props.store.load(props.session, "prActivity", { key: props.prKey }, { fresh: true })
  }

  const handoff = async (kind: HandoffKind, checkName?: string) => {
    if (busy()) return
    setBusy(true)
    try {
      await startHandoff(ctx, props.store, {
        session: props.session,
        screen: props.screen,
        handoff: {
          key: props.prKey,
          kind,
          ...(checkName !== undefined ? { checkName } : {}),
        },
        target: "here",
      })
    } finally {
      setBusy(false)
    }
  }

  const act: DetailActions = {
    get ready() {
      return !busy()
    },
    addToChat(text: string) {
      addToChat(props.screen, text)
      ctx.toast.show({ variant: "success", title: ctx.t("common.toast.addedToComposer") })
    },
    fixFinding(finding) {
      if (busy()) return
      setBusy(true)
      void startHandoff(ctx, props.store, {
        session: props.session,
        screen: props.screen,
        handoff: { key: props.prKey, kind: "fix-finding", finding },
        target: "here",
      }).finally(() => setBusy(false))
    },
    fixCheck(checkName: string) {
      void handoff("fix-check", checkName)
    },
    handoff(kind) {
      void handoff(kind)
    },
  }

  // The first head seen this mount is the one the user read; the banner appears once the head moves past it.
  createEffect(() => {
    const data = detail().data
    if (!data || seenHead() !== null) return
    setSeenHead(data.headSha)
  })
  const newCommits = () => {
    const data = detail().data
    return data !== undefined && seenHead() !== null && data.headSha !== seenHead()
  }
  const loadNewCommits = () => {
    const data = detail().data
    if (data) setSeenHead(data.headSha)
    refresh()
    props.store.invalidatePr(props.session, props.prKey)
  }

  // --- keyboard: r refreshes, 1/2/3 switch tabs, mod+shift+k copies the number ---------------------------------------
  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return
      if (!root) return
      const active = document.activeElement
      if (!(active instanceof Node) || !root.contains(active)) return
      const target = event.target
      if (
        target instanceof Element &&
        target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']") !== null
      ) {
        return
      }
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault()
        ctx.system.copy(`#${props.prKey.number}`).catch(() =>
          ctx.toast.show({ variant: "error", title: ctx.t("detail.copy.numberFailed") }),
        )
        return
      }
      if (mod) return
      const index = ["1", "2", "3"].indexOf(event.key)
      if (index >= 0) {
        event.preventDefault()
        selectTab(TABS[index]!, true)
        return
      }
      if (event.key === "r") {
        event.preventDefault()
        refresh()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  return (
    <div class="oprs-root oprs-detail" ref={root} tabindex="-1">
      <Show
        when={detail().data}
        fallback={
          <Show
            when={detail().error !== undefined && !detail().loading}
            fallback={<Skeleton variant="detail" rows={6} />}
          >
            <div class="oprs-detail-body">
              <div class="oprs-detail-failure">
                <ErrorNote error={detail().error!} onRetry={refresh} />
              </div>
            </div>
          </Show>
        }
      >
        {(data) => (
          <>
            <DetailHeader
              store={props.store}
              drafts={props.drafts}
              session={props.session}
              screen={props.screen}
              prKey={props.prKey}
              detail={data()}
              visible
              focus={focus()}
              go={go}
              refresh={refresh}
              act={act}
              tab={tab()}
              onTab={(next) => selectTab(next, true)}
            />

            <Show when={newCommits()}>
              <div class="oprs-detail-banner" role="status">
                <div class="oprs-detail-banner-text">
                  <strong>{ctx.t("detail.newCommits.title")}</strong>
                  <span class="oprs-muted">
                    {ctx.t("detail.newCommits.description", {
                      sha: shortSha(seenHead() ?? data().headSha),
                    })}
                  </span>
                </div>
                <ctx.ui.Button variant="neutral" size="small" onClick={loadNewCommits}>
                  {ctx.t("detail.newCommits.load")}
                </ctx.ui.Button>
              </div>
            </Show>

            <div class="oprs-subhead">
              <Segmented
                label={ctx.t("detail.tabs")}
                value={tab()}
                onChange={(next) => selectTab(next, true)}
                options={[
                  { value: "summary", label: ctx.t("detail.tab.summary") },
                  { value: "timeline", label: ctx.t("detail.tab.timeline") },
                  { value: "code", label: ctx.t("detail.tab.code") },
                ]}
              />
            </div>

            <div class="oprs-detail-body">
              <Show when={visited().has("summary")}>
                <div class="oprs-detail-tab" hidden={tab() !== "summary"}>
                  <SummaryTab
                    store={props.store}
                    drafts={props.drafts}
                    session={props.session}
                    screen={props.screen}
                    prKey={props.prKey}
                    detail={data()}
                    visible={tab() === "summary"}
                    focus={focus()}
                    go={go}
                    refresh={refresh}
                    act={act}
                  />
                </div>
              </Show>
              <Show when={visited().has("timeline")}>
                <div class="oprs-detail-tab" hidden={tab() !== "timeline"}>
                  <TimelineTab
                    store={props.store}
                    drafts={props.drafts}
                    session={props.session}
                    screen={props.screen}
                    prKey={props.prKey}
                    detail={data()}
                    visible={tab() === "timeline"}
                    focus={focus()}
                    go={go}
                    refresh={refresh}
                    act={act}
                  />
                </div>
              </Show>
              <Show when={visited().has("code")}>
                <div class="oprs-detail-tab" hidden={tab() !== "code"}>
                  <CodeTab
                    store={props.store}
                    drafts={props.drafts}
                    session={props.session}
                    screen={props.screen}
                    prKey={props.prKey}
                    detail={data()}
                    visible={tab() === "code"}
                    focus={focus()}
                    go={go}
                    refresh={refresh}
                    act={act}
                  />
                </div>
              </Show>
            </div>

            <div class="oprs-detail-composer-slot">
              <Composer
                store={props.store}
                drafts={props.drafts}
                session={props.session}
                screen={props.screen}
                prKey={props.prKey}
                detail={data()}
                visible
                focus={focus()}
                go={go}
                refresh={refresh}
                act={act}
              />
            </div>
          </>
        )}
      </Show>
    </div>
  )
}
