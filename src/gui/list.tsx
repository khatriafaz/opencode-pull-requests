import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  onMount,
  runWithOwner,
  untrack,
  type JSX,
} from "solid-js"
import { usePlugin, type DialogHandle, type IconName, type MountedSession, type UiMenuEntry } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import type { ViewProps } from "./detail/types"
import type { PrStore } from "./state"
import type {
  ChecksSummary,
  ListInvolvement,
  ListState,
  PrKey,
  PrListQuery,
  PrSummary,
  RunActionInput,
  Unavailable,
} from "../types"
import { STALE_MS } from "./state"
import { displayState, keyString } from "../key"
import { openPr } from "./nav"
import { checkStatusKey } from "./format"
import {
  ActorLabel,
  CheckStatusIcon,
  ChecksIcon,
  ConfirmButton,
  DiffStat,
  Empty,
  ErrorNote,
  LabelChip,
  RelativeTime,
  ReviewIcon,
  Segmented,
  Skeleton,
  StateIcon,
} from "./parts"
import {
  DEFAULT_PREFS,
  applyPrefs,
  groupItems,
  isConflicted,
  isRecentlyUpdated,
  mergePages,
  pageKey,
  pageLoadOptions,
  parsePrefs,
  removeView,
  saveView,
  sortItems,
  speedActions,
  type GroupID,
  type ListGroup,
  type ListPrefs,
  type QuickAction,
  type SavedView,
  type SortMode,
} from "./list-logic"

/**
 * The pull request list tab: T3 Code's Pull Requests page as one column of the session's side panel. Scopes, search,
 * sort, saved views and rows follow T3 (see panel/P6.md); opening a row opens the pull request's own panel tab.
 */

/** Rows per `prList` page. */
const PAGE_SIZE = 30
/** Rows drawn on the first paint; the rest follow on the next frame (T3's first-paint-24). */
const FIRST_PAINT_ROWS = 24
/** Hover time before the detail read starts (T3's intent prefetch). */
const PREFETCH_MS = 150
/** Search is sent this long after the last keystroke. */
const SEARCH_DEBOUNCE_MS = 400
/** Stored list preferences and saved views. */
const PREFS_KEY = "opencode-pull-requests:list:v1"

const SORT_LABEL: Record<SortMode, string> = {
  ready: "list.sort.ready",
  blocked: "list.sort.blocked",
  updated: "list.sort.updated",
  newest: "list.sort.newest",
  oldest: "list.sort.oldest",
  largest: "list.sort.largest",
  smallest: "list.sort.smallest",
}

const GROUP_LABEL: Record<GroupID, string> = {
  authored: "list.group.authored",
  reviewRequested: "list.group.reviewRequested",
  others: "list.group.others",
}

const SPEED_ACTION: Record<QuickAction, { label: string; confirm: string; toast: string }> = {
  close: { label: "list.speed.close", confirm: "list.speed.closeConfirm", toast: "list.toast.closed" },
  merge: { label: "list.speed.merge", confirm: "list.speed.mergeConfirm", toast: "list.toast.merged" },
  ready: { label: "list.speed.ready", confirm: "list.speed.readyConfirm", toast: "list.toast.ready" },
  reopen: { label: "list.speed.reopen", confirm: "list.speed.reopenConfirm", toast: "list.toast.reopened" },
}

const UNAVAILABLE_COPY: Record<Unavailable, { title: string; description: string }> = {
  "no-repository": {
    title: "common.unavailable.noRepository.title",
    description: "common.unavailable.noRepository.description",
  },
  "not-authenticated": {
    title: "common.unavailable.notAuthenticated.title",
    description: "common.unavailable.notAuthenticated.description",
  },
  "rate-limited": {
    title: "common.unavailable.rateLimited.title",
    description: "common.unavailable.rateLimited.description",
  },
  network: { title: "list.network.title", description: "list.network.description" },
}

/** The pull request a summary names, for RPC inputs. */
function prKeyOf(item: PrSummary): PrKey {
  return { host: item.host, repository: item.repository, number: item.number }
}

/** Stored preferences, or the defaults when storage is unavailable or holds garbage. */
function readStoredPrefs(): ListPrefs {
  try {
    return parsePrefs(window.localStorage.getItem(PREFS_KEY))
  } catch {
    // Private windows and full storage throw on read; the list still works with defaults.
    return parsePrefs(null)
  }
}

/** Writes preferences; a blocked or full storage loses persistence, never the current view. */
function writeStoredPrefs(prefs: ListPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // See `readStoredPrefs`.
  }
}

/** Slices the first `FIRST_PAINT_ROWS` rows across the groups, keeping group order. */
function firstPaintGroups(groups: ListGroup[], limit: number): ListGroup[] {
  let left = limit
  const shown: ListGroup[] = []
  for (const group of groups) {
    if (left <= 0) break
    const items = group.items.slice(0, left)
    left -= items.length
    if (items.length > 0) shown.push({ id: group.id, items })
  }
  return shown
}

// ---------------------------------------------------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------------------------------------------------

