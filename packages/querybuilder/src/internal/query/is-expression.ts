import * as Expression from "../scalar.js"

export const isExpressionValue = (value: unknown): value is Expression.Any =>
  value !== null && typeof value === "object" && Expression.TypeId in value
