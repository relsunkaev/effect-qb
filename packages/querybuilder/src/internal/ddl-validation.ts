import type { ColumnTypeId } from "./column-state.js"
import { columnParameterFeature } from "./ddl-parameters.js"
import { isArray, isDomain } from "./datatypes/guards.js"
import * as Ast from "./expression-ast.js"
import type { ExpressionChildren } from "./query/plan-types.js"
import type { SqlFeature } from "./query/requirements.js"
import { expressionChildren, expressionNode } from "./query/visitor.js"
import * as Scalar from "./scalar.js"
import type { TableFieldMap } from "./schema-derivation.js"
import { isSchemaExpression } from "./schema-expression-value.js"
import type { DdlExpressionLike, TableOptionSpec } from "./table-options.js"

type Context = "default" | "mysqlDefault" | "generated" | "check" | "index" | "predicate"

// Defaults may use volatile calls. Custom routines need an explicit
// immutability declaration for stored expressions and indexes.
const nonImmutable = [
  "nextval", "currval", "lastval", "setval", "uuid_generate_v4", "gen_random_uuid",
  "now", "current_date", "current_time", "current_timestamp", "localtime", "localtimestamp",
  "clock_timestamp", "statement_timestamp", "transaction_timestamp", "random", "rand", "uuid"
] as const
type RequiresImmutable = "generated" | "index" | "predicate"
type NonImmutable = typeof nonImmutable[number]

// Pulled schemas use native witnesses for portable columns. For example,
// PostgreSQL int4 is classified as numeric, while portable int is integer.
const storageFamilies = {
  int2: "integer", int4: "integer", int8: "integer", int: "integer", integer: "integer", bigint: "integer",
  smallint: "integer", tinyint: "integer", mediumint: "integer",
  float4: "real", real: "real", bytea: "blob", blob: "blob", timestamp: "datetime"
} as const
type StorageFamily<Db extends Scalar.DbType.Any> =
  Db extends { readonly base: infer Base extends Scalar.DbType.Any } ? StorageFamily<Base>
  : Db["kind"] extends keyof typeof storageFamilies ? typeof storageFamilies[Db["kind"]] : Db["family"]

const storageFamily = (db: Scalar.DbType.Any): string | undefined =>
  isDomain(db) ? storageFamily(db.base)
    : Object.hasOwn(storageFamilies, db.kind) ? storageFamilies[db.kind as keyof typeof storageFamilies] : db.family

type Known<S> = string extends S ? never : S
type ColumnReference<Name, Key, Family, Schema> = { owner: Name; key: Key; family: Family; schema: Schema }
type Facts<Value, Depth extends readonly 0[] = []> =
  Depth["length"] extends 16 ? never
  : 0 extends (1 & Value) ? never
  : Value extends Scalar.Any
    ? Scalar.KindOf<Value> extends "aggregate" | "window" ? "invalid"
    : Value extends { readonly [Ast.TypeId]: infer Node extends { readonly kind: string } }
      ? Ast.Any["kind"] extends Node["kind"] ? never
      : Node extends { readonly kind: "literal" } ? never
      : Node extends { readonly kind: "parameter" | "excluded" | "window" } | { readonly plan: unknown } ? "invalid"
      : Node extends Ast.ColumnNode<infer Name, infer Key, infer Schema, infer Base>
        ? ColumnReference<Known<Name> | Known<Base>, Known<Key>, StorageFamily<Scalar.DbTypeOf<Value>>, Known<Schema>>
      : (Node extends { readonly kind: "function"; readonly name: infer N extends string }
          ? Node extends { readonly readOnly: false } ? "volatile"
            : Lowercase<N> extends NonImmutable ? "volatile" : never
          : Node extends { readonly volatility: "immutable" } ? never
          : Node extends { readonly routineName: string } | { readonly volatility: string } ? "volatile" : never)
        | Facts<ExpressionChildren<Node>, [...Depth, 0]>
      : Value extends { readonly [ColumnTypeId]: unknown } ? "invalid" : never
    : never

