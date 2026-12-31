import {
  makeDialectFirstValue,
  makeDialectLastValue
} from "../../internal/analytics.js"
export type { WindowSpec } from "../../internal/analytics.js"

/** MySQL window functions. */
export { over, rowNumber, rank, denseRank } from "../internal/dsl.js"

/** First value in a MySQL window frame. */
export const firstValue: ReturnType<typeof makeDialectFirstValue<"mysql">> = /*#__PURE__*/ makeDialectFirstValue("mysql")

/** Last value in a MySQL window frame. */
export const lastValue: ReturnType<typeof makeDialectLastValue<"mysql">> = /*#__PURE__*/ makeDialectLastValue("mysql")
