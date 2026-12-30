import { pipeArguments,type Pipeable } from "effect/Pipeable"
import * as Schema from "effect/Schema"
import * as ExpressionAst from "../expression-ast.js"
import * as JsonPath from "../json/path.js"
import { isJsonExpression, withJsonPathAccess } from "../json/path-access.js"
import { commonBranchType } from "../runtime/branch-type.js"
import { normalizeDbValue } from "../runtime/normalize.js"
import { isJsonDbType } from "../runtime/driver-value-mapping.js"
import * as Expression from "../scalar.js"
import type { CanCompareDbTypes } from "../coercion/rules.js"
import type {
  AstBackedExpression,
  BinaryPredicateExpression,
  ComparableInput,
  TextArgs,
  DialectAsExpression,
  DialectAsNumericExpression,
  DialectAsStringExpression,
  QuantifiedComparisonOperator
} from "./dsl-expression-types.js"
import type { JsonDbOfExpression, JsonExpressionLike, JsonConversion, JsonValueExpression, JsonValueInput } from "./dsl-json-types.js"
import { makeDialectColumn,makeDialectLiteral,type DialectLiteralExpression,type QueryDialectProfile } from "./literal.js"
import * as CoreQuery from "./plan.js"

export const ValuesInputProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  }
}

/** An EXCLUDED reference is local to a conflict action, but still belongs to its insert target. */
export const excludedColumn = <Dialect extends string>(dialect: Dialect) =>
  <Value extends Expression.Scalar<unknown, Expression.DbType.Any, Expression.Nullability, string, "scalar", string> & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode
  }>(value: Value): AstBackedExpression<
    Expression.RuntimeOf<Value>, Expression.DbTypeOf<Value>, Expression.NullabilityOf<Value>, Dialect, "scalar", never,
    ExpressionAst.ExcludedNode<
      Value[typeof ExpressionAst.TypeId]["columnName"],
      Value[typeof ExpressionAst.TypeId]["tableName"],
      Value[typeof ExpressionAst.TypeId]["schemaName"],
      Value[typeof ExpressionAst.TypeId]["baseTableName"]
    >
  > => {
    const column = value?.[ExpressionAst.TypeId]
    if (column?.kind !== "column") throw new TypeError("excluded(...) expects a bound column")
    const { columnName, tableName, schemaName, baseTableName, casing } = column
    const state = value[Expression.TypeId]
    return CoreQuery.makeExpression({
      runtime: undefined as Expression.RuntimeOf<Value>,
      dbType: state.dbType as Expression.DbTypeOf<Value>,
      runtimeSchema: state.runtimeSchema,
      driverValueMapping: state.driverValueMapping,
      nullability: state.nullability as Expression.NullabilityOf<Value>,
      dialect, kind: "scalar", dependencies: {}
    }, { kind: "excluded", columnName, tableName, schemaName, baseTableName, casing })
  }