type Keys<Fields> = `${Extract<keyof Fields, string | number>}`
type InvalidColumn<Fact, Fields, Name, Schema> =
  Fact extends ColumnReference<infer Owner, infer Key, infer Family, infer Namespace>
    ? Exclude<Owner, "" | Name> | Exclude<Namespace, Schema | undefined> | Exclude<Key, Keys<Fields>> |
      (Key extends keyof Fields
        ? Fields[Key] extends { readonly metadata: { readonly dbType: infer Other extends Scalar.DbType.Any } }
          ? Family extends StorageFamily<Other> ? never : Family
          : never
        : never)
    : never
type InvalidDdl<Value, Fields, Name, Kind, Schema, F = Facts<Value>> =
  | Extract<F, "invalid" | (Kind extends RequiresImmutable ? "volatile" : never)>
  | (Kind extends "default" ? Extract<F, ColumnReference<any, any, any, any>> : InvalidColumn<F, Fields, Name, Schema>)
  | (Value extends Scalar.Any
      ? Exclude<Known<Scalar.DependenciesOf<Value>>, Kind extends "default" ? never : Name> |
        (Kind extends "check" | "predicate"
          ? Value extends Scalar.BooleanExpression ? never
            : string extends Scalar.DbTypeOf<Value>["family"] ? never : "not boolean"
          : never)
      : never)

// A pulled extension default may cast to Pg.Type.custom("schema.type").
// Its result has no JS codec, but the cast itself proves the SQL type.
// Require the exact same name and never override a typed source codec.
export type MatchingCustomCast<Column extends Scalar.Any, Value extends Scalar.Any> =
  Value extends { readonly [Ast.TypeId]: Ast.CastNode<Scalar.Any, infer Target> }
    ? Scalar.DbTypeOf<Column> extends { readonly dialect: "postgres"; readonly codec: unknown; readonly kind: infer Name extends string }
      ? string extends Name ? never
      : [Target, Scalar.DbType.Base<"postgres", Name>] extends [Scalar.DbType.Base<"postgres", Name>, Target]
        ? Scalar.NullabilityOf<Value> extends "never" ? Column
          : Scalar.NullabilityOf<Column> extends "never" ? never : Column
        : never
      : never
    : never

export type ValidDdlExpression<Value, Fields, Name, Kind extends Context, Schema = string | undefined> =
  [InvalidDdl<Value, Fields, Name, Kind, Schema>] extends [never] ? unknown : never

export type ValidCheckSpec<Spec, Fields = TableFieldMap, Name = string, Schema = string | undefined> =
  ValidDdlExpression<Extract<Spec, { readonly kind: "check"; readonly predicate: unknown }>["predicate"], Fields, Name, "check", Schema>

// Retain only the resolved dependency information on the definition.
// Keeping the full AST here leaks private symbols in consumer declarations.
type Computed<Mode extends "generated" | "default", Refs = unknown> = {
  readonly __effect_qb_computed__?: { readonly mode: Mode; readonly refs: Refs }
}
export type ComputedState<V, Mode extends "generated" | "default"> =
  [Mode, V] extends ["default", { readonly [Ast.TypeId]: Ast.LiteralNode }] ? {}
  : Computed<Mode, Extract<Facts<V>, { key: unknown }>>

type Dependencies<C> = C extends Computed<"generated" | "default", infer Refs> ? Refs : never
type References<C> = Extract<Dependencies<C>, { key: unknown }>["key"]
type GeneratedKeys<Fields> = {
  [K in keyof Fields]: Fields[K] extends Computed<"generated"> ? K : never
}[keyof Fields]
type ComputedKeys<Fields> = {
  [K in keyof Fields]: Fields[K] extends Computed<"generated" | "default"> ? K : never
}[keyof Fields]

type CompleteOrder<Names extends readonly string[], Missing> =
  Names extends readonly [infer First, ...infer Rest extends string[]]
    ? First extends Missing ? CompleteOrder<Rest, Exclude<Missing, First>> : never
    : [Missing] extends [never] ? unknown : never

// MySQL treats a parenthesized literal as an expression default. The
// types below require parentheses even when the default is a literal.
const mysqlExpressionTypes = [
  "tinytext", "text", "mediumtext", "longtext", "tinyblob", "blob", "mediumblob", "longblob", "json",
  "geometry", "point", "linestring", "polygon", "multipoint", "multilinestring", "multipolygon", "geometrycollection"
] as const
type MysqlExpressionType = typeof mysqlExpressionTypes[number]
export const mysqlExpressionDefault = (value: DdlExpressionLike, db: Scalar.DbType.Any): boolean =>
  !isSchemaExpression(value) && (expressionNode(value).kind !== "literal" ||
    mysqlExpressionTypes.includes(db.kind.toLowerCase() as MysqlExpressionType))

