import { functionCall, type FunctionCallApi } from "../../internal/query/function-call.js"
import type { ExpressionInput } from "../../internal/query/plan.js"
import { sqliteDatatypes } from "../datatypes/index.js"
import { literal } from "../internal/dsl.js"
import * as time from "./temporal.js"

export { coalesce } from "../internal/dsl.js"

export const call: FunctionCallApi<"sqlite"> = ((name: string, ...args: readonly ExpressionInput[]) =>
  functionCall({
    dialect: "sqlite", literal, time, extract: sqliteDatatypes.integer, text: sqliteDatatypes.text
  }, name, args)) as FunctionCallApi<"sqlite">
