import { For, Show, createEffect, createSignal, type JSX } from "solid-js"
import { usePlugin, type Context } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import type { Candidate, ChecksSummary } from "../../types"
import {
  Avatar,
  CandidatePicker,
  CheckStatusIcon,
  ConfirmButton,
  Empty,
  ErrorNote,
  LabelChip,
  Markdown,
  Section,
  Skeleton,
} from "../parts"
import { checkStatusKey, verdictKey } from "../format"
import { CHECKS_POLL_MS, type Resource } from "../state"
import { CommentCard, MarkdownEditor, ThreadCard } from "./comment-card"
import {
  CONVERSATION_PAGE,
  DEFAULT_CONVERSATION_FILTER,
  checksLine,
  conversationItems,
  filterConversation,
  pageConversation,
  reviewerDiff,
  reviewerRows,
  setMarkdownTaskChecked,
  type ConversationFilter,
  type ConversationItem,
  type ConversationOrder,
  type ReviewerRow,
} from "./summary-logic"
import type { DetailTabProps } from "./types"

/**
 * The Summary tab: reviewers and labels, the description with its task-list checkboxes, the checks list, and the
 * conversation (comments, review bodies and review threads) with its filter, order and paging.
 */

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx. */
const COMMENT_FILTER_STORAGE_KEY = "opencode-pull-requests:comment-filter:v1"

/** Whether a stored value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The stored comment filter, or the default (bots and resolved remarks hidden) when it is missing or broken. */
function readCommentFilter(): ConversationFilter {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_CONVERSATION_FILTER
    const raw = localStorage.getItem(COMMENT_FILTER_STORAGE_KEY)
    if (raw === null) return DEFAULT_CONVERSATION_FILTER
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return DEFAULT_CONVERSATION_FILTER
    return {
      bots: typeof parsed.bots === "boolean" ? parsed.bots : DEFAULT_CONVERSATION_FILTER.bots,
      resolved:
        typeof parsed.resolved === "boolean" ? parsed.resolved : DEFAULT_CONVERSATION_FILTER.resolved,
    }
  } catch {
    return DEFAULT_CONVERSATION_FILTER
  }
}

/** Stores the comment filter; a full or unavailable storage only makes it session-only. */
function writeCommentFilter(filter: ConversationFilter): void {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(COMMENT_FILTER_STORAGE_KEY, JSON.stringify(filter))
  } catch {
    // Nothing to do: the view keeps working with the filter it holds.
  }
}

/** How many comments the conversation rows stand for; a thread counts all of its remarks. */
function commentUnits(items: ConversationItem[]): number {
  return items.reduce(
    (total, item) => total + (item.kind === "comment" ? 1 : Math.max(1, item.thread.comments.length)),
    0,
  )
}

/** The Reviewers row's tooltip: "Name (@login): Approved", or the plain login while a review is only requested. */
function reviewerTooltip(ctx: Context, row: ReviewerRow): string {
  const login = row.reviewer.actor.login
  const name = row.reviewer.actor.name
  const named = name !== null && name !== "" && name !== login ? `${name} (@${login})` : login
  return ctx.t("summary.reviewers.verdict", {
    name: named,
    verdict: ctx.t(verdictKey(row.reviewer.verdict ?? "pending", row.reviewer.stale)),
  })
}