/** The repository's pull requests, filtered, grouped and ranked as T3 Code's Pull Requests page does. */
export function PrListView(props: ViewProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui

  // A host dialog opened from an event handler needs this view's owner (the handler runs with none) and must close
  // with the view rather than outlive it.
  const owner = getOwner()
  let checksHandle: DialogHandle | undefined
  onCleanup(() => checksHandle?.close())
  // The panel render stays mounted across a session switch, so the dialog is closed when the session changes too: it
  // lists checks of a pull request of the session it was opened from.
  createEffect(() => {
    void props.session.id
    untrack(() => checksHandle?.close())
  })

  // --- preferences, search text and the query ------------------------------------------------------------------------

  const [prefs, setPrefs] = createSignal<ListPrefs>(readStoredPrefs())
  const [draftText, setDraftText] = createSignal(prefs().text)
  let searchNode: HTMLDivElement | undefined
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  /** Drops a debounced search that has not fired; the text it holds is committed by `commitPrefs` instead. */
  const clearSearchTimer = () => {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer)
      searchTimer = undefined
    }
  }

  /** The preferences with the search field's text committed, so a pending keystroke survives a control change. */
  const commitPrefs = (change: Partial<ListPrefs> = {}): ListPrefs => {
    clearSearchTimer()
    return applyPrefs(prefs(), draftText(), change)
  }

  const persist = (next: ListPrefs) => {
    setPrefs(next)
    writeStoredPrefs(next)
  }

  /** Applies a control change (or a saved view), committing the field's text with it, and stores the result. */
  const updatePrefs = (change: Partial<ListPrefs> = {}) => persist(commitPrefs(change))

  /** The field's text commits to the query 400 ms after the last keystroke. */
  const onSearchInput = (value: string) => {
    setDraftText(value)
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = undefined
      if (value !== prefs().text) updatePrefs({ text: value })
    }, SEARCH_DEBOUNCE_MS)
  }

  // A saved view or "Clear filters" rewrites the text; the field follows it.
  createEffect(() => {
    const text = prefs().text
    untrack(() => {
      if (text !== draftText()) setDraftText(text)
    })
  })

  onCleanup(clearSearchTimer)

  const directory = () => props.session.directory

  const status = props.store.use(() => props.session, "status", () => ({ directory: directory() }))
  const available = () => {
    const data = status().data
    return data !== undefined && data.unavailable === null
  }

  const listQuery = createMemo<PrListQuery>(() => ({
    state: prefs().state,
    involvement: prefs().involvement,
    text: prefs().text.trim() === "" ? undefined : prefs().text.trim(),
    limit: PAGE_SIZE,
  }))

  // Page one goes through `use`, so a focus refetch and the shared cache keep it current; a repository that cannot be
  // read yet asks for nothing.
  const pageInput = createMemo(() => (available() ? { directory: directory(), query: listQuery() } : undefined))
  const firstPage = props.store.use(() => props.session, "prList", pageInput, { staleMs: STALE_MS })

  // Later pages are keyed by the directory and the filter they belong to: a session switch can change the directory,
  // and another repository's paged rows (and end cursor) must never be merged into this list.
  const queryKey = createMemo(() => pageKey(props.session.server.id, directory(), listQuery()))

  // Later pages live beside the cached first page, keyed by the query they belong to.
  const [extra, setExtra] = createSignal<{ key: string; pages: PrSummary[][]; nextCursor: string | null }>({
    key: "",
    pages: [],
    nextCursor: null,
  })
  const [loadingMore, setLoadingMore] = createSignal(false)
  let loadToken = 0
  /**
   * Whether the pages of the current query must be read past the server cache: true after a refresh or a write that
   * changed the list, for the rest of this paging run. Otherwise a merge performed a minute ago can come back as an
   * open row from the server's cache when the user pages to it again.
   */
  let freshPages = false

  // A new query (or another repository) starts at page one again.
  createEffect(() => {
    void queryKey()
    untrack(() => {
      loadToken += 1
      setLoadingMore(false)
      freshPages = false
      setExtra({ key: "", pages: [], nextCursor: null })
    })
  })

  const repo = () => status().data?.repo ?? firstPage().data?.repo ?? null
  const viewer = () => firstPage().data?.viewer ?? status().data?.viewer ?? null

  const mergedItems = createMemo(() => {
    const more = extra()
    const later = more.key === queryKey() ? more.pages : []
    return mergePages([firstPage().data?.items ?? [], ...later])
  })
  const nextCursor = createMemo(() => {
    const more = extra()
    // The first page's cursor answers until a later page was loaded for this query.
    if (more.key === queryKey() && more.pages.length > 0) return more.nextCursor
    return firstPage().data?.nextCursor ?? null
  })

  /** The paging sentinel and its observer, kept so the observer can be re-armed after a page renders. */
  let sentinel: HTMLElement | undefined
  let observer: IntersectionObserver | undefined

  /** Loads the next page and appends it to the pages of the current query. */
  const loadMore = async () => {
    const cursor = nextCursor()
    if (cursor === null || loadingMore()) return
    const key = queryKey()
    const token = ++loadToken
    setLoadingMore(true)
    const page = await props.store.load(
      props.session,
      "prList",
      { directory: directory(), query: { ...listQuery(), cursor } },
      pageLoadOptions(freshPages),
    )
    if (token !== loadToken) return
    setLoadingMore(false)
    if (!page) return
    setExtra((current) => {
      const base = current.key === key ? current : { key, pages: [] as PrSummary[][], nextCursor: null }
      return { key, pages: [...base.pages, page.items], nextCursor: page.nextCursor }
    })
    // The sentinel can still sit inside the observer's margin, where no new crossing is reported: re-observe it so
    // auto-loading continues instead of stopping until the user scrolls it out and back in.
    if (page.nextCursor !== null && sentinel !== undefined) {
      observer?.unobserve(sentinel)
      observer?.observe(sentinel)
    }
  }

  /** Reloads page one and forgets the pages loaded after it. */
  const refreshList = async () => {
    loadToken += 1
    setLoadingMore(false)
    freshPages = true
    setExtra({ key: queryKey(), pages: [], nextCursor: null })
    const input = pageInput()
    if (input) await props.store.load(props.session, "prList", input, { fresh: true, staleMs: 0 })
  }

  /** A user refresh: the repository state and page one, both read past the server cache. */
  const refresh = async () => {
    await props.store.load(props.session, "status", { directory: directory() }, { fresh: true, staleMs: 0 })
    loadToken += 1
    setLoadingMore(false)
    freshPages = true
    setExtra({ key: queryKey(), pages: [], nextCursor: null })
    const input = pageInput()
    if (input) await props.store.load(props.session, "prList", input, { fresh: true, staleMs: 0 })
  }

  // --- ranking, grouping and collapsing ------------------------------------------------------------------------------

  const searching = () => prefs().text.trim() !== ""
  const sortedItems = createMemo(() => sortItems(mergedItems(), prefs().sort, searching()))
  const grouped = createMemo<ListGroup[]>(() => {
    if (prefs().involvement !== "all") {
      return sortedItems().length === 0 ? [] : [{ id: "others", items: sortedItems() }]
    }
    return groupItems(sortedItems(), viewer())
  })

  const [collapsed, setCollapsed] = createSignal<Partial<Record<GroupID, boolean>>>({})
  const isCollapsed = (id: GroupID) => collapsed()[id] === true
  const toggleGroup = (id: GroupID) => setCollapsed((current) => ({ ...current, [id]: !current[id] }))

  const [deferred, setDeferred] = createSignal(false)
  onMount(() => {
    const handle = requestAnimationFrame(() => setDeferred(true))
    onCleanup(() => cancelAnimationFrame(handle))
  })

  const shownGroups = createMemo(() =>
    deferred() ? grouped() : firstPaintGroups(grouped(), FIRST_PAINT_ROWS),
  )

  // --- time, links and keyboard state --------------------------------------------------------------------------------

  const [now, setNow] = createSignal(Date.now())
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    onCleanup(() => clearInterval(timer))
  })

  const links = () => props.store.links(props.session)
  const isLinked = (item: PrSummary) => {
    const known = links()
    if (!known) return false
    const key = keyString(item)
    return known.links.some((link) => keyString(link) === key)
  }
  onMount(() => {
    void props.store.loadLinks(props.session)
  })

  const [shiftHeld, setShiftHeld] = createSignal(false)
  const speedMode = () => shiftHeld()
  onMount(() => {
    const modifiers = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShiftHeld(true)
      else if (event.key === "Meta" || event.key === "Control" || event.key === "Alt") setShiftHeld(false)
    }
    const release = () => setShiftHeld(false)
    const up = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShiftHeld(false)
    }
    window.addEventListener("keydown", modifiers)
    window.addEventListener("keyup", up)
    window.addEventListener("blur", release)
    onCleanup(() => {
      window.removeEventListener("keydown", modifiers)
      window.removeEventListener("keyup", up)
      window.removeEventListener("blur", release)
    })
  })

  // --- row interactions ----------------------------------------------------------------------------------------------

  let prefetchTimer: ReturnType<typeof setTimeout> | undefined
  const cancelPrefetch = () => {
    if (prefetchTimer !== undefined) {
      clearTimeout(prefetchTimer)
      prefetchTimer = undefined
    }
  }
  /** Reads the detail after the pointer or focus rests on a row, so opening it paints at once. */
  const schedulePrefetch = (item: PrSummary) => {
    cancelPrefetch()
    prefetchTimer = setTimeout(() => {
      prefetchTimer = undefined
      void props.store.load(props.session, "prDetail", { key: prKeyOf(item) })
    }, PREFETCH_MS)
  }
  onCleanup(cancelPrefetch)

  const openRow = (item: PrSummary) => {
    openPr(ctx, props.session, prKeyOf(item))
  }

  const openOnGitHub = (item: PrSummary) => {
    ctx.system.openExternal(item.url)
  }

  const copyText = async (text: string) => {
    try {
      await ctx.system.copy(text)
      ctx.toast.show({ variant: "success", title: ctx.t("list.toast.copied"), duration: 2500 })
    } catch {
      // A refused clipboard is not worth an error toast over the row the user is on.
    }
  }

  const linkToSession = async (item: PrSummary) => {
    await props.store.mutate(
      props.session,
      "linksLink",
      { sessionID: props.session.id, key: prKeyOf(item), url: item.url },
      { success: ctx.t("list.toast.linked") },
    )
  }

  const unlinkFromSession = async (item: PrSummary) => {
    await props.store.mutate(
      props.session,
      "linksUnlink",
      { sessionID: props.session.id, key: prKeyOf(item) },
      { success: ctx.t("list.toast.unlinked") },
    )
  }

  const rowMenuItems = (item: PrSummary): UiMenuEntry[] => [
    { label: ctx.t("common.open"), icon: "arrow-right", onSelect: () => openRow(item) },
    { label: ctx.t("common.openOnGitHub"), icon: "outline-share", onSelect: () => openOnGitHub(item) },
    { type: "separator" },
    { label: ctx.t("common.copyLink"), icon: "copy", onSelect: () => void copyText(item.url) },
    { label: ctx.t("list.action.copyNumber"), icon: "copy", onSelect: () => void copyText(`#${item.number}`) },
    { type: "separator" },
    isLinked(item)
      ? {
          label: ctx.t("list.action.unlink"),
          icon: "outline-xmark",
          onSelect: () => void unlinkFromSession(item),
        }
      : { label: ctx.t("list.action.link"), icon: "link", onSelect: () => void linkToSession(item) },
  ]

  /** Runs a quick action after its confirm; the row and its list are reloaded on success. */
  const runAction = async (item: PrSummary, action: QuickAction) => {
    const key = prKeyOf(item)
    const input: RunActionInput = { key, action }
    // Merge needs the head it was confirmed for; the server picks the merge method.
    if (action === "merge") input.expectedHeadSha = item.headSha
    const done = await props.store.mutate(props.session, "prRunAction", input, {
      invalidate: [key],
      success: ctx.t(SPEED_ACTION[action].toast),
    })
    if (done) await refreshList()
  }

  const openChecks = (item: PrSummary) => {
    const key = prKeyOf(item)
    // A host dialog belongs to the owner it is opened under, and a click handler runs with no owner. Captured here, the
    // list itself owns the dialog: it closes when the list unmounts (session switch) instead of outliving the list and
    // its store hook, and `onCleanup` closes it even when it never got a handle.
    const show = () =>
      ctx.dialogs.open((dialog) => (
        <PrChecksDialog
          store={props.store}
          session={props.session}
          prKey={key}
          onClose={() => dialog.close()}
          onShowAll={() => {
            dialog.close()
            openPr(ctx, props.session, key)
          }}
        />
      ))
    checksHandle?.close()
    checksHandle = owner ? runWithOwner(owner, show) : show()
  }

  // --- saved views ---------------------------------------------------------------------------------------------------

  const applyView = (view: SavedView) => {
    updatePrefs({ state: view.state, involvement: view.involvement, sort: view.sort, text: view.text })
  }

  const saveCurrentView = async () => {
    const ask = () =>
      ctx.dialogs.prompt({
        title: ctx.t("list.views.save.title"),
        description: ctx.t("list.views.save.description"),
        placeholder: ctx.t("list.views.save.placeholder"),
        value: prefs().involvement === "reviewing" ? ctx.t("list.views.save.placeholder") : "",
      })
    // Owned by the view too: a prompt still open when the list goes away (session switch) closes unanswered.
    const name = await (owner ? runWithOwner(owner, ask) : ask())
    if (name === undefined) return
    // Saved from the committed filters, so a search the field still holds becomes part of the view.
    persist(saveView(commitPrefs(), name))
    ctx.toast.show({ variant: "success", title: ctx.t("list.views.toast.saved") })
  }

  const removeSavedView = (name: string) => {
    persist(removeView(commitPrefs(), name))
    ctx.toast.show({ variant: "success", title: ctx.t("list.views.toast.removed") })
  }

  const viewMenuItems = (): UiMenuEntry[] => {
    const entries: UiMenuEntry[] = [
      { label: ctx.t("list.views.save"), icon: "plus", onSelect: () => void saveCurrentView() },
    ]
    const views = prefs().views
    if (views.length === 0) {
      entries.push({ type: "separator" }, { label: ctx.t("list.views.empty"), disabled: true, onSelect: () => {} })
      return entries
    }
    entries.push({ type: "separator" })
    entries.push({
      type: "group",
      label: ctx.t("list.views.group"),
      items: views.map((view) => ({ label: view.name, onSelect: () => applyView(view) })),
    })
    entries.push({
      type: "group",
      label: ctx.t("list.views.removeGroup"),
      items: views.map((view) => ({
        label: ctx.t("list.views.removeOne", { name: view.name }),
        icon: "outline-trash",
        onSelect: () => removeSavedView(view.name),
      })),
    })
    return entries
  }

  /** How many controls differ from the default view: the filter menu carries it in its name, since it shows an icon. */
  const activeFilterCount = () =>
    (prefs().involvement === DEFAULT_PREFS.involvement ? 0 : 1) + (prefs().sort === DEFAULT_PREFS.sort ? 0 : 1)
  const filterLabel = () =>
    activeFilterCount() === 0
      ? ctx.t("list.filter.button")
      : ctx.t("list.filter.buttonCount", { count: activeFilterCount() })

  /**
   * The one control menu of the toolbar: involvement, sort and the saved views as rows with the active choice checked.
   * Every choice the old segmented control and sort select offered is one of these rows; `list-logic` is untouched.
   */
  const filterMenuItems = (): UiMenuEntry[] => [
    {
      type: "group",
      label: ctx.t("list.involvement.label"),
      items: involvementOptions().map((option) => ({
        label: option.label,
        icon: option.value === prefs().involvement ? "check-small" : undefined,
        onSelect: () => updatePrefs({ involvement: option.value }),
      })),
    },
    {
      type: "group",
      label: ctx.t("list.sort.label"),
      items: sortOptions().map((option) => ({
        label: option.label,
        icon: option.value === prefs().sort ? "check-small" : undefined,
        onSelect: () => updatePrefs({ sort: option.value }),
      })),
    },
    { type: "separator" },
    ...viewMenuItems(),
  ]

  const clearFilters = () => {
    updatePrefs({ state: "open", involvement: "all", sort: "updated", text: "" })
  }
  // "No pull requests match" only when a filter the user set can explain the empty list.
  const hasFilters = () =>
    prefs().text.trim() !== "" || prefs().state !== "open" || prefs().involvement !== "all"

  // --- keyboard navigation -------------------------------------------------------------------------------------------

  let scrollNode: HTMLDivElement | undefined
  const [activeKey, setActiveKey] = createSignal<string | null>(null)
  const rowNodes = new Map<string, HTMLElement>()
  const registerRow = (key: string, element: HTMLElement | undefined) => {
    if (element) rowNodes.set(key, element)
    else rowNodes.delete(key)
  }
  /** Forgets a row only when the map still holds that element, so a replacement row's node is never dropped. */
  const forgetRow = (key: string, element: HTMLElement) => {
    if (rowNodes.get(key) === element) rowNodes.delete(key)
  }

  const visibleRows = createMemo(() => {
    const groupedView = prefs().involvement === "all"
    return shownGroups().flatMap((group) => (groupedView && isCollapsed(group.id) ? [] : group.items))
  })

  const moveActive = (delta: number) => {
    const rows = visibleRows()
    if (rows.length === 0) return
    const keys = rows.map((item) => keyString(item))
    const current = activeKey()
    const index = current === null ? -1 : keys.indexOf(current)
    const next = index < 0 ? (delta > 0 ? 0 : keys.length - 1) : Math.min(keys.length - 1, Math.max(0, index + delta))
    const key = keys[next]
    if (key === undefined) return
    setActiveKey(key)
    rowNodes.get(key)?.focus()
  }

  /** Opens the focused (or first) row's action menu with the "." key. */
  const openActiveMenu = () => {
    const first = visibleRows()[0]
    const key = activeKey() ?? (first === undefined ? undefined : keyString(first))
    if (key === undefined) return
    const node = rowNodes.get(key)
    const trigger = node?.querySelector<HTMLElement>(
      "[data-oprs-list-menu] button, [data-oprs-list-menu] [role='button']",
    )
    trigger?.click()
  }

  const focusSearch = () => {
    searchNode?.querySelector("input")?.focus()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest("input, textarea, select, [role='menu'], [role='dialog']")) {
      return
    }
    if (event.key === "/") {
      event.preventDefault()
      focusSearch()
      return
    }
    // Row navigation only while a row has focus, so the sort, the views menu and the search keep their own keys.
    if (!(target instanceof HTMLElement) || target.closest(".oprs-list-row") === null) return
    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault()
      moveActive(1)
      return
    }
    if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault()
      moveActive(-1)
      return
    }
    if (event.key === ".") {
      event.preventDefault()
      openActiveMenu()
    }
  }

  // --- paging sentinel -----------------------------------------------------------------------------------------------

  /** Observes the sentinel that renders while more pages exist; the scope holding it releases the observation. */
  const observeSentinel = (element: HTMLElement) => {
    observer?.disconnect()
    observer = undefined
    sentinel = element
    if (typeof IntersectionObserver === "undefined") return
    const created = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore()
      },
      { root: scrollNode ?? null, rootMargin: "160px" },
    )
    created.observe(element)
    observer = created
    // Solid calls a ref with its element only, so the sentinel's own scope is what ends the observation when the last
    // page arrives and the `<Show>` unmounts the node.
    onCleanup(() => {
      if (observer !== created) return
      created.disconnect()
      observer = undefined
      sentinel = undefined
    })
  }
  onCleanup(() => observer?.disconnect())

  // --- render --------------------------------------------------------------------------------------------------------

  const stateOptions = (): { value: ListState; label: string }[] => [
    { value: "open", label: ctx.t("common.state.open") },
    { value: "closed", label: ctx.t("common.state.closed") },
    { value: "merged", label: ctx.t("common.state.merged") },
  ]

  const involvementOptions = (): { value: ListInvolvement; label: string }[] => [
    { value: "authored", label: ctx.t("list.involvement.authored") },
    { value: "reviewing", label: ctx.t("list.involvement.reviewing") },
    { value: "all", label: ctx.t("list.involvement.all") },
  ]

  const sortOptions = (): { value: SortMode; label: string }[] => [
    { value: "ready", label: ctx.t(SORT_LABEL.ready) },
    { value: "blocked", label: ctx.t(SORT_LABEL.blocked) },
    { value: "updated", label: ctx.t(SORT_LABEL.updated) },
    { value: "newest", label: ctx.t(SORT_LABEL.newest) },
    { value: "oldest", label: ctx.t(SORT_LABEL.oldest) },
    { value: "largest", label: ctx.t(SORT_LABEL.largest) },
    { value: "smallest", label: ctx.t(SORT_LABEL.smallest) },
  ]

  const groupCount = (id: GroupID) => grouped().find((group) => group.id === id)?.items.length ?? 0

  const renderRow = (item: PrSummary) => {
    const key = keyString(item)
    return (
      <div
        class="oprs-row oprs-list-row"
        classList={{ "oprs-list-row-active": activeKey() === key }}
        role="button"
        tabIndex={0}
        aria-current={activeKey() === key ? "true" : undefined}
        aria-label={
          isLinked(item)
            ? `${ctx.t("list.row.label", { number: item.number, title: item.title })}, ${ctx.t("list.row.linked")}`
            : ctx.t("list.row.label", { number: item.number, title: item.title })
        }
        ref={(element) => {
          // A row that leaves the list (filter change, collapse, rebuild) is forgotten with its element.
          registerRow(key, element)
          onCleanup(() => forgetRow(key, element))
        }}
        onClick={(event) => {
          const target = event.target
          // The row's own controls keep their own actions.
          if (
            target instanceof HTMLElement &&
            target.closest(".oprs-list-row-menu, .oprs-list-row-speed, .oprs-list-checks") !== null
          ) {
            return
          }
          if (event.metaKey || event.ctrlKey) {
            openOnGitHub(item)
            return
          }
          setActiveKey(key)
          openRow(item)
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return
          event.preventDefault()
          openOnGitHub(item)
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== "Enter" && event.key !== " ") return
          // Space would scroll the list instead.
          event.preventDefault()
          openRow(item)
        }}
        onPointerEnter={() => schedulePrefetch(item)}
        onPointerLeave={cancelPrefetch}
        onFocus={() => {
          setActiveKey(key)
          schedulePrefetch(item)
        }}
        onBlur={cancelPrefetch}
      >
        <StateIcon state={displayState(item)} conflict={isConflicted(item)} />
        <span class="oprs-list-row-lines">
          <span class="oprs-list-row-titleline">
            <span
              class="oprs-list-row-title oprs-truncate"
              classList={{ "oprs-list-row-fresh": isRecentlyUpdated(item, now()) }}
              title={item.title}
            >
              {item.title}
            </span>
            <Show when={isLinked(item)}>
              <span class="oprs-list-row-linked" title={ctx.t("list.row.linked")}>
                <ui.Icon name="link" size="small" />
              </span>
            </Show>
            <span class="oprs-list-row-signals">
              <ReviewIcon decision={item.reviewDecision} />
              <Show when={item.checks !== "none"}>
                <button
                  type="button"
                  class="oprs-list-checks"
                  aria-label={ctx.t("list.row.checks", { summary: ctx.t(`common.checks.${item.checks}`) })}
                  onClick={(event) => {
                    event.stopPropagation()
                    openChecks(item)
                  }}
                >
                  <ChecksIcon state={item.checks} />
                </button>
              </Show>
              <Show when={item.commentCount > 0}>
                <span class="oprs-list-comments" title={ctx.plural("list.row.comments", item.commentCount)}>
                  <ui.Icon name="speech-bubble" size="small" />
                  <span>{item.commentCount}</span>
                </span>
              </Show>
              <span class="oprs-list-row-age oprs-faint">
                <RelativeTime time={item.updatedAt} />
              </span>
            </span>
          </span>
          <span class="oprs-list-row-meta oprs-meta">
            <span class="oprs-list-row-number oprs-num">#{item.number}</span>
            <ActorLabel actor={item.author} />
            <span
              class="oprs-list-row-branches"
              title={ctx.t("list.row.branches", { head: item.headBranch, base: item.baseBranch })}
            >
              <span class="oprs-list-row-branch oprs-truncate">{item.headBranch}</span>
              <span class="oprs-list-row-arrow" aria-hidden="true">
                →
              </span>
              <span class="oprs-list-row-branch oprs-truncate">{item.baseBranch}</span>
            </span>
            <Show when={item.labels.length > 0}>
              <span class="oprs-list-row-labels">
                <For each={item.labels.slice(0, 2)}>{(label) => <LabelChip label={label} />}</For>
                <Show when={item.labels.length > 2}>
                  <span
                    class="oprs-list-label-overflow"
                    title={item.labels
                      .slice(2)
                      .map((label) => label.name)
                      .join(", ")}
                  >
                    +{item.labels.length - 2}
                  </span>
                </Show>
              </span>
            </Show>
            <span class="oprs-list-row-side">
              <DiffStat additions={item.additions} deletions={item.deletions} />
            </span>
          </span>
        </span>
        <span class="oprs-list-row-menu oprs-reveal" data-oprs-list-menu>
          <ui.Menu
            label={ctx.t("list.row.menu", { number: item.number })}
            items={rowMenuItems(item)}
            placement="bottom-end"
          />
        </span>
        <Show when={speedMode() && speedActions(item).length > 0}>
          <span
            class="oprs-list-row-speed"
            role="group"
            aria-label={ctx.t("list.speed.label", { number: item.number })}
          >
            <For each={speedActions(item)}>
              {(action) => (
                <ConfirmButton
                  label={ctx.t(SPEED_ACTION[action].label)}
                  confirmLabel={ctx.t(SPEED_ACTION[action].confirm)}
                  variant={action === "close" ? "danger" : "neutral"}
                  size="small"
                  onConfirm={() => void runAction(item, action)}
                />
              )}
            </For>
          </span>
        </Show>
      </div>
    )
  }

  return (
    <div class="oprs-root oprs-list" onKeyDown={onKeyDown}>
      <header class="oprs-head oprs-list-head">
        <button
          type="button"
          class="oprs-list-repo"
          title={repo()?.webUrl ?? undefined}
          aria-label={ctx.t("list.repository.open", { repository: repo()?.repository ?? ctx.t("list.title") })}
          onClick={() => {
            const found = repo()
            if (found) ctx.system.openExternal(found.webUrl)
          }}
        >
          <ui.Icon name="github" size="small" />
          <span class="oprs-truncate">{repo()?.repository ?? ctx.t("list.title")}</span>
        </button>
        <div class="oprs-head-actions">
          <span class="oprs-list-count oprs-meta oprs-num">{ctx.plural("list.count", mergedItems().length)}</span>
          <ui.Tooltip value={ctx.t("common.refresh")}>
            <ui.IconButton
              icon="refresh"
              label={ctx.t("common.refresh")}
              variant="ghost-muted"
              size="normal"
              busy={firstPage().refreshing}
              onClick={() => void refresh()}
            />
          </ui.Tooltip>
        </div>
      </header>

      {/* One control row beside the head and one search row under it: the host's panel anatomy, not four stacked rows. */}
      <div class="oprs-subhead oprs-list-controls">
        <Segmented
          value={prefs().state}
          options={stateOptions()}
          onChange={(state) => updatePrefs({ state })}
          label={ctx.t("list.state.label")}
        />
        <span class="oprs-list-filter">
          <ui.Tooltip value={filterLabel()}>
            <ui.Menu
              label={filterLabel()}
              trigger="icon"
              icon="funnel"
              items={filterMenuItems()}
              placement="bottom-end"
            />
          </ui.Tooltip>
        </span>
      </div>

      <div class="oprs-list-searchrow">
        <div class="oprs-list-search" ref={(element) => (searchNode = element)}>
          <ui.TextInput
            class="oprs-list-search-input"
            type="search"
            label={ctx.t("list.search.label")}
            placeholder={ctx.t("list.search.placeholder")}
            value={draftText()}
            onInput={onSearchInput}
          />
        </div>
        <Show when={searching() && (prefs().sort === "ready" || prefs().sort === "blocked")}>
          <p class="oprs-list-hint oprs-faint">{ctx.t("list.sort.inert")}</p>
        </Show>
      </div>

      <div class="oprs-scroll oprs-list-scroll" ref={(element) => (scrollNode = element)}>
        <Switch>
          <Match when={mergedItems().length === 0 && status().error}>
            {(error) => (
              <ErrorNote
                error={error()}
                onRetry={() =>
                  void props.store.load(
                    props.session,
                    "status",
                    { directory: directory() },
                    { fresh: true, staleMs: 0 },
                  )
                }
              />
            )}
          </Match>
          <Match when={status().loading && status().data === undefined}>
            <Skeleton rows={8} />
          </Match>
          <Match when={status().data?.unavailable}>
            {(kind) => (
              <UnavailableState
                kind={kind()}
                message={status().data?.message ?? null}
                onRetry={() => void refresh()}
              />
            )}
          </Match>
          <Match when={firstPage().loading && mergedItems().length === 0}>
            <Skeleton rows={8} />
          </Match>
          <Match when={mergedItems().length === 0 && firstPage().error}>
            {(error) => <ErrorNote error={error()} onRetry={() => void refresh()} />}
          </Match>
          <Match when={mergedItems().length === 0}>
            <Show
              when={hasFilters()}
              fallback={
                <Empty
                  icon={<ui.Icon name="github" size="large" />}
                  title={ctx.t("list.empty.none.title")}
                  description={ctx.t("list.empty.none.description")}
                />
              }
            >
              <Empty
                title={ctx.t("list.empty.filtered.title")}
                description={ctx.t("list.empty.filtered.description")}
                action={
                  <ui.Button variant="neutral" size="normal" onClick={clearFilters}>
                    {ctx.t("list.empty.filtered.clear")}
                  </ui.Button>
                }
              />
            </Show>
          </Match>
          <Match when={true}>
            <Show when={firstPage().error}>
              {(error) => <ErrorNote error={error()} compact onRetry={() => void refreshList()} />}
            </Show>
            <For each={shownGroups()}>
              {(group) => (
                <section class="oprs-list-group">
                  <Show when={prefs().involvement === "all"}>
                    <button
                      type="button"
                      class="oprs-list-group-head"
                      aria-expanded={!isCollapsed(group.id)}
                      aria-label={
                        isCollapsed(group.id)
                          ? ctx.t("list.group.expand", { group: ctx.t(GROUP_LABEL[group.id]) })
                          : ctx.t("list.group.collapse", { group: ctx.t(GROUP_LABEL[group.id]) })
                      }
                      onClick={() => toggleGroup(group.id)}
                    >
                      <ui.Icon
                        name="fill-triangle-down"
                        size="small"
                        class={
                          isCollapsed(group.id)
                            ? "oprs-list-group-chevron oprs-list-group-chevron-closed"
                            : "oprs-list-group-chevron"
                        }
                      />
                      <span class="oprs-list-group-title">{ctx.t(GROUP_LABEL[group.id])}</span>
                      <span class="oprs-list-group-count">{groupCount(group.id)}</span>
                    </button>
                  </Show>
                  <Show when={prefs().involvement !== "all" || !isCollapsed(group.id)}>
                    <div class="oprs-list-rows">
                      <For each={group.items}>{(item) => renderRow(item)}</For>
                    </div>
                  </Show>
                </section>
              )}
            </For>
            <Show when={nextCursor() !== null}>
              {/* Rendered only while more pages exist, so its scope starts and ends the observation. */}
              <div class="oprs-list-more" ref={(element) => observeSentinel(element)}>
                <ui.Button
                  class="oprs-list-more-button"
                  variant="ghost-muted"
                  size="normal"
                  busy={loadingMore()}
                  onClick={() => void loadMore()}
                >
                  {loadingMore() ? ctx.t("list.more.loading") : ctx.t("list.more")}
                </ui.Button>
              </div>
            </Show>
          </Match>
        </Switch>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------------------------------

/** The checks popover's body as the host's dialog: one row per check, each opening its details on the host. */
function PrChecksDialog(props: {
  store: PrStore
  session: MountedSession
  prKey: PrKey
  onClose: () => void
  onShowAll: () => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const resource = props.store.use(() => props.session, "prChecks", () => ({ key: props.prKey }))
  const summary = (): ChecksSummary | undefined => resource().data

  return (
    <ctx.ui.Dialog
      title={ctx.t("list.checks.title")}
      size="fit"
      footer={
        <>
          <ctx.ui.Button variant="ghost" onClick={props.onClose}>
            {ctx.t("common.close")}
          </ctx.ui.Button>
          <ctx.ui.Button variant="contrast" onClick={props.onShowAll}>
            {ctx.t("list.checks.showAll")}
          </ctx.ui.Button>
        </>
      }
    >
      <div class="oprs-list-checks-body">
        <Switch>
          <Match when={resource().loading && summary() === undefined}>
            <ctx.ui.Loader />
          </Match>
          <Match when={resource().error}>
            {(error) => (
              <ErrorNote
                error={error()}
                compact
                onRetry={() =>
                  void props.store.load(props.session, "prChecks", { key: props.prKey }, { fresh: true, staleMs: 0 })
                }
              />
            )}
          </Match>
          <Match when={summary()?.checks.length === 0}>
            <p class="oprs-list-checks-empty oprs-faint">{ctx.t("list.checks.empty")}</p>
          </Match>
          <Match when={true}>
            <Show when={(summary()?.workflowApprovalsRequired ?? 0) > 0}>
              <p class="oprs-list-checks-note oprs-faint">
                {ctx.t("list.checks.approvals", { count: summary()?.workflowApprovalsRequired ?? 0 })}
              </p>
            </Show>
            <ul class="oprs-list-checks-list">
              <For each={summary()?.checks ?? []}>
                {(check) => (
                  <li>
                    <button
                      type="button"
                      class="oprs-list-check"
                      disabled={check.url === null}
                      aria-label={ctx.t("list.checks.open", { name: check.name })}
                      onClick={() => {
                        if (check.url !== null) ctx.system.openExternal(check.url)
                      }}
                    >
                      <CheckStatusIcon status={check.status} />
                      <span class="oprs-list-check-name oprs-truncate">{check.name}</span>
                      <span class="oprs-list-check-status oprs-faint">{ctx.t(checkStatusKey(check.status))}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Match>
        </Switch>
      </div>
    </ctx.ui.Dialog>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Unavailable states
// ---------------------------------------------------------------------------------------------------------------------

/** The artwork each unavailable reason shows: the provider, the missing repository, the limit, the connection. */
const UNAVAILABLE_ICON: Record<Unavailable, IconName> = {
  "no-repository": "folder",
  "not-authenticated": "github",
  "rate-limited": "clock",
  network: "circle-exclamation",
}

/** Why the repository cannot be listed, with the fix and a retry (T3's unavailable state, P6 §6). */
function UnavailableState(props: { kind: Unavailable; message: string | null; onRetry: () => void }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const copy = () => UNAVAILABLE_COPY[props.kind]
  return (
    <div class="oprs-list-unavailable">
      <Empty
        icon={<ctx.ui.Icon name={UNAVAILABLE_ICON[props.kind]} size="large" />}
        title={ctx.t(copy().title)}
        description={ctx.t(copy().description)}
        action={
          <ctx.ui.Button variant="neutral" size="normal" onClick={props.onRetry}>
            {ctx.t("common.retry")}
          </ctx.ui.Button>
        }
      />
      <Show when={props.message}>
        <p class="oprs-list-note oprs-faint">{props.message}</p>
      </Show>
    </div>
  )
}
