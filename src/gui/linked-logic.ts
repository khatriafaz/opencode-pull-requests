import type { ComposerPillTone } from "@opencode/plugin/gui"
import { displayState, sameKey } from "../key"
import type { ChecksState, PrDisplayState, PrKey, PrLink, PrState, RepoRef, SessionLinks } from "../types"

/**
 * Pure derivations for the Linked items panel, its pills and badges. No Solid, no DOM and no plugin runtime imports:
 * the views below only draw what these functions return, so the chain rule and the badge text are unit-tested.
 */

// Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/ThreadStatusIndicators.tsx
/** Hover previews stay short; the full list lives in the Linked items tab. */
export const LINKED_ITEMS_PREVIEW_LIMIT = 8

/** The host state of a link: `open` until its first sync, as T3 treats a pending link. */
export function linkState(link: PrLink): PrState {
  return link.snapshot?.state ?? "open"
}

/** The state the glyph shows: draft wins over open, and a link without a snapshot reads as open. */
export function linkDisplayState(link: PrLink): PrDisplayState {
  const snapshot = link.snapshot
  if (!snapshot) return "open"
  return displayState({ state: snapshot.state, isDraft: snapshot.isDraft })
}

/** The aggregate checks state of a link, `none` when no check was reported or the link has no snapshot yet. */
export function linkChecks(link: PrLink): ChecksState {
  return link.snapshot?.checks ?? "none"
}

/** How many links are still open (a draft counts as open). */
export function openCount(links: readonly PrLink[]): number {
  return links.filter((link) => linkState(link) === "open").length
}

/**
 * Whether a row has to name its repository: the session's own repository is unknown, or the link sits in another one.
 * Host and slug both count, so a same-named repository on another host still prints (it is not the session's).
 */
export function showsRepository(repo: RepoRef | null, link: Pick<PrLink, "host" | "repository">): boolean {
  if (!repo) return true
  const otherHost = repo.host.toLowerCase() !== link.host.toLowerCase()
  const otherRepository = repo.repository.toLowerCase() !== link.repository.toLowerCase()
  return otherHost || otherRepository
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/ThreadStatusIndicators.tsx
 * The state a session's badges show: the aggregate of every link, so two badges of one session never disagree. A
 * session without links reads as open, which is what its badge would say once a link arrives.
 */
export function aggregateDisplayState(links: SessionLinks | undefined): PrDisplayState {
  return links?.aggregate ?? "open"
}

/**
 * The id the host publishes a command under, `${plugin}.${id}`: the form `MenuItem.keybind` and the keybind lookups take.
 * It is not the layout key form (`` `${plugin}:${id}` ``), which only addresses panel tabs.
 */
export function publishedCommandId(pluginID: string, commandID: string): string {
  return `${pluginID}.${commandID}`
}

/** Whether two links name the same repository on the same host, compared case-insensitively like the host does. */
function sameRepository(a: PrLink, b: PrLink): boolean {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.repository.toLowerCase() === b.repository.toLowerCase()
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): packages/source-control-core/src/shared/threadPullRequests.ts
 * The display rows of the linked pull requests: the links in server order, each with how deep it sits in a chain.
 * B sits on top of A when both are in the same repository and B's base branch is A's head branch, so a stack of
 * branches reads as an indented list.
 */
export function rowsWithDepth(links: readonly PrLink[]): { link: PrLink; depth: number }[] {
  const depths: number[] = []
  return links.map((link, index) => {
    const base = link.snapshot?.baseBranch
    const ownHead = link.snapshot?.headBranch
    let depth = 0
    if (base) {
      for (let other = index - 1; other >= 0; other -= 1) {
        const parent = links[other] as PrLink
        const head = parent.snapshot?.headBranch
        if (!head || head !== base) continue
        if (!sameRepository(parent, link)) continue
        // A pull request cannot sit on top of itself, so a link whose head is its own base is no child.
        if (ownHead !== undefined && ownHead === head) continue
        depth = (depths[other] ?? 0) + 1
        break
      }
    }
    depths[index] = depth
    return { link, depth }
  })
}

/** The link the session treats as current: the one its primary key names, else the first link. */
export function primaryLink(links: readonly PrLink[], primary: PrKey | null): PrLink | undefined {
  if (primary) {
    const match = links.find((link) => sameKey(link, primary))
    if (match) return match
  }
  return links[0]
}

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/ThreadStatusIndicators.tsx
 * The badge text: the current pull request's number, with `+N` for the other links ("#12", "#12 +2").
 */
export function badgeText(links: readonly PrLink[], primary: PrKey | null): string {
  const current = primaryLink(links, primary)
  if (!current) return ""
  const others = links.length - 1
  return others > 0 ? `#${current.number} +${others}` : `#${current.number}`
}

/** The pill's tone for an aggregate state: open reads as success, closed as danger, merged and draft stay plain. */
export function pillTone(aggregate: PrDisplayState | null): ComposerPillTone | undefined {
  if (aggregate === "open") return "success"
  if (aggregate === "closed") return "danger"
  return undefined
}

/** The first `limit` links for a preview list, and how many were left out. */
export function previewRows(
  links: readonly PrLink[],
  limit: number = LINKED_ITEMS_PREVIEW_LIMIT,
): { rows: PrLink[]; more: number } {
  const bounded = Math.max(0, Math.floor(limit))
  return { rows: links.slice(0, bounded), more: Math.max(0, links.length - bounded) }
}
