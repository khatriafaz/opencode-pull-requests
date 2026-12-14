import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { usePlugin, type UiMenuEntry } from "@opencode/plugin/gui"
import type { DiffFile, ReviewThread } from "../../types"
import {
  CODE_PREFS_STORAGE_KEY,
  DEFAULT_CODE_PREFS,
  commitOptions,
  fileTree,
  isNewNavigation,
  parseCodePrefs,
  planCodeFocus,
  revertFolds,
  serializeCodePrefs,
  startsCollapsed,
  statusLetter,
  visibleFiles,
  viewedRange,
  type CodePrefs,
  type FoldPress,
} from "./code-logic"
import { isTestPath, shortSha, splitPath } from "../format"
import { Empty, ErrorNote, Section, Skeleton } from "../parts"
import type { definition } from "../definition"
import type { DetailTabProps } from "./types"
import { DiffFileCard } from "./diff-view"
import { ThreadCard } from "./comment-card"

/**
 * The pull request's Code tab: the diff scope (one commit or the whole change), the file list with Viewed ticks, the
 * diff viewer, existing review conversations under their lines, and inline comments collected for the review composer.
 */

/** Commits the scope menu shows before "Show older commits". T3 Code's `COMMIT_PAGE_SIZE`. */
const COMMIT_PAGE_SIZE = 10
/** T3 Code's `flushDelayMs`: viewed toggles are batched for this long, then written once per value. */
const VIEWED_FLUSH_MS = 400
/** Split stops being readable below this panel width and falls back to the unified layout. */
const SPLIT_MIN_WIDTH = 640

