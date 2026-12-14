/**
 * The link model: pure functions over `PrLink[]`, no I/O. Every rule here mirrors T3 Code's thread
 * pull request model, trimmed to GitHub (see the comment on each function).
 */
import { normalizeKey, sameKey } from "../../key"
import type { LinkInput } from "../ports"
import type {
  LinkSnapshot,
  PrDisplayState,
  PrKey,
  PrLink,
  PrSummary,
  RepoRef,
  SessionLinks,
  Watch,
} from "../../types"

/** The tombstone source: a hidden link that sync and branch discovery must not re-add. */
const TOMBSTONE = "stack-dismissed"

const isVisible = (link: PrLink): boolean => link.source !== TOMBSTONE

/** Links a user should see: everything except `stack-dismissed` tombstones. Returns the same array when nothing is hidden. */
export function visibleLinks(links: readonly PrLink[]): readonly PrLink[] {
  return links.every(isVisible) ? links : links.filter(isVisible)
}

/** The stored array is the caller's, so it is safe to hand back unchanged. */
const unchanged = (links: readonly PrLink[]): PrLink[] => links as PrLink[]

/**
 * Adds a link. Identity is the normalised key.
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * t3code/apps/server/src/orchestration-v2/Orchestrator.ts (thread.pull-request.link reducer)
 */
export function addLink(
  links: readonly PrLink[],
  input: LinkInput,
  now: string,
): { links: PrLink[]; added: boolean } {
  const key = normalizeKey(input.key)
  const index = links.findIndex((link) => sameKey(link, key))
  if (index < 0) {
    return {
      links: [
        ...links,
        { ...key, url: input.url, source: input.source, linkedAt: now, snapshot: null },
      ],
      added: true,
    }
  }
  const existing = links[index]!
  // Relinking a visible link never changes its original source or linkedAt.
  if (existing.source !== TOMBSTONE) return { links: unchanged(links), added: false }
  // A stack member or an automatic (branch) link cannot revive a tombstone; the user can.
  if (input.auto === true || input.source === "stack") {
    return { links: unchanged(links), added: false }
  }
  const next = [...links]
  next[index] = { ...existing, ...key, url: input.url, source: input.source, linkedAt: now }
  return { links: next, added: true }
}

/**
 * Removes a link. `keepTombstone`: the caller knows this is the session branch's own pull request.
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * t3code/apps/server/src/orchestration-v2/Orchestrator.ts (thread.pull-request.unlink reducer)
 */
export function removeLink(
  links: readonly PrLink[],
  key: PrKey,
  options?: { keepTombstone?: boolean },
): { links: PrLink[]; removed: boolean } {
  const index = links.findIndex((link) => sameKey(link, key))
  if (index < 0) return { links: unchanged(links), removed: false }
  const link = links[index]!
  if (link.source === TOMBSTONE) return { links: unchanged(links), removed: false }
  const next = [...links]
  if (link.source === "stack" || options?.keepTombstone === true) {
    // The same record with the tombstone source and its watch dropped; the snapshot stays for the
    // row that explains what was dismissed.
    const { watch: _dropped, ...rest } = link
    next[index] = { ...rest, source: TOMBSTONE }
  } else {
    next.splice(index, 1)
  }
  return { links: next, removed: true }
}

/** The stored link of a pull request, tombstone included. */
export function findLink(links: readonly PrLink[], key: PrKey): PrLink | undefined {
  return links.find((link) => sameKey(link, key))
}

/** The link's state as of one host read. Only the fields the snapshot keeps are copied. */
export function snapshotFromSummary(summary: PrSummary, now: string): LinkSnapshot {
  return {
    state: summary.state,
    title: summary.title,
    headBranch: summary.headBranch,
    baseBranch: summary.baseBranch,
    isDraft: summary.isDraft,
    updatedAt: summary.updatedAt,
    syncedAt: now,
    closedAt: summary.closedAt,
    mergedAt: summary.mergedAt,
    author: summary.author,
    checks: summary.checks,
    reviewDecision: summary.reviewDecision,
    mergeability: summary.mergeability,
    additions: summary.additions,
    deletions: summary.deletions,
    headSha: summary.headSha,
  }
}

