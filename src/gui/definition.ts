import { Plugin } from "@opencode/plugin/gui"
import { code } from "./i18n/code"
import { common } from "./i18n/common"
import { detail } from "./i18n/detail"
import { linked } from "./i18n/linked"
import { list } from "./i18n/list"
import { summary } from "./i18n/summary"
import { timeline } from "./i18n/timeline"

/** The plugin's declarations. Views read it with `usePlugin<typeof definition>()` to get typed `ctx.t` keys. */
export const definition = Plugin.define({
  i18n: {
    en: { ...common, ...linked, ...list, ...detail, ...summary, ...timeline, ...code },
  },
})