export const retargetLiteralExpression = (
  value: Expression.Any,
  target: Expression.Any
): Expression.Any => {
  const ast = (value as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
  if (ast.kind !== "literal") {
    return value
  }
  const targetState = target[Expression.TypeId]
  return CoreQuery.makeExpression({
    runtime: value[Expression.TypeId].runtime,
    dbType: targetState.dbType,
    runtimeSchema: targetState.runtimeSchema,
    driverValueMapping: targetState.driverValueMapping,
    nullability: value[Expression.TypeId].nullability,
    dialect: targetState.dialect,
    kind: "scalar",
    dependencies: {}
  }, ast)
}

export const alignBinaryPredicateExpressions = (
  left: Expression.Any,
  right: Expression.Any
): readonly [Expression.Any, Expression.Any] => {
  const leftAst = (left as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
  const rightAst = (right as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
  if (leftAst.kind === "literal" && rightAst.kind !== "literal") {
    return [retargetLiteralExpression(left, right), right]
  }
  if (rightAst.kind === "literal" && leftAst.kind !== "literal") {
    return [left, retargetLiteralExpression(right, left)]
  }
  return [left, right]
}

export const flattenVariadicBooleanExpressions = <
  Kind extends "and" | "or",
  Values extends readonly Expression.Any[]
>(
  kind: Kind,
  values: Values
): readonly Expression.Any[] => {
  const flattened: Array<Expression.Any> = []
  for (const value of values) {
    const ast = (value as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
    if (ast.kind === kind) {
      flattened.push(...ast.values)
    } else {
      flattened.push(value)
    }
  }
  return flattened
}

export const windowInputs = (values: readonly Expression.Any[]): readonly Expression.Any[] => {
  if (values.some(value => value[Expression.TypeId].kind === "window")) throw new TypeError("Window functions cannot be nested")
  return values
}

export const mergeWindowExpressions = (
  value: Expression.Any | undefined,
  partitionBy: readonly Expression.Any[],
  orderBy: readonly { readonly value: Expression.Any }[]
): readonly Expression.Any[] => {
  if (value) {
    const node = (value as { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any })[ExpressionAst.TypeId]
    if (!node || !ExpressionAst.isAggregateCall(node)) throw new TypeError("OVER requires an aggregate call")
    if ("withinGroup" in node && node.withinGroup || node.modifiers?.distinct || node.modifiers?.orderBy) {
      throw new TypeError("OVER does not support DISTINCT, local ordering or WITHIN GROUP")
    }
  }
  return windowInputs([...(value ? [value] : []), ...partitionBy, ...orderBy.map((term) => term.value)])
}

export const driverValueMapping = <Db extends Expression.DbType.Any>(
  dbType: Db,
  mapping: Expression.DriverValueMapping
): Db => ({
  ...dbType,
  driverValueMapping: mapping
})

export const isExpressionValue = (value: unknown): value is Expression.Any =>
  value !== null && typeof value === "object" && Expression.TypeId in value

/** Constructors preserve JSON operands. Explicit conversions change the stored variant. */
export function jsonInput<D extends string, Value extends JsonValueInput>(
  value: Value, dbType: Expression.DbType.Json<D, "json">
): JsonValueExpression<D, Value>
export function jsonInput<
  Value extends JsonValueInput,
  Db extends Expression.DbType.Json<any, any>,
  Kind extends "jsonToJson" | "jsonToJsonb"
>(value: Value, dbType: Db, conversion: Kind): JsonConversion<Db["dialect"], Value, Db, Kind>
export function jsonInput(
  value: JsonValueInput,
  dbType: Expression.DbType.Json<any, any>,
  conversion?: "jsonToJson" | "jsonToJsonb"
): Expression.Any {
  if (isJsonExpression(value) && (!conversion || jsonDbTypeOf(value).variant === dbType.variant)) {
    return value
  }
  if (!isExpressionValue(value)) {
    return withJsonPathAccess(CoreQuery.makeExpression({
      runtime: value,
      dbType,
      nullability: value === null ? "always" : "never",
      dialect: dbType.dialect,
      kind: "scalar",
      dependencies: {}
    }, { kind: "literal", value }))
  }
  const { nullability, dialect, kind, dependencies } = value[Expression.TypeId]
  return withJsonPathAccess(CoreQuery.makeExpression({
    runtime: undefined, dbType, nullability, dialect, kind, dependencies
  }, { kind: conversion ?? "jsonToJson", value }))
}

/** Like the JSON document itself, a key test can be SQL NULL. */
export const jsonKeyPredicates = <Db extends Expression.DbType.Any>(dbType: Db) => {
  const check = <
    Base extends JsonExpressionLike<any>,
    Kind extends ExpressionAst.JsonKeyPredicateKind,
    const Keys extends readonly string[]
  >(base: Base, kind: Kind, keys: Keys): AstBackedExpression<
    boolean, Db, Expression.NullabilityOf<Base>, CoreQuery.DialectOf<Base>,
    Expression.KindOf<Base>, Expression.DependenciesOf<Base>, ExpressionAst.JsonKeyPredicateNode<Kind, Base, Keys>
  > => {
    const state = base[Expression.TypeId]
    return CoreQuery.makeExpression({
      runtime: true, dbType, nullability: state.nullability, dialect: state.dialect,
      kind: state.kind, dependencies: state.dependencies
    }, { kind, base, keys })
  }
  return {
    jsonHasKey: <Base extends JsonExpressionLike<any>, Key extends string>(base: Base, key: Key) =>
      check(base, "jsonHasKey", [key]),
    jsonKeyExists: <Base extends JsonExpressionLike<any>, Key extends string>(base: Base, key: Key) =>
      check(base, "jsonKeyExists", [key]),
    jsonHasAnyKeys: <Base extends JsonExpressionLike<any>, Keys extends readonly [string, ...string[]]>(base: Base, ...keys: Keys) =>
      check(base, "jsonHasAnyKeys", keys),
    jsonHasAllKeys: <Base extends JsonExpressionLike<any>, Keys extends readonly [string, ...string[]]>(base: Base, ...keys: Keys) =>
      check(base, "jsonHasAllKeys", keys)
  }
}

export const isJsonPathValue = (value: unknown): value is JsonPath.Path<any> =>
  value !== null && typeof value === "object" && JsonPath.TypeId in value

export const isExactJsonSegmentValue = (segment: JsonPath.CanonicalSegment): boolean =>
  segment.kind === "key" || segment.kind === "index"

export const isExactJsonPathValue = (segments: readonly JsonPath.CanonicalSegment[]): boolean =>
  segments.every(isExactJsonSegmentValue)

export const jsonDbTypeOf = <Base extends JsonExpressionLike<any>>(
  base: Base
): JsonDbOfExpression<Base> => base[Expression.TypeId].dbType as JsonDbOfExpression<Base>

export const branchType = (values: readonly Expression.Any[], fallback = values[0]!) =>
  commonBranchType(values.map(value => value[Expression.TypeId]), fallback[Expression.TypeId])

export const resolveCoalesceNullabilityRuntime = (
  values: readonly Expression.Any[]
): Expression.Nullability =>
  values.some((value) => value[Expression.TypeId].nullability === "never")
    ? "never"
    : values.some((value) => value[Expression.TypeId].nullability === "maybe")
      ? "maybe"
      : "always"

export const resolveCaseNullabilityRuntime = (
  values: readonly Expression.Any[]
): Expression.Nullability => {
  let sawNever = false
  let sawMaybe = false
  let sawAlways = false
  for (const value of values) {
    switch (value[Expression.TypeId].nullability) {
      case "never":
        sawNever = true
        break
      case "maybe":
        sawMaybe = true
        break
      case "always":
        sawAlways = true
        break
    }
  }
  return sawNever
    ? sawMaybe || sawAlways ? "maybe" : "never"
    : sawMaybe ? "maybe" : "always"
}

export const toMutationValueExpression = <Value>(
  value: Value,
  column: Expression.Any
): Expression.Any => {
  const columnState = column[Expression.TypeId]
  const normalizeMutationValue = (candidate: unknown): unknown => {
    if (candidate === null && columnState.nullability !== "never") {
      return null
    }
    const runtimeSchemaAccepts = columnState.runtimeSchema !== undefined &&
      (Schema.is(columnState.runtimeSchema) as (input: unknown) => boolean)(candidate)
    if (runtimeSchemaAccepts) {
      return candidate
    }
    const normalized = normalizeDbValue(columnState.dbType, candidate)
    return columnState.runtimeSchema === undefined
      ? normalized
      : (Schema.decodeUnknownSync as any)(columnState.runtimeSchema)(normalized)
  }
  let candidate: unknown = value
  if (value !== null && typeof value === "object" && Expression.TypeId in value) {
    const expression = value as unknown as Expression.Any
    const ast = (expression as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]
    if (ast.kind !== "literal") return expression
    candidate = ast.value
  }
  // Normalize once, but surface failures at the same rendering boundary as
  // UNNEST inputs and driver mappings. Effect executors capture that boundary.
  let literal: ExpressionAst.LiteralNode
  try {
    literal = { kind: "literal", value: normalizeMutationValue(candidate) }
  } catch (cause) {
    literal = { kind: "literal", value: undefined, encodingFailure: { cause } }
  }
  // A non-nullable JSON codec can accept null as the document itself.
  // For a nullable target, null always means SQL NULL, as in Statement.bind.
  const sqlNull = literal.value === null &&
    (columnState.nullability !== "never" || !isJsonDbType(columnState.dbType))
  return CoreQuery.makeExpression({
    runtime: literal.value,
    dbType: columnState.dbType,
    runtimeSchema: columnState.runtimeSchema,
    driverValueMapping: columnState.driverValueMapping,
    nullability: sqlNull ? "always" : "never",
    dialect: columnState.dialect,
    kind: "scalar",
    dependencies: {}
  }, literal)
}

export const renderComparisonOperator = (operator: QuantifiedComparisonOperator): "=" | "<>" | "<" | "<=" | ">" | ">=" =>
  operator === "eq"
    ? "="
    : operator === "neq"
      ? "<>"
      : operator === "lt"
        ? "<"
        : operator === "lte"
          ? "<="
          : operator === "gt"
            ? ">"
            : ">="

export const makeColumnReferenceSelection = <Alias extends string, Selection extends Record<string, Expression.Any>>(
  alias: Alias,
  selection: Selection
): CoreQuery.DerivedSelectionOf<Selection, Alias> => {
  const columns: Record<string, unknown> = Object.create(null)
  for (const [columnName, expression] of Object.entries(selection)) {
    const state = expression[Expression.TypeId]
    columns[columnName] = withJsonPathAccess(CoreQuery.makeExpression({
      runtime: undefined as never,
      dbType: state.dbType,
      runtimeSchema: state.runtimeSchema,
      driverValueMapping: state.driverValueMapping,
      nullability: state.nullability,
      dialect: state.dialect,
      kind: "scalar",
      dependencies: {
        [alias]: true
      } as Record<Alias, true>
    }, {
      kind: "column",
      tableName: alias,
      columnName
    } as ExpressionAst.ColumnNode<Alias, string>))
  }
  return columns as CoreQuery.DerivedSelectionOf<Selection, Alias>
}

/** Keep metadata distinct from the complete column map, including names such as `rows` and `name`. */
export const makeAliasedValuesSource = (input: CoreQuery.AnyValuesInput, alias: string) => {
  const columns = makeColumnReferenceSelection(alias, input.selection)
  return {
    ...columns,
    kind: "values" as const,
    name: alias,
    baseName: alias,
    dialect: input.dialect,
    rows: input.rows,
    columns
  }
}

export const defaultIndexName = (
  tableName: string,
  columns: readonly string[],
  unique: boolean
): string => `${tableName}_${columns.join("_")}_${unique ? "uniq" : "idx"}`

export const bindDialectInputs = <
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
>(
  profile: QueryDialectProfile<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
) => {
  const literal = <const Value extends CoreQuery.LiteralValue>(value: Value): DialectLiteralExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> =>
    makeDialectLiteral(profile, value)

  const column = <Name extends string, Db extends Expression.DbType.Any>(name: Name, dbType: Db, nullable = false) =>
    makeDialectColumn(profile.dialect, name, dbType, nullable)

  const toDialectExpression = <Value extends CoreQuery.ExpressionInput>(
    value: Value,
    context?: "source"
  ): DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> => {
    if (value !== null && typeof value === "object" && Expression.TypeId in value) {
      return value as DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    }
    return makeDialectLiteral(profile, value as Extract<Value, CoreQuery.LiteralValue>, context) as unknown as DialectAsExpression<
      Value,
      Dialect,
      TextDb,
      NumericDb,
      BoolDb,
      TimestampDb,
      NullDb
    >
  }

  const toDialectStringExpression = <Value extends CoreQuery.StringExpressionInput>(
    value: Value
  ): DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> =>
    (typeof value === "string"
      ? literal(value)
      : value) as DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

  const toDialectNumericExpression = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value
  ): DialectAsNumericExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> =>
    (typeof value === "number"
      ? literal(value)
      : value) as DialectAsNumericExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

  return { literal, column, toDialectExpression, toDialectStringExpression, toDialectNumericExpression }
}

type Profile = QueryDialectProfile<
  string, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any
>

type OrdinaryComparison = QuantifiedComparisonOperator | "isDistinctFrom" | "isNotDistinctFrom"
type TextComparison = "like" | "ilike" | "regexMatch" | "regexIMatch" | "regexNotMatch" | "regexNotIMatch"

// Only two columns bypass literal binding. A wrapped literal, even in a
// union, still needs the opposite column's codec.
type ColumnOperand = Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode }
type ComparableColumns<L, R, D extends Profile, K extends OrdinaryComparison> =
  [L] extends [ColumnOperand]
    ? [R] extends [ColumnOperand]
      ? CanCompareDbTypes<Expression.DbTypeOf<L>, Expression.DbTypeOf<R>, D["dialect"], K>
      : false
    : false

// Keep the dialect witnesses named in emitted declarations. Expanding them
// at each comparison repeats the whole coercion matrix for every operator.
export interface Comparison<D extends Profile, K extends OrdinaryComparison, Mode extends "maybe" | "never" = "maybe"> {
  <L extends CoreQuery.ExpressionInput, R extends CoreQuery.ExpressionInput>(
    left: L,
    right: R & NoInfer<
      ComparableColumns<L, R, D, K> extends true
        ? unknown
        : ComparableInput<NoInfer<L>, NoInfer<R>, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], K>
    >
  ): BinaryPredicateExpression<D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], L, R, K, Mode>
}

