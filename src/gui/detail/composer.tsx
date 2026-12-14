import { For, Show, createEffect, createSignal, onCleanup, untrack, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { ReviewDraftComment, SubmitVerdict } from "../../types"
import type { definition } from "../definition"
import { createConfirm, Segmented, TextArea } from "../parts"
import type { DetailTabProps } from "./types"
import { isNewNavigation } from "./code-logic"
import { savedCommentBody, settleReview, submittableComments } from "./timeline-model"

/**
 * The floating comment and review composer at the panel's bottom-right corner: T3 Code's `PullRequestComposer`, with
 * both forms kept mounted (hidden) so drafts and submit guards survive a switch or a dismissal. Every write goes
 * through the store, which toasts failures and invalidates this pull request.
 *
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * apps/web/src/components/pullRequest/{PullRequestComposer,PullRequestCommentForm,PullRequestReviewForm}.tsx
 */

/** How long a pending line comment's body may run in the composer's list before it is cut. */
const PREVIEW_LENGTH = 140

/** A one-line preview of a pending line comment. */
function preview(body: string): string {
  const text = body.replace(/\s+/gu, " ").trim()
  return text.length <= PREVIEW_LENGTH ? text : `${text.slice(0, PREVIEW_LENGTH - 1)}…`
}

export function Composer(props: DetailTabProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [open, setOpen] = createSignal(false)
  const [mode, setMode] = createSignal<"comment" | "review">("comment")
  const [submitting, setSubmitting] = createSignal<"comment" | "close" | "reopen" | null>(null)
  const [reviewPending, setReviewPending] = createSignal(false)
  const [failureHead, setFailureHead] = createSignal<string | null>(null)
  const [retryFrom, setRetryFrom] = createSignal<string | null>(null)
  const [editingID, setEditingID] = createSignal<string | null>(null)
  const [editingBody, setEditingBody] = createSignal("")
  const confirm = createConfirm()

  const canComment = () => props.detail.viewer.canComment
  const canReview = () => props.detail.viewer.canReview
  const allowed = () => canComment() || canReview()
  const draft = () => props.drafts.get(props.prKey)
  const pending = () => props.drafts.pending(props.prKey)
  const currentMode = () => (canReview() && (!canComment() || mode() === "review") ? "review" : "comment")
  const busy = () => submitting() !== null || reviewPending()

  /** T3 Code's trigger words: pending comments win, then a started review or a read-only viewer, then a comment. */
  const triggerLabel = () => {
    const count = pending()
    if (count > 0 && canReview()) return ctx.plural("timeline.composer.trigger.pending", count)
    if (!canComment() || (canReview() && draft().body.trim() !== "")) {
      return ctx.t("timeline.composer.trigger.review")
    }
    return ctx.t("timeline.composer.trigger.comment")
  }

  const openComposer = () => {
    const started = pending() > 0 || draft().body.trim() !== ""
    setMode(canReview() && (started || !canComment()) ? "review" : "comment")
    setFailureHead(null)
    setOpen(true)
  }

  // `DetailFocus.composer` opens the popover in that mode from anywhere in the panel. Once per request: the reader can
  // close it again, and `go` hands a new focus object for every navigation, so a repeat opens it again.
  let handledFocus: DetailTabProps["focus"]
  createEffect(() => {
    const focus = props.focus
    if (focus === undefined || focus.composer === undefined) return
    if (!isNewNavigation(focus, handledFocus)) return
    handledFocus = focus
    setMode(canReview() && focus.composer === "review" ? "review" : "comment")
    setFailureHead(null)
    setOpen(true)
  })

  // Escape closes the popover wherever focus is inside the panel.
  createEffect(() => {
    if (!open()) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener("keydown", onKeyDown)
    onCleanup(() => document.removeEventListener("keydown", onKeyDown))
  })

  /** Clears the comment box only if it still holds what was sent, so an edit made while posting survives. */
  const clearCommentIf = (submitted: string) => {
    if (props.drafts.get(props.prKey).commentBody.trim() === submitted) {
      props.drafts.setCommentBody(props.prKey, "")
    }
  }

  const postComment = async (body: string): Promise<boolean> => {
    const result = await props.store.mutate(
      props.session,
      "prComment",
      { key: props.prKey, body },
      { invalidate: [props.prKey], failure: ctx.t("timeline.composer.comment.failed") },
    )
    return result !== undefined
  }

  const submitComment = async () => {
    const body = draft().commentBody.trim()
    if (body === "" || submitting() !== null) return
    setSubmitting("comment")
    const posted = await postComment(body)
    setSubmitting(null)
    if (!posted) return
    clearCommentIf(body)
    setOpen(false)
  }

  /** T3 Code posts the comment first and only closes when the comment reached the host. */
  const closeWithComment = async () => {
    if (submitting() !== null) return
    const body = draft().commentBody.trim()
    setSubmitting("close")
    if (body !== "") {
      const posted = await postComment(body)
      if (!posted) {
        setSubmitting(null)
        return
      }
      clearCommentIf(body)
    }
    const result = await props.store.mutate(
      props.session,
      "prRunAction",
      { key: props.prKey, action: "close" },
      {
        invalidate: [props.prKey],
        links: true,
        success: ctx.t("timeline.composer.comment.closed"),
        failure: ctx.t("timeline.composer.comment.closeFailed"),
      },
    )
    setSubmitting(null)
    if (result !== undefined) setOpen(false)
  }

  const reopenWithComment = async () => {
    if (submitting() !== null) return
    const body = draft().commentBody.trim()
    setSubmitting("reopen")
    if (body !== "") {
      const posted = await postComment(body)
      if (!posted) {
        setSubmitting(null)
        return
      }
      clearCommentIf(body)
    }
    const result = await props.store.mutate(
      props.session,
      "prRunAction",
      { key: props.prKey, action: "reopen" },
      {
        invalidate: [props.prKey],
        links: true,
        success: ctx.t("timeline.composer.comment.reopened"),
        failure: ctx.t("timeline.composer.comment.reopenFailed"),
      },
    )
    setSubmitting(null)
    if (result !== undefined) setOpen(false)
  }

  const ownPullRequest = () => props.detail.viewer.isAuthor
  const verdictOptions = (): { value: SubmitVerdict; label: string }[] => {
    const comment = { value: "comment" as const, label: ctx.t("timeline.composer.review.verdict.comment") }
    // GitHub refuses a verdict from the pull request's own author, so only the comment verdict is offered.
    if (ownPullRequest()) return [comment]
    return [
      comment,
      { value: "approve", label: ctx.t("timeline.composer.review.verdict.approve") },
      { value: "request_changes", label: ctx.t("timeline.composer.review.verdict.request_changes") },
    ]
  }

  const summaryPlaceholder = () => {
    const current = draft()
    const hasComments = submittableComments(current.comments).length > 0
    if (current.verdict === "approve" || current.body.trim() !== "" || hasComments) {
      return ctx.t("timeline.composer.review.summaryPlaceholder")
    }
    return ctx.t("timeline.composer.review.summaryPlaceholderNeeded")
  }

  /** T3 Code's gate: an approval needs nothing, a comment verdict needs a summary or a pending line comment. */
  const canSubmitReview = () => {
    const current = draft()
    if (ownPullRequest() && current.verdict !== "comment") return false
    return (
      current.verdict === "approve" ||
      current.body.trim() !== "" ||
      submittableComments(current.comments).length > 0
    )
  }

  const successTitle = (verdict: SubmitVerdict): string => {
    if (verdict === "approve") return ctx.t("timeline.composer.review.approved")
    if (verdict === "request_changes") return ctx.t("timeline.composer.review.changesRequested")
    return ctx.t("timeline.composer.review.submitted")
  }

  const submitReview = async (expectedHeadSha: string) => {
    if (reviewPending()) return
    const current = props.drafts.get(props.prKey)
    // What this submit sends. A comment or a summary the reader writes while the request is in flight is a new draft.
    const sending = submittableComments(current.comments)
    const sentIDs = sending.map((comment) => comment.id)
    const sentBody = current.body
    setReviewPending(true)
    const result = await props.store.mutate(
      props.session,
      "prSubmitReview",
      {
        key: props.prKey,
        verdict: current.verdict,
        body: sentBody,
        comments: sending,
        expectedHeadSha,
      },
      {
        invalidate: [props.prKey],
        success: successTitle(current.verdict),
        failure: ctx.t("timeline.composer.review.failedTitle"),
        // A refused head is not a generic failure: the draft stays and the reader decides to resubmit on the new
        // commits.
        onError: (error) => {
          if (error.type !== "stale_head") return false
          setFailureHead(expectedHeadSha)
          return true
        },
      },
    )
    setReviewPending(false)
    if (result === undefined) return
    const settlement = settleReview(props.drafts.get(props.prKey), sentIDs, sentBody)
    for (const id of settlement.remove) props.drafts.removeComment(props.prKey, id)
    if (settlement.clearBody) props.drafts.setBody(props.prKey, "")
    if (settlement.clearAll) props.drafts.clearReview(props.prKey)
    setFailureHead(null)
    setRetryFrom(null)
    setOpen(false)
    props.refresh()
  }

  const submitCurrentReview = () => {
    if (!canSubmitReview() || reviewPending()) return
    void submitReview(draft().headSha ?? props.detail.headSha)
  }

  // Resubmitting waits for the refreshed detail to show a head other than the one the host refused.
  createEffect(() => {
    const failed = retryFrom()
    if (failed === null) return
    const head = props.detail.headSha
    if (head === "" || head === failed) return
    untrack(() => {
      setRetryFrom(null)
      void submitReview(head)
    })
  })

  const retryOnNewCommits = () => {
    const failed = failureHead()
    if (failed === null) return
    setRetryFrom(failed)
    props.refresh()
  }

  const startEdit = (comment: ReviewDraftComment) => {
    setEditingID(comment.id)
    setEditingBody(comment.body)
  }

  const saveEdit = (comment: ReviewDraftComment) => {
    const body = savedCommentBody(editingBody())
    // A pending comment is never emptied: GitHub refuses the whole review over one blank thread.
    if (body === null) return
    props.drafts.updateComment(props.prKey, comment.id, body)
    setEditingID(null)
  }

  const commentDisabled = () => busy() || draft().commentBody.trim() === ""

  return (
    <Show when={allowed()}>
      <div class="oprs-timeline-composer">
        <Show when={open()}>
          <div
            class="oprs-timeline-composer-popover"
            role="dialog"
            aria-label={ctx.t(
              currentMode() === "review"
                ? "timeline.composer.title.review"
                : "timeline.composer.title.comment",
            )}
          >
            <header class="oprs-timeline-composer-head">
              <Show
                when={canComment() && canReview()}
                fallback={
                  <p class="oprs-timeline-composer-title">
                    {ctx.t(
                      currentMode() === "review"
                        ? "timeline.composer.title.review"
                        : "timeline.composer.title.comment",
                    )}
                  </p>
                }
              >
                <Segmented
                  value={mode()}
                  options={[
                    { value: "comment", label: ctx.t("timeline.composer.mode.comment") },
                    {
                      value: "review",
                      label: ctx.t("timeline.composer.mode.review"),
                      badge: pending() > 0 ? pending() : undefined,
                    },
                  ]}
                  onChange={(value) => setMode(value)}
                  label={ctx.t("timeline.composer.mode.label")}
                  size="small"
                />
              </Show>
              <ctx.ui.IconButton
                icon="close"
                label={ctx.t("timeline.composer.close")}
                variant="ghost-muted"
                size="small"
                onClick={() => setOpen(false)}
              />
            </header>

            <Show when={canReview()}>
              <div class="oprs-timeline-composer-form" hidden={currentMode() !== "review"}>
                <TextArea
                  value={draft().body}
                  onInput={(value) => props.drafts.setBody(props.prKey, value)}
                  onSubmit={submitCurrentReview}
                  placeholder={summaryPlaceholder()}
                  label={ctx.t("timeline.composer.review.summaryLabel")}
                  rows={3}
                  disabled={reviewPending()}
                  autofocus={mode() === "review"}
                />
                <div class="oprs-timeline-composer-toolbar">
                  <ctx.ui.Select
                    value={draft().verdict}
                    options={verdictOptions()}
                    onChange={(value) => props.drafts.setVerdict(props.prKey, value)}
                    label={ctx.t("timeline.composer.review.verdictLabel")}
                    disabled={reviewPending()}
                    placement="top-end"
                  />
                  <Show when={pending() > 0}>
                    <ctx.ui.Button
                      variant="ghost"
                      size="small"
                      icon="trash"
                      disabled={reviewPending()}
                      onClick={() => props.drafts.clearReview(props.prKey)}
                    >
                      {ctx.t("timeline.composer.review.discard")}
                    </ctx.ui.Button>
                  </Show>
                </div>
                <Show when={ownPullRequest()}>
                  <p class="oprs-timeline-composer-hint">
                    {ctx.t("timeline.composer.review.ownPullRequest")}
                  </p>
                </Show>
                <Show when={draft().comments.length > 0}>
                  <div class="oprs-timeline-pending">
                    <p class="oprs-timeline-pending-title">
                      {ctx.plural("timeline.composer.review.pendingTitle", draft().comments.length)}
                    </p>
                    <For each={draft().comments}>
                      {(comment) => (
                        <div class="oprs-timeline-pending-row">
                          <button
                            type="button"
                            class="oprs-timeline-pending-path oprs-mono oprs-truncate"
                            title={`${comment.path}:${comment.line}`}
                            onClick={() =>
                              props.go({
                                tab: "code",
                                path: comment.path,
                                line: comment.line,
                                side: comment.side,
                              })
                            }
                          >
                            {`${comment.path}:${comment.line}`}
                          </button>
                          <Show
                            when={editingID() === comment.id}
                            fallback={
                              <p class="oprs-timeline-pending-body oprs-truncate" title={comment.body}>
                                {comment.body.trim() === "" ? "—" : preview(comment.body)}
                              </p>
                            }
                          >
                            <div class="oprs-timeline-pending-edit">
                              <TextArea
                                value={editingBody()}
                                onInput={setEditingBody}
                                onSubmit={() => saveEdit(comment)}
                                label={ctx.t("timeline.composer.review.edit")}
                                rows={2}
                                disabled={reviewPending()}
                              />
                              <div class="oprs-timeline-pending-edit-actions">
                                <ctx.ui.Button variant="ghost" size="small" onClick={() => setEditingID(null)}>
                                  {ctx.t("common.cancel")}
                                </ctx.ui.Button>
                                <ctx.ui.Button
                                  variant="neutral"
                                  size="small"
                                  disabled={reviewPending() || savedCommentBody(editingBody()) === null}
                                  onClick={() => saveEdit(comment)}
                                >
                                  {ctx.t("common.save")}
                                </ctx.ui.Button>
                              </div>
                            </div>
                          </Show>
                          <Show when={editingID() !== comment.id}>
                            <ctx.ui.IconButton
                              icon="edit"
                              label={ctx.t("timeline.composer.review.edit")}
                              variant="ghost-muted"
                              size="small"
                              disabled={reviewPending()}
                              onClick={() => startEdit(comment)}
                            />
                          </Show>
                          <ctx.ui.IconButton
                            icon="trash"
                            label={ctx.t("timeline.composer.review.remove")}
                            variant="ghost-muted"
                            size="small"
                            disabled={reviewPending()}
                            onClick={() => props.drafts.removeComment(props.prKey, comment.id)}
                          />
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={failureHead() !== null}>
                  <div class="oprs-timeline-review-failure" role="alert">
                    <p class="oprs-timeline-review-failure-title">
                      {ctx.t("timeline.composer.review.failedTitle")}
                    </p>
                    <p class="oprs-timeline-composer-hint">
                      {ctx.t("timeline.composer.review.staleHint")}
                    </p>
                    <ctx.ui.Button variant="neutral" size="small" onClick={retryOnNewCommits}>
                      {ctx.t("timeline.composer.review.retryNewCommits")}
                    </ctx.ui.Button>
                  </div>
                </Show>
                <div class="oprs-timeline-composer-actions">
                  <Show when={!canSubmitReview()}>
                    <p class="oprs-timeline-composer-meta">
                      {ctx.t("timeline.composer.review.summaryPlaceholderNeeded")}
                    </p>
                  </Show>
                  <ctx.ui.Button
                    variant="contrast"
                    size="small"
                    disabled={!canSubmitReview() || reviewPending()}
                    onClick={submitCurrentReview}
                  >
                    {reviewPending()
                      ? ctx.t("timeline.composer.review.submitting")
                      : ctx.t("timeline.composer.review.submit")}
                  </ctx.ui.Button>
                </div>
              </div>
            </Show>

            <Show when={canComment()}>
              <div class="oprs-timeline-composer-form" hidden={currentMode() !== "comment"}>
                <TextArea
                  value={draft().commentBody}
                  onInput={(value) => props.drafts.setCommentBody(props.prKey, value)}
                  onSubmit={() => void submitComment()}
                  placeholder={ctx.t("timeline.composer.comment.placeholder")}
                  label={ctx.t("timeline.composer.comment.label")}
                  rows={3}
                  disabled={busy()}
                  autofocus={mode() === "comment"}
                />
                <div class="oprs-timeline-composer-actions">
                  <Show when={props.detail.state === "open" && props.detail.viewer.canClose}>
                    <ctx.ui.Button
                      variant="danger"
                      size="small"
                      busy={submitting() === "close"}
                      disabled={submitting() === null && draft().commentBody.trim() === ""}
                      onClick={() => confirm.press("close", () => void closeWithComment())}
                    >
                      {submitting() === "close"
                        ? ctx.t("timeline.composer.comment.closing")
                        : confirm.armed("close")
                          ? ctx.t("timeline.composer.comment.confirmClose")
                          : ctx.t("timeline.composer.comment.closeWith")}
                    </ctx.ui.Button>
                  </Show>
                  <Show when={props.detail.state === "closed" && props.detail.viewer.canReopen}>
                    <ctx.ui.Button
                      variant="ghost"
                      size="small"
                      busy={submitting() === "reopen"}
                      disabled={submitting() === null && draft().commentBody.trim() === ""}
                      onClick={() => void reopenWithComment()}
                    >
                      {submitting() === "reopen"
                        ? ctx.t("timeline.composer.comment.reopening")
                        : ctx.t("timeline.composer.comment.reopenWith")}
                    </ctx.ui.Button>
                  </Show>
                  <ctx.ui.Button
                    variant="contrast"
                    size="small"
                    disabled={commentDisabled()}
                    onClick={() => void submitComment()}
                  >
                    {submitting() === "comment"
                      ? ctx.t("timeline.composer.comment.posting")
                      : ctx.t("timeline.composer.comment.submit")}
                  </ctx.ui.Button>
                </div>
              </div>
            </Show>
          </div>
        </Show>

        <span class="oprs-timeline-composer-anchor" data-open={open() ? "true" : undefined}>
          <ctx.ui.Tooltip value={triggerLabel()}>
            <ctx.ui.IconButton
              icon="comment"
              label={triggerLabel()}
              variant="ghost"
              size="normal"
              onClick={() => (open() ? setOpen(false) : openComposer())}
            />
          </ctx.ui.Tooltip>
          <Show when={pending() > 0}>
            <span class="oprs-timeline-composer-badge" aria-hidden="true">
              {pending()}
            </span>
          </Show>
        </span>
      </div>
    </Show>
  )
}
