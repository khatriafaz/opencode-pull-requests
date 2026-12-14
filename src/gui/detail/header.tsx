import { Show, createSignal, onCleanup, type JSX } from "solid-js"
import { usePlugin, type UiMenuEntry } from "@opencode/plugin/gui"
import { displayState } from "../../key"
import { CHECKS_POLL_MS, LINKS_POLL_MS } from "../state"
import { ActorLabel, DiffStat, RelativeTime, StateIcon } from "../parts"
import type { definition } from "../definition"
import type { ChecksState, UpdateMethod } from "../../types"
import { ActionsMenu, ApproveButton, CheckoutMenu, PrimaryAction, runPullRequestAction } from "./actions"
import type { DetailTab, DetailTabProps } from "./types"

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestDetailCrumbs.tsx,
 * PullRequestDetailLayout.tsx, PullRequestTitleEditor.tsx and the header block of PullRequestDetailPanel.tsx.
 *
 * The detail panel's header: the repository crumb and number, the action row, the editable title, the author row and the
 * branch row. It owns no data beyond the title draft; checks and linked sessions come from the store.
 */
export function DetailHeader(props: DetailTabProps & { tab: DetailTab; onTab(tab: DetailTab): void }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const checks = props.store.use(
    () => props.session,
    "prChecks",
    () => ({ key: props.prKey }),
    { pollMs: () => (checksPending() ? CHECKS_POLL_MS : undefined) },
  )
  /** Finished checks do not change by themselves, so only a pending run is polled. */
  function checksPending(): boolean {
    return checks().data?.state === "pending"
  }
  const linkedSessions = props.store.use(
    () => props.session,
    "linksSessions",
    () => ({ key: props.prKey }),
    { pollMs: LINKS_POLL_MS },
  )
  // A fresh checks read wins over the detail read, so the primary control follows the checks as they finish.
  const checksState = (): ChecksState => checks().data?.state ?? props.detail.checks
  const sessions = () => linkedSessions().data?.sessions ?? []
  const tone = () => displayState(props.detail)
  const checkoutCommand = () => `gh pr checkout ${props.prKey.number}`

  const openRepository = () => ctx.system.openExternal(props.detail.repositoryUrl)
  const openOnGitHub = () => ctx.system.openExternal(props.detail.url)
  const linkedItems = (): UiMenuEntry[] =>
    sessions().map((session) => ({
      label: session.title ?? ctx.t("detail.linked.session"),
      icon: "sessions-stack",
      onSelect: () => ctx.tabs.open({ server: props.session.server.id, id: session.sessionID }, { focus: true }),
    }))

  // --- copying the branch name ----------------------------------------------------------------------------------------
  // The chip the branch row used to carry is now one quiet icon button; it acknowledges the copy for 1.5 s.
  const [copiedBranch, setCopiedBranch] = createSignal(false)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (copiedTimer !== undefined) clearTimeout(copiedTimer)
  })
  const copyBranch = () => {
    ctx.system
      .copy(props.detail.headBranch)
      .then(() => {
        setCopiedBranch(true)
        if (copiedTimer !== undefined) clearTimeout(copiedTimer)
        copiedTimer = setTimeout(() => setCopiedBranch(false), 1500)
      })
      .catch(() => ctx.toast.show({ variant: "error", title: ctx.t("detail.copy.branchFailed") }))
  }
  const copyBranchLabel = () => ctx.t(copiedBranch() ? "detail.copy.branchDone" : "detail.copy.branch")

  // --- title editing -------------------------------------------------------------------------------------------------
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [saving, setSaving] = createSignal(false)

  const beginEdit = () => {
    setDraft(props.detail.title)
    setEditing(true)
  }
  const cancelEdit = () => setEditing(false)
  const saveTitle = async () => {
    const next = draft().trim()
    if (next === "" || next === props.detail.title) {
      setEditing(false)
      return
    }
    setSaving(true)
    setEditing(false)
    const result = await props.store.mutate(
      props.session,
      "prUpdate",
      { key: props.prKey, title: next },
      { invalidate: [props.prKey], links: true, failure: ctx.t("detail.title.failed") },
    )
    setSaving(false)
    // T3 Code reopens the editor with what was typed when the host refused the new title.
    if (result === undefined) {
      setDraft(next)
      setEditing(true)
    }
  }
  const onTitleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
  }

  // --- base freshness ------------------------------------------------------------------------------------------------
  const behindBy = () => props.detail.behindBy ?? 0
  const showsFreshness = () =>
    props.detail.state === "open" &&
    behindBy() > 0 &&
    props.detail.mergeability === "mergeable" &&
    props.detail.viewer.canUpdateBranch
  const updateBranch = (method: UpdateMethod) =>
    void runPullRequestAction(ctx, props, "update-branch", {
      updateMethod: method,
      // The head the user is looking at, so a branch that moved under them is refused instead of updated unseen.
      expectedHeadSha: props.detail.headSha,
      success: ctx.t("detail.toast.branchUpdated"),
      rebaseHint: method === "rebase",
    })
  const updateItems = (): UiMenuEntry[] => [
    { label: ctx.t("detail.update.merge"), icon: "branch", onSelect: () => updateBranch("merge") },
    { label: ctx.t("detail.update.rebase"), icon: "branch-out", onSelect: () => updateBranch("rebase") },
  ]

  return (
    <header class="oprs-detail-header">
      <div class="oprs-detail-crumbs">
        <div class="oprs-detail-crumb-left">
          <ctx.ui.Tooltip value={ctx.t("detail.repo.open", { repository: props.detail.repository })}>
            <button type="button" class="oprs-detail-repo" onClick={openRepository}>
              <ctx.ui.Icon name="github" size="small" />
              <span class="oprs-truncate">{props.detail.repository}</span>
            </button>
          </ctx.ui.Tooltip>
          <Show when={props.detail.isPrivate}>
            <ctx.ui.Tooltip value={ctx.t("detail.private")}>
              <span class="oprs-detail-private" role="img" aria-label={ctx.t("detail.private")}>
                <ctx.ui.Icon name="lock" size="small" />
              </span>
            </ctx.ui.Tooltip>
          </Show>
          <span class="oprs-detail-state">
            <StateIcon
              state={tone()}
              size="small"
              conflict={props.detail.mergeability === "conflicting"}
            />
          </span>
          <ctx.ui.Tooltip value={ctx.t("detail.number.open", { number: props.prKey.number })}>
            <button
              type="button"
              class="oprs-detail-number"
              onClick={openOnGitHub}
              aria-label={ctx.t("detail.number.open", { number: props.prKey.number })}
            >
              <span>#{props.prKey.number}</span>
              <ctx.ui.Icon name="arrow-up-right" size="small" />
            </button>
          </ctx.ui.Tooltip>
        </div>

        <div class="oprs-detail-actions">
          <ApproveButton {...props} tab={props.tab} />
          <PrimaryAction {...props} checks={checksState()} />
          <CheckoutMenu {...props} />
          <Show when={sessions().length > 0}>
            <ctx.ui.Tooltip value={ctx.plural("detail.linked", sessions().length)}>
              <ctx.ui.Menu
                label={ctx.plural("detail.linked", sessions().length)}
                icon="sessions-stack"
                items={linkedItems()}
                placement="bottom-end"
              />
            </ctx.ui.Tooltip>
          </Show>
          <ActionsMenu {...props} checks={checksState()} />
        </div>
      </div>

      <div class="oprs-detail-title-row">
        <Show
          when={editing()}
          fallback={
            <>
              <h1 class="oprs-detail-title" title={props.detail.title}>
                {props.detail.title}
              </h1>
              <Show when={props.detail.viewer.canEdit}>
                <ctx.ui.IconButton
                  icon="edit"
                  variant="ghost-muted"
                  size="small"
                  label={ctx.t("detail.title.edit")}
                  class="oprs-reveal"
                  onClick={beginEdit}
                />
              </Show>
            </>
          }
        >
          <div class="oprs-detail-title-editor" onKeyDown={onTitleKeyDown}>
            <ctx.ui.TextInput
              value={draft()}
              label={ctx.t("detail.title.label")}
              autofocus
              onInput={setDraft}
              onSubmit={() => void saveTitle()}
            />
            <ctx.ui.Button variant="ghost" size="small" onClick={cancelEdit}>
              {ctx.t("common.cancel")}
            </ctx.ui.Button>
            <ctx.ui.Button variant="contrast" size="small" busy={saving()} onClick={() => void saveTitle()}>
              {ctx.t("common.save")}
            </ctx.ui.Button>
          </div>
        </Show>
      </div>

      <div class="oprs-detail-meta">
        <ActorLabel actor={props.detail.author} />
        <span class="oprs-muted">
          {ctx.t("detail.updated")} <RelativeTime time={props.detail.updatedAt} />
        </span>
        <span class="oprs-detail-dot" aria-hidden="true">·</span>
        <span class="oprs-muted oprs-detail-files">
          {ctx.plural("detail.files", props.detail.changedFiles)}
        </span>
        <DiffStat additions={props.detail.additions} deletions={props.detail.deletions} />
      </div>

      <div class="oprs-detail-branches">
        <span class="oprs-detail-branch oprs-truncate" title={props.detail.baseBranch}>
          {props.detail.baseBranch}
        </span>
        <Show when={props.detail.baseBranch !== props.detail.defaultBranch}>
          <ctx.ui.Tooltip value={ctx.t("detail.stacked")}>
            <span class="oprs-detail-stacked" role="img" aria-label={ctx.t("detail.stacked")}>
              <ctx.ui.Icon name="branch-out" size="small" />
            </span>
          </ctx.ui.Tooltip>
        </Show>
        <span class="oprs-detail-arrow" role="img" aria-label={ctx.t("detail.branch.receives")}>
          <ctx.ui.Icon name="arrow-left" size="small" />
        </span>
        <span class="oprs-detail-branch oprs-detail-branch-head oprs-truncate" title={props.detail.headBranch}>
          {props.detail.headBranch}
        </span>
        <ctx.ui.Tooltip value={copyBranchLabel()}>
          <ctx.ui.IconButton
            icon={copiedBranch() ? "check-small" : "copy"}
            label={copyBranchLabel()}
            variant="ghost-muted"
            size="small"
            onClick={copyBranch}
          />
        </ctx.ui.Tooltip>
        <Show when={showsFreshness()}>
          <ctx.ui.Tooltip value={ctx.plural("detail.behind", behindBy())}>
            <ctx.ui.Menu
              label={ctx.plural("detail.behind", behindBy())}
              trigger="icon"
              icon="refresh"
              items={updateItems()}
              placement="bottom-start"
            />
          </ctx.ui.Tooltip>
        </Show>
        <Show when={props.detail.isCrossRepository}>
          <span class="oprs-muted oprs-detail-fork">· {ctx.t("detail.fork")}</span>
        </Show>
      </div>
    </header>
  )
}