/** Deep equality of JSON values. Keys holding `undefined` count as absent, like JSON. */
export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => sameJsonValue(entry, right[index]))
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined)
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(
    (key) => key in rightRecord && sameJsonValue(leftRecord[key], rightRecord[key]),
  )
}

/** Same content, ignoring `syncedAt`. */
export function sameSnapshot(a: LinkSnapshot | null, b: LinkSnapshot | null): boolean {
  if (a === null || b === null) return a === b
  const { syncedAt: _left, ...left } = a
  const { syncedAt: _right, ...right } = b
  return sameJsonValue(left, right)
}

/** Replaces one link's snapshot. Returns the same array when the key is not stored. */
export function applySnapshot(
  links: readonly PrLink[],
  key: PrKey,
  snapshot: LinkSnapshot,
): PrLink[] {
  if (!links.some((link) => sameKey(link, key))) return unchanged(links)
  return links.map((link) => (sameKey(link, key) ? { ...link, snapshot } : link))
}

/** Sets or clears one link's watch. Returns the same array when nothing changed. */
export function setWatch(links: readonly PrLink[], key: PrKey, watch: Watch | undefined): PrLink[] {
  const link = findLink(links, key)
  if (!link) return unchanged(links)
  if (watch === undefined && link.watch === undefined) return unchanged(links)
  return links.map((entry) => {
    if (!sameKey(entry, key)) return entry
    if (watch === undefined) {
      const { watch: _dropped, ...rest } = entry
      return rest
    }
    return { ...entry, watch }
  })
}

/** A pull request is open for ordering purposes until a read says otherwise. */
const isOpen = (link: PrLink): boolean => link.snapshot === null || link.snapshot.state === "open"

/** When the host last changed it, else when it was linked. */
function updatedAtMs(link: PrLink): number {
  const value = link.snapshot?.updatedAt ?? link.linkedAt
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? 0 : ms
}

interface Layer {
  link: PrLink
  depth: number
}

interface Chain {
  layers: Layer[]
  /** Position of the chain's bottom link in the visible array, for stable ties. */
  index: number
}

/** Host and repository only: a chain never crosses a repository. */
const repositoryOf = (link: PrLink): string => {
  const key = normalizeKey(link)
  return `${key.host}/${key.repository}`
}

/**
 * Groups visible links into chains by base branch: B is a child of A when B's base branch is A's
 * head branch in the same repository. Chains are rooted, flattened depth-first bottom to top and
 * sorted by the newest layer change, descending.
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * t3code/packages/source-control-core/src/shared/threadPullRequests.ts (resolveThreadPullRequestChains)
 */
function deriveChains(links: readonly PrLink[]): Chain[] {
  const entries = visibleLinks(links).map((link, index) => ({ link, index }))
  // One entry per head branch; two links on the same branch make the parent ambiguous, so the
  // children of that branch get no parent instead of a guess.
  const byHead = new Map<string, number | null>()
  for (const entry of entries) {
    if (entry.link.snapshot === null) continue
    const branch = `${repositoryOf(entry.link)}:${entry.link.snapshot.headBranch}`
    byHead.set(branch, byHead.has(branch) ? null : entry.index)
  }
  const children = new Map<number, number[]>()
  const hasParent = new Set<number>()
  for (const entry of entries) {
    const snapshot = entry.link.snapshot
    if (snapshot === null) continue
    const parent = byHead.get(`${repositoryOf(entry.link)}:${snapshot.baseBranch}`)
    if (parent === undefined || parent === null || parent === entry.index) continue
    hasParent.add(entry.index)
    const siblings = children.get(parent) ?? []
    siblings.push(entry.index)
    children.set(parent, siblings)
  }
  const placed = new Set<number>()
  const walk = (root: number): Layer[] => {
    const layers: Layer[] = []
    const pending: { index: number; depth: number }[] = [{ index: root, depth: 0 }]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      // A cycle would otherwise revisit a link and expand forever.
      if (placed.has(next.index)) continue
      placed.add(next.index)
      layers.push({ link: entries[next.index]!.link, depth: next.depth })
      const below = children.get(next.index) ?? []
      for (let position = below.length - 1; position >= 0; position -= 1) {
        pending.push({ index: below[position]!, depth: next.depth + 1 })
      }
    }
    return layers
  }
  const chains: Chain[] = []
  for (const entry of entries) {
    if (hasParent.has(entry.index) || placed.has(entry.index)) continue
    chains.push({ layers: walk(entry.index), index: entry.index })
  }
  // Links whose parent is themselves a child of theirs by branch (a cycle) have no root.
  for (const entry of entries) {
    if (placed.has(entry.index)) continue
    chains.push({ layers: walk(entry.index), index: entry.index })
  }
  const newest = (chain: Chain): number => Math.max(...chain.layers.map((layer) => updatedAtMs(layer.link)))
  return chains.sort((left, right) => newest(right) - newest(left) || left.index - right.index)
}

