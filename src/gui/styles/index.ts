import code from "./code.css?inline"
import common from "./common.css?inline"
import detail from "./detail.css?inline"
import linked from "./linked.css?inline"
import list from "./list.css?inline"
import summary from "./summary.css?inline"
import timeline from "./timeline.css?inline"

/** Every module's stylesheet, in one string for the `Style` registry. All selectors start with `.oprs-`. */
export const css = [common, linked, list, detail, summary, timeline, code].join("\n")
