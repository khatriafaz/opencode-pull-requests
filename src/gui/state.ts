import { createEffect, onCleanup, onMount, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { Context, MountedSession, Params, SessionRef } from "@opencode/plugin/gui"
import { describeError, call, onEvent } from "./api"
import { translationOr } from "./format"
import { sameKey } from "../key"
import type { MethodInput, MethodName, MethodOutput } from "../rpc"
import type { PrKey, SessionLinks } from "../types"

/** One cached read. A plain object read from a Solid store, so reading its fields in JSX is reactive. */
export interface Resource<T> {
  readonly data: T | undefined
  readonly error: { type: string; message: string } | undefined
  readonly loading: boolean
  readonly refreshing: boolean
  readonly fetchedAt: number
}

export interface LoadOptions {
  /** Ask the server to bypass its cache. */
  fresh?: boolean
  /** Reuse a cached value younger than this (default 60 000). */
  staleMs?: number
}

export interface MutateOptions {
  /** Pull requests whose cached reads must be refetched afterwards. */
  invalidate?: PrKey[]
  /** Reload the session's links afterwards. */
  links?: boolean
  /** Toast title on success. */
  success?: string
  /** Toast title on failure (the error message is the description). Default: a generic title. */
  failure?: string
  /**
   * Called with the failure before the failure toast, e.g. to retry a `stale_head` confirmation. Returning `true`
   * suppresses the toast, for a caller that handles the failure itself.
   */
  onError?: (error: { type: string; message: string }) => boolean | void
  /** No failure toast at all (the caller reports the failure its own way). */
  quiet?: boolean
}

export interface PrStore {
  /** Reactive read of a cached method result. Never fetches. */
  read<K extends MethodName>(session: SessionRef, name: K, input: MethodInput<K>): Resource<MethodOutput<K>>
  /** Fetches (unless a fresh-enough value is cached or the same load is in flight) and caches. */
  load<K extends MethodName>(
    session: MountedSession,
    name: K,
    input: MethodInput<K>,
    options?: LoadOptions,
  ): Promise<MethodOutput<K> | undefined>
  /** Loads on creation and input changes, refetches on focus when stale, and polls while the document is visible. */
  use<K extends MethodName>(
    session: () => MountedSession,
    name: K,
    input: () => MethodInput<K> | undefined,
    options?: { staleMs?: number; pollMs?: number | (() => number | undefined) },
  ): () => Resource<MethodOutput<K>>
  /** Puts a value in the cache, e.g. the SessionLinks a link mutation returned. */
  set<K extends MethodName>(session: SessionRef, name: K, input: MethodInput<K>, value: MethodOutput<K>): void
  /** Runs a write, shows toasts and applies invalidation. Resolves to the output, or undefined on failure. */
  mutate<K extends MethodName>(
    session: MountedSession,
    name: K,
    input: MethodInput<K>,
    options?: MutateOptions,
  ): Promise<MethodOutput<K> | undefined>
  /** Marks every cached read of a pull request stale and refetches the mounted ones. */
  invalidatePr(session: MountedSession, key: PrKey): void
  /** The session's links, reactive. */
  links(session: SessionRef): SessionLinks | undefined
  /** Loads the session's links. */
  loadLinks(session: MountedSession, options?: LoadOptions): Promise<SessionLinks | undefined>
  /** Subscribes to `links` and `pr` events for the session's server. Call inside `createKeyed`. */
  connect(session: MountedSession): void
}

/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/hooks/usePullRequestChecks.tsx stale time. */
/** Cache bounds: parsed diffs kept, and entries kept overall. */
const MAX_DIFFS = 6
const MAX_ENTRIES = 300

export const STALE_MS = 60_000
/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/hooks/usePullRequestChecks.tsx poll interval. */
export const CHECKS_POLL_MS = 45_000
/** Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/hooks/usePullRequestSummaries.tsx interval. */
export const LINKS_POLL_MS = 60_000

/**
 * The plugin's copy, falling back to English while the catalog has no entry for the key yet (the window's `t` returns
 * `undefined` then, and the main process's returns the key itself). Views pass translated strings; this is only for
 * toasts the data layer shows on its own.
 */
export function text(ctx: Context, key: string, fallback: string, params?: Params): string {
  return translationOr(ctx.t(key, params), key, fallback)
}

// --- cache internals -------------------------------------------------------------------------------------------------

interface Entry {
  data: unknown
  error: { type: string; message: string } | undefined
  loading: boolean
  refreshing: boolean
  fetchedAt: number
}

interface CacheMeta {
  server: string
  method: MethodName
  input: unknown
}

interface LiveWatch {
  server: string
  pr: PrKey | undefined
  reload: () => void
  count: number
}

const EMPTY_RESOURCE: Resource<never> = Object.freeze({
  data: undefined,
  error: undefined,
  loading: false,
  refreshing: false,
  fetchedAt: 0,
})

/** A deterministic key for an input object: property order does not create a second cache entry. */
function stableString(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "object") return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return `[${value.map(stableString).join(",")}]`
  const record = value as Record<string, unknown>
  const fields = Object.keys(record)
    .filter((name) => record[name] !== undefined)
    .sort()
    .map((name) => `${JSON.stringify(name)}:${stableString(record[name])}`)
  return `{${fields.join(",")}}`
}

