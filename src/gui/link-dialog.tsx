import { Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import type { Context, DialogHandle, MountedSession } from "@opencode/plugin/gui"
import type { PrSummary } from "../types"
import { displayState, sameKey } from "../key"
import type { PrStore } from "./state"
import { openLinked } from "./nav"
import { StateIcon } from "./parts"

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/LinkPullRequestDialog.tsx
/** How long typing pauses before the input is resolved, so a pasted URL costs one read instead of one per keystroke. */
const RESOLVE_DEBOUNCE_MS = 300

/**
 * Opens the link dialog: one field that takes a pull request URL, a number, or a `gh pr checkout` command, a preview of
 * what it resolves to, and a Link button that stays disabled until the input is a pull request.
 */
export function openLinkDialog(ctx: Context, store: PrStore, session: MountedSession): void {
  ctx.dialogs.open((dialog) => <LinkDialog ctx={ctx} dialog={dialog} store={store} session={session} />)
}

/** The dialog's body. Everything it writes goes through `store.mutate`, so a failed link explains itself. */
function LinkDialog(props: {
  readonly ctx: Context
  readonly dialog: DialogHandle
  readonly store: PrStore
  readonly session: MountedSession
}): JSX.Element {
  const ctx = props.ctx
  const ui = ctx.ui
  const [text, setText] = createSignal("")
  const [preview, setPreview] = createSignal<PrSummary | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [resolving, setResolving] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let request = 0
  let alive = true

  onCleanup(() => {
    alive = false
    if (timer !== undefined) clearTimeout(timer)
  })

  // The dialog belongs to the session it was opened for: routing to another session closes it, so a pull request
  // can never be linked to a session the user is no longer looking at.
  createEffect(() => {
    const current = ctx.sessions.current()
    if (current !== undefined && current.key !== props.session.key) props.dialog.close()
  })

  const input = (value: string) => ({ directory: props.session.directory, text: value })

  /** Drops the armed debounce, so its later resolve cannot take the token of the read submit is waiting on. */
  const cancelScheduled = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  /** Reads what the field holds; a failure keeps the server's own message unless the host could not parse it. */
  const resolve = async (value: string, fresh: boolean): Promise<PrSummary | undefined> => {
    const trimmed = value.trim()
    if (!trimmed) {
      setPreview(null)
      setError(null)
      setResolving(false)
      return undefined
    }
    // A submit resolves the current text itself: its debounce has nothing left to do.
    if (fresh) cancelScheduled()
    const token = ++request
    setResolving(true)
    const result = await props.store.load(props.session, "prResolve", input(trimmed), fresh ? { staleMs: 0 } : {})
    if (!alive || token !== request) return undefined
    setResolving(false)
    if (result) {
      setPreview(result)
      setError(null)
      return result
    }
    setPreview(null)
    const failure = props.store.read(props.session, "prResolve", input(trimmed)).error
    setError(
      failure?.type === "invalid_input" || failure === undefined
        ? ctx.t("linked.dialog.invalid")
        : failure.message,
    )
    return undefined
  }

  const schedule = (value: string) => {
    cancelScheduled()
    timer = setTimeout(() => {
      timer = undefined
      void resolve(value, false)
    }, RESOLVE_DEBOUNCE_MS)
  }

  const onInput = (value: string) => {
    setText(value)
    setError(null)
    setPreview(null)
    schedule(value)
  }

  const alreadyLinked = () => {
    const summary = preview()
    if (!summary) return false
    const links = props.store.links(props.session)?.links ?? []
    return links.some((link) => sameKey(link, summary))
  }

  const submit = async () => {
    if (pending()) return
    const value = text().trim()
    if (!value) {
      setError(ctx.t("linked.dialog.invalid"))
      return
    }
    if (alreadyLinked()) return
    setPending(true)
    // A paste followed by Enter links the current text: the armed debounce is dropped first, so its later resolve cannot
    // take the token of the read this submit waits on and leave the dialog with nothing.
    cancelScheduled()
    const resolved = preview() ?? (await resolve(value, true))
    if (!alive) return
    if (!resolved) {
      setPending(false)
      return
    }
    const output = await props.store.mutate(
      props.session,
      "linksAdd",
      { sessionID: props.session.id, text: value },
      { invalidate: [resolved], success: ctx.t("linked.toast.linked") },
    )
    if (!alive) return
    setPending(false)
    // A refused link shows its own toast from the store; the dialog stays open with the input as it was.
    if (!output) return
    props.dialog.close()
    openLinked(ctx, props.session)
  }

  const canLink = () => preview() !== null && !alreadyLinked() && !resolving()

  return (
    <ui.Dialog
      title={ctx.t("linked.dialog.title")}
      description={ctx.t("linked.dialog.description")}
      size="fit"
      footer={
        <>
          <ui.Button variant="ghost" disabled={pending()} onClick={() => props.dialog.close()}>
            {ctx.t("common.cancel")}
          </ui.Button>
          <ui.Button variant="contrast" busy={pending()} disabled={!canLink()} onClick={() => void submit()}>
            {alreadyLinked()
              ? ctx.t("linked.dialog.alreadyLinked")
              : pending()
                ? ctx.t("linked.dialog.linking")
                : ctx.t("linked.dialog.link")}
          </ui.Button>
        </>
      }
    >
      <div class="oprs-linked-dialog">
        <label class="oprs-linked-dialog-field">
          <span class="oprs-linked-dialog-label">{ctx.t("linked.dialog.field")}</span>
          <ui.TextInput
            label={ctx.t("linked.dialog.field")}
            placeholder={ctx.t("linked.dialog.placeholder")}
            value={text()}
            onInput={onInput}
            onSubmit={() => void submit()}
            size="large"
            autofocus
            invalid={error() !== null}
          />
        </label>
        <Show when={error()}>
          {(message) => (
            <p class="oprs-linked-dialog-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <p class="oprs-linked-dialog-helper">
          {ctx.t("linked.dialog.helper")}{" "}
          <code class="oprs-mono">{ctx.t("linked.dialog.helper.code")}</code>{" "}
          {ctx.t("linked.dialog.helper.tail")}
        </p>
        <Show when={resolving()}>
          <p class="oprs-linked-dialog-resolving" role="status">
            {ctx.t("linked.dialog.resolving")}
          </p>
        </Show>
        <Show when={preview()}>
          {(summary) => (
            <div class="oprs-card oprs-linked-preview">
              <div class="oprs-linked-preview-head">
                <StateIcon
                  state={displayState({ state: summary().state, isDraft: summary().isDraft })}
                  size="small"
                  conflict={summary().mergeability === "conflicting"}
                />
                <span class="oprs-linked-preview-number">#{summary().number}</span>
                <span class="oprs-linked-preview-title oprs-truncate">{summary().title}</span>
              </div>
              <div class="oprs-meta oprs-linked-preview-meta">
                <span class="oprs-linked-repo oprs-truncate">{summary().repository}</span>
                <Show when={summary().author}>
                  <span class="oprs-truncate">{summary().author?.login}</span>
                </Show>
                <span class="oprs-linked-branches oprs-truncate">
                  {summary().headBranch} → {summary().baseBranch}
                </span>
              </div>
            </div>
          )}
        </Show>
      </div>
    </ui.Dialog>
  )
}
