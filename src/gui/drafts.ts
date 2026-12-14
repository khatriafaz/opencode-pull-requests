import { createStore, reconcile } from "solid-js/store"
import { keyString } from "../key"
import type { PrKey, ReviewDraftComment, SubmitVerdict } from "../types"

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): the localStorage key of its pending review drafts. */
export const DRAFTS_STORAGE_KEY = "opencode-pull-requests:review-drafts:v1"

/** Everything the composer and the Code tab keep for one pull request, persisted across reloads. */
export interface ReviewDraft {
  /** Pending line comments, sent together when the review is submitted. */
  comments: ReviewDraftComment[]
  /** The review summary. */
  body: string
  verdict: SubmitVerdict
  /** The plain-comment box of the composer. */
  commentBody: string
  /** Head the pending comments were written against, so a moved head can be refused. */
  headSha: string | null
}

export interface Drafts {
  /** Reactive. An empty draft when none is stored. */
  get(key: PrKey): ReviewDraft
  addComment(key: PrKey, comment: Omit<ReviewDraftComment, "id">, headSha: string): ReviewDraftComment
  updateComment(key: PrKey, id: string, body: string): void
  removeComment(key: PrKey, id: string): void
  setBody(key: PrKey, body: string): void
  setVerdict(key: PrKey, verdict: SubmitVerdict): void
  /** The plain-comment box of the composer. */
  setCommentBody(key: PrKey, body: string): void
  /** Drops the review part (comments, body, verdict) after a submit or discard. */
  clearReview(key: PrKey): void
  /** Number of pending line comments. Reactive. */
  pending(key: PrKey): number
  /** Writes what is still debounced and removes this instance's window listeners. Call from `onCleanup`. */
  dispose(): void
}

/**
 * The review drafts of one storage area. Two instances over the same storage (two panels, two windows) must not lose
 * each other's drafts, so every write re-reads the stored record and replaces only the pull request it changes, and a
 * `storage` event takes the other windows' writes into the visible state.
 *
 * `storage` defaults to window.localStorage; tests pass a fake. `reactive` defaults to true.
 */
export function createDrafts(options?: {
  storage?: Pick<Storage, "getItem" | "setItem">
  reactive?: boolean
}): Drafts {
  const memory = new Map<string, string>()
  const storage: Pick<Storage, "getItem" | "setItem"> =
    options?.storage ?? browserStorage() ?? {
      getItem: (name) => memory.get(name) ?? null,
      setItem: (name, value) => void memory.set(name, value),
    }
  const reactive = options?.reactive ?? true
  const readRaw = () => {
    try {
      return storage.getItem(DRAFTS_STORAGE_KEY)
    } catch {
      return null
    }
  }
  const initial = parseStored(readRaw())
  const [state, setState] = createStore<{ drafts: Record<string, ReviewDraft> }>({ drafts: initial })
  let plain: Record<string, ReviewDraft> = initial

  /** Shows `next` as the whole record: what storage holds, this instance's own writes included. */
  const apply = (next: Record<string, ReviewDraft>) => {
    if (reactive) setState("drafts", reconcile(next))
    else plain = next
  }

  // A change is `ReviewDraft` (written) or null (the entry goes away). Only the reactive store is debounced; tests and
  // non-reactive callers write synchronously.
  let pending = new Map<string, ReviewDraft | null>()
  let timer: ReturnType<typeof setTimeout> | undefined

  /**
   * Merges `changes` into what storage holds now and writes it back. Re-reading first is what keeps another panel's or
   * another window's drafts alive: this instance never writes keys it did not mean to change.
   */
  const writeStored = (changes: Map<string, ReviewDraft | null>): Record<string, ReviewDraft> => {
    const merged = parseStored(readRaw())
    for (const [id, draft] of changes) {
      if (draft === null) delete merged[id]
      else merged[id] = copyDraft(draft)
    }
    try {
      storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(merged))
    } catch {
      // A full or unavailable storage must not break editing; the draft stays in memory.
    }
    return merged
  }

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (pending.size === 0) return
    const changes = pending
    pending = new Map()
    apply(writeStored(changes))
  }

  const persist = (id: string, draft: ReviewDraft | null) => {
    if (!reactive) {
      apply(writeStored(new Map([[id, draft]])))
      return
    }
    pending.set(id, draft)
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(flush, 200)
  }

  // A window that closes or hides right after a keystroke must not lose the debounced write; another window's write
  // has to show here without a reload. Registered once per instance, removed by `dispose`.
  let listening = false
  const onStorage = () => {
    // Our unsaved keystrokes land first (merging with the other window's write), then the merged record is shown.
    flush()
    apply(parseStored(readRaw()))
  }
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush)
    window.addEventListener("storage", onStorage)
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange)
    }
    listening = true
  }

  function onVisibilityChange() {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") flush()
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    flush()
    if (!listening) return
    listening = false
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flush)
      window.removeEventListener("storage", onStorage)
    }
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange)
  }

  /** A plain copy of every stored draft, so a write never mixes store proxies into new state. */
  const all = (): Record<string, ReviewDraft> => {
    const source = reactive ? state.drafts : plain
    const next: Record<string, ReviewDraft> = {}
    for (const [id, draft] of Object.entries(source)) next[id] = copyDraft(draft)
    return next
  }

  /** Writes one draft back, dropping the entry when nothing is left in it. */
  const put = (id: string, draft: ReviewDraft) => {
    const empty = isEmptyDraft(draft)
    const change = empty ? null : copyDraft(draft)
    const next = all()
    if (change === null) delete next[id]
    else next[id] = change
    apply(next)
    persist(id, change)
  }

  const update = (key: PrKey, change: (draft: ReviewDraft) => boolean) => {
    const id = keyString(key)
    const found = reactive ? state.drafts[id] : plain[id]
    const draft = found ? copyDraft(found) : emptyDraft()
    if (!change(draft)) return
    put(id, draft)
  }

  const get = (key: PrKey): ReviewDraft => {
    const id = keyString(key)
    if (reactive) return state.drafts[id] ?? EMPTY
    return plain[id] ?? EMPTY
  }

  return {
    get,
    addComment(key, comment, headSha) {
      const id = nextCommentId()
      const added: ReviewDraftComment = { ...comment, id }
      update(key, (draft) => {
        draft.comments.push({ ...added })
        draft.headSha = headSha
        return true
      })
      return added
    },
    updateComment(key, id, body) {
      update(key, (draft) => {
        const comment = draft.comments.find((entry) => entry.id === id)
        if (!comment || comment.body === body) return false
        comment.body = body
        return true
      })
    },
    removeComment(key, id) {
      update(key, (draft) => {
        const index = draft.comments.findIndex((entry) => entry.id === id)
        if (index < 0) return false
        draft.comments.splice(index, 1)
        // The head only matters while line comments exist; a summary-only review uses the current head.
        if (draft.comments.length === 0) draft.headSha = null
        return true
      })
    },
    setBody(key, body) {
      update(key, (draft) => {
        if (draft.body === body) return false
        draft.body = body
        return true
      })
    },
    setVerdict(key, verdict) {
      update(key, (draft) => {
        if (draft.verdict === verdict) return false
        draft.verdict = verdict
        return true
      })
    },
    setCommentBody(key, body) {
      update(key, (draft) => {
        if (draft.commentBody === body) return false
        draft.commentBody = body
        return true
      })
    },
    clearReview(key) {
      update(key, (draft) => {
        if (draft.comments.length === 0 && draft.body === "" && draft.verdict === "comment" && draft.headSha === null) {
          return false
        }
        draft.comments = []
        draft.body = ""
        draft.verdict = "comment"
        draft.headSha = null
        return true
      })
    },
    pending(key) {
      return get(key).comments.length
    },
    dispose,
  }
}

