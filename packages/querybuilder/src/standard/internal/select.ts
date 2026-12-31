import { makeRuntimePlan, selectionMetadata, type SelectionShape } from "../../internal/query/plan.js"
import type { SelectApi } from "./dsl.js"

export const select: SelectApi = (selection: SelectionShape = {}) => {
  const snapshot = selectionMetadata(selection)
  return makeRuntimePlan({
    ...snapshot,
    available: {}
  }, {
    kind: "select",
    select: snapshot.selection
  }, {
    capabilities: "read",
    statement: "select"
  })
}
