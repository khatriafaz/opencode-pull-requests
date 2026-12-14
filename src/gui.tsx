import { Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import {
  Command,
  ComposerPill,
  LinkHandler,
  MenuItem,
  Panel,
  Plugin,
  Slot,
  Style,
  createKeyed,
  type Command as PluginCommand,
  type MenuItem as PluginMenuItem,
  type MountedSession,
  type PanelProps,
  type PanelTab,
} from "@opencode/plugin/gui"
import type { PrDisplayState, PrKey } from "./types"
import { displayState, sameKey } from "./key"
import { definition } from "./gui/definition"
import { css } from "./gui/styles"
import { createPrStore, type PrStore } from "./gui/state"
import { createDrafts, type Drafts } from "./gui/drafts"
import { HeaderChip, pullRequestPill } from "./gui/badge"
import { LinkedItemsView } from "./gui/linked"
import { openLinkDialog } from "./gui/link-dialog"
import { linkDisplayState, publishedCommandId } from "./gui/linked-logic"
import { PrListView } from "./gui/list"
import { PrDetailView } from "./gui/detail"
import { TAB_LINKED, TAB_LIST, openLinked, openList, openPr, parseTabId, prKeyFromUrl } from "./gui/nav"
import { StateIcon } from "./gui/parts"

/** The stored key of the "pull request links open in the app" preference. */
const LINKS_IN_APP_KEY = "opencode-pull-requests:links-open-in-app:v1"

/** Everything the panel's views receive besides their own tab data. */
function viewProps(store: PrStore, drafts: Drafts, props: PanelProps) {
  return { store, drafts, session: props.session, screen: props.screen }
}

/**
 * The content of one panel tab. It is mounted per tab id (see `render`), so a tab's view starts fresh and the pull
 * request view is remounted when another pull request's tab shows; the session stays the same object and arrives
 * through reactive props.
 */
function PanelTabView(props: {
  readonly tabId: string
  readonly panel: PanelProps
  readonly store: PrStore
  readonly drafts: Drafts
}): JSX.Element {
  const parsed = parseTabId(props.tabId)
  const shared = () => viewProps(props.store, props.drafts, props.panel)
  switch (parsed?.kind) {
    case "linked":
      return (
        <div class="oprs-root">
          <LinkedItemsView {...shared()} />
        </div>
      )
    case "list":
      return (
        <div class="oprs-root">
          <PrListView {...shared()} />
        </div>
      )
    case "pr":
      return (
        <div class="oprs-root">
          <PrDetailView {...shared()} prKey={parsed.key} />
        </div>
      )
    default:
      return <div class="oprs-root" />
  }
}

export default Plugin.define({
  ...definition,
  setup(ctx) {
    const store = createPrStore(ctx)
    const drafts = createDrafts()
    // Drafts keep a debounced write and a `storage` listener: both end with the plugin.
    onCleanup(() => drafts.dispose())

    ctx.add(Style, css)

    // Load the routed session's links and follow `links` and `pr` events for as long as it is routed.
    createKeyed(
      () => ctx.sessions.current(),
      (session) => {
        store.connect(session)
        void store.loadLinks(session)
      },
      { equals: (a, b) => a.key === b.key },
    )

    // T3 opens Linked items when a session gains links. Do it once per session per run, and never for the links a
    // session already had: only a count that grows from none while the tab is closed counts.
    const autoOpened = new Set<string>()
    createKeyed(
      () => ctx.sessions.current(),
      (session) => {
        let seen = false
        let previous = 0
        createEffect(() => {
          const links = store.links(session)
          const count = links?.links.length ?? 0
          const first = !seen
          if (links !== undefined) seen = true
          if (first) {
            previous = count
            return
          }
          const grew = previous === 0 && count > 0
          previous = count
          if (!grew || autoOpened.has(session.key)) return
          if (ctx.layout.state(`${ctx.id}:${TAB_LINKED}`, session) !== "closed") return
          autoOpened.add(session.key)
          openLinked(ctx, session)
        })
      },
      { equals: (a, b) => a.key === b.key },
    )

    const current = () => ctx.sessions.current()
    // The layout key of one of this plugin's tabs (`${plugin}:${tab}`); command ids use a dot instead
    // (`publishedCommandId`), so the two must not be exchanged.
    const keyOf = (id: string) => `${ctx.id}:${id}`

    // One panel tab for each stored id this plugin knows; the objects are kept per id so a session switch does not
    // render their labels again.
    const tabs = new Map<string, PanelTab>()

    const fixedTab = (id: string, title: string, closable: "compact" | "hover", fallback?: true): PanelTab => {
      const cached = tabs.get(id)
      if (cached) return cached
      const tab: PanelTab = {
        id,
        get title() {
          return ctx.t(title)
        },
        closable,
        ...(fallback ? { fallback } : {}),
      }
      tabs.set(id, tab)
      return tab
    }

    const prTab = (id: string, key: PrKey): PanelTab => {
      const cached = tabs.get(id)
      if (cached) return cached
      const tab: PanelTab = {
        id,
        get title() {
          const session = ctx.sessions.current()
          const snapshot = session
            ? store.links(session)?.links.find((link) => sameKey(link, key))?.snapshot
            : undefined
          const title = snapshot?.title ?? (session ? store.read(session, "prDetail", { key }).data?.title : undefined)
          return title ? `#${key.number} ${title}` : `#${key.number}`
        },
        closable: "hover",
        label: (state) => <PrTabLabel store={store} session={state.session} prKey={key} />,
      }
      tabs.set(id, tab)
      return tab
    }

    ctx.add(Panel, {
      id: "main",
      region: "side",
      wide: true,
      list: (input) => {
        const listed: PanelTab[] = []
        for (const id of input.open) {
          const parsed = parseTabId(id)
          if (!parsed) continue
          if (parsed.kind === "linked") listed.push(fixedTab(TAB_LINKED, "linked.tab.linked", "compact", true))
          else if (parsed.kind === "list") listed.push(fixedTab(TAB_LIST, "linked.tab.list", "compact"))
          else listed.push(prTab(id, parsed.key))
        }
        return listed
      },
      render: (props) => (
        <Show keyed when={props.tab.id}>
          {(tabId) => <PanelTabView tabId={tabId} panel={props} store={store} drafts={drafts} />}
        </Show>
      ),
    })

    ctx.add(MenuItem, (): PluginMenuItem => {
      const session = current()
      const count = session ? (store.links(session)?.links.length ?? 0) : 0
      return {
        menu: "session.panel",
        id: "linked",
        get title() {
          return ctx.t("linked.tab.linked")
        },
        icon: "link",
        keybind: publishedCommandId(ctx.id, "toggle-linked"),
        description: count > 0 ? ctx.plural("linked.menu.count", count) : undefined,
        opened: !!session && ctx.layout.state(keyOf(TAB_LINKED), session) !== "closed",
        run: () => {
          const routed = current()
          if (routed) openLinked(ctx, routed)
        },
      }
    })

    ctx.add(MenuItem, (): PluginMenuItem => {
      const session = current()
      return {
        menu: "session.panel",
        id: "list",
        get title() {
          return ctx.t("linked.tab.list")
        },
        icon: "github",
        keybind: publishedCommandId(ctx.id, "open-list"),
        opened: !!session && ctx.layout.state(keyOf(TAB_LIST), session) !== "closed",
        run: () => {
          const routed = current()
          if (routed) openList(ctx, routed)
        },
      }
    })

    const group = () => ctx.t("linked.command.group")

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "toggle-linked",
        get title() {
          return ctx.t("linked.command.toggle")
        },
        keywords: "show linked items pull request pr",
        group: group(),
        section: "session",
        enabled: !!current(),
        run: () => {
          const session = current()
          if (session) ctx.layout.toggle(keyOf(TAB_LINKED), session)
        },
      }),
    )

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "open-list",
        get title() {
          return ctx.t("linked.command.list")
        },
        keywords: "pull requests list browse pr",
        group: group(),
        section: "session",
        bind: "mod+alt+p",
        enabled: !!current(),
        run: () => {
          const session = current()
          if (session) openList(ctx, session)
        },
      }),
    )

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "link",
        get title() {
          return ctx.t("linked.command.link")
        },
        keywords: "link attach add pull request pr url number",
        group: group(),
        section: "session",
        slash: { name: "link-pr", arguments: true },
        enabled: !!current(),
        run: (input) => {
          const session = current()
          if (!session) return
          const text = input?.trim() ?? ""
          if (!text) {
            openLinkDialog(ctx, store, session)
            return
          }
          void (async () => {
            const links = await store.mutate(
              session,
              "linksAdd",
              { sessionID: session.id, text },
              { success: ctx.t("linked.toast.linked") },
            )
            if (links) openLinked(ctx, session)
          })()
        },
      }),
    )

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "refresh-links",
        get title() {
          return ctx.t("linked.command.refresh")
        },
        keywords: "refresh sync reload linked pull requests",
        group: group(),
        section: "session",
        enabled: !!current(),
        run: () => {
          const session = current()
          if (!session) return
          void store.mutate(
            session,
            "linksRefresh",
            { sessionID: session.id },
            { success: ctx.t("linked.toast.refreshed") },
          )
        },
      }),
    )

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "open-current",
        get title() {
          return ctx.t("linked.command.current")
        },
        keywords: "current pull request open pr tab",
        group: group(),
        section: "session",
        enabled: !!current(),
        run: () => {
          const session = current()
          if (!session) return
          const links = store.links(session)
          const primary = links?.primary ?? null
          const target =
            (primary ? links?.links.find((link) => sameKey(link, primary)) : undefined) ?? links?.links[0]
          if (!target) {
            ctx.toast.show({ title: ctx.t("linked.toast.noCurrent") })
            return
          }
          openPr(ctx, session, target)
        },
      }),
    )

    // T3's `pullRequestLinksOpenInApp` setting: a pull request link opens in the app unless the user turned it off.
    const [linksOpenInApp, setLinksOpenInApp] = createSignal(readLinksInApp())

    ctx.add(
      Command,
      (): PluginCommand => ({
        id: "toggle-links-in-app",
        get title() {
          return ctx.t("linked.command.linksInApp", {
            state: ctx.t(linksOpenInApp() ? "linked.on" : "linked.off"),
          })
        },
        keywords: "pull request links browser app open setting",
        group: group(),
        section: "general",
        run: () => {
          const next = !linksOpenInApp()
          setLinksOpenInApp(next)
          writeLinksInApp(next)
        },
      }),
    )

    ctx.add(LinkHandler, {
      priority: 10,
      match: (link) =>
        linksOpenInApp() && prKeyFromUrl(link.href) !== undefined && !!(link.session ?? ctx.sessions.current()),
      open: (link) => {
        const key = prKeyFromUrl(link.href)
        const session = link.session ?? ctx.sessions.current()
        if (key && session) openPr(ctx, session, key)
      },
    })

    ctx.add(ComposerPill, pullRequestPill(ctx, store))

    ctx.add(Slot, {
      at: "session.header",
      order: 5,
      render: (input) => <HeaderChip store={store} session={input.session} compact={input.compact} />,
    })
  },
})