// --- stored form -----------------------------------------------------------------------------------------------------

const VERDICTS: readonly SubmitVerdict[] = ["approve", "request_changes", "comment"]

const EMPTY: ReviewDraft = Object.freeze({
  comments: [],
  body: "",
  verdict: "comment",
  commentBody: "",
  headSha: null,
})

const emptyDraft = (): ReviewDraft => ({ comments: [], body: "", verdict: "comment", commentBody: "", headSha: null })

/** An entry with nothing in it is not stored: only its presence ever needed to be. */
function isEmptyDraft(draft: ReviewDraft): boolean {
  return (
    draft.comments.length === 0 &&
    draft.body === "" &&
    draft.commentBody === "" &&
    draft.verdict === "comment" &&
    draft.headSha === null
  )
}

function copyDraft(draft: ReviewDraft): ReviewDraft {
  return { ...draft, comments: draft.comments.map((comment) => ({ ...comment })) }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function parseComment(value: unknown): ReviewDraftComment | undefined {
  if (!isRecord(value)) return undefined
  const { id, path, line, side, body } = value
  if (typeof id !== "string" || id === "") return undefined
  if (typeof path !== "string" || path === "") return undefined
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1) return undefined
  if (side !== "LEFT" && side !== "RIGHT") return undefined
  if (typeof body !== "string") return undefined
  const comment: ReviewDraftComment = { id, path, line, side, body }
  if (typeof value.startLine === "number") comment.startLine = value.startLine
  else if (value.startLine === null) comment.startLine = null
  return comment
}

function parseDraft(value: unknown): ReviewDraft | undefined {
  if (!isRecord(value)) return undefined
  const comments = Array.isArray(value.comments)
    ? value.comments.map(parseComment).filter((comment): comment is ReviewDraftComment => comment !== undefined)
    : []
  const verdict = VERDICTS.find((entry) => entry === value.verdict) ?? "comment"
  return {
    comments,
    body: typeof value.body === "string" ? value.body : "",
    verdict,
    commentBody: typeof value.commentBody === "string" ? value.commentBody : "",
    headSha: typeof value.headSha === "string" ? value.headSha : null,
  }
}

/** Reads the stored record, dropping anything malformed and every entry with nothing in it. */
function parseStored(raw: string | null): Record<string, ReviewDraft> {
  if (!raw) return {}
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!isRecord(value)) return {}
  const drafts: Record<string, ReviewDraft> = {}
  for (const [id, entry] of Object.entries(value)) {
    const draft = parseDraft(entry)
    if (draft && !isEmptyDraft(draft)) drafts[id] = draft
  }
  return drafts
}

function browserStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage
  } catch {
    // Storage can throw when the window is sandboxed; the caller falls back to memory.
  }
  return undefined
}

let commentCounter = 0

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): content ids collide and a counter restarts below stored ids. */
function nextCommentId(): string {
  commentCounter += 1
  return `pending-review-comment-${commentCounter}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
