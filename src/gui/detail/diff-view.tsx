import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { DiffFile, DiffHunk, DiffLine, ReviewDraftComment, ReviewThread } from "../../types"
import { prUrl } from "../../key"
import { splitPath } from "../format"
import { Checkbox, Chip, DiffStat, TextArea } from "../parts"
import type { definition } from "../definition"
import type { DetailTabProps } from "./types"
import { ThreadCard } from "./comment-card"
import {
  anchorKey,
  draftsByLine,
  flashSelectors,
  lineAnchor,
  patchText,
  rangeSelection,
  splitRows,
  statusLetter,
  threadsByLine,
  type SplitRow,
} from "./code-logic"

/**
 * One changed file of the Code tab: its header (status, path, counts, Viewed, actions), the diff itself drawn from the
 * hunks, and everything that hangs under a line — review threads, this tab's pending comments and the comment editor.
 * The host ships no diff component, so the table is built here.
 */

/** Rows drawn per open file before the rest is one "Show N more lines" button. github-panel's `LINE_LIMIT`. */
const LINE_LIMIT = 1500
/** Lines of a patch "Add to chat" quotes. */
const QUOTE_LINES = 200

/** A comment range the user is writing: one line, or several on the same side of one hunk. */
interface CommentSelection {
  hunk: DiffHunk
  start: DiffLine
  end: DiffLine
  startLine: number
  line: number
  side: "LEFT" | "RIGHT"
}

/** One row the diff table draws: a hunk header, a unified line, or a paired split row. */
type RowItem =
  | { kind: "hunk"; hunk: DiffHunk }
  | { kind: "line"; hunk: DiffHunk; line: DiffLine }
  | { kind: "pair"; hunk: DiffHunk; row: SplitRow }

export interface DiffFileCardProps {
  readonly tab: DetailTabProps
  readonly file: DiffFile
  readonly open: boolean
  readonly onToggle: (open: boolean) => void
  readonly viewed: boolean
  readonly onViewed: (viewed: boolean, extend: boolean) => void
  /** The all-commits scope, and a repository that takes viewed state: the checkbox is drawn only then. */
  readonly showViewed: boolean
  readonly threads: ReviewThread[]
  readonly drafts: ReviewDraftComment[]
  /** Lines can take a comment: the diff is the whole change, not one commit. */
  readonly canSelect: boolean
  /** The viewer may write review comments. */
  readonly canComment: boolean
  readonly wrap: boolean
  readonly split: boolean
  /** A focus request for this file: scroll to the line once and flash it. */
  readonly flash: {
    readonly line: number | null
    /** Which side `line` numbers; DEFAULT `RIGHT`. A thread on a deleted line numbers the old file. */
    readonly side?: "LEFT" | "RIGHT"
    readonly nonce: number
  } | null
  readonly attach?: (element: HTMLElement | null) => void
}

/** True when a pointer event's target sits inside something interactive in the header. */
function inControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, label, input, a") !== null
}