type MysqlExpressionDefaults<Fields> = {
  [K in keyof Fields]: Fields[K] extends {
    readonly metadata: { readonly hasDefault: true; readonly dbType: { readonly kind: MysqlExpressionType } }
  } ? K : never
}[keyof Fields]

type ForwardReference<Fields, Order, Keys = ComputedKeys<Fields> | MysqlExpressionDefaults<Fields>> =
  Order extends readonly [infer K extends keyof Fields, ...infer Rest]
    ? [Extract<References<Fields[K]>, Rest[number] & Keys>] extends [never]
      ? ForwardReference<Fields, Rest, Keys> : true
    : never

export type OrderedFields<Fields, Order> = [ForwardReference<Fields, Order>] extends [never] ? Fields
  : { [K in keyof Fields]: Fields[K] & { readonly __effect_qb_forward__?: true } }

/** Certify the field order used for DDL, without reordering the table.
 * MySQL permits references to earlier generated columns only. */
export const orderedFields = <Fields extends TableFieldMap, const Names extends readonly string[]>(
  fields: Fields, order: Names & CompleteOrder<Names, Keys<NoInfer<Fields>>>
): OrderedFields<Fields, Names> => {
  const actual = Object.keys(fields)
  if (order.length !== actual.length || actual.some((key, i) => order[i] !== key)) {
    throw new TypeError("Declared column order does not match the field map")
  }
  return fields as OrderedFields<Fields, Names>
}

// Depth bounds the cost of checking a deeply chained declaration. The runtime
// graph check always traverses the entire graph, including widened inputs.
type Cycle<Fields, Key, Seen = never, Depth extends readonly 0[] = []> =
  Key extends Seen ? Key
  : Depth["length"] extends 16 ? never
  : Key extends keyof Fields ? Cycle<Fields, References<Fields[Key]>, Seen | Key, [...Depth, 0]> : never

export type ValidGeneratedFields<Fields, Name, Schema> =
  [Dependencies<Fields[keyof Fields]>] extends [never] ? unknown
  : [InvalidColumn<Dependencies<Fields[keyof Fields]>, Fields, Name, Schema> |
      Cycle<Fields, ComputedKeys<Fields>>] extends [never] ? unknown : never

export type GeneratedFeatures<Fields, Computations = Extract<Fields[keyof Fields], Computed<"generated">>> =
  | ("__effect_qb_forward__" extends keyof Fields[keyof Fields] ? "forwardGenerated" : never)
  | ([Computations] extends [never] ? never
    : [Extract<References<Computations>, GeneratedKeys<Fields>>] extends [never] ? never
    : "chainedGenerated")
  | ([References<Extract<Fields[keyof Fields], Computed<"default">>>] extends [never] ? never : "mysqlRowDefault")

const boolean = (db: Scalar.DbType.Any): boolean =>
  isDomain(db) ? boolean(db.base) : db.family === "boolean" || db.family === "null"