/** The Summary tab. */
export function SummaryTab(props: DetailTabProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui

  const [descriptionOpen, setDescriptionOpen] = createSignal(true)
  const [checksOpen, setChecksOpen] = createSignal(false)
  const [commentsOpen, setCommentsOpen] = createSignal(true)
  const [editingDescription, setEditingDescription] = createSignal(false)
  const [savingDescription, setSavingDescription] = createSignal(false)
  const [filter, setFilter] = createSignal<ConversationFilter>(readCommentFilter())
  const [order, setOrder] = createSignal<ConversationOrder>("newest")
  const [pages, setPages] = createSignal(1)
  let descriptionNode: HTMLDivElement | undefined
  let checksSection: HTMLDivElement | undefined

  // A link that names the checks section opens it and brings it into view, as T3's reveal does.
  createEffect(() => {
    if (props.focus?.checks !== true) return
    setChecksOpen(true)
    checksSection?.scrollIntoView({ block: "nearest" })
  })
  createEffect(() => writeCommentFilter(filter()))

  // Reads load only while this tab is the shown one; the checks poll while something is still running.
  const checks: () => Resource<ChecksSummary> = props.store.use(
    () => props.session,
    "prChecks",
    () => (props.visible ? { key: props.prKey } : undefined),
    { pollMs: (): number | undefined => (checks().data?.state === "pending" ? CHECKS_POLL_MS : undefined) },
  )
  const activity = props.store.use(
    () => props.session,
    "prActivity",
    () => (props.visible ? { key: props.prKey } : undefined),
  )

  const retryChecks = () => void props.store.load(props.session, "prChecks", { key: props.prKey }, { fresh: true })
  const retryActivity = () =>
    void props.store.load(props.session, "prActivity", { key: props.prKey }, { fresh: true })

  // --- description ------------------------------------------------------------------------------------------------

  const saveDescription = async (body: string): Promise<boolean> => {
    if (savingDescription()) return false
    setSavingDescription(true)
    const result = await props.store.mutate(
      props.session,
      "prUpdate",
      { key: props.prKey, body },
      { invalidate: [props.prKey], failure: ctx.t("summary.description.saveFailed") },
    )
    setSavingDescription(false)
    if (result) setEditingDescription(false)
    return result !== undefined
  }

  // The host renders task lists as real checkboxes; a click on the n-th one toggles the n-th task in the body. The
  // browser has already flipped the box, so every path that keeps the body as it was has to put it back.
  const onDescriptionClick = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return
    const wrapper = descriptionNode
    if (!wrapper) return
    const selected = target.checked
    const revert = () => {
      target.checked = !selected
    }
    if (!props.detail.viewer.canEdit || savingDescription()) {
      revert()
      return
    }
    const boxes = Array.from(wrapper.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    const index = boxes.indexOf(target)
    if (index < 0) {
      revert()
      return
    }
    const next = setMarkdownTaskChecked(props.detail.body, index, selected)
    if (next === props.detail.body) {
      revert()
      return
    }
    void saveDescription(next)
      .then((saved) => {
        if (!saved) revert()
      })
      .catch(() => revert())
  }

  // --- reviewers and labels ---------------------------------------------------------------------------------------

  // The kinds the candidate list reported, so a team picked from it is requested as a team.
  const reviewerKinds = new Map<string, "user" | "team">()
  const reviewers = () => reviewerRows(props.detail)
  // The picker keeps every requested reviewer ticked; a requested team rides along in `selected` so it stays untouched.
  const requestedReviewers = () =>
    props.detail.reviewers
      .filter((reviewer) => reviewer.requested)
      .map((reviewer) => reviewer.id ?? reviewer.actor.login)

  const loadReviewers = async (search: string): Promise<Candidate[]> => {
    const result = await props.store.load(props.session, "reviewerCandidates", { key: props.prKey, search })
    const candidates = result?.candidates ?? []
    for (const candidate of candidates) reviewerKinds.set(candidate.id, candidate.kind ?? "user")
    return candidates
  }

  const applyReviewers = (selected: string[]) => {
    const { add, remove } = reviewerDiff(props.detail.reviewers, selected, reviewerKinds)
    if (add.length === 0 && remove.length === 0) return
    void props.store.mutate(
      props.session,
      "prRequestReviewers",
      { key: props.prKey, add, remove },
      { invalidate: [props.prKey] },
    )
  }

  const loadLabels = async (search: string): Promise<Candidate[]> => {
    const result = await props.store.load(props.session, "labelCandidates", { key: props.prKey, search })
    return result?.candidates ?? []
  }

  const applyLabels = (selected: string[]) => {
    void props.store.mutate(
      props.session,
      "prSetLabels",
      { key: props.prKey, labels: selected },
      { invalidate: [props.prKey] },
    )
  }

  // --- checks -----------------------------------------------------------------------------------------------------

  const checksTitle = () => {
    const data = checks().data
    const parts = data === undefined ? [] : checksLine(data)
    const title = ctx.t("summary.checks.title")
    if (parts.length === 0) return title
    return `${title} · ${parts.map((part) => ctx.plural(part.key, part.count)).join(", ")}`
  }

  const approveWorkflows = () => {
    void props.store.mutate(
      props.session,
      "prRunAction",
      { key: props.prKey, action: "approve-workflows" },
      { invalidate: [props.prKey] },
    )
  }

  // --- conversation -----------------------------------------------------------------------------------------------

  const conversation = () => {
    const data = activity().data
    if (data === undefined) return undefined
    const items = conversationItems(data)
    const filtered = filterConversation(items, filter())
    const paged = pageConversation(filtered.shown, order(), pages())
    return { data, items, filtered, paged }
  }

  const filterLabel = () => {
    const hidden = conversation()?.filtered.hidden ?? 0
    return hidden > 0
      ? ctx.plural("summary.comments.filterHidden", hidden)
      : ctx.t("summary.comments.filter")
  }

  const renderItem = (item: ConversationItem): JSX.Element =>
    item.kind === "comment" ? (
      <CommentCard {...props} comment={item.comment} />
    ) : (
      <ThreadCard {...props} thread={item.thread} defaultCollapsed={item.thread.isResolved} />
    )

  return (
    <div class="oprs-scroll oprs-summary">
      <section class="oprs-summary-meta">
        <div class="oprs-summary-meta-row">
          <span class="oprs-summary-meta-label">
            <span>{ctx.t("summary.reviewers.label")}</span>
          </span>
          <div class="oprs-summary-meta-value">
            <Show
              when={reviewers().length > 0}
              fallback={<span class="oprs-summary-none">{ctx.t("summary.reviewers.none")}</span>}
            >
              <div class="oprs-summary-avatars">
                <For each={reviewers()}>
                  {(row) => (
                    <ui.Tooltip value={reviewerTooltip(ctx, row)} placement="bottom">
                      <span class={`oprs-summary-avatar oprs-summary-tone-${row.tone}`}>
                        <Avatar actor={row.reviewer.actor} size={20} />
                      </span>
                    </ui.Tooltip>
                  )}
                </For>
              </div>
            </Show>
            <Show when={props.detail.viewer.canRequestReviewers}>
              <CandidatePicker
                title={ctx.t("summary.reviewers.request")}
                selected={requestedReviewers()}
                load={loadReviewers}
                onApply={applyReviewers}
                trigger={
                  <ui.Tooltip value={ctx.t("summary.reviewers.request")}>
                    <ui.IconButton
                      icon="plus-small"
                      label={ctx.t("summary.reviewers.request")}
                      variant="ghost-muted"
                      size="small"
                    />
                  </ui.Tooltip>
                }
              />
            </Show>
          </div>
        </div>
        <div class="oprs-summary-meta-row">
          <span class="oprs-summary-meta-label">
            <span>{ctx.t("summary.labels.label")}</span>
          </span>
          <div class="oprs-summary-meta-value">
            <Show
              when={props.detail.labels.length > 0}
              fallback={<span class="oprs-summary-none">{ctx.t("summary.labels.none")}</span>}
            >
              <For each={props.detail.labels}>{(label) => <LabelChip label={label} />}</For>
            </Show>
            <Show when={props.detail.viewer.canLabel}>
              <CandidatePicker
                title={ctx.t("summary.labels.change")}
                selected={props.detail.labels.map((label) => label.name)}
                load={loadLabels}
                onApply={applyLabels}
                trigger={
                  <ui.Tooltip value={ctx.t("summary.labels.change")}>
                    <ui.IconButton
                      icon="plus-small"
                      label={ctx.t("summary.labels.change")}
                      variant="ghost-muted"
                      size="small"
                    />
                  </ui.Tooltip>
                }
              />
            </Show>
          </div>
        </div>
      </section>

      <Section
        title={ctx.t("summary.description.title")}
        open={descriptionOpen()}
        onToggle={setDescriptionOpen}
        actions={
          <Show when={props.detail.viewer.canEdit && !editingDescription()}>
            <ui.Tooltip value={ctx.t("summary.description.edit")}>
              <ui.IconButton
                icon="edit-small-2"
                label={ctx.t("summary.description.edit")}
                variant="ghost-muted"
                size="small"
                class="oprs-summary-edit"
                onClick={() => setEditingDescription(true)}
              />
            </ui.Tooltip>
          </Show>
        }
      >
        <Show
          when={editingDescription()}
          fallback={
            <div
              class="oprs-summary-description"
              ref={(element) => (descriptionNode = element)}
              onClick={onDescriptionClick}
            >
              <Markdown
                text={props.detail.body.trim() === "" ? ctx.t("summary.description.empty") : props.detail.body}
              />
            </div>
          }
        >
          <MarkdownEditor
            value={props.detail.body}
            label={ctx.t("summary.description.edit")}
            placeholder={ctx.t("summary.description.placeholder")}
            allowEmpty
            saving={savingDescription()}
            onSave={(body) => void saveDescription(body)}
            onCancel={() => setEditingDescription(false)}
          />
        </Show>
      </Section>

      <div class="oprs-summary-anchor" ref={(element) => (checksSection = element)}>
        <Section title={checksTitle()} open={checksOpen()} onToggle={setChecksOpen}>
          <Show when={props.visible} fallback={null}>
            <Show
              when={checks().error}
              fallback={
                <Show when={checks().data} fallback={<Skeleton rows={3} />}>
                  {(data) => (
                    <div class="oprs-summary-checks">
                      <Show
                        when={data().checks.length > 0}
                        fallback={<Empty title={ctx.t("summary.checks.empty")} />}
                      >
                        <For each={data().checks}>
                          {(check) => (
                            <div class="oprs-summary-check">
                              <button
                                type="button"
                                class="oprs-summary-check-main"
                                disabled={check.url === null}
                                onClick={() => {
                                  if (check.url !== null) ctx.system.openExternal(check.url)
                                }}
                              >
                                <CheckStatusIcon status={check.status} />
                                <span class="oprs-summary-check-name oprs-truncate">{check.name}</span>
                                <Show when={check.workflow}>
                                  <span class="oprs-summary-check-workflow oprs-truncate oprs-muted">
                                    {check.workflow}
                                  </span>
                                </Show>
                                <span class="oprs-summary-check-status oprs-muted">
                                  {ctx.t(checkStatusKey(check.status))}
                                </span>
                              </button>
                              <Show when={check.status === "failed" || check.status === "cancelled"}>
                                <span class="oprs-summary-check-action">
                                  <ui.Tooltip value={ctx.t("summary.checks.fix")}>
                                    <ui.IconButton
                                      icon="bolt"
                                      label={ctx.t("summary.checks.fix")}
                                      variant="ghost-muted"
                                      size="small"
                                      onClick={() => props.act.fixCheck(check.name)}
                                    />
                                  </ui.Tooltip>
                                </span>
                              </Show>
                            </div>
                          )}
                        </For>
                      </Show>
                      <Show when={data().workflowApprovalsRequired > 0 && props.detail.viewer.canMerge}>
                        <div class="oprs-summary-approve">
                          <ConfirmButton
                            label={ctx.t("summary.checks.approve")}
                            confirmLabel={ctx.t("summary.checks.approveConfirm")}
                            size="small"
                            onConfirm={approveWorkflows}
                          />
                        </div>
                      </Show>
                    </div>
                  )}
                </Show>
              }
            >
              {(error) => <ErrorNote error={error()} compact onRetry={retryChecks} />}
            </Show>
          </Show>
        </Section>
      </div>

      <Section
        title={ctx.t("summary.comments.heading")}
        count={props.detail.commentCount}
        open={commentsOpen()}
        onToggle={setCommentsOpen}
        actions={
          <div class="oprs-summary-comment-actions">
            <ui.Tooltip value={filterLabel()}>
              <ui.Menu
                label={filterLabel()}
                trigger="icon"
                icon="funnel"
                items={[
                  {
                    label: ctx.t("summary.comments.filter.bots"),
                    icon: filter().bots ? "check-small" : undefined,
                    onSelect: () => setFilter({ ...filter(), bots: !filter().bots }),
                  },
                  {
                    label: ctx.t("summary.comments.filter.resolved"),
                    icon: filter().resolved ? "check-small" : undefined,
                    onSelect: () => setFilter({ ...filter(), resolved: !filter().resolved }),
                  },
                ]}
              />
            </ui.Tooltip>
            <ui.Button
              variant="ghost-muted"
              size="small"
              icon="sort"
              onClick={() => setOrder(order() === "newest" ? "oldest" : "newest")}
            >
              {order() === "newest" ? ctx.t("summary.comments.newest") : ctx.t("summary.comments.oldest")}
            </ui.Button>
          </div>
        }
      >
        <Show when={props.visible} fallback={null}>
          <Show
            when={activity().error}
            fallback={
              <Show when={conversation()} fallback={<Skeleton rows={4} />}>
                {(state) => (
                  <>
                    <Show when={state().data.truncated}>
                      <p class="oprs-summary-banner">
                        {ctx.plural("summary.comments.truncated", commentUnits(state().items))}
                      </p>
                    </Show>
                    <Show
                      when={state().items.length > 0}
                      fallback={<Empty title={ctx.t("summary.comments.empty")} />}
                    >
                      <Show
                        when={state().filtered.shown.length > 0}
                        fallback={
                          <p class="oprs-summary-muted-line oprs-muted">
                            {ctx.plural("summary.comments.hidden", state().filtered.hidden)}
                          </p>
                        }
                      >
                        <div class="oprs-summary-conversation">
                          <Show when={order() === "oldest" && state().paged.hidden > 0}>
                            <ui.Button
                              variant="neutral"
                              size="small"
                              class="oprs-summary-page"
                              onClick={() => setPages(pages() + 1)}
                            >
                              {ctx.plural("summary.comments.more", state().paged.hidden, {
                                shown: Math.min(state().paged.hidden, CONVERSATION_PAGE),
                              })}
                            </ui.Button>
                          </Show>
                          <For each={state().paged.shown}>{renderItem}</For>
                          <Show when={order() === "newest" && state().paged.hidden > 0}>
                            <ui.Button
                              variant="neutral"
                              size="small"
                              class="oprs-summary-page"
                              onClick={() => setPages(pages() + 1)}
                            >
                              {ctx.plural("summary.comments.more", state().paged.hidden, {
                                shown: Math.min(state().paged.hidden, CONVERSATION_PAGE),
                              })}
                            </ui.Button>
                          </Show>
                          <Show when={pages() > 1}>
                            <ui.Button
                              variant="ghost-muted"
                              size="small"
                              class="oprs-summary-page"
                              onClick={() => setPages(1)}
                            >
                              {ctx.t("summary.comments.fewer", { count: CONVERSATION_PAGE })}
                            </ui.Button>
                          </Show>
                        </div>
                      </Show>
                    </Show>
                  </>
                )}
              </Show>
            }
          >
            {(error) => <ErrorNote error={error()} compact onRetry={retryActivity} />}
          </Show>
        </Show>
      </Section>
    </div>
  )
}
