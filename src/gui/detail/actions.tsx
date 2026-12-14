import { Show, createSignal, type JSX } from "solid-js"
import { usePlugin, type Context, type UiMenuEntry } from "@opencode/plugin/gui"
import { keyString, sameKey } from "../../key"
import { mergeMethodKey } from "../format"
import { startSession } from "../handoff"
import { Chip, ConfirmButton, StateIcon } from "../parts"
import { LINKS_POLL_MS } from "../state"
import type { definition } from "../definition"
import type {
  ChecksState,
  CheckoutMode,
  MergeMethod,
  PrAction,
  RunActionInput,
  UpdateMethod,
} from "../../types"
import {
  canApprove,
  effectiveMergeMethod,
  failureHint,
  menuEntries,
  menuModel,
  primaryControl,
  type MenuRow,
} from "./logic"
import type { DetailTab, DetailTabProps } from "./types"

/**
 * The detail header's controls: the one primary action, Approve, the "Check out" menu and the "…" menu. Every write
 * goes through `store.mutate` with the pull request in `invalidate`, and every failure is a toast named per action.
 */

// --- merge-method preference -----------------------------------------------------------------------------------------

const MERGE_METHOD_STORAGE_KEY = "opencode-pull-requests:merge-method:v1"
const MERGE_METHODS: readonly MergeMethod[] = ["merge", "squash", "rebase"]

/** The stored merge method, or null when none was chosen yet. */
function readMergeMethodPreference(): MergeMethod | null {
  try {
    if (typeof window === "undefined") return null
    const raw = window.localStorage.getItem(MERGE_METHOD_STORAGE_KEY)
    return MERGE_METHODS.find((method) => method === raw) ?? null
  } catch {
    return null
  }
}

const [mergeMethodPreference, setMergeMethodPreferenceSignal] = createSignal<MergeMethod | null>(
  readMergeMethodPreference(),
)

/**
 * The user's last merge-method choice, remembered across windows and app runs. The definition declares no
 * `Store.global` for it (this file may not change the definition), so it lives in module state backed by
 * `localStorage`, like the review drafts.
 */
export { mergeMethodPreference }

/** Remembers the merge method the user picked in the menu. */
export function setMergeMethodPreference(method: MergeMethod): void {
  setMergeMethodPreferenceSignal(method)
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(MERGE_METHOD_STORAGE_KEY, method)
  } catch {
    // A full or unavailable storage must not break the menu; the module state still holds the choice.
  }
}

// --- running an action -----------------------------------------------------------------------------------------------

/** Props of the action controls: the detail tab's props plus the live checks state. */
export interface DetailActionProps extends DetailTabProps {
  /** The checks state the primary control should judge (the latest read, else the detail's own). */
  readonly checks: ChecksState
}

/** Optional details of a `prRunAction` call. */
export interface RunActionOptions {
  mergeMethod?: MergeMethod
  updateMethod?: UpdateMethod
  expectedHeadSha?: string
  success?: string
  /** A note shown in a second toast when a rebase update is refused. */
  rebaseHint?: boolean
}

// The actions currently being sent, keyed `<pull request>:<action>`. A second click on the same action while the
// first one is in flight is a no-op: the detail still says "Merge" until the invalidated read returns, so two arm-
// then-confirm cycles would otherwise send the same mutation twice and GitHub would refuse the second one out loud.
const inFlightActions = new Set<string>()

/**
 * Runs one `prRunAction`, showing the per-action failure title and the given success toast. Returns whether the call
 * was made: a repeat of an action already in flight for this pull request is skipped.
 */
