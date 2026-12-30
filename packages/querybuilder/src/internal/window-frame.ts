import type { WindowFrameBoundary, WindowFrameNode, WindowFrameUnit } from "./expression-ast.js"
import type { IntegerInRange } from "./literal-number.js"
import * as Expression from "./scalar.js"

type Order = readonly { readonly value: Expression.Any }[]
type Offset<Boundary> = Boundary extends { readonly preceding: infer N extends number } ? N
  : Boundary extends { readonly following: infer N extends number } ? N : never

// Compare categories only. Two offsets in the same direction may legally
// describe an empty frame. Omitting the end means CURRENT ROW.
type Reversed<Start, End> =
  Start extends "currentRow" ? End extends { readonly preceding: number } ? true : false
  : Start extends { readonly following: number }
    ? End extends "unboundedFollowing" | { readonly following: number } ? false : true
    : false

type FrameOffsets<F extends WindowFrameNode> = Offset<F["start"]> | Offset<F["end"]>

// A pre-typed spec may expose only the complete boundary union. In that
// case the constructor checks the actual values instead of rejecting all uses.
type FrameUnit<F extends WindowFrameNode> = WindowFrameNode<F["unit"]> extends F
  ? F["unit"] extends "groups" ? "groups" : never
  : F["unit"]

type NumericFamily = "integer" | "numeric" | "real"
type CompatibleRangeKey<Db extends Expression.DbType.Any> = Db extends { readonly family: infer Family extends string }
  ? string extends Family ? true
    : Family extends NumericFamily ? true : Db extends { readonly compareGroup: "numeric" } ? true : false
  : true

// Dialect helpers also accept standard inputs. Preserve the frame's own
// requirements through composition and independently of the input dialect.
type UnitFeature<Terms extends Order, Frame extends WindowFrameNode, Unit> =
  Unit extends "groups" ? Terms extends readonly [] ? "sqliteWindowFrame" : "windowGroups"
  : Unit extends "range" ? [FrameOffsets<Frame>] extends [never] ? never
    : false extends CompatibleRangeKey<Expression.DbTypeOf<Terms[number]["value"]>> ? "sqliteWindowFrame" : never
  : never

export type WindowFrameFeature<Terms extends Order, Frame extends WindowFrameNode> =
  Frame extends unknown ? UnitFeature<Terms, Frame, FrameUnit<Frame>> : never

type OrderIssue<Dialect extends string, Terms extends Order, Frame extends WindowFrameNode, Unit> =
  Unit extends "groups" ? Dialect extends "postgres" ? Terms extends readonly [] ? "GROUPS needs ORDER BY" : never : never
  : Unit extends "range" ? [FrameOffsets<Frame>] extends [never] ? never
    : 1 extends Terms["length"]
      ? Dialect extends "sqlite" ? never
        : "sqliteWindowFrame" extends UnitFeature<Terms, Frame, Unit> ? "numeric RANGE offsets need a numeric ordering key" : never
      : "offset RANGE needs exactly one ordering key"
  : never

type FrameIssue<Dialect extends string, Terms extends Order, Frame> = Frame extends WindowFrameNode
  ? IntegerInRange<FrameOffsets<Frame>, 0, 9007199254740991> extends false
    ? "frame offsets must be non-negative safe integers"
    : WindowFrameNode["start"] extends Frame["start"] ? OrderIssue<Dialect, Terms, Frame, FrameUnit<Frame>>
    : true extends Reversed<Frame["start"], Frame["end"]> ? "frame cannot end before its starting category"
    : OrderIssue<Dialect, Terms, Frame, FrameUnit<Frame>>
  : never

export type WindowFrameConstraint<Dialect extends string, Terms extends Order, Frame> =
  [FrameIssue<Dialect, Terms, Frame>] extends [never] ? unknown
  : { readonly __effect_qb_error__: FrameIssue<Dialect, Terms, Frame> }

// Accept the full boundary domain here to check dynamically constructed specs.
type FrameInput = {
  readonly unit: WindowFrameUnit
  readonly start: WindowFrameBoundary
  readonly end?: WindowFrameBoundary
}

const validateBoundary = (boundary: WindowFrameBoundary): void => {
  if (boundary === "unboundedPreceding" || boundary === "unboundedFollowing" || boundary === "currentRow") return
  if (typeof boundary !== "object" || !boundary || ("preceding" in boundary) === ("following" in boundary)) {
    throw new Error("window frame boundary needs exactly one direction")
  }
  const value = "preceding" in boundary ? boundary.preceding : boundary.following
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("window frame offsets must be non-negative safe integers")
  }
}

export const windowFrameFeature = (frame: FrameInput, orderBy: Order | undefined) => {
  if (frame.unit === "groups") return orderBy?.length ? "windowGroups" : "sqliteWindowFrame"
  if (frame.unit !== "range" || (typeof frame.start !== "object" && typeof frame.end !== "object")) return
  if (orderBy?.length !== 1) throw new Error("offset RANGE needs exactly one ordering key")
  // SQLite defines offset RANGE on non-numeric values by IS equality.
  const { family, compareGroup } = orderBy[0]!.value[Expression.TypeId].dbType
  if (family !== undefined && compareGroup !== "numeric" &&
    family !== "integer" && family !== "numeric" && family !== "real") return "sqliteWindowFrame"
}

export const validateWindowFrame = (
  frame: FrameInput | undefined,
  orderBy: Order | undefined,
  dialect: string
): void => {
  if (frame === undefined) return
  const { unit, start, end = "currentRow" } = frame
  validateBoundary(start)
  validateBoundary(end)
  if (start === "unboundedFollowing") throw new Error("window frame cannot start with unbounded following")
  if (end === "unboundedPreceding") throw new Error("window frame cannot end with unbounded preceding")
  if ((start === "currentRow" && typeof end === "object" && "preceding" in end) ||
    (typeof start === "object" && "following" in start && end !== "unboundedFollowing" &&
      !(typeof end === "object" && "following" in end))) {
    throw new Error("window frame cannot end before its starting category")
  }
  if (unit === "rows") return
  if (unit !== "range" && !(unit === "groups" && dialect !== "mysql")) {
    throw new Error("unsupported window frame unit")
  }
  if (windowFrameFeature(frame, orderBy) === "sqliteWindowFrame" && dialect !== "sqlite") {
    throw new Error(unit === "groups" ? "GROUPS needs ORDER BY" : "numeric RANGE offsets need a numeric ordering key")
  }
}