const cacheKey = (serverID: string, method: MethodName, input: unknown) =>
  `${serverID}\n${method}\n${stableString(input)}`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The pull request an RPC input names, if it names one. */
function inputPrKey(input: unknown): PrKey | undefined {
  if (!isRecord(input) || !isRecord(input.key)) return undefined
  const { host, repository, number } = input.key
  if (typeof host !== "string" || typeof repository !== "string" || typeof number !== "number") return undefined
  return { host, repository, number }
}

/** Methods whose input takes `fresh?: boolean` and whose server cache the flag bypasses. */
const FRESH_METHODS: readonly MethodName[] = ["prDetail", "prActivity", "prChecks", "prDiff", "prList"]

/** Methods that return the whole SessionLinks of a session. */
const LINK_METHODS: readonly MethodName[] = [
  "linksAdd",
  "linksLink",
  "linksUnlink",
  "linksRefresh",
  "watchStart",
  "watchStop",
]

/**
 * Writes that change one pull request; their cached reads are invalidated after success. `prSetViewed` is deliberately
 * absent: it only flips a file's viewed flag, which the views hold optimistically (the server's `pr` event covers the
 * other windows), so one checkbox must never refetch the whole diff and detail.
 */
const PR_WRITE_METHODS: readonly MethodName[] = [
  "prRunAction",
  "prUpdate",
  "prComment",
  "prUpdateComment",
  "prReplyToThread",
  "prResolveThread",
  "prSubmitReview",
  "prSetReaction",
  "prSetLabels",
  "prRequestReviewers",
]

const withFresh = <K extends MethodName>(name: K, input: MethodInput<K>, fresh: boolean | undefined) => {
  if (!fresh || !FRESH_METHODS.includes(name)) return input
  // SAFETY: only the read methods above accept `fresh`, which has no effect on the other methods' schemas.
  return { ...(input as Record<string, unknown>), fresh: true } as unknown as MethodInput<K>
}

function isSessionLinks(value: unknown): value is SessionLinks {
  return isRecord(value) && typeof value.sessionID === "string" && Array.isArray(value.links)
}

/**
 * The GUI data layer: one cache of server reads keyed by server, method and input, with in-flight dedupe, mount-scoped
 * polling and event-driven invalidation. `ctx` supplies the toasts shown by writes.
 */
