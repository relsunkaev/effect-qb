import { isArray, isDomain } from "../datatypes/guards.js"
import type * as Ast from "../expression-ast.js"
import type { StoredJson } from "../json/storage.js"
import type * as Scalar from "../scalar.js"
import type * as Table from "../table.js"

// PostgreSQL 16 pg_cast, implicit and assignment contexts only. In addition
// to these directed pairs, string-category targets accept CoerceViaIO.
// This relation is intentionally different from comparison or explicit CAST.
const integers = ["int2", "int4", "int8", "int", "integer", "bigint"] as const
const numeric = [...integers, "numeric", "decimal", "real", "float4", "float8"] as const
const reg = ["regclass", "regtype", "regproc", "regprocedure", "regoper", "regoperator", "regconfig", "regdictionary"] as const
const oid = [...integers, "oid"] as const
const temporal = ["date", "timestamp", "datetime", "timestamptz"] as const
const varchar = ["char", "text", "name", "varchar", "citext"] as const
const wide = [...numeric, "oid", ...reg] as const
const eitherDecimal = [...numeric, "money"] as const
const sources = {
  int2: numeric, int: wide, integer: wide, int4: wide, int8: wide, bigint: wide,
  real: numeric, float4: numeric, float8: numeric, numeric: eitherDecimal, decimal: eitherDecimal,
  money: ["int", "integer", "int4", "int8", "bigint", "numeric", "decimal"],
  bool: ["boolean"], boolean: ["bool"], blob: ["bytea"], bytea: ["blob"],
  json: ["jsonb"], jsonb: ["json"], bit: ["varbit"], varbit: ["bit"],
  date: temporal, datetime: temporal, timestamp: temporal, timestamptz: temporal,
  time: ["timetz", "interval", "timestamp", "datetime", "timestamptz"], timetz: ["time", "timestamptz"], interval: ["time"],
  oid: [...integers, ...reg], regclass: [...oid, "text", "varchar"], regtype: oid,
  regproc: [...oid, "regprocedure"], regprocedure: [...oid, "regproc"],
  regoper: [...oid, "regoperator"], regoperator: [...oid, "regoper"], regconfig: oid, regdictionary: oid,
  inet: ["cidr"], cidr: ["inet"], macaddr: ["macaddr8"], macaddr8: ["macaddr"],
  box: ["point"], path: ["polygon"], polygon: ["path", "box"]
} as const

type Db = Scalar.DbType.Any
type Native<From extends Db, To extends Db> =
  From["kind"] extends To["kind"] | "null" ? true
    : string extends From["kind"] ? true
    : To extends { readonly base: infer B extends Db } ? Native<From, B>
    : From extends { readonly base: infer B extends Db } ? Native<B, To>
    : To["kind"] extends typeof varchar[number] ? true
    : From extends { readonly element: infer A extends Db }
      ? To extends { readonly element: infer B extends Db } ? Native<A, B> : false
    : From extends { readonly implicitTargets: readonly string[] }
      ? To["kind"] extends From["implicitTargets"][number] ? true : Directed<From["kind"], To["kind"]>
    : Directed<From["kind"], To["kind"]>

type Directed<From extends string, To extends string> =
  To extends keyof typeof sources ? From extends typeof sources[To][number] ? true : false : false

export const postgresAssignment = (from: Db, to: Db): boolean => {
  if (isDomain(to)) return postgresAssignment(from, to.base)
  if (isDomain(from)) return postgresAssignment(from.base, to)
  if ("dimensions" in to && "dimensions" in from && typeof to.dimensions === "number" &&
    typeof from.dimensions === "number" && from.dimensions !== to.dimensions) return false
  if ((varchar as readonly string[]).includes(to.kind)) return true
  if (isArray(from)) return isArray(to) && postgresAssignment(from.element, to.element)
  return from.kind === to.kind || from.kind === "null" || !!from.implicitTargets?.includes(to.kind) ||
    (Object.hasOwn(sources, to.kind) && (sources[to.kind as keyof typeof sources] as readonly string[]).includes(from.kind))
}

type Literal = { readonly [Ast.TypeId]: Ast.LiteralNode }
type ImplicitLiteral = { readonly [Ast.TypeId]: Ast.LiteralNode<string | null> }
type Assigned<DbType extends Db, Value> = DbType extends StoredJson<infer Encoded>
  ? Encoded | Extract<Value, null>
  : DbType extends { readonly element: infer Item extends Db }
    ? Value extends readonly (infer Element)[] ? ReadonlyArray<Assigned<Item, Element>> : Value
    : Value

// Database expressions bypass target-side encoders. Compare stored shapes,
// using the source query's effective nullability after WHERE and outer joins.
export type StoredAssignment<
  Column extends Scalar.Any,
  Value extends Scalar.Any,
  Output = Scalar.RuntimeOf<Value>
> = [import("../vector-input.js").VectorMismatch<Scalar.DbTypeOf<Column>, Value>] extends [never]
  ? [Assigned<Scalar.DbTypeOf<Value>, Output>] extends [Assigned<Scalar.DbTypeOf<Column>, Scalar.RuntimeOf<Column>>]
    ? true : false
  : false

type PostgreSqlCompatible<Column extends Scalar.Any, Value extends Scalar.Any> =
  "postgres" extends Scalar.DbTypeOf<Column>["dialect"] | Scalar.DbTypeOf<Value>["dialect"]
    ? Native<Scalar.DbTypeOf<Value>, Scalar.DbTypeOf<Column>>
    : true

export type AssignableExpression<Column extends Scalar.Any, Value extends Scalar.Any> =
  Value extends Literal ? [Scalar.RuntimeOf<Value>] extends [Scalar.RuntimeOf<Column>] ? true : false
    : StoredAssignment<Column, Value> extends true ? PostgreSqlCompatible<Column, Value> : false

type AssignmentContext = "value" | "select" | "set"

export type AssignmentFeature<Column, Value, Context extends AssignmentContext = "value"> =
  Value extends Scalar.Any
    ? Value extends (Context extends "value" ? Literal : Context extends "select" ? ImplicitLiteral : never)
      ? never
      : [Column] extends [Scalar.Any]
        ? false extends Native<Scalar.DbTypeOf<Value>, Scalar.DbTypeOf<Column>> ? "nonPostgresAssignment" : never
        : never
    : never

export type AssignmentRequirements<Target, Values, Context extends AssignmentContext = "value"> =
  Target extends { readonly [Table.TypeId]: { readonly fields: infer Columns } }
    ? Values extends unknown ? {
        [K in keyof Columns & keyof Values]-?: AssignmentFeature<Columns[K], Values[K], Context>
      }[keyof Columns & keyof Values] : never
    : never