/** Display order with stack depth. Visible links only. */
export function orderLinks(links: readonly PrLink[]): { link: PrLink; depth: number }[] {
  return deriveChains(links).flatMap((chain) => chain.layers.map((layer) => ({ ...layer })))
}

/**
 * The link the UI treats as current.
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * t3code/packages/source-control-core/src/shared/threadPullRequests.ts (computeThreadCurrentPullRequest)
 */
export function primaryLink(links: readonly PrLink[]): PrLink | null {
  const visible = visibleLinks(links)
  if (visible.length === 0) return null
  const open = visible.filter(isOpen)
  if (open.length === 1) return open[0]!
  if (open.length > 1) {
    for (const chain of deriveChains(links)) {
      const openLayers = chain.layers.filter((layer) => isOpen(layer.link))
      if (openLayers.length === 0) continue
      // The top-most open layer: the greatest depth, and the later one on a tie.
      let top = openLayers[0]!
      for (const layer of openLayers) if (layer.depth >= top.depth) top = layer
      return top.link
    }
    return open[0]!
  }
  let latest = visible[0]!
  for (const link of visible.slice(1)) if (updatedAtMs(link) > updatedAtMs(latest)) latest = link
  return latest
}

/**
 * One state for a badge. Draft beats open beats merged; any closed breaks "all merged".
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.):
 * t3code/packages/source-control-core/src/shared/threadPullRequests.ts (computeThreadPullRequestBadge)
 */
export function aggregateState(links: readonly PrLink[]): PrDisplayState | null {
  const visible = visibleLinks(links)
  if (visible.length === 0) return null
  let allDraft = true
  let hasOpen = false
  let allMerged = true
  for (const link of visible) {
    const state = link.snapshot?.state ?? "open"
    const draft = link.snapshot?.isDraft ?? false
    if (state !== "open" || !draft) allDraft = false
    if (state === "open") hasOpen = true
    if (state !== "merged") allMerged = false
  }
  if (allDraft) return "draft"
  if (hasOpen) return "open"
  if (allMerged) return "merged"
  return "closed"
}

/** Everything `linksGet` returns: ordered visible links plus the derived primary, badge and sync time. */
export function toSessionLinks(
  sessionID: string,
  links: readonly PrLink[],
  context: { repo: RepoRef | null; branch: string | null },
): SessionLinks {
  const ordered = orderLinks(links).map((entry) => entry.link)
  const primary = primaryLink(links)
  let syncedAt: string | null = null
  let newest = Number.NEGATIVE_INFINITY
  for (const link of ordered) {
    const value = link.snapshot?.syncedAt
    if (value === undefined) continue
    const ms = Date.parse(value)
    if (Number.isNaN(ms) || ms <= newest) continue
    newest = ms
    syncedAt = value
  }
  return {
    sessionID,
    links: ordered,
    primary: primary === null ? null : normalizeKey(primary),
    aggregate: aggregateState(links),
    repo: context.repo,
    branch: context.branch,
    syncedAt,
  }
}