export function createPrStore(ctx: Context): PrStore {
  const [entries, setEntries] = createStore<Record<string, Entry>>({})
  const meta = new Map<string, CacheMeta>()
  const inflight = new Map<string, Promise<unknown>>()
  const live = new Map<string, LiveWatch>()
  const known = new Map<string, MountedSession>()

  const remember = (session: MountedSession) => {
    known.set(session.key, session)
  }

  const findSession = (serverID: string, sessionID: string) => {
    for (const session of known.values()) if (session.server.id === serverID && session.id === sessionID) return session
    return undefined
  }

  /** Replaces one cache entry, reconciling the data so unchanged fields keep their identity across refetches. */
  const writeEntry = (key: string, next: Entry) => {
    const previous = entries[key]
    if (!previous) {
      setEntries(key, next)
      return
    }
    if (next.data === undefined) setEntries(key, "data", undefined)
    else setEntries(key, "data", reconcile(next.data))
    setEntries(key, "error", next.error)
    setEntries(key, "loading", next.loading)
    setEntries(key, "refreshing", next.refreshing)
    setEntries(key, "fetchedAt", next.fetchedAt)
  }

  /**
   * Keeps the cache bounded: at most `MAX_DIFFS` parsed diffs (they are large) and `MAX_ENTRIES` entries overall.
   * The oldest go first; an entry a mounted view is showing, or one being loaded, is never dropped.
   */
  const prune = () => {
    const evictable = (method: MethodName | undefined) =>
      [...meta.entries()]
        .filter(([key, info]) => (method === undefined || info.method === method) && !live.has(key) && !inflight.has(key))
        .sort((a, b) => (entries[a[0]]?.fetchedAt ?? 0) - (entries[b[0]]?.fetchedAt ?? 0))
    const drop = (key: string) => {
      meta.delete(key)
      // SAFETY: setting a store key to undefined removes it; the record type has no optional values.
      setEntries(key, undefined as never)
    }
    const diffs = [...meta.values()].filter((info) => info.method === "prDiff").length
    if (diffs > MAX_DIFFS) for (const [key] of evictable("prDiff").slice(0, diffs - MAX_DIFFS)) drop(key)
    if (meta.size > MAX_ENTRIES) for (const [key] of evictable(undefined).slice(0, meta.size - MAX_ENTRIES)) drop(key)
  }

  const setValue = (serverID: string, name: MethodName, input: unknown, value: unknown) => {
    const key = cacheKey(serverID, name, input)
    meta.set(key, { server: serverID, method: name, input })
    writeEntry(key, { data: value, error: undefined, loading: false, refreshing: false, fetchedAt: Date.now() })
  }

  const markStale = (key: string) => {
    if (entries[key]) setEntries(key, "fetchedAt", 0)
  }

  const read = <K extends MethodName>(
    session: SessionRef,
    name: K,
    input: MethodInput<K>,
  ): Resource<MethodOutput<K>> => {
    const entry = entries[cacheKey(session.server.id, name, input)]
    if (!entry) return EMPTY_RESOURCE
    // SAFETY: the cache key is built from the method and its input, so the stored value is this method's output.
    return entry as unknown as Resource<MethodOutput<K>>
  }

  const load = async <K extends MethodName>(
    session: MountedSession,
    name: K,
    input: MethodInput<K>,
    options?: LoadOptions,
  ): Promise<MethodOutput<K> | undefined> => {
    remember(session)
    const key = cacheKey(session.server.id, name, input)
    meta.set(key, { server: session.server.id, method: name, input })
    const staleMs = options?.staleMs ?? STALE_MS
    const cached = entries[key]
    if (!options?.fresh && cached?.data !== undefined && Date.now() - cached.fetchedAt < staleMs) {
      // SAFETY: see `read`: the key identifies the method and its input.
      return cached.data as MethodOutput<K>
    }
    // SAFETY: an in-flight promise resolves to the output of the method it was started for (same cache key).
    const running = inflight.get(key) as Promise<MethodOutput<K> | undefined> | undefined
    if (running) return running

    const task = (async (): Promise<MethodOutput<K> | undefined> => {
      const start = entries[key]
      writeEntry(key, {
        data: start?.data,
        error: undefined,
        loading: start?.data === undefined,
        refreshing: start?.data !== undefined,
        fetchedAt: start?.fetchedAt ?? 0,
      })
      try {
        const output = await call(session, name, withFresh(name, input, options?.fresh))
        writeEntry(key, {
          data: output,
          error: undefined,
          loading: false,
          refreshing: false,
          fetchedAt: Date.now(),
        })
        return output
      } catch (error) {
        const failure = describeError(error)
        const current = entries[key]
        writeEntry(key, {
          data: current?.data,
          error: failure,
          loading: false,
          refreshing: false,
          fetchedAt: current?.fetchedAt ?? 0,
        })
        return undefined
      }
    })()
    inflight.set(key, task)
    try {
      return await task
    } finally {
      inflight.delete(key)
      prune()
    }
  }

  const set = <K extends MethodName>(
    session: SessionRef,
    name: K,
    input: MethodInput<K>,
    value: MethodOutput<K>,
  ) => {
    setValue(session.server.id, name, input, value)
  }

  const loadLinks = (session: MountedSession, options?: LoadOptions) =>
    load(session, "linksGet", { sessionID: session.id }, options)

  const links = (session: SessionRef): SessionLinks | undefined =>
    read(session, "linksGet", { sessionID: session.id }).data

  const invalidatePr = (session: MountedSession, key: PrKey) => {
    const serverID = session.server.id
    for (const [cacheID, info] of meta) {
      if (info.server !== serverID) continue
      const cached = inputPrKey(info.input)
      if (!cached || !sameKey(cached, key)) continue
      markStale(cacheID)
    }
    for (const watch of live.values()) {
      if (watch.server !== serverID || !watch.pr || !sameKey(watch.pr, key)) continue
      watch.reload()
    }
  }

  const mutate = async <K extends MethodName>(
    session: MountedSession,
    name: K,
    input: MethodInput<K>,
    options?: MutateOptions,
  ): Promise<MethodOutput<K> | undefined> => {
    let output: MethodOutput<K>
    try {
      output = await call(session, name, input)
    } catch (error) {
      const failure = describeError(error)
      // A caller that handles the failure (a retry, a dialog, a recovery path) says so by returning true.
      const handled = options?.onError?.(failure) === true
      if (!handled && !options?.quiet) {
        ctx.toast.show({
          variant: "error",
          title: options?.failure ?? text(ctx, "common.toast.failed", "The action failed"),
          description: failure.message,
          duration: 8000,
        })
      }
      return undefined
    }

    // Link mutations return the session's whole link list; show it at once and skip a follow-up read.
    if (LINK_METHODS.includes(name) && isSessionLinks(output)) {
      setValue(session.server.id, "linksGet", { sessionID: output.sessionID }, output)
    }
    for (const key of options?.invalidate ?? []) invalidatePr(session, key)
    if (PR_WRITE_METHODS.includes(name)) {
      const key = inputPrKey(input)
      if (key) invalidatePr(session, key)
    }
    if (options?.links) await loadLinks(session, { fresh: true })
    const success = options?.success
    if (success) ctx.toast.show({ variant: "success", title: success })
    return output
  }

  const use = <K extends MethodName>(
    session: () => MountedSession,
    name: K,
    input: () => MethodInput<K> | undefined,
    options?: { staleMs?: number; pollMs?: number | (() => number | undefined) },
  ): (() => Resource<MethodOutput<K>>) => {
    const resource = (): Resource<MethodOutput<K>> => {
      const mounted = session()
      const current = input()
      if (!current) return EMPTY_RESOURCE
      return read(mounted, name, current)
    }

    const refresh = (fresh: boolean) => {
      const mounted = session()
      const current = input()
      if (current) void load(mounted, name, current, fresh ? { fresh: true, staleMs: 0 } : {})
    }

    // Load on creation and whenever the session or the input changes. The load itself is untracked so writing the
    // cache cannot re-trigger this effect.
    createEffect(() => {
      const mounted = session()
      const current = input()
      if (!current) return
      const cacheID = cacheKey(mounted.server.id, name, current)
      untrack(() => {
        const existing = live.get(cacheID)
        if (existing) existing.count += 1
        else
          live.set(cacheID, {
            server: mounted.server.id,
            pr: inputPrKey(current),
            count: 1,
            reload: () => void load(mounted, name, current, { staleMs: 0 }),
          })
        void load(mounted, name, current, { staleMs: options?.staleMs })
      })
      onCleanup(() => {
        const watch = live.get(cacheID)
        if (!watch) return
        watch.count -= 1
        if (watch.count <= 0) live.delete(cacheID)
      })
    })

    // Poll while the document is visible; the interval accessor may follow a signal.
    createEffect(() => {
      const interval = typeof options?.pollMs === "function" ? options.pollMs() : options?.pollMs
      if (!interval || interval <= 0) return
      const timer = setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return
        refresh(true)
      }, interval)
      onCleanup(() => clearInterval(timer))
    })

    // A window that regains focus shows a stale read again.
    onMount(() => {
      if (typeof window === "undefined") return
      const onFocus = () => {
        const mounted = session()
        const current = input()
        if (current) void load(mounted, name, current, { staleMs: options?.staleMs })
      }
      const onVisibility = () => {
        if (document.visibilityState === "visible") onFocus()
      }
      window.addEventListener("focus", onFocus)
      document.addEventListener("visibilitychange", onVisibility)
      onCleanup(() => {
        window.removeEventListener("focus", onFocus)
        document.removeEventListener("visibilitychange", onVisibility)
      })
    })

    return resource
  }

  const connect = (session: MountedSession) => {
    remember(session)
    const offLinks = onEvent(session, "links", (data) => {
      const key = cacheKey(session.server.id, "linksGet", { sessionID: data.sessionID })
      if (!entries[key]) return
      const target = findSession(session.server.id, data.sessionID)
      if (target) void loadLinks(target, { fresh: true })
      else markStale(key)
    })
    const offPr = onEvent(session, "pr", (data) => {
      invalidatePr(session, { host: data.host, repository: data.repository, number: data.number })
    })
    onCleanup(() => {
      offLinks()
      offPr()
    })
  }

  return { read, load, use, set, mutate, invalidatePr, links, loadLinks, connect }
}

/** A toast title for a failure the data layer knows the type of, e.g. a missing server part. */
export function failureTitle(ctx: Context, type: string, fallback: string): string {
  if (type === "not_authenticated") return text(ctx, "common.unavailable.notAuthenticated.title", "Sign in to GitHub")
  if (type === "no_repository") return text(ctx, "common.unavailable.noRepository.title", "Not a GitHub repository")
  if (type === "rate_limited") return text(ctx, "common.unavailable.rateLimited.title", "GitHub rate limit reached")
  return fallback
}
