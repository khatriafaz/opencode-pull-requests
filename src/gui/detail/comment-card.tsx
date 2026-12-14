import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import type { Actor, PrComment, ReactionContent, ReviewThread } from "../../types"
import { Avatar, Chip, Markdown, RelativeTime, Segmented, TextArea } from "../parts"
import { fullTime, verdictKey } from "../format"
import { quoteForChat } from "./summary-logic"
import type { DetailTabProps } from "./types"

/**
 * The conversation cards the Summary and Timeline tabs share: one comment or review body, one review thread, and the
 * reaction bar both draw. The exports here are a contract with the other detail views.
 */

/** A card's author: the 20px avatar, the login as the card's title, and the bot tag. */
function CardActor(props: { actor: Actor | null }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  return (
    <span class="oprs-summary-card-actor">
      <Avatar actor={props.actor} size={20} />
      <span class="oprs-summary-card-author oprs-truncate">
        {props.actor?.login ?? ctx.t("common.ghost")}
      </span>
      <Show when={props.actor?.isBot}>
        <Chip>{ctx.t("common.bot")}</Chip>
      </Show>
    </span>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------------------------------------------------

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestReactions.tsx
// reaction order. GitHub's eight reactions, in the order T3 Code lists them.
const REACTIONS: readonly { content: ReactionContent; name: string; emoji: string }[] = [
  { content: "THUMBS_UP", name: "summary.reaction.thumbsUp", emoji: "👍" },
  { content: "THUMBS_DOWN", name: "summary.reaction.thumbsDown", emoji: "👎" },
  { content: "LAUGH", name: "summary.reaction.laugh", emoji: "😄" },
  { content: "HOORAY", name: "summary.reaction.hooray", emoji: "🎉" },
  { content: "CONFUSED", name: "summary.reaction.confused", emoji: "😕" },
  { content: "HEART", name: "summary.reaction.heart", emoji: "❤️" },
  { content: "ROCKET", name: "summary.reaction.rocket", emoji: "🚀" },
  { content: "EYES", name: "summary.reaction.eyes", emoji: "👀" },
]

/** The tone of a review verdict chip: approvals green, change requests red, the rest muted. */
function verdictTone(verdict: string): "success" | "danger" | "neutral" {
  if (verdict === "approved") return "success"
  if (verdict === "changes_requested") return "danger"
  return "neutral"
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestReactions.tsx.
 * The 8 fixed reactions: the ones already on the comment as count buttons that toggle the viewer's reaction, plus a
 * menu that adds any of the eight. Writes go through `prSetReaction` for this comment's node id.
 */
export function ReactionBar(props: DetailTabProps & { comment: PrComment }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [pending, setPending] = createSignal<ReactionContent | null>(null)
  const canReact = () => props.detail.viewer.canComment
  const existing = () => props.comment.reactions.filter((reaction) => reaction.count > 0)
  const name = (content: ReactionContent) =>
    REACTIONS.find((entry) => entry.content === content)?.name ?? "summary.reaction.thumbsUp"
  const emoji = (content: ReactionContent) =>
    REACTIONS.find((entry) => entry.content === content)?.emoji ?? "👍"

  const toggle = async (content: ReactionContent, on: boolean) => {
    if (!canReact() || pending() !== null) return
    setPending(content)
    await props.store.mutate(
      props.session,
      "prSetReaction",
      { key: props.prKey, subjectId: props.comment.id, content, on },
      { invalidate: [props.prKey], failure: ctx.t("summary.reaction.failed") },
    )
    setPending(null)
  }

  const label = (content: ReactionContent, count: number) =>
    ctx.t("summary.reaction.label", { name: ctx.t(name(content)), count })

  return (
    <Show when={existing().length > 0 || canReact()}>
      <div class="oprs-summary-reactions">
        <For each={existing()}>
          {(reaction) => (
            <ctx.ui.Tooltip value={label(reaction.content, reaction.count)}>
              <button
                type="button"
                class="oprs-summary-reaction"
                classList={{ "oprs-summary-reaction-on": reaction.viewerReacted }}
                aria-pressed={reaction.viewerReacted}
                aria-label={label(reaction.content, reaction.count)}
                disabled={!canReact() || pending() !== null}
                onClick={() => void toggle(reaction.content, !reaction.viewerReacted)}
              >
                <span aria-hidden="true">{emoji(reaction.content)}</span>
                <span class="oprs-summary-reaction-count">{reaction.count}</span>
              </button>
            </ctx.ui.Tooltip>
          )}
        </For>
        <Show when={canReact()}>
          <ctx.ui.Menu
            label={ctx.t("summary.reaction.add")}
            icon="plus-small"
            trigger="icon"
            disabled={pending() !== null}
            items={REACTIONS.map((reaction) => ({
              label: `${reaction.emoji} ${ctx.t(reaction.name)}`,
              icon: existing().find((entry) => entry.content === reaction.content)?.viewerReacted
                ? ("check-small" as const)
                : undefined,
              onSelect: () =>
                void toggle(
                  reaction.content,
                  !(existing().find((entry) => entry.content === reaction.content)?.viewerReacted ?? false),
                ),
            }))}
          />
        </Show>
      </div>
    </Show>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Markdown editor
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestMarkdownEditor.tsx.
 * The inline editor for a description or comment: a Write / Preview switch, a plain text box, Cancel and Save. The
 * draft starts from `value` and survives a failed save.
 */
export function MarkdownEditor(props: {
  value: string
  label: string
  placeholder?: string
  saving: boolean
  allowEmpty?: boolean
  onSave: (next: string) => void
  onCancel: () => void
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [draft, setDraft] = createSignal(props.value)
  const [mode, setMode] = createSignal<"write" | "preview">("write")
  const empty = () => draft().trim() === ""
  const disabled = () => props.saving || (empty() && props.allowEmpty !== true)

  const save = () => {
    if (disabled()) return
    props.onSave(draft())
  }

  // T3 Code's editor cancels on Escape; the textarea keeps the key from reaching the panel's shortcuts.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    props.onCancel()
  }

  return (
    <div class="oprs-summary-editor" onKeyDown={onKeyDown}>
      <Show
        when={mode() === "write"}
        fallback={
          <Show
            when={!empty()}
            fallback={<p class="oprs-summary-editor-nothing">{ctx.t("summary.editor.nothing")}</p>}
          >
            <div class="oprs-summary-editor-preview">
              <Markdown text={draft()} />
            </div>
          </Show>
        }
      >
        <TextArea
          value={draft()}
          onInput={setDraft}
          label={props.label}
          placeholder={props.placeholder}
          rows={5}
          disabled={props.saving}
          onSubmit={save}
        />
      </Show>
      <div class="oprs-summary-editor-footer">
        <Segmented
          size="small"
          value={mode()}
          label={ctx.t("summary.editor.mode")}
          options={[
            { value: "write", label: ctx.t("summary.editor.write") },
            { value: "preview", label: ctx.t("summary.editor.preview") },
          ]}
          onChange={(next) => setMode(next)}
        />
        <div class="oprs-summary-editor-actions">
          <ctx.ui.Button variant="ghost" size="small" disabled={props.saving} onClick={props.onCancel}>
            {ctx.t("common.cancel")}
          </ctx.ui.Button>
          <ctx.ui.Button variant="contrast" size="small" disabled={disabled()} busy={props.saving} onClick={save}>
            {props.saving ? ctx.t("common.saving") : ctx.t("common.save")}
          </ctx.ui.Button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Comment card
// ---------------------------------------------------------------------------------------------------------------------

/** Scrolls `node` into view and rings it for a moment when the detail panel was told to reveal it. */
function useReveal(
  node: () => HTMLElement | undefined,
  focused: () => boolean,
): () => boolean {
  const [flash, setFlash] = createSignal(false)
  createEffect(() => {
    if (!focused()) return
    node()?.scrollIntoView({ block: "nearest" })
    setFlash(true)
    const timer = setTimeout(() => setFlash(false), 2400)
    onCleanup(() => clearTimeout(timer))
  })
  return flash
}

/**
 * One conversation comment or review body: avatar, author, time (tooltip full time; click opens on GitHub), a verdict
 * chip for reviews, the markdown body, reactions and the edit / Add to chat / Fix actions. `compact` is a reply
 * inside a thread: no host actions, just the words.
 */
export function CommentCard(props: DetailTabProps & { comment: PrComment; compact?: boolean }): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [editing, setEditing] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  let node: HTMLElement | undefined
  const comment = () => props.comment
  const flash = useReveal(
    () => node,
    () => props.focus?.commentId === props.comment.id,
  )

  const verdict = () => (comment().kind === "review" ? comment().verdict : undefined)
  const fixable = () =>
    !props.compact &&
    (comment().kind === "review" || comment().kind === "review-comment") &&
    comment().verdict !== "approved" &&
    comment().body.trim() !== ""

  const addToChat = () => {
    props.act.addToChat(
      quoteForChat({
        author: comment().author?.login ?? null,
        body: comment().body,
        url: comment().url,
      }),
    )
  }
  const fix = () => {
    props.act.fixFinding({
      author: comment().author?.login ?? null,
      body: comment().body,
      url: comment().url,
    })
  }

  const save = async (body: string) => {
    setSaving(true)
    const result = await props.store.mutate(
      props.session,
      "prUpdateComment",
      { key: props.prKey, commentId: comment().id, kind: comment().kind, body },
      { invalidate: [props.prKey], failure: ctx.t("summary.comment.saveFailed") },
    )
    setSaving(false)
    if (result) setEditing(false)
  }

  const time = () => (
    <Show when={comment().url} fallback={<RelativeTime time={comment().createdAt} />}>
      <ctx.ui.Tooltip value={fullTime(comment().createdAt)}>
        <button
          type="button"
          class="oprs-summary-time"
          onClick={() => {
            const url = comment().url
            if (url) ctx.system.openExternal(url)
          }}
        >
          <RelativeTime time={comment().createdAt} />
        </button>
      </ctx.ui.Tooltip>
    </Show>
  )

  return (
    <article
      ref={(element) => (node = element)}
      class="oprs-summary-card oprs-card"
      classList={{
        "oprs-summary-card-compact": props.compact,
        "oprs-summary-flash": flash(),
      }}
    >
      <header class="oprs-summary-card-head">
        <div class="oprs-summary-card-identity">
          <CardActor actor={comment().author} />
          {time()}
          <Show when={verdict()}>
            {(value) => (
              <Chip tone={verdictTone(value())}>
                {ctx.t(verdictKey(value(), false))}
              </Chip>
            )}
          </Show>
        </div>
        <div class="oprs-summary-card-actions">
          <Show when={!props.compact}>
            <div class="oprs-summary-card-tools oprs-reveal">
              <Show when={comment().viewerCanEdit}>
                <ctx.ui.Tooltip value={ctx.t("summary.comment.edit")}>
                  <ctx.ui.IconButton
                    icon="edit-small-2"
                    label={ctx.t("summary.comment.edit")}
                    variant="ghost-muted"
                    size="small"
                    onClick={() => setEditing(true)}
                  />
                </ctx.ui.Tooltip>
              </Show>
              <Show when={fixable()}>
                <ctx.ui.Tooltip value={ctx.t("summary.comment.fix")}>
                  <ctx.ui.IconButton
                    icon="bolt"
                    label={ctx.t("summary.comment.fix")}
                    variant="ghost-muted"
                    size="small"
                    onClick={fix}
                  />
                </ctx.ui.Tooltip>
              </Show>
              <ctx.ui.Tooltip value={ctx.t("summary.comment.addToChat")}>
                <ctx.ui.IconButton
                  icon="speech-bubble"
                  label={ctx.t("summary.comment.addToChat")}
                  variant="ghost-muted"
                  size="small"
                  onClick={addToChat}
                />
              </ctx.ui.Tooltip>
            </div>
          </Show>
          <ReactionBar
            store={props.store}
            drafts={props.drafts}
            session={props.session}
            screen={props.screen}
            prKey={props.prKey}
            detail={props.detail}
            visible={props.visible}
            focus={props.focus}
            go={props.go}
            refresh={props.refresh}
            act={props.act}
            comment={props.comment}
          />
        </div>
      </header>
      <Show
        when={editing()}
        fallback={
          <div class="oprs-summary-card-body">
            <Markdown text={comment().body} empty={ctx.t("common.emptyMarkdown")} />
          </div>
        }
      >
        <MarkdownEditor
          value={comment().body}
          label={ctx.t("summary.comment.edit")}
          saving={saving()}
          onSave={(body) => void save(body)}
          onCancel={() => setEditing(false)}
        />
      </Show>
    </article>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Review thread card
// ---------------------------------------------------------------------------------------------------------------------

/** The last few lines of a thread's hunk, which is all the summary shows of the code. */
function hunkTail(hunk: string | null, lines: number = 4): string {
  if (hunk === null || hunk.trim() === "") return ""
  const all = hunk.split("\n").map((line) => line.replace(/\r$/u, ""))
  return all.slice(Math.max(0, all.length - lines)).join("\n")
}

/** A one-line preview of a markdown body: its words, without markup or code fences. */
function previewText(body: string, max: number = 140): string {
  const text = body
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/[#>*_~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

/** The comment a thread's "Fix" and "Add to chat" hand over: its first one with words in it. */
function threadRemark(thread: ReviewThread): PrComment | undefined {
  return thread.comments.find((comment) => comment.body.trim() !== "") ?? thread.comments[0]
}

/**
 * One review thread: `path:line` (which opens the Code tab there), the "Outdated" and "Resolved" chips, the last
 * lines of its hunk, its comments, a reply box, and Resolve / Unresolve. A resolved thread starts collapsed to one
 * line with its reply count and a preview.
 */
export function ThreadCard(
  props: DetailTabProps & { thread: ReviewThread; defaultCollapsed?: boolean },
): JSX.Element {
  const ctx = usePlugin<typeof definition>()
  const [collapsed, setCollapsed] = createSignal(props.defaultCollapsed ?? props.thread.isResolved)
  const [reply, setReply] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [resolving, setResolving] = createSignal(false)
  let node: HTMLElement | undefined
  const thread = () => props.thread
  const flash = useReveal(
    () => node,
    () => props.focus?.threadId === props.thread.id,
  )
  const replies = () => Math.max(0, thread().comments.length - 1)
  const location = () => {
    const line = thread().line
    return line === null ? thread().path : `${thread().path}:${line}`
  }
  const remark = () => threadRemark(thread())
  const hasRemark = () => {
    const comment = remark()
    return comment !== undefined && comment.body.trim() !== ""
  }

  const openInCode = () => {
    const path = thread().path
    const line = thread().line
    props.go(line === null ? { tab: "code", path } : { tab: "code", path, line })
  }

  const addToChat = () => {
    const comment = remark()
    if (!comment) return
    props.act.addToChat(
      quoteForChat({
        author: comment.author?.login ?? null,
        path: thread().path,
        line: thread().line,
        body: comment.body,
        url: comment.url,
      }),
    )
  }
  const fix = () => {
    const comment = remark()
    if (!comment) return
    props.act.fixFinding({
      path: thread().path,
      line: thread().line,
      author: comment.author?.login ?? null,
      body: comment.body,
      url: comment.url,
    })
  }

  const toggleResolved = async () => {
    if (resolving()) return
    setResolving(true)
    await props.store.mutate(
      props.session,
      "prResolveThread",
      { key: props.prKey, threadId: thread().id, resolved: !thread().isResolved },
      { invalidate: [props.prKey], failure: ctx.t("summary.thread.resolveFailed") },
    )
    setResolving(false)
  }

  const send = async () => {
    const body = reply().trim()
    if (body === "" || sending()) return
    setSending(true)
    const result = await props.store.mutate(
      props.session,
      "prReplyToThread",
      { key: props.prKey, threadId: thread().id, body },
      { invalidate: [props.prKey], failure: ctx.t("summary.thread.replyFailed") },
    )
    setSending(false)
    if (result) setReply("")
  }

  return (
    <article
      ref={(element) => (node = element)}
      class="oprs-summary-thread oprs-card"
      classList={{
        "oprs-summary-thread-collapsed": collapsed(),
        "oprs-summary-flash": flash(),
      }}
    >
      <header class="oprs-summary-thread-head">
        <div class="oprs-summary-thread-identity">
          <button
            type="button"
            class="oprs-summary-thread-toggle"
            aria-expanded={!collapsed()}
            aria-label={
              collapsed()
                ? ctx.t("summary.thread.expand")
                : ctx.t("summary.thread.collapse")
            }
            onClick={() => setCollapsed(!collapsed())}
          >
            <ctx.ui.Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="small" />
          </button>
          <button
            type="button"
            class="oprs-summary-location oprs-mono oprs-truncate"
            title={location()}
            onClick={openInCode}
          >
            {location()}
          </button>
          <Show when={thread().isOutdated}>
            <Chip>{ctx.t("summary.thread.outdated")}</Chip>
          </Show>
          <Show when={thread().isResolved}>
            <Chip tone="success">{ctx.t("summary.thread.resolved")}</Chip>
          </Show>
          <Show when={collapsed() && replies() > 0}>
            <span class="oprs-summary-thread-count oprs-muted">
              {ctx.plural("summary.thread.replies", replies())}
            </span>
          </Show>
          <Show when={collapsed() && remark()}>
            {(comment) => (
              <button
                type="button"
                class="oprs-summary-thread-preview oprs-truncate"
                onClick={() => setCollapsed(false)}
              >
                {previewText(comment().body)}
              </button>
            )}
          </Show>
        </div>
        <div class="oprs-summary-card-actions">
          <div class="oprs-summary-card-tools oprs-reveal">
            <Show when={hasRemark()}>
              <ctx.ui.Tooltip value={ctx.t("summary.comment.fix")}>
                <ctx.ui.IconButton
                  icon="bolt"
                  label={ctx.t("summary.comment.fix")}
                  variant="ghost-muted"
                  size="small"
                  onClick={fix}
                />
              </ctx.ui.Tooltip>
              <ctx.ui.Tooltip value={ctx.t("summary.comment.addToChat")}>
                <ctx.ui.IconButton
                  icon="speech-bubble"
                  label={ctx.t("summary.comment.addToChat")}
                  variant="ghost-muted"
                  size="small"
                  onClick={addToChat}
                />
              </ctx.ui.Tooltip>
            </Show>
            <Show when={thread().viewerCanResolve}>
              <ctx.ui.Button
                variant="ghost"
                size="small"
                busy={resolving()}
                disabled={resolving()}
                onClick={() => void toggleResolved()}
              >
                {thread().isResolved ? ctx.t("summary.thread.unresolve") : ctx.t("summary.thread.resolve")}
              </ctx.ui.Button>
            </Show>
          </div>
        </div>
      </header>
      <Show when={!collapsed()}>
        <Show when={hunkTail(thread().diffHunk) !== ""}>
          <pre class="oprs-summary-hunk oprs-mono">{hunkTail(thread().diffHunk)}</pre>
        </Show>
        <div class="oprs-summary-thread-comments">
          <For each={thread().comments}>
            {(comment, index) => (
              <CommentCard {...props} comment={comment} compact={index() > 0} />
            )}
          </For>
        </div>
        <Show when={thread().viewerCanReply}>
          <div class="oprs-summary-reply">
            <TextArea
              value={reply()}
              onInput={setReply}
              onSubmit={() => void send()}
              label={ctx.t("summary.thread.replyPlaceholder")}
              placeholder={ctx.t("summary.thread.replyPlaceholder")}
              rows={2}
              disabled={sending()}
            />
            <div class="oprs-summary-reply-buttons">
              <ctx.ui.Button
                variant="neutral"
                size="small"
                busy={sending()}
                disabled={sending() || reply().trim() === ""}
                onClick={() => void send()}
              >
                {sending() ? ctx.t("summary.thread.replying") : ctx.t("summary.thread.reply")}
              </ctx.ui.Button>
            </div>
          </div>
        </Show>
      </Show>
    </article>
  )
}