export function DiffFileCard(props: DiffFileCardProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [near, setNear] = createSignal(false)
  const [showAll, setShowAll] = createSignal(false)
  const [selection, setSelection] = createSignal<CommentSelection | null>(null)
  const [body, setBody] = createSignal("")
  const [orphansOpen, setOrphansOpen] = createSignal(false)
  let root: HTMLElement | undefined
  // A shift-click on the Viewed box: the change event carries no pointer data, so the press records the modifier.
  let shiftPressed = false

  // The body renders only once the card is near the viewport, so a diff of hundreds of files mounts quickly.
  onMount(() => {
    if (typeof IntersectionObserver === "undefined" || !root) {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setNear(true)
        observer.disconnect()
      },
      { rootMargin: "600px" },
    )
    observer.observe(root)
    onCleanup(() => observer.disconnect())
  })

  onCleanup(() => props.attach?.(null))

  // Scroll to a focused line once its row exists, and flash it so the eye lands there. The requested side is tried
  // first: an old line number also exists as some row's new line number, and that row is not the one asked for.
  let lastScrolled = -1
  createEffect(() => {
    const flash = props.flash
    if (!flash || flash.line === null || !props.open) return
    if (lastScrolled === flash.nonce) return
    if (!near()) {
      setNear(true)
      return
    }
    lastScrolled = flash.nonce
    const line = flash.line
    const selectors = flashSelectors(flash.side ?? "RIGHT", line)
    let frames = 0
    const find = () => {
      for (const selector of selectors) {
        const found = root?.querySelector<HTMLElement>(selector)
        if (found) return found
      }
      return null
    }
    const seek = () => {
      const target = find()
      if (!target) {
        frames += 1
        if (frames < 20) requestAnimationFrame(seek)
        return
      }
      target.scrollIntoView({ block: "center" })
      target.classList.add("oprs-code-flash")
      setTimeout(() => target.classList.remove("oprs-code-flash"), 1400)
    }
    requestAnimationFrame(seek)
  })

  // A commit diff numbers lines against that commit, while a thread is anchored to the whole change, so a commit
  // scope lists its conversations as moved instead of drawing them under possibly wrong lines.
  const threadMap = createMemo(() =>
    props.canSelect
      ? threadsByLine(props.threads, props.file)
      : { byLine: new Map<string, ReviewThread[]>(), orphans: [...props.threads] },
  )
  const draftMap = createMemo(() => draftsByLine(props.drafts, props.file))
  const splitHunks = createMemo(() => props.file.hunks.map((hunk) => splitRows(hunk)))
  const totalRows = createMemo(() =>
    props.split
      ? splitHunks().reduce((count, rows) => count + rows.length, 0)
      : props.file.hunks.reduce((count, hunk) => count + hunk.lines.length, 0),
  )
  const shownRows = createMemo(() => (showAll() ? totalRows() : Math.min(totalRows(), LINE_LIMIT)))
  const moreRows = createMemo(() => totalRows() - shownRows())

  const rows = createMemo<RowItem[]>(() => {
    const items: RowItem[] = []
    let left = shownRows()
    for (const [index, hunk] of props.file.hunks.entries()) {
      if (left <= 0) break
      items.push({ kind: "hunk", hunk })
      if (props.split) {
        for (const row of splitHunks()[index] ?? []) {
          if (left <= 0) break
          items.push({ kind: "pair", hunk, row })
          left -= 1
        }
      } else {
        for (const line of hunk.lines) {
          if (left <= 0) break
          items.push({ kind: "line", hunk, line })
          left -= 1
        }
      }
    }
    return items
  })

  const pathParts = createMemo(() => splitPath(props.file.path))
  const renamed = createMemo(
    () => props.file.previousPath !== null && props.file.previousPath !== props.file.path,
  )
  const statusLabel = () => ctx.t(`code.status.${props.file.status}`)
  const columnCount = () => (props.split ? 7 : 5)

  /** The anchors a row can carry comments on: both sides of a context line, one side of a change. */
  const keysFor = (line: DiffLine): string[] => {
    const keys: string[] = []
    if (line.oldLine !== null) keys.push(anchorKey("LEFT", line.oldLine))
    if (line.newLine !== null) keys.push(anchorKey("RIGHT", line.newLine))
    return keys
  }

  const marker = (line: DiffLine): string => (line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ")

  /** Whether a line falls inside the range being written, so the picked lines show. */
  const isSelected = (hunk: DiffHunk, line: DiffLine): boolean => {
    const current = selection()
    if (!current || current.hunk !== hunk) return false
    const anchor = lineAnchor(line)
    return (
      anchor !== null &&
      anchor.side === current.side &&
      anchor.line >= current.startLine &&
      anchor.line <= current.line
    )
  }

  const cancel = () => {
    setSelection(null)
    setBody("")
  }

  /** Starts a comment on `line`, extending the current range when shift was held and the sides match. */
  const begin = (hunk: DiffHunk, line: DiffLine, extend: boolean) => {
    if (!props.canSelect) return
    const anchor = lineAnchor(line)
    if (!anchor) return
    const current = selection()
    if (extend && current && current.hunk === hunk) {
      const range = rangeSelection(hunk, current.start, line)
      if (range) {
        setSelection({ hunk, start: current.start, end: line, ...range })
        return
      }
    }
    setSelection({
      hunk,
      start: line,
      end: line,
      startLine: anchor.line,
      line: anchor.line,
      side: anchor.side,
    })
    setBody("")
  }

  /** The lines the selection covers, in the hunk's own order. */
  const selectedLines = (current: CommentSelection): DiffLine[] =>
    current.hunk.lines.filter((line) => {
      const anchor = lineAnchor(line)
      return (
        anchor !== null &&
        anchor.side === current.side &&
        anchor.line >= current.startLine &&
        anchor.line <= current.line
      )
    })

  const rangeLabel = (current: CommentSelection): string =>
    current.startLine === current.line
      ? `${props.file.path}:${current.line}`
      : `${props.file.path}:${current.startLine}-${current.line}`

  const addToReview = () => {
    const current = selection()
    const value = body().trim()
    if (!current || value === "" || !props.canComment) return
    props.tab.drafts.addComment(
      props.tab.prKey,
      {
        path: props.file.path,
        line: current.line,
        startLine: current.startLine === current.line ? null : current.startLine,
        side: current.side,
        body: value,
      },
      props.tab.detail.headSha,
    )
    cancel()
  }

  /** "Add to agent": the file and line, the selected code, then the note the user wrote. */
  const addToAgent = () => {
    const current = selection()
    if (!current) return
    const note = body().trim()
    const code = selectedLines(current)
      .map((line) => line.text)
      .join("\n")
    const quoted = `\`${rangeLabel(current)}\`\n\`\`\`\n${code}\n\`\`\`${note === "" ? "" : `\n\n${note}`}`
    props.tab.act.addToChat(quoted)
    cancel()
  }

  const pendingCard = (draft: ReviewDraftComment) => (
    <div class="oprs-code-pending">
      <div class="oprs-code-pending-head">
        <Chip tone="warning">{ctx.t("code.pending.chip")}</Chip>
        <span class="oprs-code-pending-range oprs-mono oprs-truncate">
          {draft.startLine !== null && draft.startLine !== undefined && draft.startLine !== draft.line
            ? `${props.file.path}:${draft.startLine}-${draft.line}`
            : `${props.file.path}:${draft.line}`}
        </span>
        <ui.IconButton
          icon="outline-trash"
          label={ctx.t("code.pending.remove")}
          variant="ghost"
          size="small"
          onClick={() => props.tab.drafts.removeComment(props.tab.prKey, draft.id)}
        />
      </div>
      <TextArea
        value={draft.body}
        label={ctx.t("code.pending.edit")}
        rows={2}
        onInput={(value) => props.tab.drafts.updateComment(props.tab.prKey, draft.id, value)}
      />
    </div>
  )

  // The range is read through an accessor, so extending the selection updates the label and the submit range.
  const editor = (value: () => CommentSelection) => {
    const range = () => rangeLabel(value())
    return (
      <div
        class="oprs-code-editor"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return
          event.preventDefault()
          event.stopPropagation()
          cancel()
        }}
      >
        <div class="oprs-code-editor-head oprs-mono oprs-truncate">{range()}</div>
        <TextArea
          value={body()}
          label={ctx.t("code.editor.label", { range: range() })}
          placeholder={ctx.t("code.editor.placeholder")}
          autofocus
          rows={3}
          onInput={setBody}
          onSubmit={addToReview}
        />
        <div class="oprs-code-editor-actions">
          <span class="oprs-code-editor-hint">
            <ui.Keybind keys={ctx.keybinds.keys("mod+enter")} />
            <span>{ctx.t("code.editor.hint")}</span>
          </span>
          <div class="oprs-code-editor-buttons">
            <ui.Button variant="ghost" size="small" onClick={cancel}>
              {ctx.t("common.cancel")}
            </ui.Button>
            <ui.Button variant="neutral" size="small" onClick={addToAgent}>
              {ctx.t("code.editor.addToAgent")}
            </ui.Button>
            <Show when={props.canComment}>
              <ui.Button
                variant="contrast"
                size="small"
                disabled={body().trim() === ""}
                onClick={addToReview}
              >
                {ctx.t("code.editor.addToReview")}
              </ui.Button>
            </Show>
          </div>
        </div>
      </div>
    )
  }

  /**
   * Everything drawn under one line: its conversations, pending comments and, at the range's end, the editor. Every
   * value is read through a getter so a new thread or a typed comment updates this row without remounting it.
   */
  const annotations = (hunk: DiffHunk, keys: string[]): JSX.Element => {
    const threadsAt = () => keys.flatMap((key) => threadMap().byLine.get(key) ?? [])
    const draftsAt = () => keys.flatMap((key) => draftMap().byLine.get(key) ?? [])
    const editorAt = () => {
      const current = selection()
      if (current === null || current.hunk !== hunk) return null
      return keys.includes(anchorKey(current.side, current.line)) ? current : null
    }
    return (
      <Show when={threadsAt().length > 0 || draftsAt().length > 0 || editorAt() !== null}>
        <tr class="oprs-code-annotation">
          <td colSpan={columnCount()}>
            <For each={threadsAt()}>
              {(thread) => (
                <div class="oprs-code-comment">
                  <ThreadCard {...props.tab} thread={thread} />
                </div>
              )}
            </For>
            <For each={draftsAt()}>{(draft) => pendingCard(draft)}</For>
            <Show when={editorAt()}>{(value) => editor(value)}</Show>
          </td>
        </tr>
      </Show>
    )
  }

  const gutter = (hunk: DiffHunk, line: DiffLine | null) => (
    <td class="oprs-code-gutter">
      <Show when={props.canSelect && line !== null}>
        <span class="oprs-code-gutter-action">
          <ui.IconButton
            icon="plus"
            label={ctx.t("code.gutter")}
            variant="ghost-muted"
            size="small"
            onClick={(event) => {
              if (line) begin(hunk, line, event.shiftKey)
            }}
          />
        </span>
      </Show>
    </td>
  )

  const numberCell = (hunk: DiffHunk, line: DiffLine | null, side: "old" | "new") => {
    const value = side === "old" ? (line?.oldLine ?? null) : (line?.newLine ?? null)
    // The change tone belongs to the half the line is on: the old side only ever holds deletions, and so on.
    const tone = side === "old" ? (line?.kind === "del" ? "del" : undefined) : line?.kind === "add" ? "add" : undefined
    return (
      <td
        class="oprs-code-num"
        classList={{
          "oprs-code-picked": line !== null && isSelected(hunk, line),
          "oprs-code-cell-del": tone === "del",
          "oprs-code-cell-add": tone === "add",
          "oprs-code-num-del": tone === "del",
          "oprs-code-num-add": tone === "add",
        }}
      >
        <Show when={value !== null}>
          <button
            type="button"
            class="oprs-code-number"
            aria-label={ctx.t("code.gutter")}
            onClick={(event) => {
              if (line) begin(hunk, line, event.shiftKey)
            }}
          >
            {value}
          </button>
        </Show>
      </td>
    )
  }

  const unifiedRow = (hunk: DiffHunk, line: DiffLine) => (
    <>
      <tr
        class={`oprs-code-line oprs-code-${line.kind}`}
        classList={{ "oprs-code-picked": isSelected(hunk, line) }}
        data-old-line={line.oldLine ?? undefined}
        data-new-line={line.newLine ?? undefined}
      >
        {gutter(hunk, line)}
        {numberCell(hunk, line, "old")}
        {numberCell(hunk, line, "new")}
        <td
          class="oprs-code-sign"
          classList={{ "oprs-add": line.kind === "add", "oprs-del": line.kind === "del" }}
        >
          {marker(line)}
        </td>
        <td class="oprs-code-text">{line.text === "" ? " " : line.text}</td>
      </tr>
      {annotations(hunk, keysFor(line))}
    </>
  )

  const splitRow = (hunk: DiffHunk, row: SplitRow) => {
    const keys = [...(row.left === null ? [] : keysFor(row.left))]
    if (row.right !== null && row.right !== row.left) keys.push(...keysFor(row.right))
    return (
      <>
        <tr
          class="oprs-code-line"
          data-old-line={row.left?.oldLine ?? undefined}
          data-new-line={row.right?.newLine ?? undefined}
        >
          {gutter(hunk, row.right ?? row.left)}
          {numberCell(hunk, row.left, "old")}
          <td
            class="oprs-code-sign"
            classList={{ "oprs-del": row.left?.kind === "del", "oprs-code-cell-del": row.left?.kind === "del" }}
          >
            {row.left === null ? "" : marker(row.left)}
          </td>
          <td
            class="oprs-code-text oprs-code-text-old"
            classList={{ "oprs-code-cell-del": row.left?.kind === "del" }}
          >
            {row.left === null ? "" : row.left.text === "" ? " " : row.left.text}
          </td>
          {numberCell(hunk, row.right, "new")}
          <td
            class="oprs-code-sign"
            classList={{ "oprs-add": row.right?.kind === "add", "oprs-code-cell-add": row.right?.kind === "add" }}
          >
            {row.right === null ? "" : marker(row.right)}
          </td>
          <td class="oprs-code-text" classList={{ "oprs-code-cell-add": row.right?.kind === "add" }}>
            {row.right === null ? "" : row.right.text === "" ? " " : row.right.text}
          </td>
        </tr>
        {annotations(hunk, keys)}
      </>
    )
  }

  /** A file with no hunks: binary, withheld by the host, or simply nothing to show. */
  const notice = (): JSX.Element => {
    if (props.file.binary) {
      return (
        <div class="oprs-code-notice oprs-muted">
          <p>{ctx.t("code.binary")}</p>
        </div>
      )
    }
    if (props.file.withheld) {
      return (
        <div class="oprs-code-notice oprs-muted">
          <p>{ctx.t("code.withheld")}</p>
          <ui.Button
            variant="neutral"
            size="small"
            onClick={() => ctx.system.openExternal(`${prUrl(props.tab.prKey)}/files`)}
          >
            {ctx.t("common.openOnGitHub")}
          </ui.Button>
        </div>
      )
    }
    return (
      <div class="oprs-code-notice oprs-muted">
        <p>{ctx.t("code.noPatch")}</p>
      </div>
    )
  }

  const rowView = (item: RowItem): JSX.Element => {
    if (item.kind === "hunk") {
      return (
        <tr class="oprs-code-hunk">
          <td colSpan={columnCount()}>
            <span class="oprs-mono">{item.hunk.header}</span>
          </td>
        </tr>
      )
    }
    if (item.kind === "pair") return splitRow(item.hunk, item.row)
    return unifiedRow(item.hunk, item.line)
  }

  return (
    <section
      class="oprs-code-file oprs-card"
      classList={{ "oprs-code-file-open": props.open, "oprs-code-file-viewed": props.viewed }}
      data-path={props.file.path}
      ref={(element) => {
        root = element
        props.attach?.(element)
      }}
    >
      <header
        class="oprs-code-file-head"
        onClick={(event) => {
          if (inControl(event.target)) return
          props.onToggle(!props.open)
        }}
      >
        <button
          type="button"
          class="oprs-code-chevron"
          aria-expanded={props.open}
          aria-label={props.open ? ctx.t("code.collapseFile") : ctx.t("code.expandFile")}
          onClick={() => props.onToggle(!props.open)}
        >
          <ui.Icon name={props.open ? "chevron-down" : "chevron-right"} size="small" />
        </button>
        <span class="oprs-code-status" data-status={props.file.status} title={statusLabel()} aria-hidden="true">
          {statusLetter(props.file.status)}
        </span>
        <span
          class="oprs-code-path"
          title={
            renamed()
              ? ctx.t("code.rename", { from: props.file.previousPath ?? "", to: props.file.path })
              : props.file.path
          }
        >
          <Show when={renamed()}>
            <span class="oprs-code-old-path">{props.file.previousPath} → </span>
          </Show>
          <span class="oprs-code-dir">{pathParts()[0]}</span>
          <span class="oprs-code-name">{pathParts()[1]}</span>
        </span>
        <DiffStat additions={props.file.additions} deletions={props.file.deletions} />
        <Show when={props.threads.length > 0}>
          <span class="oprs-chip" title={ctx.plural("code.threads", props.threads.length)}>
            <ui.Icon name="comment" size="small" />
            {props.threads.length}
          </span>
        </Show>
        <Show when={props.drafts.length > 0}>
          <span class="oprs-chip oprs-chip-warning" title={ctx.plural("code.drafts", props.drafts.length)}>
            <ui.Icon name="pencil-line" size="small" />
            {props.drafts.length}
          </span>
        </Show>
        <span class="oprs-code-head-actions">
          <span class="oprs-reveal oprs-code-head-buttons">
            <ui.Tooltip value={ctx.t("code.addToChat")}>
              <ui.IconButton
                icon="bubble-5"
                label={ctx.t("code.addToChat")}
                variant="ghost-muted"
                size="small"
                onClick={() => props.tab.act.addToChat(patchText(props.file, QUOTE_LINES))}
              />
            </ui.Tooltip>
            <ui.Tooltip value={ctx.t("common.openOnGitHub")}>
              <ui.IconButton
                icon="outline-arrow-up-right"
                label={ctx.t("common.openOnGitHub")}
                variant="ghost-muted"
                size="small"
                onClick={() => ctx.system.openExternal(`${prUrl(props.tab.prKey)}/files`)}
              />
            </ui.Tooltip>
          </span>
          <Show when={props.showViewed}>
            <span
              onPointerDown={(event) => {
                shiftPressed = event.shiftKey
              }}
            >
              <Checkbox
                checked={props.viewed}
                label={ctx.t("code.viewed")}
                onChange={(checked) => {
                  const extend = shiftPressed
                  shiftPressed = false
                  props.onViewed(checked, extend)
                }}
              />
            </span>
          </Show>
        </span>
      </header>

      <Show when={props.open}>
        <Show when={near()} fallback={<div class="oprs-code-lazy" aria-hidden="true" />}>
          <Show when={props.file.hunks.length > 0} fallback={notice()}>
            <div class="oprs-code-scroll" classList={{ "oprs-code-wrap": props.wrap }}>
              <table class="oprs-code-table" classList={{ "oprs-code-table-split": props.split }}>
                <tbody>
                  <For each={rows()}>{(item) => rowView(item)}</For>
                </tbody>
              </table>
            </div>
            <Show when={moreRows() > 0}>
              <div class="oprs-code-more">
                <ui.Button variant="ghost" size="small" onClick={() => setShowAll(true)}>
                  {ctx.plural("code.moreLines", moreRows())}
                </ui.Button>
              </div>
            </Show>
          </Show>
          <Show when={threadMap().orphans.length > 0}>
            <div class="oprs-code-orphans">
              <button
                type="button"
                class="oprs-code-orphans-toggle"
                aria-expanded={orphansOpen()}
                onClick={() => setOrphansOpen((open) => !open)}
              >
                <ui.Icon name={orphansOpen() ? "chevron-down" : "chevron-right"} size="small" />
                <span>{ctx.t("code.outdated")}</span>
                <span class="oprs-code-orphan-count">{threadMap().orphans.length}</span>
              </button>
              <Show when={orphansOpen()}>
                <div class="oprs-code-orphans-list">
                  <For each={threadMap().orphans}>
                    {(thread) => <ThreadCard {...props.tab} thread={thread} defaultCollapsed />}
                  </For>
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
    </section>
  )
}