export interface TextPredicate<D extends Profile, K extends TextComparison> {
  <L extends CoreQuery.StringExpressionInput, R extends CoreQuery.StringExpressionInput>(
    ...args: TextArgs<L, R, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], K>
  ): BinaryPredicateExpression<D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], L, R, K>
}

export const bindPredicateBuilders = <D extends Profile>(
  profile: D,
  toExpression: (value: CoreQuery.ExpressionInput) => Expression.Any
) => {
  const buildBinaryPredicate = (
    left: CoreQuery.ExpressionInput,
    right: CoreQuery.ExpressionInput,
    kind: ExpressionAst.BinaryKind,
    nullability: Expression.Nullability = "maybe",
    aggregation?: Expression.ScalarKind
  ): any => {
    const [leftExpression, rightExpression] = alignBinaryPredicateExpressions(
      toExpression(left),
      toExpression(right)
    )
    return CoreQuery.makeExpression({
      runtime: true,
      dbType: profile.boolDb,
      nullability,
      dialect: leftExpression[Expression.TypeId].dialect ?? rightExpression[Expression.TypeId].dialect,
      kind: aggregation ?? CoreQuery.mergeAggregationManyRuntime([leftExpression, rightExpression]),
      dependencies: CoreQuery.mergeDependencies(
        leftExpression[Expression.TypeId].dependencies,
        rightExpression[Expression.TypeId].dependencies
      )
    }, { kind, left: leftExpression, right: rightExpression })
  }

  const buildVariadicPredicate = (
    values: readonly CoreQuery.ExpressionInput[],
    kind: ExpressionAst.VariadicKind
  ): Expression.Any => {
    const expressions = values.map(toExpression)
    const [head, ...tail] = expressions
    const alignedExpressions = head !== undefined && (kind === "in" || kind === "notIn" || kind === "between")
      ? [head, ...tail.map((value) => retargetLiteralExpression(value, head))]
      : expressions
    return CoreQuery.makeExpression({
      runtime: true,
      dbType: profile.boolDb,
      nullability: "maybe",
      dialect: alignedExpressions.find((value) => value[Expression.TypeId].dialect !== undefined)?.[Expression.TypeId].dialect ?? profile.dialect,
      kind: CoreQuery.mergeAggregationManyRuntime(alignedExpressions),
      dependencies: CoreQuery.mergeManyDependencies(alignedExpressions)
    }, { kind, values: alignedExpressions })
  }

  const comparison = <Kind extends OrdinaryComparison, Mode extends "maybe" | "never" = "maybe">(
    kind: Kind, mode?: Mode
  ): Comparison<D, Kind, Mode> => (left, right) => buildBinaryPredicate(left, right, kind, mode)

  const text = <Kind extends TextComparison>(kind: Kind): TextPredicate<D, Kind> =>
    (left, right) => buildBinaryPredicate(left, right, kind)

  return {
    buildBinaryPredicate, buildVariadicPredicate,
    eq: comparison("eq"), neq: comparison("neq"),
    lt: comparison("lt"), lte: comparison("lte"),
    gt: comparison("gt"), gte: comparison("gte"),
    isDistinctFrom: comparison("isDistinctFrom", "never"),
    isNotDistinctFrom: comparison("isNotDistinctFrom", "never"),
    like: text("like"), ilike: text("ilike"),
    regexMatch: text("regexMatch"), regexIMatch: text("regexIMatch"),
    regexNotMatch: text("regexNotMatch"), regexNotIMatch: text("regexNotIMatch")
  }
}
