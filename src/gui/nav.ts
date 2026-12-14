import type { Context, MountedSession, SessionRef } from "@opencode/plugin/gui"
import { keyString, normalizeKey, parseKeyString } from "../key"
import type { PrKey } from "../types"

/** Tab id of the linked pull requests page. */
export const TAB_LINKED = "linked"
/** Tab id of the repository's pull request list page. */
export const TAB_LIST = "list"

/** Panel tab id of a pull request: `pr:` + keyString(key). */
export function prTabId(key: PrKey): string {
  return `pr:${keyString(key)}`
}

/** What a stored tab id of this plugin's panel is: one of the fixed pages or a pull request. */
export function parseTabId(id: string): { kind: "linked" } | { kind: "list" } | { kind: "pr"; key: PrKey } | undefined {
  if (id === TAB_LINKED) return { kind: "linked" }
  if (id === TAB_LIST) return { kind: "list" }
  if (!id.startsWith("pr:")) return undefined
  const key = parseKeyString(id.slice("pr:".length))
  return key ? { kind: "pr", key } : undefined
}

/**
 * Opens (and selects) a tab of this plugin's panel "main" in a session's side region. `tab` is one of the panel's tab
 * ids, e.g. `prTabId(key)`; `select` keeps the preview tab, as a click in the panel's own navigation does.
 */
export function openTab(ctx: Context, session: MountedSession | SessionRef, tab: string): void {
  ctx.layout.open(`${ctx.id}:${tab}`, session, { tab: "select" })
}

/** Opens a pull request's tab. */
export function openPr(ctx: Context, session: MountedSession | SessionRef, key: PrKey): void {
  openTab(ctx, session, prTabId(key))
}

/** Opens the session's linked pull requests. */
export function openLinked(ctx: Context, session: MountedSession | SessionRef): void {
  openTab(ctx, session, TAB_LINKED)
}

/** Opens the repository's pull request list. */
export function openList(ctx: Context, session: MountedSession | SessionRef): void {
  openTab(ctx, session, TAB_LIST)
}

/**
 * A GitHub pull request URL → key, or undefined. Accepts `/files`, `/commits`, trailing slashes, fragments and query
 * strings, a missing scheme, and GitHub Enterprise hosts.
 */
export function prKeyFromUrl(url: string): PrKey | undefined {
  const trimmed = url.trim()
  if (!trimmed) return undefined
  let parsed: URL
  try {
    // A pasted link often has no scheme; only http(s) links are pull request URLs.
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return undefined
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined
  const host = parsed.hostname.toLowerCase()
  // Every real host, GitHub's included, has a dot; this rejects bare words pasted as links.
  if (!host.includes(".")) return undefined
  const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(parsed.pathname)
  if (!match) return undefined
  const number = Number(match[3])
  if (!Number.isSafeInteger(number) || number <= 0) return undefined
  return normalizeKey({ host, repository: `${match[1]}/${match[2]}`, number })
}