/** The panel trigger of a pull request tab: its state glyph and number, both reactive. */
function PrTabLabel(props: { readonly store: PrStore; readonly session: MountedSession; readonly prKey: PrKey }) {
  const state = (): PrDisplayState => {
    const link = props.store.links(props.session)?.links.find((item) => sameKey(item, props.prKey))
    if (link) return linkDisplayState(link)
    const detail = props.store.read(props.session, "prDetail", { key: props.prKey }).data
    if (detail) return displayState({ state: detail.state, isDraft: detail.isDraft })
    return "open"
  }
  return (
    <span class="oprs-linked-tab">
      <StateIcon state={state()} size="small" />
      <span class="oprs-linked-tab-number oprs-truncate">#{props.prKey.number}</span>
    </span>
  )
}

/** The stored preference, true by default (T3's default for `pullRequestLinksOpenInApp`). */
function readLinksInApp(): boolean {
  try {
    if (typeof window === "undefined") return true
    return window.localStorage.getItem(LINKS_IN_APP_KEY) !== "false"
  } catch {
    return true
  }
}

/** Stores the preference; a window that refuses storage keeps the value for this run only. */
function writeLinksInApp(value: boolean): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(LINKS_IN_APP_KEY, String(value))
  } catch {
    // Storage is unavailable (quota, private mode): the in-memory signal still follows the user's choice.
  }
}