export function CodeTab(props: DetailTabProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [commit, setCommit] = createSignal<string | null>(null)
  const [shownCommits, setShownCommits] = createSignal(COMMIT_PAGE_SIZE)
  const [filter, setFilter] = createSignal("")
  const [prefs, setPrefs] = createSignal<CodePrefs>({ ...DEFAULT_CODE_PREFS })
  const [openFiles, setOpenFiles] = createSignal<Record<string, boolean>>({})
  const [overlay, setOverlay] = createSignal<Record<string, boolean>>({})
  const [width, setWidth] = createSignal(0)
  const [flash, setFlash] = createSignal<{
    path: string
    line: number | null
    side: "LEFT" | "RIGHT"
    nonce: number
  } | null>(null)
  const [lastViewed, setLastViewed] = createSignal<string | null>(null)
  const [orphansOpen, setOrphansOpen] = createSignal(false)
  let root: HTMLDivElement | undefined
  let filterWrap: HTMLDivElement | undefined
  let flashNonce = 0
  const cards = new Map<string, HTMLElement>()

  // Only the visible tab reads the diff and the activity; the shell keeps every tab mounted.
  const diff = props.store.use(
    () => props.session,
    "prDiff",
    () => (props.visible ? { key: props.prKey, commit: commit() } : undefined),
  )
  const activity = props.store.use(
    () => props.session,
    "prActivity",
    () => (props.visible ? { key: props.prKey } : undefined),
  )

  const files = (): DiffFile[] => diff().data?.files ?? []
  const commits = () => activity().data?.commits ?? []
  const threads = () => activity().data?.threads ?? []
  const allCommits = () => commit() === null
  const split = () => prefs().split && width() >= SPLIT_MIN_WIDTH
  const visible = createMemo(() => visibleFiles(files(), { hideTests: prefs().hideTests, filter: filter() }))

  // --- remembered toggles, panel width and the file filter shortcut -------------------------------------------------

  onMount(() => {
    try {
      setPrefs(parseCodePrefs(window.localStorage.getItem(CODE_PREFS_STORAGE_KEY)))
    } catch {
      // Storage can be unavailable in a sandboxed window; the defaults stand.
    }
    if (typeof ResizeObserver !== "undefined" && root) {
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) setWidth(entry.contentRect.width)
      })
      observer.observe(root)
      onCleanup(() => observer.disconnect())
    } else setWidth(SPLIT_MIN_WIDTH)

    // mod+f focuses the file filter while the reader is working in this tab, so the app's own find keeps the keys
    // everywhere else. A press inside the tab counts even when it left focus on the page body.
    let inside = false
    const onPointerDown = (event: PointerEvent) => {
      inside = root !== undefined && event.target instanceof Node && root.contains(event.target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!props.visible || !root) return
      if (event.key !== "f" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      const active = document.activeElement
      if (!inside && !(active instanceof Node && root.contains(active))) return
      const input = filterWrap?.querySelector("input")
      if (!input) return
      event.preventDefault()
      input.focus()
      input.select()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    })
  })

  const updatePrefs = (change: Partial<CodePrefs>) => {
    const next = { ...prefs(), ...change }
    setPrefs(next)
    try {
      window.localStorage.setItem(CODE_PREFS_STORAGE_KEY, serializeCodePrefs(next))
    } catch {
      // A full or unavailable storage must not break the toggles.
    }
  }

  // --- scope -------------------------------------------------------------------------------------------------------

  const scope = createMemo(() => commitOptions(commits(), shownCommits()))
  const scopeOptions = createMemo(() => [
    { value: "all", label: ctx.t("code.scope.all") },
    ...scope().options.map((entry) => ({
      value: entry.sha,
      label: `${shortSha(entry.sha)} ${entry.headline}`,
    })),
    ...(scope().more > 0
      ? [{ value: "more", label: ctx.t("code.scope.more", { count: scope().more }) }]
      : []),
  ])

  const chooseScope = (value: string) => {
    if (value === "more") {
      setShownCommits((count) => count + COMMIT_PAGE_SIZE)
      return
    }
    setCommit(value === "all" ? null : value)
  }

  // A commit that a force-push removed from the pull request reads as "All commits" again.
  createEffect(() => {
    const selected = commit()
    const list = commits()
    if (selected !== null && list.length > 0 && !list.some((entry) => entry.sha === selected)) setCommit(null)
  })

  // A new scope starts with every file's fold and the shift-click anchor forgotten.
  let lastScope: string | null = null
  createEffect(() => {
    const value = commit()
    if (lastScope === value) return
    lastScope = value
    setOpenFiles({})
    setLastViewed(null)
    setFlash(null)
  })

  // --- viewed files ------------------------------------------------------------------------------------------------

  const viewedMap = createMemo(() => {
    const values = new Map<string, boolean>()
    const pressed = overlay()
    for (const file of files()) values.set(file.path, pressed[file.path] ?? file.viewed)
    return values
  })
  const isViewed = (path: string) => viewedMap().get(path) ?? false
  const viewedCount = () => visible().filter((file) => isViewed(file.path)).length

  // A refetched diff answers a press, so its optimistic entry is dropped once the host agrees.
  createEffect(() => {
    const answered = new Map(files().map((file) => [file.path, file.viewed]))
    setOverlay((current) => {
      let changed = false
      const next: Record<string, boolean> = {}
      for (const [path, value] of Object.entries(current)) {
        if (answered.get(path) === value) changed = true
        else next[path] = value
      }
      return changed ? next : current
    })
  })

  const queued = new Map<string, boolean>()
  /** The fold each queued press wrote, kept until the host answers so a refusal can undo it. */
  const presses = new Map<string, FoldPress>()
  let flushTimer: ReturnType<typeof setTimeout> | undefined

  const flushViewed = async () => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      flushTimer = undefined
    }
    const groups = new Map<boolean, string[]>()
    for (const [path, value] of queued) {
      const list = groups.get(value)
      if (list) list.push(path)
      else groups.set(value, [path])
    }
    queued.clear()
    for (const [value, paths] of groups) {
      const result = await props.store.mutate(
        props.session,
        "prSetViewed",
        { key: props.prKey, paths, viewed: value },
        { failure: ctx.t("code.toast.viewedFailed") },
      )
      // The press is answered either way: its fold is only kept back while the write is in flight.
      const failed: FoldPress[] = []
      for (const path of paths) {
        const press = presses.get(path)
        presses.delete(path)
        if (press !== undefined && press.written === !value) failed.push(press)
      }
      if (result !== undefined) continue
      // The host refused: fall back to whatever it last said about these files, fold included.
      setOverlay((current) => {
        const next = { ...current }
        for (const path of paths) if (next[path] === value) delete next[path]
        return next
      })
      if (failed.length > 0) setOpenFiles((current) => revertFolds(current, failed))
    }
  }

  const setViewed = (path: string, value: boolean, extend: boolean) => {
    const anchor = lastViewed()
    const paths =
      extend && anchor !== null
        ? viewedRange(visible().map((file) => file.path), anchor, path)
        : [path]
    const targets = paths.length > 0 ? paths : [path]
    setLastViewed(path)
    setOverlay((current) => {
      const next = { ...current }
      for (const target of targets) next[target] = value
      return next
    })
    for (const target of targets) queued.set(target, value)
    if (flushTimer !== undefined) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => void flushViewed(), VIEWED_FLUSH_MS)
    // T3 Code folds a file it marks viewed and unfolds one it unmarks; the previous fold is kept for a refused write.
    for (const target of targets) {
      presses.set(target, { path: target, written: !value, previous: openFiles()[target] })
    }
    setOpenFiles((current) => {
      const next = { ...current }
      for (const target of targets) next[target] = !value
      return next
    })
  }

  onCleanup(() => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      void flushViewed()
    }
  })

  // --- folding -----------------------------------------------------------------------------------------------------

  const isOpen = (file: DiffFile) =>
    openFiles()[file.path] ?? !startsCollapsed(file, visible().length, isViewed(file.path))
  const setFileOpen = (path: string, open: boolean) =>
    setOpenFiles((current) => ({ ...current, [path]: open }))
  const setAllOpen = (open: boolean) =>
    setOpenFiles(Object.fromEntries(visible().map((file) => [file.path, open])))

  // --- focus and jumps ---------------------------------------------------------------------------------------------

  const focusLine = (path: string, line: number | null, side: "LEFT" | "RIGHT") => {
    flashNonce += 1
    setFlash({ path, line, side, nonce: flashNonce })
  }

  /**
   * The side a review thread anchors a line on. A deep link built from a thread carries only `path` and `line`, and a
   * thread on a deleted line numbers the old file, so the thread itself is what says which side to seek.
   */
  const threadSide = (path: string, line: number): "LEFT" | "RIGHT" | undefined => {
    for (const thread of threads()) {
      if (thread.path === path && thread.line === line) return thread.side
    }
    return undefined
  }

  // A focused file opens and scrolls to the requested line; retried until the diff has loaded it. A request that names
  // a commit narrows the scope first, because the line numbers belong to that diff, and a focus object that changed
  // always acts again: switching tabs clears the focus, so the same deep link must work a second time.
  let lastFocus: DetailTabProps["focus"]
  let lastFocusKey: string | null = null
  createEffect(() => {
    const focus = props.focus
    if (isNewNavigation(focus, lastFocus)) {
      lastFocus = focus
      lastFocusKey = null
    }
    const plan = planCodeFocus({
      visible: props.visible,
      focus,
      commit: commit(),
      commits: commits(),
      files: files(),
      sideOf: threadSide,
    })
    if (plan.kind === "idle" || plan.kind === "wait") return
    if (plan.kind === "scope") {
      setCommit(plan.commit)
      return
    }
    if (lastFocusKey === plan.key) return
    const target = files().find((file) => file.path === plan.path)
    if (!target) return
    lastFocusKey = plan.key
    // A hidden test file or a filtered-out path is revealed rather than silently not scrolled to.
    if (visibleFiles([target], { hideTests: prefs().hideTests, filter: filter() }).length === 0) {
      if (prefs().hideTests && isTestPath(target.path)) updatePrefs({ hideTests: false })
      else setFilter("")
    }
    setOpenFiles((current) => ({ ...current, [target.path]: true }))
    focusLine(target.path, plan.line, plan.side)
    requestAnimationFrame(() => cards.get(target.path)?.scrollIntoView({ block: "start" }))
  })

  const jumpTo = (file: DiffFile) => {
    setOpenFiles((current) => ({ ...current, [file.path]: true }))
    requestAnimationFrame(() => cards.get(file.path)?.scrollIntoView({ block: "start" }))
  }

  // --- review threads on files the diff no longer draws ------------------------------------------------------------

  const filePaths = createMemo(() => new Set(files().map((file) => file.path)))
  const orphanThreads = createMemo(() => threads().filter((thread) => !filePaths().has(thread.path)))
  const threadsFor = createMemo(() => {
    const map = new Map<string, ReviewThread[]>()
    for (const thread of threads()) {
      const list = map.get(thread.path)
      if (list) list.push(thread)
      else map.set(thread.path, [thread])
    }
    return map
  })

  const retry = () => {
    const input = { key: props.prKey, commit: commit() }
    void props.store.load(props.session, "prDiff", input, { fresh: true, staleMs: 0 })
  }

  // --- parts -------------------------------------------------------------------------------------------------------

  /** The check a menu row shows while its toggle is on. */
  const checkIcon = (on: boolean) => (on ? "check-small" : undefined)

  /**
   * The one control menu of the toolbar: the diff layout, the three view toggles and the two fold commands. Every
   * capability the old row of icon buttons and the layout segmented control offered is one of these rows.
   */
  const viewOptions = (): UiMenuEntry[] => {
    const entries: UiMenuEntry[] = [
      {
        label: ctx.t("code.layout.unified"),
        icon: checkIcon(!prefs().split),
        onSelect: () => updatePrefs({ split: false }),
      },
      {
        label: ctx.t("code.layout.split"),
        icon: checkIcon(prefs().split),
        onSelect: () => updatePrefs({ split: true }),
      },
      { type: "separator" },
      {
        label: ctx.t("code.wrap"),
        icon: checkIcon(prefs().wrap),
        onSelect: () => updatePrefs({ wrap: !prefs().wrap }),
      },
      {
        label: prefs().tree ? ctx.t("code.tree.hide") : ctx.t("code.tree.show"),
        icon: checkIcon(prefs().tree),
        onSelect: () => updatePrefs({ tree: !prefs().tree }),
      },
    ]
    // As before, the tests toggle only exists while the diff has a test file to hide.
    if (files().some((file) => isTestPath(file.path))) {
      entries.push({
        label: prefs().hideTests ? ctx.t("code.showTests") : ctx.t("code.hideTests"),
        icon: checkIcon(prefs().hideTests),
        onSelect: () => updatePrefs({ hideTests: !prefs().hideTests }),
      })
    }
    if (visible().length > 0) {
      entries.push(
        { type: "separator" },
        { label: ctx.t("code.collapseAll"), onSelect: () => setAllOpen(false) },
        { label: ctx.t("code.expandAll"), onSelect: () => setAllOpen(true) },
      )
    }
    return entries
  }

  const toolbar = () => (
    <div class="oprs-subhead oprs-code-toolbar">
      <Show when={commits().length > 0}>
        <ui.Select
          class="oprs-code-scope"
          label={ctx.t("code.scope.label")}
          value={commit() ?? "all"}
          options={scopeOptions()}
          onChange={chooseScope}
        />
      </Show>
      <div class="oprs-code-filter" ref={(element) => (filterWrap = element)}>
        <ui.TextInput
          class="oprs-code-filter-input"
          label={ctx.t("code.filter")}
          placeholder={ctx.t("code.filter")}
          type="search"
          value={filter()}
          onInput={setFilter}
        />
      </div>
      <ui.Menu
        label={ctx.t("code.viewOptions")}
        trigger="icon"
        icon="sliders"
        placement="bottom-end"
        items={viewOptions()}
      />
    </div>
  )

  const tree = () => (
    <Show when={prefs().tree && visible().length > 0}>
      <nav class="oprs-code-tree" aria-label={ctx.t("code.tree.title")}>
        <div class="oprs-code-tree-title">{ctx.t("code.tree.title")}</div>
        <For each={fileTree(visible())}>
          {(group) => (
            <div class="oprs-code-tree-group">
              <div class="oprs-code-tree-dir oprs-muted oprs-truncate">{group.dir === "" ? "/" : group.dir}</div>
              <For each={group.files}>
                {(file) => (
                  <button type="button" class="oprs-code-tree-file" title={file.path} onClick={() => jumpTo(file)}>
                    <span class="oprs-code-status" data-status={file.status}>
                      {statusLetter(file.status)}
                    </span>
                    <span class="oprs-code-tree-name oprs-truncate">{splitPath(file.path)[1]}</span>
                    <span class="oprs-code-tree-count">
                      <span class="oprs-add">+{file.additions}</span>{" "}
                      <span class="oprs-del">−{file.deletions}</span>
                    </span>
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </nav>
    </Show>
  )

  const content = () => (
    <>
      <Show when={diff().data?.truncated}>
        <div class="oprs-code-banner">{ctx.plural("code.truncated", files().length)}</div>
      </Show>
      {tree()}
      <Show
        when={visible().length > 0}
        fallback={
          <Empty
            icon={<ui.Icon name="filetree" size="normal" />}
            title={files().length > 0 ? ctx.t("code.noMatch") : ctx.t("code.noFiles")}
            description={files().length > 0 ? undefined : ctx.t("code.noFiles.description")}
            action={
              <Show when={prefs().hideTests && files().some((file) => isTestPath(file.path))}>
                <ui.Button variant="neutral" size="small" onClick={() => updatePrefs({ hideTests: false })}>
                  {ctx.t("code.showTests")}
                </ui.Button>
              </Show>
            }
          />
        }
      >
        <For each={visible()}>
          {(file) => (
            <DiffFileCard
              tab={props}
              file={file}
              open={isOpen(file)}
              onToggle={(open) => setFileOpen(file.path, open)}
              viewed={isViewed(file.path)}
              onViewed={(value, extend) => setViewed(file.path, value, extend)}
              showViewed={allCommits() && !props.detail.isCrossRepository}
              threads={threadsFor().get(file.path) ?? []}
              drafts={
                allCommits()
                  ? props.drafts.get(props.prKey).comments.filter((comment) => comment.path === file.path)
                  : []
              }
              canSelect={allCommits()}
              canComment={allCommits() && props.detail.viewer.canComment}
              wrap={prefs().wrap}
              split={split()}
              flash={
                flash()?.path === file.path
                  ? { line: flash()!.line, side: flash()!.side, nonce: flash()!.nonce }
                  : null
              }
              attach={(element) => {
                if (element) cards.set(file.path, element)
                else cards.delete(file.path)
              }}
            />
          )}
        </For>
      </Show>
      <Show when={orphanThreads().length > 0}>
        <Section
          title={ctx.t("code.outdated")}
          count={orphanThreads().length}
          open={orphansOpen()}
          onToggle={setOrphansOpen}
        >
          <For each={orphanThreads()}>
            {(thread) => (
              <div class="oprs-code-comment">
                <div class="oprs-code-comment-path oprs-mono oprs-muted oprs-truncate">
                  {thread.line === null ? thread.path : `${thread.path}:${thread.line}`}
                </div>
                <ThreadCard {...props} thread={thread} defaultCollapsed />
              </div>
            )}
          </For>
        </Section>
      </Show>
    </>
  )

  const pending = () => props.drafts.pending(props.prKey)

  return (
    <div class="oprs-root oprs-code" ref={(element) => (root = element)}>
      {toolbar()}
      <div class="oprs-code-count oprs-meta">
        {ctx.plural("code.files", visible().length)}
        <Show when={allCommits()}>
          {" · "}
          {ctx.t("code.viewed.progress", { viewed: viewedCount(), total: visible().length })}
        </Show>
      </div>
      <div class="oprs-scroll oprs-code-body">
        <Show
          when={diff().data !== undefined}
          fallback={
            <Show when={diff().error} fallback={<Skeleton variant="diff" rows={10} />}>
              <ErrorNote error={diff().error!} onRetry={retry} />
            </Show>
          }
        >
          {content()}
        </Show>
      </div>
      <Show when={allCommits() && pending() > 0}>
        <div class="oprs-footer oprs-code-footer">
          <span class="oprs-code-footer-count">{ctx.plural("code.pendingFooter", pending())}</span>
          <span class="oprs-muted oprs-code-footer-hint">{ctx.t("code.pendingFooter.hint")}</span>
        </div>
      </Show>
    </div>
  )
}