export async function runPullRequestAction(
  ctx: Context,
  props: DetailTabProps,
  action: PrAction,
  options: RunActionOptions = {},
): Promise<boolean> {
  const token = `${keyString(props.prKey)}:${action}`
  if (inFlightActions.has(token)) return false
  inFlightActions.add(token)
  try {
    const input: RunActionInput = { key: props.prKey, action }
    if (options.mergeMethod !== undefined) input.mergeMethod = options.mergeMethod
    if (options.updateMethod !== undefined) input.updateMethod = options.updateMethod
    if (options.expectedHeadSha !== undefined) input.expectedHeadSha = options.expectedHeadSha
    const result = await props.store.mutate(props.session, "prRunAction", input, {
      invalidate: [props.prKey],
      links: true,
      success: options.success,
      failure: ctx.t(failureHint(action)),
    })
    if (result === undefined && options.rebaseHint) {
      // The host's own message is already shown; this explains what a refused rebase usually means.
      ctx.toast.show({
        variant: "error",
        title: ctx.t(failureHint(action)),
        description: ctx.t("detail.update.rebaseHint"),
        duration: 12_000,
      })
    }
    return true
  } finally {
    inFlightActions.delete(token)
  }
}

// --- primary action --------------------------------------------------------------------------------------------------

/** The header's one prominent control: merge, ready, resolve, auto-merge, or the merged/closed chip. */
export function PrimaryAction(props: DetailActionProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [pending, setPending] = createSignal(false)
  const control = () => primaryControl(props.detail, props.checks)
  const method = () => effectiveMergeMethod(props.detail, mergeMethodPreference())
  const methodLabel = (value: MergeMethod) => ctx.t(mergeMethodKey(value))
  const autoMergeLabel = () => ctx.t(`detail.autoMerge.${method() ?? "merge"}`)
  // An armed auto-merge reports the method the host will use, which may differ from the selected one.
  const armedLabel = () => ctx.t(`detail.autoMerge.${props.detail.autoMergeMethod ?? method() ?? "merge"}`)

  const run = async (action: "merge" | "enable-auto-merge", success: string) => {
    const selected = method()
    if (selected === null || pending()) return
    setPending(true)
    try {
      await runPullRequestAction(ctx, props, action, {
        mergeMethod: selected,
        expectedHeadSha: props.detail.headSha,
        success,
      })
    } finally {
      setPending(false)
    }
  }
  const merge = () => void run("merge", ctx.t("detail.toast.merge"))
  const enableAutoMerge = () => void run("enable-auto-merge", ctx.t("detail.toast.autoMergeEnabled"))

  return (
    <>
      <Show when={control() === "merged" || control() === "closed"}>
        <Chip tone={control() === "merged" ? "merged" : "danger"}>
          <StateIcon state={control() === "merged" ? "merged" : "closed"} size="small" />
          {ctx.t(control() === "merged" ? "common.state.merged" : "common.state.closed")}
        </Chip>
      </Show>
      <Show when={control() === "merge"}>
        <ConfirmButton
          label={methodLabel(method() ?? "merge")}
          confirmLabel={ctx.t("detail.merge.confirm")}
          variant="contrast"
          size="normal"
          busy={pending()}
          icon="check"
          onConfirm={merge}
        />
      </Show>
      <Show when={control() === "ready"}>
        <ctx.ui.Button
          variant="contrast"
          size="normal"
          icon="review"
          onClick={() =>
            void runPullRequestAction(ctx, props, "ready", { success: ctx.t("detail.toast.ready") })
          }
        >
          {ctx.t("detail.ready")}
        </ctx.ui.Button>
      </Show>
      <Show when={control() === "resolve"}>
        <ctx.ui.Button
          variant="danger"
          size="normal"
          icon="warning"
          disabled={!props.act.ready}
          onClick={() => props.act.handoff("resolve-conflicts")}
        >
          {ctx.t("detail.resolveConflicts")}
        </ctx.ui.Button>
      </Show>
      <Show when={control() === "enable-auto-merge"}>
        <ConfirmButton
          label={autoMergeLabel()}
          confirmLabel={ctx.t("detail.autoMerge.confirm")}
          variant="contrast"
          size="normal"
          busy={pending()}
          icon="pin"
          onConfirm={enableAutoMerge}
        />
      </Show>
      <Show when={control() === "auto-merge-armed"}>
        <Chip tone="info">{armedLabel()}</Chip>
      </Show>
    </>
  )
}

