import { functionCall, type FunctionCallApi } from "../../internal/query/function-call.js"
import type { ExpressionInput } from "../../internal/query/plan.js"
import { mysqlDatatypes } from "../datatypes/index.js"
import { literal } from "../internal/dsl.js"
import * as time from "./temporal.js"

export { coalesce } from "../internal/dsl.js"

export const call: FunctionCallApi<"mysql"> = ((name: string, ...args: readonly ExpressionInput[]) =>
  functionCall({
    dialect: "mysql", literal, time, extract: mysqlDatatypes.bigint, text: mysqlDatatypes.text
  }, name, args)) as FunctionCallApi<"mysql">
