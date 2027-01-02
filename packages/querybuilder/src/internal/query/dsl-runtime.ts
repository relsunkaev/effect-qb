import { fitsInteger, literalNumber } from "../coercion/number.js"
import { assertInequality } from "../datatypes/capabilities.js"
import { branchDescriptor } from "../coercion/branch.js"
import { pipeArguments,type Pipeable } from "effect/Pipeable"
import * as ExpressionAst from "../expression-ast.js"
import * as JsonPath from "../json/path.js"
import { isJsonExpression, withJsonPathAccess } from "../json/path-access.js"
import { changesRepresentation, commonBranchType } from "../runtime/branch-type.js"
import { jsonSchema, runtimeSchemaForDbType } from "../runtime/schema.js"
import { assignmentInput } from "../coercion/assignment-input.js"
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
import { expressionNode } from "./visitor.js"
import { isPrimitiveValue } from "../runtime/value.js"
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

// Raw comparison operands inherit the other expression's codec. Construct
// the aligned expression directly instead of discarding a literal schema.
const alignedOperand = (value: CoreQuery.ExpressionInput, target: Expression.Any): Expression.Any => {
  const ast = isExpressionValue(value) ? expressionNode(value) : { kind: "literal" as const, value }
  if (ast.kind !== "literal") return value as Expression.Any
  const original = isExpressionValue(value) ? value[Expression.TypeId] : undefined
  const state = target[Expression.TypeId]
  return CoreQuery.makeExpression({
    runtime: original?.runtime,
    dbType: state.dbType,
    runtimeSchema: state.runtimeSchema,
    driverValueMapping: state.driverValueMapping,
    nullability: original?.nullability ?? (value === null ? "always" : "never"),
    dialect: state.dialect
  }, ast)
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
  }, { kind: conversion ?? "jsonToJson", value, jsonSchema }))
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

