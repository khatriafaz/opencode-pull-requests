import { For, Show, createEffect, createSignal, getOwner, onCleanup, onMount, runWithOwner, type JSX } from "solid-js"
import { usePlugin, type DialogHandle, type IconName } from "@opencode/plugin/gui"
import type {
  Actor,
  Candidate,
  CheckStatus,
  ChecksState,
  Label,
  PrDisplayState,
  ReviewDecision,
} from "../types"
import type { definition } from "./definition"
import { ago, checkStatusKey, fullTime, isHexColor, statePresentation } from "./format"

/**
 * The shared building blocks every view of this plugin draws with. The host supplies buttons, menus, dialogs and
 * fields; the pieces it has no component for (a multi-line box, a checkbox, a diff stat, the pull request glyphs) are
 * built here so all views look the same. Selectors all start with `oprs-`; colours come from `common.css`.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Pull request state, checks and review icons
// ---------------------------------------------------------------------------------------------------------------------

/** The SVG body of a state glyph. Built per render so every instance owns its own nodes. */
function glyphBody(state: PrDisplayState): JSX.Element {
  switch (state) {
    case "open":
      return (
        <>
          <circle cx="12" cy="4" r="2" />
          <circle cx="4" cy="12" r="2" />
          <path d="M4 10V6.5A2.5 2.5 0 0 1 6.5 4H10" />
          <path d="M8.5 2 10.5 4 8.5 6" />
        </>
      )
    case "draft":
      return (
        <>
          <circle cx="12" cy="4" r="2" stroke-dasharray="1.7 1.7" />
          <circle cx="4" cy="12" r="2" stroke-dasharray="1.7 1.7" />
          <path d="M4 10V6.5A2.5 2.5 0 0 1 6.5 4H10" />
        </>
      )
    case "closed":
      return (
        <>
          <circle cx="4" cy="12" r="2" />
          <path d="M4 10V6.5A2.5 2.5 0 0 1 6.5 4H9" />
          <path d="M10.5 2.5 13.5 5.5M13.5 2.5 10.5 5.5" />
        </>
      )
    case "merged":
      return (
        <>
          <circle cx="4" cy="3.5" r="2" />
          <circle cx="4" cy="12.5" r="2" />
          <circle cx="12" cy="8" r="2" />
          <path d="M5.6 4.7 10.4 7M5.6 11.3 10.4 9" />
        </>
      )
  }
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestIcons.tsx.
 * A pull request glyph coloured by its display state, with a small conflict badge when the head conflicts with its
 * base.
 */
export function StateIcon(props: {
  state: PrDisplayState
  size?: "small" | "normal"
  conflict?: boolean
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const label = () => {
    const state = ctx.t(statePresentation(props.state).labelKey)
    return props.conflict ? `${state}, ${ctx.t("common.conflicts")}` : state
  }
  return (
    <span
      class={`oprs-glyph oprs-glyph-${props.state}`}
      classList={{ "oprs-glyph-small": props.size === "small" }}
      role="img"
      aria-label={label()}
      title={label()}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        {glyphBody(props.state)}
      </svg>
      <Show when={props.conflict}>
        <span class="oprs-glyph-conflict" aria-hidden="true">
          !
        </span>
      </Show>
    </span>
  )
}

/** The aggregate checks state of a pull request: a spinner dot while running, a check or a cross, in a tooltip. */
export function ChecksIcon(props: { state: ChecksState }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const label = () => ctx.t(`common.checks.${props.state}`)
  return (
    <Show when={props.state !== "none"}>
      <ctx.ui.Tooltip value={label()}>
        <span class={`oprs-checks oprs-checks-${props.state}`} role="img" aria-label={label()}>
          <Show
            when={props.state === "pending"}
            fallback={
              <ctx.ui.Icon name={props.state === "failing" ? "circle-x" : "circle-check"} size="small" />
            }
          >
            <ctx.ui.Loader size="small" />
          </Show>
        </span>
      </ctx.ui.Tooltip>
    </Show>
  )
}

/** One check's status glyph in its tone, for the checks list. */
export function CheckStatusIcon(props: { status: CheckStatus }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const label = () => ctx.t(checkStatusKey(props.status))
  const icon = (): IconName => {
    switch (props.status) {
      case "passed":
        return "circle-check"
      case "failed":
        return "circle-x"
      case "cancelled":
        return "circle-ban-sign"
      case "skipped":
        return "dash"
      case "awaiting":
        return "clock"
      case "neutral":
        return "minus"
      case "running":
        return "clock"
    }
  }
  return (
    <ctx.ui.Tooltip value={label()}>
      <span
        class={`oprs-check-status oprs-check-status-${props.status}`}
        role="img"
        aria-label={label()}
      >
        <Show when={props.status === "running"} fallback={<ctx.ui.Icon name={icon()} size="small" />}>
          <ctx.ui.Loader size="small" />
        </Show>
      </span>
    </ctx.ui.Tooltip>
  )
}

/** The review decision of a pull request: nothing when the host reported none. */
export function ReviewIcon(props: { decision: ReviewDecision }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const label = () => (props.decision === null ? "" : ctx.t(`common.review.${props.decision}`))
  const icon = (): IconName => {
    switch (props.decision) {
      case "approved":
        return "circle-check"
      case "changes_requested":
        return "circle-x"
      default:
        return "clock"
    }
  }
  return (
    <Show when={props.decision !== null}>
      <ctx.ui.Tooltip value={label()}>
        <span
          class={`oprs-review oprs-review-${props.decision}`}
          role="img"
          aria-label={label()}
        >
          <ctx.ui.Icon name={icon()} size="small" />
        </span>
      </ctx.ui.Tooltip>
    </Show>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Time, actors and labels
// ---------------------------------------------------------------------------------------------------------------------

/** Milliseconds for a time the views pass around, or NaN. */
function toMillis(time: string | number | null | undefined): number {
  if (typeof time === "number") return time
  if (typeof time === "string" && time.trim() !== "") return Date.parse(time)
  return Number.NaN
}

/** `<time>` with an ago() label and the full local time as its title. Re-renders every 60 s. */
export function RelativeTime(props: { time: string | number | null | undefined }): JSX.Element {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 60_000)
  onCleanup(() => clearInterval(timer))
  const datetime = () => {
    const millis = toMillis(props.time)
    return Number.isNaN(millis) ? undefined : new Date(millis).toISOString()
  }
  return (
    <time class="oprs-time" datetime={datetime()} title={fullTime(props.time)}>
      {ago(props.time, now())}
    </time>
  )
}

/** An avatar image with an initials fallback; a ghost circle for a deleted or unknown actor. */
export function Avatar(props: { actor: Actor | null; size?: number }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [failed, setFailed] = createSignal<string | null>(null)
  const pixels = () => props.size ?? 16
  const login = () => props.actor?.login ?? ctx.t("common.ghost")
  const initials = () => ([...login()][0] ?? "?").toUpperCase()
  const url = () => {
    const value = props.actor?.avatarUrl ?? null
    return value !== null && value !== failed() ? value : null
  }
  const style = () => `width:${pixels()}px;height:${pixels()}px`
  return (
    <Show
      when={url()}
      fallback={
        <span
          class="oprs-avatar oprs-avatar-initials"
          classList={{ "oprs-avatar-ghost": props.actor === null }}
          style={style()}
          aria-hidden="true"
        >
          {props.actor === null ? "?" : initials()}
        </span>
      }
    >
      {(source) => (
        <img
          class="oprs-avatar"
          src={source()}
          alt=""
          loading="lazy"
          style={style()}
          onError={() => setFailed(source())}
        />
      )}
    </Show>
  )
}

/** An actor's avatar and login, with a "bot" chip for bots. */
export function ActorLabel(props: { actor: Actor | null }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <span class="oprs-actor">
      <Avatar actor={props.actor} />
      <span class="oprs-actor-login oprs-truncate">{props.actor?.login ?? ctx.t("common.ghost")}</span>
      <Show when={props.actor?.isBot}>
        <span class="oprs-bot-chip">{ctx.t("common.bot")}</span>
      </Show>
    </span>
  )
}

/**
 * A label chip in the label's own colour, tinted so it reads in both themes. The colour comes from the host, so only a
 * plain hex colour is used; anything else keeps the neutral chip (the stylesheet's `currentColor` fallback).
 */
export function LabelChip(props: { label: Label }): JSX.Element {
  const color = () => (isHexColor(props.label.color) ? `#${props.label.color.trim().replace(/^#/, "")}` : undefined)
  return (
    <span
      class="oprs-label"
      classList={{ "oprs-label-neutral": color() === undefined }}
      style={color() === undefined ? undefined : `--oprs-label:${color()}`}
      title={props.label.description ?? undefined}
    >
      <span class="oprs-truncate">{props.label.name}</span>
    </span>
  )
}

/** "+12 −3" with the addition and deletion colours; nothing when the pull request changed no lines. */
export function DiffStat(props: { additions: number; deletions: number }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const show = () => props.additions !== 0 || props.deletions !== 0
  const label = () =>
    `${ctx.t("common.additions", { count: props.additions })}, ${ctx.t("common.deletions", {
      count: props.deletions,
    })}`
  // Reactive: a list row that is reconciled from "no changes" to "+4 −1" must gain the stat, not stay bare.
  return (
    <Show when={show()}>
      <span class="oprs-diffstat" role="img" aria-label={label()} title={label()}>
        <span class="oprs-add" aria-hidden="true">
          +{props.additions}
        </span>
        <span class="oprs-del" aria-hidden="true">
          −{props.deletions}
        </span>
      </span>
    </Show>
  )
}

/** A small tonal chip for a fact that needs a colour, such as "awaiting action" or a stack position. */
export function Chip(props: {
  tone?: "neutral" | "success" | "warning" | "danger" | "info" | "merged"
  children: JSX.Element
}): JSX.Element {
  return <span class={`oprs-chip oprs-chip-${props.tone ?? "neutral"}`}>{props.children}</span>
}

// ---------------------------------------------------------------------------------------------------------------------
// Two-click confirmation
// ---------------------------------------------------------------------------------------------------------------------

/** What `createConfirm` returns: the arming state and the two-click press handler. */
export interface ConfirmState {
  /** Whether `id` is the action currently armed. */
  armed: (id: string) => boolean
  /** Arms `id`, or runs its action when it was already armed. */
  press: (id: string, run: () => void | Promise<void>) => void
  /** Disarms whatever is armed. */
  disarm: () => void
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/useInlineActionConfirm.ts.
 * Two-click confirmation for menu rows: the first press arms an action for `timeoutMs`, the second runs it. Escape
 * disarms, and so does the timeout.
 */
export function createConfirm(timeoutMs: number = 3000): ConfirmState {
  const [armedID, setArmedID] = createSignal<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let listening = false

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    disarm()
  }

  const unlisten = () => {
    if (!listening || typeof document === "undefined") return
    document.removeEventListener("keydown", onKeyDown, true)
    listening = false
  }

  function disarm() {
    clearTimer()
    unlisten()
    setArmedID(null)
  }

  const press = (id: string, run: () => void | Promise<void>) => {
    if (armedID() === id) {
      disarm()
      void Promise.resolve(run()).catch(() => undefined)
      return
    }
    clearTimer()
    setArmedID(id)
    if (!listening && typeof document !== "undefined") {
      document.addEventListener("keydown", onKeyDown, true)
      listening = true
    }
    timer = setTimeout(disarm, timeoutMs)
  }

  onCleanup(disarm)
  return { armed: (id: string) => armedID() === id, press, disarm }
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/useInlineActionConfirm.ts.
 * A host button that arms on the first click and runs on the second within 3 s; Escape, a click elsewhere, leaving the
 * button or the timeout disarms it.
 */
export function ConfirmButton(props: {
  label: string
  confirmLabel: string
  onConfirm: () => void | Promise<void>
  variant?: "neutral" | "contrast" | "danger" | "ghost"
  disabled?: boolean
  busy?: boolean
  size?: "small" | "normal"
  icon?: IconName
  class?: string
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [armed, setArmed] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let slot: HTMLSpanElement | undefined

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  const disarm = () => {
    clearTimer()
    setArmed(false)
  }

  const inside = (node: EventTarget | null) =>
    slot !== undefined && node instanceof Node && slot.contains(node)

  const onPointerDown = (event: Event) => {
    if (inside(event.target)) return
    disarm()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    disarm()
  }
  // Leaving the armed button disarms it, as its own `blur` would: the next press must arm again.
  const onFocusOut = (event: FocusEvent) => {
    if (!inside(event.relatedTarget)) disarm()
  }

  // Listen only while armed, so the button costs nothing when it is idle.
  createEffect(() => {
    if (!armed()) return
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("focusout", onFocusOut, true)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown, true)
      document.removeEventListener("focusout", onFocusOut, true)
    })
  })
  onCleanup(disarm)

  const activate = () => {
    if (props.disabled || props.busy) return
    if (armed()) {
      disarm()
      void Promise.resolve(props.onConfirm()).catch(() => undefined)
      return
    }
    setArmed(true)
    timer = setTimeout(disarm, 3000)
  }

  return (
    // The slot only scopes the outside-click check: a host Button forwards no ref and a span with `display: contents`
    // keeps out of its parent's layout.
    <span ref={(element) => (slot = element)} class="oprs-confirm-slot">
      <ctx.ui.Button
        variant={armed() ? "danger" : (props.variant ?? "neutral")}
        size={props.size ?? "normal"}
        icon={props.icon}
        busy={props.busy}
        disabled={props.disabled}
        class={props.class}
        onClick={activate}
      >
        {armed() ? props.confirmLabel : props.label}
      </ctx.ui.Button>
    </span>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------------------------------

/** A multi-line text box that grows with its content. Cmd/Ctrl+Enter calls `onSubmit`. */
export function TextArea(props: {
  value: string
  onInput: (value: string) => void
  onSubmit?: () => void
  placeholder?: string
  label: string
  rows?: number
  disabled?: boolean
  autofocus?: boolean
  class?: string
}): JSX.Element {
  let node: HTMLTextAreaElement | undefined

  const resize = () => {
    if (!node) return
    node.style.height = "auto"
    node.style.height = `${Math.min(node.scrollHeight, 520)}px`
  }
  createEffect(() => {
    void props.value
    resize()
  })
  onMount(() => {
    resize()
    if (props.autofocus) node?.focus()
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    props.onSubmit?.()
  }

  return (
    <div class={`oprs-textarea-wrap ${props.class ?? ""}`}>
      <textarea
        ref={(element) => (node = element)}
        class="oprs-textarea"
        rows={props.rows ?? 3}
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.label}
        disabled={props.disabled ?? false}
        onInput={(event) => {
          props.onInput(event.currentTarget.value)
          resize()
        }}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

/** A checkbox with a real input under a styled box, so keyboard and screen readers work as they do natively. */
export function Checkbox(props: {
  checked: boolean
  onChange: (checked: boolean, event: MouseEvent) => void
  label: string
  hideLabel?: boolean
  disabled?: boolean
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <label class="oprs-checkbox" classList={{ "oprs-checkbox-disabled": props.disabled }}>
      <input
        type="checkbox"
        class="oprs-checkbox-input"
        checked={props.checked}
        disabled={props.disabled ?? false}
        aria-label={props.label}
        onChange={(event) =>
          // SAFETY: the native change event carries no pointer data, but callers only use it as an event handle.
          props.onChange(event.currentTarget.checked, event as unknown as MouseEvent)
        }
      />
      <span class="oprs-checkbox-box" aria-hidden="true">
        <Show when={props.checked}>
          <ctx.ui.Icon name="check-small" size="small" />
        </Show>
      </span>
      <span class="oprs-checkbox-label oprs-truncate" classList={{ "oprs-sr": props.hideLabel }}>
        {props.label}
      </span>
    </label>
  )
}

/**
 * A segmented control for a view switch: the host's segmented track, every segment Tab-reachable. `size="small"` is
 * the 24px in-panel variant the host uses inside the review panel.
 */
export function Segmented<T extends string>(props: {
  value: T
  options: { value: T; label: string; badge?: string | number }[]
  onChange: (value: T) => void
  label: string
  size?: "small"
}): JSX.Element {
  return (
    <div
      class="oprs-segmented"
      classList={{ "oprs-segmented-small": props.size === "small" }}
      role="group"
      aria-label={props.label}
    >
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            class="oprs-segment"
            classList={{ "oprs-segment-active": option.value === props.value }}
            aria-pressed={option.value === props.value}
            onClick={() => {
              if (option.value !== props.value) props.onChange(option.value)
            }}
          >
            <span class="oprs-segment-label">{option.label}</span>
            <Show when={option.badge !== undefined && option.badge !== ""}>
              <span class="oprs-segment-badge">{option.badge}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Structure
// ---------------------------------------------------------------------------------------------------------------------

/** A collapsible section with a sticky heading and a slot for right-side actions. */
export function Section(props: {
  title: string
  count?: number
  open: boolean
  onToggle: (open: boolean) => void
  actions?: JSX.Element
  children: JSX.Element
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <section class="oprs-section">
      <header class="oprs-section-head">
        <button
          type="button"
          class="oprs-section-toggle"
          aria-expanded={props.open}
          onClick={() => props.onToggle(!props.open)}
        >
          <span
            class="oprs-section-chevron"
            classList={{ "oprs-section-chevron-open": props.open }}
            aria-hidden="true"
          >
            <ctx.ui.Icon name="chevron-right" size="small" />
          </span>
          <span class="oprs-section-title">{props.title}</span>
          <Show when={props.count !== undefined}>
            <span class="oprs-section-count">{props.count}</span>
          </Show>
        </button>
        <Show when={props.actions}>
          <div class="oprs-section-actions">{props.actions}</div>
        </Show>
      </header>
      <Show when={props.open}>
        <div class="oprs-section-body">{props.children}</div>
      </Show>
    </section>
  )
}

/** An empty state: an optional icon, a title, a description and one action. */
export function Empty(props: {
  icon?: JSX.Element
  title: string
  description?: string
  action?: JSX.Element
}): JSX.Element {
  return (
    <div class="oprs-empty" role="status">
      <Show when={props.icon}>
        <div class="oprs-empty-icon" aria-hidden="true">
          {props.icon}
        </div>
      </Show>
      <p class="oprs-empty-title">{props.title}</p>
      <Show when={props.description}>
        <p class="oprs-empty-description">{props.description}</p>
      </Show>
      <Show when={props.action}>
        <div class="oprs-empty-action">{props.action}</div>
      </Show>
    </div>
  )
}

/** Which shared copy explains a failed call, by its type. */
const ERROR_COPY: Record<string, string> = {
  not_authenticated: "common.unavailable.notAuthenticated",
  no_repository: "common.unavailable.noRepository",
  rate_limited: "common.unavailable.rateLimited",
  rpc: "common.unavailable.serverMissing",
}

/**
 * A failed call, without a tinted box: the full note is the host's centred failure block (title, message, one retry);
 * `compact` is one inline line behind a 2px danger bar.
 */
export function ErrorNote(props: {
  error: { type: string; message: string }
  onRetry?: () => void
  compact?: boolean
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const prefix = () => ERROR_COPY[props.error.type]
  const title = () =>
    prefix() !== undefined ? ctx.t(`${prefix()}.title`) : ctx.t("common.error")
  return (
    <Show
      when={props.compact}
      fallback={
        <div class="oprs-error" role="alert">
          <div class="oprs-error-body">
            <p class="oprs-error-title">{title()}</p>
            <Show when={prefix() !== undefined && props.error.message !== ""}>
              <p class="oprs-error-description">{ctx.t(`${prefix()}.description`)}</p>
            </Show>
            <Show when={props.error.message !== ""}>
              <p class="oprs-error-message">{props.error.message}</p>
            </Show>
          </div>
          <Show when={props.onRetry}>
            <ctx.ui.Button
              variant="neutral"
              size="small"
              class="oprs-error-retry"
              onClick={() => props.onRetry?.()}
            >
              {ctx.t("common.retry")}
            </ctx.ui.Button>
          </Show>
        </div>
      }
    >
      <div class="oprs-error oprs-error-compact" role="alert">
        <p class="oprs-error-title">{title()}</p>
        <Show when={props.error.message !== ""}>
          <p class="oprs-error-message">{props.error.message}</p>
        </Show>
        <Show when={props.onRetry}>
          <ctx.ui.Button
            variant="neutral"
            size="small"
            class="oprs-error-retry"
            onClick={() => props.onRetry?.()}
          >
            {ctx.t("common.retry")}
          </ctx.ui.Button>
        </Show>
      </div>
    </Show>
  )
}

/** Grey placeholder rows while a read loads. */
export function Skeleton(props: { rows?: number; variant?: "rows" | "detail" | "diff" }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const variant = () => props.variant ?? "rows"
  const rows = () => Math.max(1, props.rows ?? 3)
  return (
    <div
      class={`oprs-skeleton oprs-skeleton-${variant()}`}
      role="status"
      aria-busy="true"
      aria-label={ctx.t("common.loading")}
    >
      <For each={Array.from({ length: rows() }, (_, index) => index)}>
        {(index) => (
          <span
            class="oprs-skeleton-row"
            classList={{
              "oprs-skeleton-short": variant() === "rows" && index % 2 === 1,
              "oprs-skeleton-tall": variant() === "detail" && index === 0,
            }}
          />
        )}
      </For>
    </div>
  )
}

/** Markdown rendered by the host, with placeholder text when there is none. */
export function Markdown(props: { text: string; empty?: string; class?: string }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <Show
      when={props.text.trim() !== ""}
      fallback={
        <p class={`oprs-markdown-empty oprs-muted ${props.class ?? ""}`}>
          {props.empty ?? ctx.t("common.emptyMarkdown")}
        </p>
      }
    >
      <ctx.ui.Markdown text={props.text} class={props.class} />
    </Show>
  )
}

/**
 * A copy-to-clipboard control for branch names and checkout commands; shows the copied label for 1.5 s. A branch name
 * is sans, a command is mono; `iconOnly` is the hover-revealed glyph form the pull request header uses.
 */
export function CopyChip(props: {
  text: string
  label: string
  copiedLabel: string
  display?: string
  mono?: boolean
  iconOnly?: boolean
  class?: string
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (timer !== undefined) clearTimeout(timer)
  })

  const copy = async () => {
    try {
      await ctx.system.copy(props.text)
    } catch {
      return
    }
    setCopied(true)
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => setCopied(false), 1500)
  }

  // Machine text (a command, a sha, a path) is mono; a branch or repository name is not.
  const machine = () => props.mono ?? /\s/.test(props.text.trim())
  const label = () => (copied() ? props.copiedLabel : props.label)

  return (
    <Show
      when={props.iconOnly}
      fallback={
        <button
          type="button"
          class={`oprs-copy ${props.class ?? ""}`}
          classList={{ "oprs-copy-mono": machine(), "oprs-copy-done": copied() }}
          aria-label={label()}
          title={label()}
          onClick={() => void copy()}
        >
          <span class="oprs-copy-text">{props.display ?? props.text}</span>
          <span class="oprs-copy-action">
            <ctx.ui.Icon name={copied() ? "check-small" : "copy"} size="small" />
          </span>
          {/* Announced once, so the swap of the visible glyph is not the only feedback. */}
          <span class="oprs-sr" aria-live="polite">
            {copied() ? props.copiedLabel : ""}
          </span>
        </button>
      }
    >
      <ctx.ui.Tooltip value={label()}>
        <ctx.ui.IconButton
          icon={copied() ? "check-small" : "copy"}
          label={label()}
          variant="ghost-muted"
          size="small"
          class={props.class}
          onClick={() => void copy()}
        />
      </ctx.ui.Tooltip>
    </Show>
  )
}

/**
 * A searchable picker over candidates (labels, reviewers) with checkbox rows. The selection is applied when the user
 * presses Apply, in the host's own dialog frame so it is modal, keyboard operable and themed.
 */
export function CandidatePicker(props: {
  title: string
  load: (search: string) => Promise<Candidate[]>
  selected: string[]
  onApply: (selected: string[]) => void
  trigger: JSX.Element
  disabled?: boolean
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  // A host dialog belongs to the owner it is opened under, and a click handler runs with no owner. Captured here, the
  // picker's own component owns the dialog: it closes when the picker unmounts (session or pull request switch) instead
  // of living until the plugin goes away and applying its selection to a pull request nobody is looking at.
  const owner = getOwner()
  const [search, setSearch] = createSignal("")
  const [picked, setPicked] = createSignal<string[]>([])
  const [candidates, setCandidates] = createSignal<Candidate[]>([])
  const [loading, setLoading] = createSignal(false)
  let request = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let alive = false
  let handle: DialogHandle | undefined

  const load = async (text: string) => {
    const token = ++request
    setLoading(true)
    try {
      const result = await props.load(text)
      if (alive && token === request) setCandidates(result)
    } catch {
      if (alive && token === request) setCandidates([])
    } finally {
      if (token === request) setLoading(false)
    }
  }

  const schedule = (text: string) => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => void load(text), 150)
  }

  const open = () => {
    if (props.disabled) return
    alive = true
    setSearch("")
    setPicked([...props.selected])
    setCandidates([])
    const show = () =>
      ctx.dialogs.open((dialog) => {
        void load("")
        return (
          <ctx.ui.Dialog
            title={props.title}
            size="normal"
            footer={
              <>
                <ctx.ui.Button variant="ghost" onClick={() => dialog.close()}>
                  {ctx.t("common.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  onClick={() => {
                    props.onApply([...picked()])
                    dialog.close()
                  }}
                >
                  {ctx.t("common.apply")}
                </ctx.ui.Button>
              </>
            }
          >
            <div class="oprs-picker">
              <ctx.ui.TextInput
                label={ctx.t("common.search")}
                type="search"
                placeholder={ctx.t("common.search")}
                value={search()}
                autofocus
                onInput={(value) => {
                  setSearch(value)
                  schedule(value)
                }}
              />
              <div class="oprs-picker-list">
                <Show when={!loading()} fallback={<ctx.ui.Loader size="small" />}>
                  <Show
                    when={candidates().length > 0}
                    fallback={<p class="oprs-picker-empty oprs-muted">{ctx.t("common.none")}</p>}
                  >
                    <For each={candidates()}>
                      {(candidate) => (
                        <Checkbox
                          checked={picked().includes(candidate.id)}
                          label={candidate.label}
                          onChange={(checked) =>
                            setPicked((current) =>
                              checked
                                ? [...current, candidate.id]
                                : current.filter((id) => id !== candidate.id),
                            )
                          }
                        />
                      )}
                    </For>
                  </Show>
                </Show>
              </div>
            </div>
          </ctx.ui.Dialog>
        )
      })
    // The dialog exists as long as this picker does; its own owner is the component, not the click handler.
    handle = owner ? runWithOwner(owner, show) : show()
  }

  onCleanup(() => {
    alive = false
    if (timer !== undefined) clearTimeout(timer)
    handle?.close()
  })

  // The caller's trigger is already a host button (IconButton/Button); this slot only catches its click and stays out
  // of the layout, so focus, ring and keyboard activation stay the host's own.
  return (
    <span class="oprs-picker-trigger" onClick={open}>
      {props.trigger}
    </span>
  )
}