// --- approve ---------------------------------------------------------------------------------------------------------

/** "Approve" (two clicks), the "Approved" chip once the viewer's review stands, or "Finish review" with a draft. */
export function ApproveButton(props: DetailTabProps & { tab: DetailTab }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [pending, setPending] = createSignal(false)
  const viewerLogin = () => props.detail.viewer.login

  // The viewer's own review, from the reviewer list the detail read includes.
  const approval = () => {
    const login = viewerLogin()
    if (login === null) return undefined
    const lower = login.toLowerCase()
    return props.detail.reviewers.find((reviewer) => reviewer.actor.login.toLowerCase() === lower)
  }
  const approved = () => {
    const reviewer = approval()
    return reviewer?.verdict === "approved" && !reviewer.stale
  }

  const approve = async () => {
    if (pending()) return
    setPending(true)
    await props.store.mutate(
      props.session,
      "prSubmitReview",
      {
        key: props.prKey,
        verdict: "approve",
        body: "",
        comments: [],
        expectedHeadSha: props.detail.headSha,
      },
      {
        invalidate: [props.prKey],
        links: true,
        success: ctx.t("detail.approve.done"),
        failure: ctx.t("detail.approve.failed"),
      },
    )
    setPending(false)
  }

  const finishReview = () => {
    // T3 Code opens the composer in review mode and leaves the reviewer's verdict alone; `DetailFocus.composer` is the
    // request the floating composer listens for.
    props.go({ tab: props.tab, composer: "review" })
  }

  return (
    <Show when={canApprove(props.detail)}>
      <Show
        when={props.drafts.pending(props.prKey) === 0}
        fallback={
          <ctx.ui.Button variant="neutral" size="normal" icon="comment" onClick={finishReview}>
            {ctx.t("detail.finishReview")}
          </ctx.ui.Button>
        }
      >
        <Show
          when={!approved()}
          fallback={<Chip tone="success">{ctx.t("detail.approved")}</Chip>}
        >
          <ConfirmButton
            label={ctx.t("detail.approve")}
            confirmLabel={ctx.t("detail.approve.confirm")}
            size="normal"
            busy={pending()}
            icon="check"
            onConfirm={approve}
          />
        </Show>
      </Show>
    </Show>
  )
}

// --- checkout --------------------------------------------------------------------------------------------------------

/** "Check out ▾": a separate worktree with its own session, the current repository's branch, or the command itself. */
export function CheckoutMenu(props: DetailTabProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [busy, setBusy] = createSignal(false)

  const checkout = async (mode: CheckoutMode) => {
    if (busy()) return
    setBusy(true)
    const progress = ctx.toast.show({
      variant: "loading",
      title: ctx.t("detail.checkout.preparing"),
      persistent: true,
    })
    const result = await props.store.mutate(
      props.session,
      "prCheckout",
      { directory: props.session.directory, key: props.prKey, mode },
      { invalidate: [props.prKey], links: true, failure: ctx.t("detail.checkout.failed") },
    )
    progress.dismiss()
    setBusy(false)
    if (result === undefined) return
    if (mode === "worktree") {
      await startSession(ctx, props.store, {
        from: props.session,
        directory: result.directory,
        title: `#${props.prKey.number} ${props.detail.title}`,
        link: props.prKey,
      })
      return
    }
    ctx.toast.show({ variant: "success", title: ctx.t("detail.checkout.done", { branch: result.branch }) })
  }

  // The checkout command the header used to show as a chip: copied from the menu, with the same words on screen.
  const checkoutCommand = () => `gh pr checkout ${props.prKey.number}`
  const copyCheckout = () => {
    ctx.system
      .copy(checkoutCommand())
      .then(() =>
        ctx.toast.show({ variant: "success", title: ctx.t("detail.copy.checkoutCommandDone") }),
      )
      .catch(() =>
        ctx.toast.show({ variant: "error", title: ctx.t("detail.copy.checkoutCommandFailed") }),
      )
  }

  // Two rows per mode: the host menu draws one line per row, so the mode's own description heads its action.
  const items = (): UiMenuEntry[] => [
    {
      type: "group",
      label: ctx.t("detail.checkout.worktreeHint"),
      items: [
        {
          label: ctx.t("detail.checkout.worktree"),
          icon: "outline-worktree",
          onSelect: () => void checkout("worktree"),
        },
      ],
    },
    {
      type: "group",
      label: ctx.t("detail.checkout.localHint"),
      items: [
        {
          label: ctx.t("detail.checkout.local"),
          icon: "branch",
          onSelect: () => void checkout("local"),
        },
      ],
    },
    { type: "separator" },
    { label: ctx.t("detail.copy.checkoutCommand"), icon: "copy", onSelect: copyCheckout },
  ]

  return (
    <ctx.ui.Menu
      label={ctx.t("detail.checkout")}
      trigger="button"
      icon="branch"
      items={items()}
      disabled={busy()}
      placement="bottom-end"
    />
  )
}