export const branchType = (values: readonly Expression.Any[], dialect: string, fallback = values[0]!) => {
  let db = branchDescriptor(values, dialect)
  if (values.some(value => literalNumber(value) !== undefined)) {
    const anchor = branchDescriptor(values.filter(value => literalNumber(value) === undefined), dialect)
    if (anchor && values.every(value => {
      const n = literalNumber(value)
      return n === undefined || fitsInteger(n, anchor.kind)
    })) db = anchor
  }
  const states = values.map(value => value[Expression.TypeId])
  const common = commonBranchType(states, fallback[Expression.TypeId], db)
  // Even an always-NULL cast participates in SQL common-type resolution.
  // Once the wire type changes, the old branch codec cannot read the result.
  return states.some(state => changesRepresentation(state.dbType, common.dbType))
    ? { ...common, runtimeSchema: runtimeSchemaForDbType(common.dbType), driverValueMapping: common.dbType.driverValueMapping }
    : common
}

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
    const normalized = isPrimitiveValue(columnState.runtimeSchema, candidate) ? candidate
      : assignmentInput(columnState.dbType, columnState.runtimeSchema, columnState.nullability !== "never")(candidate)
    literal = { kind: "literal", value: normalized }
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

  const column = <Name extends string, Db extends Expression.DbType.Any, Nullable extends boolean = false>(
    name: Name, dbType: Db, nullable?: Nullable
  ) =>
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
  ): DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> => {
    if (typeof value !== "string" && !isExpressionValue(value)) {
      throw new TypeError("Expected a string literal or SQL expression")
    }
    return (typeof value === "string" ? literal(value) : value) as
      DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  }

  const toDialectNumericExpression = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value, context?: "source" | "pagination"
  ): DialectAsNumericExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> =>
    (typeof value === "number"
      ? makeDialectLiteral(profile, value, context)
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
interface ColumnOperand extends Expression.Any {
  readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode
}

type CheckedOperand<L extends CoreQuery.ExpressionInput, R extends CoreQuery.ExpressionInput, D extends Profile, K extends OrdinaryComparison> =
  ComparableInput<L, R, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"], K>

// Resolve the dialect's literal witnesses only for actual literals. Already
// typed operands keep their AST, dependencies and aggregation unchanged.
type ComparisonOperand<Value extends CoreQuery.ExpressionInput, D extends Profile> =
  Value extends Expression.Any ? Value : DialectLiteralExpression<
    Extract<Value, CoreQuery.LiteralValue>, D["dialect"], D["textDb"], D["numericDb"], D["boolDb"], D["timestampDb"], D["nullDb"]
  >

// A pair of built-in numeric columns shares an operator family across all
// three dialects. Neither operand is a literal requiring codec validation.
interface NumericColumn extends ColumnOperand {
  readonly [Expression.TypeId]: Expression.Any[typeof Expression.TypeId] & {
    readonly kind: "scalar"
    readonly dialect: "standard"
    readonly dbType: {
      readonly dialect: "standard"
      readonly compareGroup: "numeric"
      readonly kind: "int" | "integer" | "bigint" | "numeric" | "decimal" | "real"
    }
  }
}

export interface Comparison<D extends Profile, K extends OrdinaryComparison, Mode extends "maybe" | "never" = "maybe"> {
  // Keep the public two-argument type instantiation on the general signature.
  <Operand extends NumericColumn, L extends Operand, R extends Operand>(
    left: L, right: R
  ): AstBackedExpression<
    boolean, D["boolDb"], Mode, "standard", "scalar", Expression.ColumnDependencies<L> | Expression.ColumnDependencies<R>,
    { readonly kind: K; readonly left: L; readonly right: R }
  >
  <L extends CoreQuery.ExpressionInput, R extends CoreQuery.ExpressionInput>(
    left: L,
    right: R & NoInfer<
      [L] extends [ColumnOperand]
        ? [R] extends [ColumnOperand]
          ? CanCompareDbTypes<Expression.DbTypeOf<L>, Expression.DbTypeOf<R>, D["dialect"], K> extends true
            ? unknown : CheckedOperand<L, R, D, K>
          : CheckedOperand<L, R, D, K>
        : CheckedOperand<L, R, D, K>
    >
  ): AstBackedExpression<
    boolean, D["boolDb"], Mode,
    CoreQuery.DialectOf<ComparisonOperand<L, D> | ComparisonOperand<R, D>>,
    CoreQuery.MergeAggregation<Expression.KindOf<ComparisonOperand<L, D>>, Expression.KindOf<ComparisonOperand<R, D>>>,
    Expression.DependenciesOf<ComparisonOperand<L, D> | ComparisonOperand<R, D>>,
    ExpressionAst.BinaryNode<K, ComparisonOperand<L, D>, ComparisonOperand<R, D>>
  >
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
  const align = (left: CoreQuery.ExpressionInput, right: CoreQuery.ExpressionInput) => {
    if (isExpressionValue(left) && expressionNode(left).kind !== "literal") return [left, alignedOperand(right, left)] as const
    if (isExpressionValue(right) && expressionNode(right).kind !== "literal") return [alignedOperand(left, right), right] as const
    return [toExpression(left), toExpression(right)] as const
  }
  const buildBinaryPredicate = (
    left: CoreQuery.ExpressionInput,
    right: CoreQuery.ExpressionInput,
    kind: ExpressionAst.BinaryKind,
    nullability: Expression.Nullability = "maybe",
    aggregation?: Expression.ScalarKind
  ): any => {
    const [leftExpression, rightExpression] = align(left, right)
    if (kind === "lt" || kind === "lte" || kind === "gt" || kind === "gte") {
      const leftType = leftExpression[Expression.TypeId].dbType
      const rightType = rightExpression[Expression.TypeId].dbType
      assertInequality(leftType)
      if (rightType !== leftType) assertInequality(rightType)
    }
    return CoreQuery.makeExpression({
      runtime: true,
      dbType: profile.boolDb,
      nullability,
      dialect: leftExpression[Expression.TypeId].dialect ?? rightExpression[Expression.TypeId].dialect,
      kind: aggregation ?? CoreQuery.mergeAggregationRuntime(leftExpression[Expression.TypeId].kind, rightExpression[Expression.TypeId].kind),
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
    const alignTail = kind === "in" || kind === "notIn" || kind === "between"
    const alignedExpressions: Expression.Any[] = []
    for (const value of values) {
      alignedExpressions.push(alignTail && alignedExpressions.length ? alignedOperand(value, alignedExpressions[0]!) : toExpression(value))
    }
    if (kind === "between") {
      for (const value of alignedExpressions) assertInequality(value[Expression.TypeId].dbType)
    }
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
  ): Comparison<D, Kind, Mode> => (left: CoreQuery.ExpressionInput, right: CoreQuery.ExpressionInput) =>
    buildBinaryPredicate(left, right, kind, mode)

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
