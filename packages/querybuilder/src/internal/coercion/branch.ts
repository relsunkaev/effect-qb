import { isArray, isDomain } from "../datatypes/guards.js"
import * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"

// Entries later in this order can accept earlier entries within the same
// group. Named types without a built-in conversion retain their full name.
const groups = {
  int2: "number", tinyint: "number", smallint: "number", mediumint: "number",
  int: "number", integer: "number", int4: "number", bigint: "number", int8: "number",
  numeric: "number", decimal: "number", fixed: "number", float: "number",
  float4: "number", real: "number", double: "number", float8: "number",
  boolean: "boolean", bool: "boolean",
  char: "text", varchar: "text", text: "text", clob: "text",
  date: "timestamp", datetime: "timestamp", timestamp: "timestamp", timestamptz: "timestamp",
  time: "time", timetz: "time",
  blob: "binary", bytea: "binary",
  cidr: "inet", inet: "inet"
} as const

/** SQL promotions can change the wire representation, including inside
 * arrays and domains. Same-representation operands retain their codecs. */
export type Representation<Db> = Db extends { readonly element: infer E } ? [Representation<E>]
  : Db extends { readonly base: infer B } ? Representation<B>
  : Db extends { readonly runtime: infer Tag } ? Tag : unknown

export type ChangesRepresentation<Values extends Expression.Any, Result extends Expression.DbType.Any> =
  Representation<Exclude<Expression.DbTypeOf<Values>, { readonly family: "null" }>> extends Representation<Result>
    ? false : true

type Db = Expression.DbType.Any
type Leaf<Value extends Db> = Value extends { readonly base: infer Base extends Db } ? Leaf<Base> : Value
type Group<Value extends Db> =
  Value extends { readonly family: "null" } ? never
    : Value extends { readonly element: infer Element extends Db } ? readonly ["array", Group<Leaf<Element>>]
    : Value["kind"] extends keyof typeof groups ? typeof groups[Value["kind"]]
    : readonly ["named", Value["kind"]]

type Collation<Value> = Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.CollateNode<any, infer Name> }
  ? Name : never

type Mixed<Value, All = Value> = Value extends unknown ? [All] extends [Value] ? false : true : never

export type BranchConstraint<Values extends Expression.Any, Dialect extends string> =
  Db extends Expression.DbTypeOf<Values> ? unknown
    : true extends Mixed<Group<Leaf<Expression.DbTypeOf<Values>>>>
      ? { readonly __effect_qb_error__: "effect-qb: branches require a common SQL result type" }
    : Dialect extends "sqlite" ? unknown
    : true extends Mixed<Collation<Values>>
      ? { readonly __effect_qb_error__: "effect-qb: conflicting explicit collations" }
    : unknown

// Keep all shapes of a common JSON/codec type. A mixed numeric or temporal
// expression is decoded using its promoted SQL type, regardless of branch order.
const promotion = [
  "float8", "double", "real", "float4", "float", "fixed", "decimal", "numeric",
  "int8", "bigint", "int4", "integer", "int", "mediumint", "smallint", "tinyint", "int2",
  "timestamptz", "timestamp", "datetime", "date", "timetz", "time", "inet", "cidr",
  "text", "varchar", "char"
] as const

type LeafKind<Value extends Db> =
  Value extends { readonly element: infer Element extends Db } ? LeafKind<Element>
    : Value extends { readonly base: infer Base extends Db } ? LeafKind<Base>
    : Value["kind"]

type OfKind<Value extends Db, Kind extends string> =
  Value extends unknown ? LeafKind<Value> extends Kind ? Value : never : never

type Promoted<Value extends Db, Ranks extends readonly string[]> =
  Ranks extends readonly [infer Kind extends string, ...infer Rest extends readonly string[]]
    ? Kind extends LeafKind<Value> ? OfKind<Value, Kind> : Promoted<Value, Rest>
    : Value

export type PromotedBranch<Value extends Db> =
  true extends Mixed<LeafKind<Value>> ? Promoted<Value, typeof promotion> : Value

const identity = (db: Db): string => {
  if (isDomain(db)) return identity(db.base)
  if (isArray(db)) return `array:${identity(db.element)}`
  return Object.hasOwn(groups, db.kind) ? groups[db.kind as keyof typeof groups] : `named:${db.kind}`
}

const priority = (db: Db): number =>
  isDomain(db) ? priority(db.base) : isArray(db) ? priority(db.element)
    : (promotion as readonly string[]).indexOf(db.kind)

export const promoteDb = (left: Db, right: Db): Db =>
  priority(right) < priority(left) ? right : left

export const branchDescriptor = (values: readonly Expression.Any[], dialect: string): Db | undefined => {
  let group: string | undefined
  let collation: string | undefined
  let result: Db | undefined
  for (const value of values) {
    const db = value[Expression.TypeId].dbType
    if (db.family === "null") continue
    const key = identity(db)
    // SQLite accepts unrelated values here, but cannot expose one decoder
    // for a result that can switch between unrelated storage classes.
    if (group !== undefined && group !== key) {
      throw new TypeError(`No common SQL result type for ${result?.kind} and ${db.kind}`)
    }
    group = key
    const node = (value as { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any })[ExpressionAst.TypeId]
    if (node?.kind === "collate" && dialect !== "sqlite") {
      const next = JSON.stringify(node.collation)
      if (collation !== undefined && collation !== next) throw new TypeError("Conflicting explicit collations")
      collation = next
    }
    result = result ? promoteDb(result, db) : db
  }
  return result
}