// --- "…" menu -------------------------------------------------------------------------------------------------------

/** Everything else the reader can do with the pull request, behind the header's overflow button. */
export function ActionsMenu(props: DetailActionProps): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [pending, setPending] = createSignal(false)
  const [savingEdits, setSavingEdits] = createSignal(false)
  const model = () => menuModel(props.detail, props.checks)
  const method = () => effectiveMergeMethod(props.detail, mergeMethodPreference())
  const links = props.store.use(
    () => props.session,
    "linksGet",
    () => ({ sessionID: props.session.id }),
    { pollMs: LINKS_POLL_MS },
  )
  const linked = () => (links().data?.links ?? []).some((link) => sameKey(link, props.prKey))

  // One row is being sent: every row that writes is disabled until the invalidated detail comes back, so a menu that
  // still offers "Merge now" cannot send a second merge for the same head.
  const perform = async (action: PrAction, success: string, options: RunActionOptions = {}) => {
    if (pending()) return
    setPending(true)
    try {
      await runPullRequestAction(ctx, props, action, { ...options, success })
    } finally {
      setPending(false)
    }
  }

  const mergeNow = () => {
    const selected = method()
    if (selected === null) return
    void perform("merge", ctx.t("detail.toast.merge"), {
      mergeMethod: selected,
      expectedHeadSha: props.detail.headSha,
    })
  }
  const enableAutoMerge = () => {
    const selected = method()
    if (selected === null) return
    void perform("enable-auto-merge", ctx.t("detail.toast.autoMergeEnabled"), {
      mergeMethod: selected,
      expectedHeadSha: props.detail.headSha,
    })
  }
  const close = async () => {
    if (pending()) return
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("detail.menu.closeTitle"),
      confirm: ctx.t("detail.menu.closeConfirm"),
      cancel: ctx.t("common.cancel"),
      danger: true,
    })
    if (confirmed) void perform("close", ctx.t("detail.toast.closed"))
  }
  const revert = async () => {
    if (pending()) return
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("detail.menu.revertTitle"),
      confirm: ctx.t("detail.menu.revertConfirm"),
      cancel: ctx.t("common.cancel"),
      danger: true,
    })
    if (confirmed) void perform("revert", ctx.t("detail.toast.revertOpened"))
  }
  const deleteBranch = async () => {
    if (pending()) return
    const branch = props.detail.headBranch
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("detail.deleteBranch.title", { branch }),
      description: ctx.t("detail.deleteBranch.description", {
        branch,
        repository: props.detail.repository,
      }),
      confirm: ctx.t("detail.deleteBranch.confirm"),
      cancel: ctx.t("common.cancel"),
      danger: true,
    })
    if (confirmed) void perform("delete-branch", ctx.t("detail.toast.branchDeleted"))
  }
  // A second toggle while the first write is on its way would save a value the user no longer sees.
  const saveMaintainerEdits = async (canModify: boolean) => {
    if (savingEdits()) return
    setSavingEdits(true)
    try {
      await props.store.mutate(
        props.session,
        "prUpdate",
        { key: props.prKey, maintainerCanModify: canModify },
        {
          invalidate: [props.prKey],
          links: true,
          failure: ctx.t("detail.failed.maintainerEdits"),
        },
      )
    } finally {
      setSavingEdits(false)
    }
  }
  const link = () =>
    void props.store.mutate(
      props.session,
      "linksLink",
      { sessionID: props.session.id, key: props.prKey, url: props.detail.url },
      { invalidate: [props.prKey], links: true, failure: ctx.t("detail.failed.link") },
    )
  const unlink = () =>
    void props.store.mutate(
      props.session,
      "linksUnlink",
      { sessionID: props.session.id, key: props.prKey },
      { invalidate: [props.prKey], links: true, failure: ctx.t("detail.failed.unlink") },
    )
  const openOnGitHub = () => ctx.system.openExternal(props.detail.url)
  const copy = (text: string, failure: string) => {
    ctx.system.copy(text).catch(() => ctx.toast.show({ variant: "error", title: failure }))
  }

  // Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): the rows of
  // apps/web/src/components/pullRequest/PullRequestActionsMenu.tsx, whose order `menuEntries` owns.
  const items = (): UiMenuEntry[] => {
    // A write is on its way: every row that writes waits for the invalidated detail, so a menu that still offers
    // "Merge now" cannot send a second merge for the same head.
    const blocked = pending() || savingEdits()
    const row = (key: MenuRow): UiMenuEntry[] => {
      switch (key) {
        case "refresh":
          return [
            {
              label: ctx.t("common.refresh"),
              icon: "refresh",
              disabled: props.store.read(props.session, "prDetail", { key: props.prKey }).refreshing,
              onSelect: () => props.refresh(),
            },
          ]
        // The host draws one line per row, so a row's own hint heads the group it sits in.
        case "ask":
          return [
            {
              type: "group",
              label: ctx.t("detail.menu.askHint"),
              items: [
                {
                  label: ctx.t("detail.menu.ask"),
                  icon: "comment",
                  disabled: !props.act.ready,
                  onSelect: () => props.act.handoff("ask"),
                },
              ],
            },
          ]
        case "explain":
          return [
            {
              type: "group",
              label: ctx.t("detail.menu.explainHint"),
              items: [
                {
                  label: ctx.t("detail.menu.explain"),
                  icon: "glasses",
                  disabled: !props.act.ready,
                  onSelect: () => props.act.handoff("explain"),
                },
              ],
            },
          ]
        case "fixFindings":
          return [
            {
              label: ctx.t("detail.menu.fixFindings"),
              icon: "flask",
              disabled: !props.act.ready,
              onSelect: () => props.act.handoff("fix-findings"),
            },
          ]
        case "ready":
          return [
            {
              label: ctx.t("detail.menu.ready"),
              icon: "review",
              disabled: blocked,
              onSelect: () => void perform("ready", ctx.t("detail.toast.ready")),
            },
          ]
        case "draft":
          return [
            {
              label: ctx.t("detail.menu.draft"),
              icon: "edit",
              disabled: blocked,
              onSelect: () => void perform("draft", ctx.t("detail.toast.draft")),
            },
          ]
        case "mergeNow":
          return [
            { label: ctx.t("detail.menu.mergeNow"), icon: "check", disabled: blocked, onSelect: mergeNow },
          ]
        case "enableAutoMerge":
          return [
            {
              label: ctx.t("detail.menu.enableAutoMerge"),
              icon: "pin",
              disabled: blocked,
              onSelect: enableAutoMerge,
            },
          ]
        case "disableAutoMerge":
          return [
            {
              label: ctx.t("detail.menu.disableAutoMerge"),
              icon: "pin",
              disabled: blocked,
              onSelect: () => void perform("disable-auto-merge", ctx.t("detail.toast.autoMergeDisabled")),
            },
          ]
        case "mergeMethods":
          return [
            {
              type: "group",
              label: ctx.t("detail.menu.mergeMethod"),
              items: model().mergeMethods.map((option) => ({
                label: ctx.t(mergeMethodKey(option)),
                icon: method() === option ? ("check" as const) : undefined,
                disabled: blocked,
                onSelect: () => setMergeMethodPreference(option),
              })),
            },
          ]
        case "updateMerge":
          return [
            {
              label: ctx.t("detail.update.merge"),
              icon: "branch",
              disabled: blocked,
              onSelect: () =>
                void perform("update-branch", ctx.t("detail.toast.branchUpdated"), {
                  updateMethod: "merge",
                  expectedHeadSha: props.detail.headSha,
                }),
            },
          ]
        case "updateRebase":
          return [
            {
              label: ctx.t("detail.update.rebase"),
              icon: "branch-out",
              disabled: blocked,
              onSelect: () =>
                void perform("update-branch", ctx.t("detail.toast.branchUpdated"), {
                  updateMethod: "rebase",
                  expectedHeadSha: props.detail.headSha,
                  rebaseHint: true,
                }),
            },
          ]
        case "open":
          return [{ label: ctx.t("common.openOnGitHub"), icon: "arrow-up-right", onSelect: openOnGitHub }]
        case "copyLink":
          return [
            {
              label: ctx.t("common.copyLink"),
              icon: "link",
              onSelect: () => copy(props.detail.url, ctx.t("detail.copy.linkFailed")),
            },
          ]
        case "copyNumber":
          return [
            {
              label: ctx.t("detail.menu.copyNumber"),
              icon: "copy",
              onSelect: () => copy(`#${props.prKey.number}`, ctx.t("detail.copy.numberFailed")),
            },
          ]
        case "close":
          return [
            {
              label: ctx.t("detail.menu.close"),
              icon: "circle-x",
              disabled: blocked,
              onSelect: () => void close(),
            },
          ]
        case "reopen":
          return [
            {
              label: ctx.t("detail.menu.reopen"),
              icon: "arrow-undo-down",
              disabled: blocked,
              onSelect: () => void perform("reopen", ctx.t("detail.toast.reopened")),
            },
          ]
        case "revert":
          return [
            {
              label: ctx.t("detail.menu.revert"),
              icon: "reset",
              disabled: blocked,
              onSelect: () => void revert(),
            },
          ]
        case "deleteBranch":
          return [
            {
              label: ctx.t("detail.menu.deleteBranch"),
              icon: "trash",
              disabled: blocked,
              onSelect: () => void deleteBranch(),
            },
          ]
        case "maintainerEdits":
          return [
            {
              type: "group",
              label: ctx.t("detail.menu.maintainerEditsHint"),
              items: [
                {
                  label: ctx.t("detail.menu.maintainerEdits"),
                  icon: props.detail.maintainerCanModify === true ? ("check" as const) : undefined,
                  disabled: blocked,
                  onSelect: () => void saveMaintainerEdits(!(props.detail.maintainerCanModify === true)),
                },
              ],
            },
          ]
        case "link":
          return [
            {
              label: linked() ? ctx.t("detail.menu.unlink") : ctx.t("detail.menu.link"),
              icon: "link",
              onSelect: linked() ? unlink : link,
            },
          ]
      }
    }
    const rows: UiMenuEntry[] = []
    for (const entry of menuEntries(props.detail, props.checks)) {
      if (entry === "separator") {
        rows.push({ type: "separator" })
        continue
      }
      rows.push(...row(entry))
    }
    return rows
  }

  return (
    <ctx.ui.Menu
      label={ctx.t("detail.actions")}
      items={items()}
      placement="bottom-end"
    />
  )
}
