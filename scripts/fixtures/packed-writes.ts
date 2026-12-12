import * as Effect from "effect/Effect"
import { insertMeasurements } from "./schema.js"

export const recordMeasurements = Effect.fn("recordMeasurements")(function* (
  rows: Parameters<typeof insertMeasurements>[0]
) {
  if (rows.length === 0) return yield* Effect.fail(new Error("Expected measurements"))
  yield* insertMeasurements(rows)
})