export const validateDdlExpression = (
  value: DdlExpressionLike, fields: TableFieldMap | undefined, tableName: string | undefined, kind: Context,
  schemaName?: string, checkName?: string
): Set<string> => {
  const refs = new Set<string>()
  if (isSchemaExpression(value)) return refs
  const invalid = (reason: string): never => {
    if (kind === "check") throw new TypeError(`CHECK '${checkName}' on '${tableName}' requires a row-local predicate (${reason})`)
    throw new TypeError(`Invalid ${kind} expression: ${reason}`)
  }
  if (typeof value !== "object" || value === null || !(Scalar.TypeId in value)) invalid("expected a SQL expression")
  if ((kind === "check" || kind === "predicate") && !boolean(value[Scalar.TypeId].dbType)) invalid("expected SQL Boolean")
  const immutable = kind === "generated" || kind === "index" || kind === "predicate"
  const visit = (input: Scalar.Any | undefined): void => {
    if (!input) return
    const node = expressionNode(input)
    if (!node) invalid("unbound column")
    const state = input[Scalar.TypeId]
    if (state.kind !== "scalar" || node.kind === "window" || Ast.isAggregateCall(node)) invalid("expected a scalar")
    if (node.kind === "parameter") invalid("unbound statement parameters")
    if (node.kind === "excluded") invalid(node.kind)
    if (immutable) {
      const unsafe = node.kind === "function"
        ? node.readOnly === false || nonImmutable.includes(node.name.toLowerCase() as NonImmutable)
        : "volatility" in node ? node.volatility !== "immutable" : "routineName" in node
      if (unsafe) invalid("requires an immutable expression")
    }
    if (node.kind !== "column") return expressionChildren(node, visit, () => invalid("subquery"))
    if (kind === "default") invalid("column references are not allowed")
    if (tableName !== undefined && node.tableName && (node.tableName !== tableName ||
      (node.baseTableName !== undefined && node.baseTableName !== tableName))) invalid("foreign column")
    if (schemaName !== undefined && node.schemaName !== undefined && node.schemaName !== schemaName) invalid("foreign schema")
    if (fields) {
      if (!Object.hasOwn(fields, node.columnName)) invalid(`unknown column '${node.columnName}'`)
      if (storageFamily(fields[node.columnName]!.metadata.dbType) !== storageFamily(state.dbType)) invalid("column type mismatch")
    }
    refs.add(node.columnName)
  }
  visit(value)
  return refs
}

export const validateDdlFields = (name: string, fields: TableFieldMap, features?: Set<SqlFeature>, schemaName?: string) => {
  let graph: Map<string, Set<string>> | undefined
  for (const [key, { metadata }] of Object.entries(fields)) {
    if (schemaName !== undefined && metadata.index?.predicate !== undefined) {
      validateDdlExpression(metadata.index.predicate, fields, name, "predicate", schemaName)
    }
    const expression = metadata.generatedValue ?? metadata.defaultValue
    if (!expression) continue
    const refs = validateDdlExpression(expression, fields, name, metadata.generatedValue ? "generated" : "mysqlDefault", schemaName)
    graph ??= new Map()
    if (!metadata.generatedValue && refs.size) features?.add("mysqlRowDefault")
    for (const ref of refs) {
      const other = fields[ref]!.metadata
      const expressionDefault = other.defaultValue && mysqlExpressionDefault(other.defaultValue, other.dbType)
      // Even when no order witness was provided, MySQL evaluates computed
      // fields left to right. SQLite resolves the entire dependency graph.
      if (metadata.generatedValue && other.generatedValue) features?.add("chainedGenerated")
      if (!graph.has(ref) && (other.generatedValue || expressionDefault)) {
        if (!metadata.generatedValue && ref !== key) throw new TypeError("MySQL defaults cannot reference a later computed column")
        features?.add("forwardGenerated")
      }
    }
    graph.set(key, refs)
  }
  if (!graph) return
  const active = new Set<string>()
  const visit = (key: string) => {
    const edges = graph.get(key)
    if (!edges) return
    if (active.has(key)) throw new TypeError(`Circular column dependency on '${name}.${key}'`)
    active.add(key)
    for (const ref of edges) visit(ref)
    active.delete(key)
    graph.delete(key)
  }
  for (const key of graph.keys()) visit(key)
}

export const columnRequirements = ({ metadata }: TableFieldMap[string], requirements: Set<SqlFeature>) => {
  const parameterFeature = columnParameterFeature(metadata.dbType)
  if (parameterFeature) requirements.add(parameterFeature)
  if (isArray(metadata.dbType)) requirements.add("arrayColumn")
  if (metadata.identity) requirements.add("identityColumn")
}

export const optionRequirements = (option: TableOptionSpec, requirements: Set<SqlFeature>) => {
  if (option?.kind === "unique" && option.nullsNotDistinct) requirements.add("uniqueNullsNotDistinct")
  if (option?.kind !== "unique" && option?.kind !== "primaryKey" && option?.kind !== "foreignKey") return
  if (!option.deferrable && !option.initiallyDeferred) return
  requirements.add(option.kind === "unique" ? "deferrableUnique" :
    option.kind === "primaryKey" ? "deferrablePrimaryKey" : "deferrableForeignKey")
}
