import { For, Show, type JSX } from "solid-js"
import {
  usePlugin,
  type ComposerPill,
  type ComposerPillRow,
  type Context,
  type MountedSession,
} from "@opencode/plugin/gui"
import type { PrDisplayState, PrLink, PrKey } from "../types"
import type { PrStore } from "./state"
import type { definition } from "./definition"
import { openLinked, openPr } from "./nav"
import { openLinkDialog } from "./link-dialog"
import { StateIcon } from "./parts"
import { aggregateDisplayState, badgeText, linkDisplayState, pillTone, previewRows, primaryLink } from "./linked-logic"

/**
 * Ported from T3 Code (MIT, (c) 2026 T3 Tools Inc.): apps/web/src/components/ThreadStatusIndicators.tsx
 * OpenCode has no slot on session-list rows, so the sidebar badge T3 draws becomes a pill above the composer and a chip
 * in the session header. Both read the same linked pull requests and open the same tabs.
 */

/** The key fields of a link, for the navigation calls that take a `PrKey`. */
function keyOf(link: PrLink): PrKey {
  return { host: link.host, repository: link.repository, number: link.number }
}

/** The pill's row text: `#12 Widgets work`. */
function rowLabel(link: PrLink): string {
  return `#${link.number} ${link.snapshot?.title ?? link.repository}`
}

/**
 * The composer pill: the current pull request's number, `+N` when the session links more, and a menu of up to eight
 * linked pull requests plus the two ways to see the rest or link another. Hidden while the session has no links.
 */
export function pullRequestPill(ctx: Context, store: PrStore): ComposerPill {
  return {
    id: "linked",
    order: 5,
    show: (input) => {
      const links = store.links(input.session)
      const visible = links?.links ?? []
      if (visible.length === 0) return undefined

      const { rows, more } = previewRows(visible)
      const menu: ComposerPillRow[] = rows.map((link) => ({
        id: `${link.host}/${link.repository}#${link.number}`,
        label: rowLabel(link),
        icon: "github",
        detail: ctx.t(`common.state.${linkDisplayState(link)}`),
        run: () => openPr(ctx, input.session, keyOf(link)),
      }))
      if (more > 0) {
        menu.push({
          id: "more",
          label: ctx.t("linked.pill.more", { count: more }),
          icon: "link",
          run: () => openLinked(ctx, input.session),
        })
      }
      menu.push({
        id: "open",
        label: ctx.t("linked.pill.open"),
        icon: "layout-right",
        run: () => openLinked(ctx, input.session),
      })
      menu.push({
        id: "link",
        label: ctx.t("linked.pill.link"),
        icon: "plus",
        run: () => openLinkDialog(ctx, store, input.session),
      })

      return {
        label: badgeText(visible, links?.primary ?? null),
        icon: "github",
        tone: pillTone(links?.aggregate ?? null),
        title: ctx.t("linked.pill.title"),
        rows: menu,
      }
    },
  }
}

/**
 * The session header chip: the aggregate state glyph with the current number and `+N`, a tooltip listing up to eight
 * links, and a click that opens the only link's tab or the Linked items tab. Renders nothing without links.
 */
export function HeaderChip(props: {
  readonly store: PrStore
  readonly session: MountedSession
  readonly compact: boolean
}): JSX.Element {
  const ctx = usePlugin<typeof definition>()

  const links = () => props.store.links(props.session)
  const visible = (): PrLink[] => links()?.links ?? []
  const current = () => primaryLink(visible(), links()?.primary ?? null)
  const text = () => badgeText(visible(), links()?.primary ?? null)
  const state = () => current()?.snapshot ?? null
  // The chip shows the session's aggregate state, as T3's many-pull-request badge does, so it cannot contradict the
  // composer pill of the same session (a merged primary next to a still-open link stays green).
  const chipState = (): PrDisplayState => aggregateDisplayState(links())

  const label = () => {
    const one = current()
    if (!one) return ctx.t("linked.header.title")
    if (visible().length === 1) {
      return ctx.t("linked.header.openOne", { number: one.number, title: one.snapshot?.title ?? one.repository })
    }
    return ctx.t("linked.header.openMany", { summary: text(), count: visible().length })
  }

  const open = () => {
    const list = visible()
    const one = list[0]
    if (list.length === 1 && one) openPr(ctx, props.session, keyOf(one))
    else if (list.length > 1) openLinked(ctx, props.session)
  }

  const preview = () => previewRows(visible())

  return (
    <Show when={visible().length > 0}>
      <ctx.ui.Tooltip
        placement="bottom"
        value={
          <div class="oprs-linked-tip">
            <div class="oprs-linked-tip-head">{ctx.t("linked.header.title")}</div>
            <For each={preview().rows}>
              {(link) => (
                <div class="oprs-linked-tip-row">
                  <StateIcon state={linkDisplayState(link)} size="small" />
                  <span class="oprs-truncate">
                    {ctx.t("linked.header.row", {
                      number: link.number,
                      title: link.snapshot?.title ?? link.repository,
                      state: ctx.t(`common.state.${linkDisplayState(link)}`),
                    })}
                  </span>
                </div>
              )}
            </For>
            <Show when={preview().more > 0}>
              <div class="oprs-linked-tip-row oprs-muted">
                {ctx.t("linked.pill.more", { count: preview().more })}
              </div>
            </Show>
          </div>
        }
      >
        <button
          type="button"
          class="oprs-linked-chip"
          classList={{ "oprs-linked-chip-compact": props.compact }}
          aria-label={label()}
          onClick={open}
        >
          <StateIcon
            state={chipState()}
            size="small"
            conflict={state()?.mergeability === "conflicting"}
          />
          <Show when={!props.compact}>
            <span class="oprs-linked-chip-count">{text()}</span>
          </Show>
        </button>
      </ctx.ui.Tooltip>
    </Show>
  )
}
