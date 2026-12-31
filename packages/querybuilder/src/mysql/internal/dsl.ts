import { jsonSchema } from "../../internal/runtime/schema.js"
import { mergeDialect } from "../../internal/coercion/dialect.js"
import type {
  CrossJoinApi as DialectCrossJoinApi,
  FromApi as DialectFromApi,
  HavingApi as DialectHavingApi,
  JoinApi as DialectJoinApi,
  LimitApi as DialectLimitApi,
  LockApi as DialectLockApi,
  OffsetApi as DialectOffsetApi,
  OrderByApi as DialectOrderByApi,
  WhereApi as DialectWhereApi
} from "../../internal/query/dsl-selection-types.js"
import type {
  ConflictModifier,
  MultiUpdateConstraint,
  MultiUpdateRequirements,
  MutationAvailable,
  MutationBindings,
  UpdateSourceRequirement,
  ConflictColumnTarget as DialectConflictColumnTarget,
  MutationTargetInput as DialectMutationTargetInput,
  MutationTargetTuple as DialectMutationTargetTuple
} from "../../internal/query/dsl-source-types.js"
import type {
  AstBackedExpression,
  ConditionalDbType,
  CoalesceNullabilityTuple,
  CoalesceRuntimeTuple,
  DependenciesOfDialectInput,
  DependenciesOfDialectStringInput,
  DialectAsExpression,
  DialectAsStringExpression,
  DialectDbTypeOfInput,
  DialectExpressionTuple,
  DialectOfDialectInput,
  DialectStringExpressionTuple,
  MergeAggregationTuple,
  NonEmptyWindowOrderTerms,
  NullabilityOfDialectStringInput,
  NumberWindowDependenciesOf,
  NumberWindowDialectOf,
  OrderedWindowSpecInput,
  WindowDialectOf,
  WindowedExpression,
  WindowNodeOf,
  WindowOrderInput,
  WindowOrderTermInput,
  WindowPartitionInput
} from "../../internal/query/dsl-expression-types.js"
import type {
  JsonDb,
  JsonExpressionLike,
  JsonPathPredicate,
  JsonQueryInput,
  JsonQueryValue,
  JsonValueInput
} from "../../internal/query/dsl-json-types.js"
import {
  bindDialectInputs,
  branchType,
  jsonInput,
  isJsonPathValue,
  jsonDbTypeOf,
  mergeWindowExpressions,
  resolveCoalesceNullabilityRuntime
} from "../../internal/query/dsl-runtime.js"
import type { DistinctApi, GroupByApi } from "../../internal/query/dsl-selection-types.js"
import type {
  ConflictActionUpdateNonEmptyConstraint,
  ConflictConstraintNameConstraint,
  DdlColumnInput,
  KnownMutationDialectFromValues,
  InlineMutationValues,
  MutationRequiredFromValues,
  NestedMutationRequiredFromValues,
  NestedUpdateValuesNonEmptyConstraint
} from "../../internal/query/dsl-source-types.js"
import type { StoredOf } from "../../internal/json/storage.js"
import type { DialectLiteralExpression, QueryDialectProfile } from "../../internal/query/literal.js"
import { mysqlDatatypes } from "../datatypes/index.js"
import type { RuntimeOfDbType } from "../../internal/coercion/analysis.js"
import { assertAggregateInput, changeCase, extremum } from "../../internal/query/unary.js"
import * as ExpressionAst from "../../internal/expression-ast.js"
import type * as FunctionConstraint from "../../internal/function-constraints.js"
import { presenceWitnessesOfSourceLike } from "../../internal/implication-runtime.js"
import { makeJsonMerge,type JsonMergeOperator } from "../../internal/json/merge.js"
import type { JsonStripNullsResult, JsonTypeName } from "../../internal/json/types.js"
import type { EmptyFacts } from "../../internal/predicate/analysis.js"
import type { TrueFormula } from "../../internal/predicate/formula.js"
import * as QueryAst from "../../internal/query/ast.js"
import { makeDslPlanRuntime,makeWhere } from "../../internal/query/modifiers.js"
import { makeDslMutationRuntime } from "../../internal/query/mutations.js"
import * as CoreQuery from "../../internal/query/plan.js"
import { groupBy as groupByRuntime } from "../../internal/query/selection.js"
import * as Plan from "../../internal/row-set.js"
import * as Expression from "../../internal/scalar.js"
import * as Table from "../../internal/table-state.js"
import { validateWindowFrame, type WindowFrameConstraint, type WindowFrameFeature } from "../../internal/window-frame.js"

type MutationTargetLike = Table.AnyTable<Dialect | "standard">

type MutationTargetTuple = DialectMutationTargetTuple<MutationTargetLike>

type MutationTargetInput = DialectMutationTargetInput<MutationTargetLike>

type MySqlJsonTypeName<Value, Name = JsonTypeName<Value>> =
  Name extends "number" ? "INTEGER" | "DOUBLE" | "DECIMAL" :
    Name extends string ? Uppercase<Name> : never

type MySqlUnsupportedJsonFeatureUsageError<Feature extends string> = {
  readonly __effect_qb_error__: "effect-qb: unsupported mysql json feature"
  readonly __effect_qb_json_feature__: Feature
}

type MySqlUnsupportedJsonFeature<Feature extends string> = (
  feature: MySqlUnsupportedJsonFeatureUsageError<Feature>
) => never

type WindowSpecInput<
  PartitionBy extends readonly WindowPartitionInput[] = readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[] = readonly WindowOrderTermInput[],
  Frame extends ExpressionAst.WindowFrameNode<"rows" | "range"> = ExpressionAst.WindowFrameNode<"rows" | "range">
> = {
  readonly partitionBy?: PartitionBy
  readonly orderBy?: OrderBy
  readonly frame?: Frame
}

type NumberWindowExpression<
  Kind extends Extract<ExpressionAst.WindowKind, "rowNumber" | "rank" | "denseRank">,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends NonEmptyWindowOrderTerms
> = AstBackedExpression<
  RuntimeOfDbType<ReturnType<typeof mysqlDatatypes.bigint>>,
  ReturnType<typeof mysqlDatatypes.bigint>,
  "never",
  NumberWindowDialectOf<PartitionBy, OrderBy>,
  "window",
  NumberWindowDependenciesOf<PartitionBy, OrderBy>,
  WindowNodeOf<Kind, undefined, PartitionBy, OrderBy>
>

/**
 * Builds a dialect-specialized query namespace from the shared query core.
 *
 * The returned object mirrors the public `Query` surface, but the constructors
 * that manufacture new expressions are specialized to the supplied dialect DB
 * types instead of relying on the Postgres-default root module.
 */
type Dialect = "mysql"

type TextDb = ReturnType<typeof mysqlDatatypes.text>

type NumericDb = ReturnType<typeof mysqlDatatypes.double>

type BoolDb = ReturnType<typeof mysqlDatatypes.boolean>

type TimestampDb = ReturnType<typeof mysqlDatatypes.timestamp>

type NullDb = Expression.DbType.Base<"mysql", "null"> & {
  readonly family: "null"
  readonly runtime: "unknown"
  readonly compareGroup: "null"
  readonly traits: {}
}

type TypeWitnesses = typeof mysqlDatatypes

const profile: QueryDialectProfile<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, TypeWitnesses> = {
  dialect: "mysql",
  textDb: mysqlDatatypes.text() as TextDb,
  numericDb: mysqlDatatypes.double() as NumericDb,
  boolDb: mysqlDatatypes.boolean() as BoolDb,
  timestampDb: mysqlDatatypes.timestamp() as TimestampDb,
  nullDb: {
    dialect: "mysql",
    kind: "null",
    family: "null",
    runtime: "unknown",
    compareGroup: "null",
    traits: {}
  } as NullDb,
  type: mysqlDatatypes
}

const inputs = bindDialectInputs(profile)

const literal: <const Value extends CoreQuery.LiteralValue>(value: Value) =>
  DialectLiteralExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> = inputs.literal

const column = inputs.column

const { toDialectExpression, toDialectStringExpression, toDialectNumericExpression } = inputs

const extractRequiredFromDialectInputRuntime = (value: CoreQuery.ExpressionInput): readonly string[] => {
  const expression = toDialectExpression(value)
  return Object.keys(expression[Expression.TypeId].dependencies)
}

const normalizeWindowSpec = <
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[]
>(
  spec: WindowSpecInput<PartitionBy, OrderBy> | OrderedWindowSpecInput<PartitionBy, Extract<OrderBy, NonEmptyWindowOrderTerms>> | undefined
) => {
  validateWindowFrame(spec?.frame, spec?.orderBy, profile.dialect)
  const partitionBy = [...(spec?.partitionBy ?? [])] as unknown as PartitionBy
  const orderBy = (spec?.orderBy ?? []).map((term) => {
    const direction = term.direction ?? "asc"
    return {
      value: term.value,
      direction
    }
  }) as {
    readonly [K in keyof OrderBy]: OrderBy[K] extends WindowOrderTermInput<infer Value extends WindowOrderInput>
      ? { readonly value: Value; readonly direction: CoreQuery.OrderDirection }
      : never
  } & readonly { readonly value: WindowOrderInput; readonly direction: CoreQuery.OrderDirection }[]
  return {
    partitionBy,
    orderBy,
    frame: spec?.frame
  }
}

const extractRequiredFromDialectNumericInputRuntime = (value: CoreQuery.NumericExpressionInput): readonly string[] => {
  const expression = toDialectNumericExpression(value)
  return Object.keys(expression[Expression.TypeId].dependencies)
}

const upper = <Value extends CoreQuery.ExpressionInput>(
  value: Value & FunctionConstraint.CaseConversionInput<
    NoInfer<Value>,
    DialectDbTypeOfInput<NoInfer<Value>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Dialect,
    "upper"
  >
): AstBackedExpression<
  string,
  TextDb,
  NullabilityOfDialectStringInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect,
  CoreQuery.KindOf<DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  DependenciesOfDialectStringInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  ExpressionAst.UnaryNode<"upper", DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => changeCase("upper", toDialectStringExpression(value as CoreQuery.StringExpressionInput) as
  DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>, profile)

const lower = <Value extends CoreQuery.ExpressionInput>(
  value: Value & FunctionConstraint.CaseConversionInput<
    NoInfer<Value>,
    DialectDbTypeOfInput<NoInfer<Value>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    Dialect,
    "lower"
  >
): AstBackedExpression<
  string,
  TextDb,
  NullabilityOfDialectStringInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  Dialect,
  CoreQuery.KindOf<DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  DependenciesOfDialectStringInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  ExpressionAst.UnaryNode<"lower", DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => changeCase("lower", toDialectStringExpression(value as CoreQuery.StringExpressionInput) as
  DialectAsStringExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>, profile)

const makeJsonDb = <Kind extends string>(
  kind: Kind
): JsonDb<Dialect, Kind> => ({
  dialect: profile.dialect,
  kind,
  variant: (kind === "jsonb" ? "jsonb" : "json") as Kind extends "jsonb" ? "jsonb" : "json"
})

const jsonDb = /* @__PURE__ */ makeJsonDb("json")

const buildJsonNodeExpression = <
  const Expressions extends readonly Expression.Any[],
  Runtime,
  Db extends Expression.DbType.Any,
  Nullability extends Expression.Nullability,
  Ast extends ExpressionAst.Any
>(
  expressions: Expressions,
  state: {
    readonly runtime: Runtime
    readonly dbType: Db
    readonly nullability: Nullability
  },
  ast: Ast
): AstBackedExpression<
  Runtime,
  Db,
  Nullability,
  CoreQuery.TupleDialect<Expressions>,
  MergeAggregationTuple<Expressions>,
  CoreQuery.TupleDependencies<Expressions>,
  Ast
> => CoreQuery.makeExpression({
  runtime: state.runtime,
  dbType: state.dbType,
  nullability: state.nullability,
  dialect: (expressions.find((expression) => expression[Expression.TypeId].dialect !== undefined)?.[Expression.TypeId].dialect ?? profile.dialect) as CoreQuery.TupleDialect<Expressions>,
  kind: CoreQuery.mergeAggregationManyRuntime(expressions) as MergeAggregationTuple<Expressions>,

  dependencies: CoreQuery.mergeManyDependencies(expressions)
}, { ...ast, jsonSchema }) as AstBackedExpression<
  Runtime,
  Db,
  Nullability,
  CoreQuery.TupleDialect<Expressions>,
  MergeAggregationTuple<Expressions>,
  CoreQuery.TupleDependencies<Expressions>,
  Ast
>

const toJsonValueExpression = <Value extends JsonValueInput>(value: Value) =>
  jsonInput(value, jsonDb)

const jsonQueryExpression = <Input extends CoreQuery.StringExpressionInput>(
  query: Input
): DialectAsStringExpression<Input, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> =>
  toDialectStringExpression(query)

const jsonBinary = /* @__PURE__ */ makeJsonMerge(profile.dialect, jsonDb, toJsonValueExpression)

const jsonConcat: JsonMergeOperator<Dialect, typeof jsonDb> = /* @__PURE__ */ jsonBinary("jsonConcat")

const jsonMerge: JsonMergeOperator<Dialect, typeof jsonDb> = /* @__PURE__ */ jsonBinary("jsonMerge")

const jsonTypeOf = <Base extends JsonExpressionLike<any>>(
  base: Base
) => buildJsonNodeExpression(
  [base],
  {
    runtime: undefined as unknown as MySqlJsonTypeName<StoredOf<Base>>,
    dbType: profile.textDb as TextDb,
    nullability: base[Expression.TypeId].nullability
  },
  {
    kind: "jsonTypeOf",
    value: base
  }
)

const jsonLength = <Base extends JsonExpressionLike<any>>(base: Base): AstBackedExpression<
  number, NumericDb, Expression.NullabilityOf<Base>, CoreQuery.MergeDialect<Dialect, CoreQuery.DialectOf<Base>>,
  CoreQuery.KindOf<Base>, CoreQuery.DependenciesOf<Base>,
  ExpressionAst.JsonUnaryNode<"jsonLength", Base> & { readonly native: true }
> => CoreQuery.makeExpression({
  runtime: undefined as unknown as number,
  dbType: profile.numericDb as NumericDb,
  nullability: base[Expression.TypeId].nullability,
  dialect: profile.dialect as CoreQuery.MergeDialect<Dialect, CoreQuery.DialectOf<Base>>,
  kind: base[Expression.TypeId].kind,
  dependencies: base[Expression.TypeId].dependencies
}, { kind: "jsonLength", value: base, native: true as const })

const jsonStripNulls = <Base extends JsonExpressionLike<any>>(
  base: Base
) => buildJsonNodeExpression(
  [base],
  {
    runtime: undefined as unknown as JsonStripNullsResult<StoredOf<Base>>,
    dbType: jsonDbTypeOf(base),
    nullability: base[Expression.TypeId].nullability
  },
  {
    kind: "jsonStripNulls",
    value: base
  }
)

const jsonPathMatch = <
  Base extends JsonExpressionLike<any>,
  Query extends JsonQueryInput
>(
  base: Base,
  query: JsonQueryValue<Query>
): JsonPathPredicate<
  "jsonPathMatch", BoolDb, "never", Base, Query,
  ReturnType<typeof jsonQueryExpression<Query & CoreQuery.StringExpressionInput>>
> => {
  if (isJsonPathValue(query)) {
    return buildJsonNodeExpression(
      [base],
      {
        runtime: true as boolean,
        dbType: profile.boolDb as BoolDb,
        nullability: "never" as const,
      },
      {
        kind: "jsonPathMatch",
        base,
        query
      }
    )
  }
  const queryExpression = jsonQueryExpression(query as Query & CoreQuery.StringExpressionInput)
  return buildJsonNodeExpression(
    [base, queryExpression] as const,
    {
      runtime: true as boolean,
      dbType: profile.boolDb as BoolDb,
      nullability: "never" as const,
    },
    {
      kind: "jsonPathMatch",
      base,
      query: queryExpression
    }
  )
}

const json = {
  concat: jsonConcat,
  merge: jsonMerge,
  typeOf: jsonTypeOf,
  length: jsonLength,
  stripNulls: jsonStripNulls as unknown as MySqlUnsupportedJsonFeature<"json.stripNulls">,
  pathMatch: jsonPathMatch as unknown as MySqlUnsupportedJsonFeature<"json.pathMatch">
}

const concat = <
  Values extends readonly [CoreQuery.StringExpressionInput, CoreQuery.StringExpressionInput, ...CoreQuery.StringExpressionInput[]]
>(
  ...values: Values
): AstBackedExpression<
  string,
  TextDb,
  CoreQuery.MergeNullabilityTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  CoreQuery.TupleDialect<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  MergeAggregationTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  CoreQuery.TupleDependencies<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  ExpressionAst.VariadicNode<"concat", DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => {
  const expressions = values.map((value) => toDialectStringExpression(value)) as readonly Expression.Any[]
  return CoreQuery.makeExpression({
    runtime: "" as string,
    dbType: profile.textDb as TextDb,
    nullability: CoreQuery.mergeNullabilityManyRuntime(expressions) as CoreQuery.MergeNullabilityTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    dialect: mergeDialect(...expressions.map(value => value[Expression.TypeId].dialect)) as CoreQuery.TupleDialect<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    kind: CoreQuery.mergeAggregationManyRuntime(expressions) as MergeAggregationTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,

    dependencies: CoreQuery.mergeManyDependencies(expressions)
  }, {
    kind: "concat",
    values: expressions
  }) as AstBackedExpression<
    string,
    TextDb,
    CoreQuery.MergeNullabilityTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    CoreQuery.TupleDialect<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    MergeAggregationTuple<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    CoreQuery.TupleDependencies<DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    ExpressionAst.VariadicNode<"concat", DialectStringExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
  >
}

const count = <Value extends Expression.AggregateInput | CoreQuery.LiteralValue>(
  value: Value
): AstBackedExpression<
  RuntimeOfDbType<ReturnType<typeof mysqlDatatypes.bigint>>,
  ReturnType<typeof mysqlDatatypes.bigint>,
  "never",
  DialectOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  "aggregate",
  DependenciesOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  ExpressionAst.UnaryNode<"count", DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => {
  const expression = toDialectExpression(value)
  assertAggregateInput(expression)
  return CoreQuery.makeExpression({
    runtime: undefined as unknown as RuntimeOfDbType<ReturnType<typeof mysqlDatatypes.bigint>>,
    dbType: mysqlDatatypes.bigint(),
    nullability: "never",
    dialect: expression[Expression.TypeId].dialect,
    kind: "aggregate",

    dependencies: expression[Expression.TypeId].dependencies
  }, {
    kind: "count",
    value: expression
  })
}

const over = <
  Value extends Expression.Scalar<
    any,
    Expression.DbType.Any,
    Expression.Nullability,
    string,
    "aggregate",
    Expression.BindingId
  >,
  PartitionBy extends readonly WindowPartitionInput[] = [],
  const OrderBy extends readonly WindowOrderTermInput[] = [],
  const Frame extends ExpressionAst.WindowFrameNode<"rows" | "range"> = ExpressionAst.WindowFrameNode<"rows" | "range">
>(
  value: Value & ExpressionAst.Windowable<NoInfer<Value>>,
  spec?: WindowSpecInput<PartitionBy, OrderBy, Frame> & WindowFrameConstraint<Dialect, NoInfer<OrderBy>, NoInfer<Frame>>
): WindowedExpression<Value, PartitionBy, OrderBy, WindowFrameFeature<OrderBy, Frame>> => {
  const normalized = normalizeWindowSpec<PartitionBy, OrderBy>(spec)
  const expressions = mergeWindowExpressions(value, normalized.partitionBy, normalized.orderBy)
  return CoreQuery.makeExpression({
    runtime: undefined as Expression.RuntimeOf<Value>,
    dbType: value[Expression.TypeId].dbType as Expression.DbTypeOf<Value>,
    nullability: value[Expression.TypeId].nullability as Expression.NullabilityOf<Value>,
    dialect: (expressions.find((expression) => expression[Expression.TypeId].dialect !== undefined)?.[Expression.TypeId].dialect ?? profile.dialect) as WindowDialectOf<Value, PartitionBy, OrderBy>,
    kind: "window",

    dependencies: CoreQuery.mergeManyDependencies(expressions)
  }, {
    kind: "window",
    function: "over",
    value,
    partitionBy: normalized.partitionBy,
    orderBy: normalized.orderBy,
    frame: normalized.frame
  })
}

const buildNumberWindow = <
  Kind extends Extract<ExpressionAst.WindowKind, "rowNumber" | "rank" | "denseRank">,
  PartitionBy extends readonly WindowPartitionInput[],
  OrderBy extends NonEmptyWindowOrderTerms
>(
  kind: Kind,
  spec: OrderedWindowSpecInput<PartitionBy, OrderBy>
): NumberWindowExpression<Kind, PartitionBy, OrderBy> => {
  const normalized = normalizeWindowSpec(spec)
  const expressions = mergeWindowExpressions(undefined, normalized.partitionBy, normalized.orderBy)
  return CoreQuery.makeExpression({
    runtime: undefined as unknown as RuntimeOfDbType<ReturnType<typeof mysqlDatatypes.bigint>>,
    dbType: mysqlDatatypes.bigint(),
    nullability: "never",
    dialect: (expressions.find((expression) => expression[Expression.TypeId].dialect !== undefined)?.[Expression.TypeId].dialect ?? profile.dialect) as NumberWindowDialectOf<PartitionBy, OrderBy>,
    kind: "window",

    dependencies: CoreQuery.mergeManyDependencies(expressions)
  }, {
    kind: "window",
    function: kind,
    partitionBy: normalized.partitionBy,
    orderBy: normalized.orderBy,
    frame: normalized.frame
  })
}

const rowNumber = <
  PartitionBy extends readonly WindowPartitionInput[] = [],
  OrderBy extends NonEmptyWindowOrderTerms = NonEmptyWindowOrderTerms
>(
  spec: OrderedWindowSpecInput<PartitionBy, OrderBy>
): NumberWindowExpression<"rowNumber", PartitionBy, OrderBy> =>
  buildNumberWindow("rowNumber", spec)

const rank = <
  PartitionBy extends readonly WindowPartitionInput[] = [],
  OrderBy extends NonEmptyWindowOrderTerms = NonEmptyWindowOrderTerms
>(
  spec: OrderedWindowSpecInput<PartitionBy, OrderBy>
): NumberWindowExpression<"rank", PartitionBy, OrderBy> =>
  buildNumberWindow("rank", spec)

const denseRank = <
  PartitionBy extends readonly WindowPartitionInput[] = [],
  OrderBy extends NonEmptyWindowOrderTerms = NonEmptyWindowOrderTerms
>(
  spec: OrderedWindowSpecInput<PartitionBy, OrderBy>
): NumberWindowExpression<"denseRank", PartitionBy, OrderBy> =>
  buildNumberWindow("denseRank", spec)

const max = <Value extends Expression.AggregateInput>(
  value: Value & FunctionConstraint.OrderedInput<NoInfer<Value>, Dialect, "max">
): AstBackedExpression<
  Expression.RuntimeOf<Value>,
  Expression.DbTypeOf<Value>,
  "maybe",
  CoreQuery.DialectOf<Value>,
  "aggregate",
  CoreQuery.DependenciesOf<Value>,
  ExpressionAst.UnaryNode<"max", Value>
> => extremum("max", value)

const min = <Value extends Expression.AggregateInput>(
  value: Value & FunctionConstraint.OrderedInput<NoInfer<Value>, Dialect, "min">
): AstBackedExpression<
  Expression.RuntimeOf<Value>,
  Expression.DbTypeOf<Value>,
  "maybe",
  CoreQuery.DialectOf<Value>,
  "aggregate",
  CoreQuery.DependenciesOf<Value>,
  ExpressionAst.UnaryNode<"min", Value>
> => extremum("min", value)

const coalesce = <
  Values extends readonly [CoreQuery.ExpressionInput, CoreQuery.ExpressionInput, ...CoreQuery.ExpressionInput[]]
>(
  ...values: Values & FunctionConstraint.CoalesceConstraint<DialectExpressionTuple<NoInfer<Values>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>, Dialect>
): AstBackedExpression<
  CoalesceRuntimeTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  ConditionalDbType<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>[number]>,
  CoalesceNullabilityTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  CoreQuery.TupleDialect<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  MergeAggregationTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  CoreQuery.TupleDependencies<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
  ExpressionAst.VariadicNode<"coalesce", DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => {
  const expressions = values.map((value) => toDialectExpression(value)) as readonly Expression.Any[]
  return (CoreQuery.makeExpression as any)({
    runtime: undefined as any,
    ...branchType(expressions, profile.dialect),
    nullability: resolveCoalesceNullabilityRuntime(expressions) as any,
    dialect: mergeDialect(...expressions.map(value => value[Expression.TypeId].dialect)) as any,
    kind: CoreQuery.mergeAggregationManyRuntime(expressions) as any,

    dependencies: CoreQuery.mergeManyDependencies(expressions)
  }, {
    kind: "coalesce",
    values: expressions
  }) as AstBackedExpression<
    CoalesceRuntimeTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    ConditionalDbType<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>[number]>,
    CoalesceNullabilityTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    CoreQuery.TupleDialect<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    MergeAggregationTuple<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    CoreQuery.TupleDependencies<DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>,
    ExpressionAst.VariadicNode<"coalesce", DialectExpressionTuple<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
  >
}

const targetSourceDetails = (table: MutationTargetLike | CoreQuery.SchemaTableLike) => {
  const sourceName = (table as CoreQuery.TableLike)[Table.TypeId].name
  const sourceBaseName = (table as CoreQuery.TableLike)[Table.TypeId].baseName
  return {
    sourceName,
    sourceBaseName
  }
}

const sourceDetails = (source: CoreQuery.SourceLike) => {
  if (Table.TypeId in (source as object)) {
    return targetSourceDetails(source as MutationTargetLike | CoreQuery.SchemaTableLike)
  }
  const record = source as { readonly name: string; readonly baseName: string }
  return {
    sourceName: record.name,
    sourceBaseName: record.baseName
  }
}

const normalizeMutationTargets = (
  target: MutationTargetInput
): readonly MutationTargetLike[] =>
  Array.isArray(target)
    ? target as readonly MutationTargetLike[]
    : [target as MutationTargetLike]

const mutationTargetClauses = (
  target: MutationTargetInput
): readonly QueryAst.FromClause[] =>
  normalizeMutationTargets(target).map((table) => {
    const { sourceName, sourceBaseName } = targetSourceDetails(table)
    return {
      kind: "from" as const,
      tableName: sourceName,
      baseTableName: sourceBaseName,
      source: table
    }
  })

const mutationAvailableSources = <
  Target extends MutationTargetInput,
  Mode extends Plan.SourceMode = "required"
>(
  target: Target,
  mode: Mode = "required" as Mode
) => Object.fromEntries(
  normalizeMutationTargets(target).map((table) => {
    const { sourceName, sourceBaseName } = targetSourceDetails(table)
    return [
      sourceName,
      {
        name: sourceName,
        mode,
        baseName: sourceBaseName
      }
    ] as const
  })
) as unknown as CoreQuery.AddAvailableMany<{}, CoreQuery.MutationTargetNamesOf<Target>, Mode>

type MysqlConflictTargetError<Target> = Target & {
  readonly __effect_qb_error__: "effect-qb: mysql does not support named or predicate-scoped conflict targets"
  readonly __effect_qb_hint__: "Use a column tuple target, or rely on MySQL duplicate-key resolution without target predicates"
}

type MysqlConflictWhereError<Values> = Values & {
  readonly __effect_qb_error__: "effect-qb: mysql does not support conflict where(...) predicates"
  readonly __effect_qb_hint__: "Move the condition into the update assignment expressions or use the Postgres dialect"
}

type ConflictColumnTarget<Target extends MutationTargetLike, Columns extends DdlColumnInput> = DialectConflictColumnTarget<MutationTargetLike, Target, Columns>

type ConflictTargetInput<
  Target extends MutationTargetLike,
  Dialect extends string,
  Columns extends DdlColumnInput = DdlColumnInput
> =
  | undefined
  | ConflictColumnTarget<Target, Columns>
  | (Dialect extends "postgres"
      ? {
          readonly columns: ConflictColumnTarget<Target, Columns>
          readonly where?: CoreQuery.PredicateInput
          readonly constraint?: never
        } | {
          readonly constraint: string
          readonly columns?: never
          readonly where?: never
        }
      : MysqlConflictTargetError<{
          readonly columns?: ConflictColumnTarget<Target, Columns>
          readonly where?: CoreQuery.PredicateInput
          readonly constraint?: string
        }>)

type ConflictActionInput<
  Target extends MutationTargetLike,
  Dialect extends string,
  UpdateValues extends CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined = CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined
> = {
  readonly update?: UpdateValues
  readonly where?: Dialect extends "postgres" ? CoreQuery.PredicateInput : MysqlConflictWhereError<CoreQuery.PredicateInput>
}

type MutationTargetTupleDialectConstraint<
  Targets extends MutationTargetTuple,
  Dialect extends string
> = Exclude<CoreQuery.TableDialectOf<Targets[number]>, Dialect | "standard"> extends never ? unknown : never

type TableDialectConstraint<
  Target extends CoreQuery.TableLike,
  Dialect extends string
> = Exclude<CoreQuery.TableDialectOf<Target>, Dialect> extends never ? unknown : never

type DuplicateMutationTargetSourceName<
  Targets extends readonly MutationTargetLike[],
  Seen extends string = never
> = Targets extends readonly [infer Head extends MutationTargetLike, ...infer Tail extends readonly MutationTargetLike[]]
  ? CoreQuery.SourceNameOf<Head> extends infer Name extends string
    ? string extends Name
      ? DuplicateMutationTargetSourceName<Tail, Seen>
      : Name extends Seen
        ? Name
        : DuplicateMutationTargetSourceName<Tail, Seen | Name>
    : never
  : never

type MutationTargetTupleDuplicateNameError<Name extends string> = {
  readonly __effect_qb_error__: "effect-qb: mutation target source names must be unique"
  readonly __effect_qb_duplicate_source_name__: Name
  readonly __effect_qb_hint__: "Alias duplicate mutation targets with Table.alias(...)"
}

type MutationTargetTupleUniqueNamesConstraint<
  Targets extends MutationTargetTuple
> = DuplicateMutationTargetSourceName<Targets> extends infer Name extends string
  ? [Name] extends [never]
    ? unknown
    : MutationTargetTupleDuplicateNameError<Name>
  : unknown

type KnownIncompatibleMutationDialectFromValues<
  Values,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Exclude<KnownMutationDialectFromValues<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>, Dialect | "standard">

type MutationValuesDialectConstraint<
  Values,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = KnownIncompatibleMutationDialectFromValues<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> extends never
  ? unknown
  : never

type WhereApi = DialectWhereApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

const where: WhereApi = makeWhere(toDialectExpression)

type FromApi = DialectFromApi<Dialect, MutationTargetLike>

type HavingApi = DialectHavingApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

type CrossJoinApi = DialectCrossJoinApi<Dialect>

type JoinApi = DialectJoinApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

type OrderByApi = DialectOrderByApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

type LockApi = DialectLockApi<Dialect>

type LimitApi = DialectLimitApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

type OffsetApi = DialectOffsetApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

const { orderBy, lock, limit } = makeDslPlanRuntime({
  profile,
  toDialectExpression,
  toDialectNumericExpression,
  extractRequiredFromDialectInputRuntime,
  extractRequiredFromDialectNumericInputRuntime,
  sourceDetails,
  presenceWitnessesOfSourceLike,
  attachInsertSource: (...args) => attachInsertSource(args[0], args[1])
}) as {
  readonly buildSetOperation: (kind: QueryAst.SetOperatorKind, all: boolean, left: any, right: any) => any
  readonly from: FromApi
  readonly having: HavingApi
  readonly crossJoin: CrossJoinApi
  readonly join: JoinApi
  readonly orderBy: OrderByApi
  readonly lock: LockApi
  readonly distinct: DistinctApi
  readonly limit: LimitApi
  readonly offset: OffsetApi
}

const groupBy: GroupByApi = groupByRuntime

type OnConflictApi = <
  Target extends MutationTargetLike,
  const Columns extends DdlColumnInput,
  const UpdateValues extends CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined = CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined,
  const Options extends ConflictActionInput<Target, Dialect, UpdateValues> = {},
  const ConflictTarget extends ConflictTargetInput<Target, Dialect, Columns> = ConflictTargetInput<Target, Dialect, Columns>
>(
  target: ConflictTarget & ConflictConstraintNameConstraint<ConflictTarget>,
  options?: Options & (ConflictTarget extends undefined ? unknown : ConflictActionUpdateNonEmptyConstraint<Options>)
) => ConflictModifier<ConflictTarget, Options>

interface UpdateApi {
  <Targets extends MutationTargetTuple, Values extends CoreQuery.UpdateInputOfTarget<Targets>>(
    target: Dialect extends "mysql" ? Targets & MutationTargetTupleDialectConstraint<Targets, Dialect> & MutationTargetTupleUniqueNamesConstraint<Targets> : never,
    values: Values & MultiUpdateConstraint<Targets, Values> & NestedUpdateValuesNonEmptyConstraint<Values> & MutationValuesDialectConstraint<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  ): Targets extends unknown ? CoreQuery.QueryPlan<
    {},
    Exclude<NestedMutationRequiredFromValues<Values>, CoreQuery.MutationTargetNamesOf<Targets>>,
    MutationBindings<Targets[number]>,
    CoreQuery.TableDialectOf<Targets[0]> | KnownMutationDialectFromValues<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    never,
    CoreQuery.MutationTargetNamesOf<Targets>,
    Exclude<NestedMutationRequiredFromValues<Values>, CoreQuery.MutationTargetNamesOf<Targets>>,
    TrueFormula,
    "write" | "multiUpdate" | MultiUpdateRequirements<Targets, Values>,
    "update",
    Targets[number],
    "ready",
    EmptyFacts
  > : never
  <Target extends MutationTargetLike, const Values extends object>(
    target: Target & TableDialectConstraint<Target, Dialect>,
    values: InlineMutationValues<"update", Target, Values> & MutationValuesDialectConstraint<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  ): Target extends unknown ? CoreQuery.QueryPlan<
    {},
    Exclude<MutationRequiredFromValues<Values>, CoreQuery.SourceNameOf<Target>>,
    MutationAvailable<Target>,
    CoreQuery.TableDialectOf<Target> | KnownMutationDialectFromValues<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    never,
    CoreQuery.SourceNameOf<Target>,
    Exclude<MutationRequiredFromValues<Values>, CoreQuery.SourceNameOf<Target>>,
    TrueFormula,
    "write" | CoreQuery.MutationRequirements<Values, Target> | UpdateSourceRequirement<Target, Values>,
    "update",
    CoreQuery.UpdatedColumns<Target, Values>,
    "ready",
    EmptyFacts
  > : never
}

interface DeleteApi {
  <Target extends MutationTargetLike>(
    target: Target & TableDialectConstraint<Target, Dialect>
  ): Target extends unknown ? CoreQuery.QueryPlan<
    {},
    never,
    MutationAvailable<Target>,
    CoreQuery.TableDialectOf<Target>,
    never,
    CoreQuery.SourceNameOf<Target>,
    never,
    TrueFormula,
    "write",
    "delete",
    Target,
    "ready",
    EmptyFacts
  > : never
  <Targets extends MutationTargetTuple>(
    target: Dialect extends "mysql" ? Targets & MutationTargetTupleDialectConstraint<Targets, Dialect> & MutationTargetTupleUniqueNamesConstraint<Targets> : never
  ): Targets extends unknown ? CoreQuery.QueryPlan<
    {},
    never,
    MutationBindings<Targets[number]>,
    CoreQuery.TableDialectOf<Targets[0]>,
    never,
    CoreQuery.MutationTargetNamesOf<Targets>,
    never,
    TrueFormula,
    "write" | "multiDelete",
    "delete",
    Targets[number],
    "ready",
    EmptyFacts
  > : never
}

const mutationRuntime = makeDslMutationRuntime({
  profile,
  toDialectExpression,
  mutationTargetClauses,
  mutationAvailableSources,
  targetSourceDetails,
  sourceDetails
})

const attachInsertSource = (
  plan: CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTargetLike, "missing">,
  source: CoreQuery.AnyValuesInput | CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.CompletePlan<CoreQuery.Plan.Any>
): CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTargetLike, "ready"> =>
  mutationRuntime.attachInsertSource(plan, source)

const onConflict = ((target: unknown, options: unknown = {}) =>
  (plan: CoreQuery.Plan.Any) =>
    mutationRuntime.onConflict(target, options)(plan)) as OnConflictApi

const update: UpdateApi = ((
  target: MutationTargetInput,
  values: Record<string, unknown>
) => mutationRuntime.update(target, values)) as UpdateApi

const delete_: DeleteApi = ((
  target: MutationTargetInput
) => mutationRuntime.delete_(target)) as DeleteApi

export {
  coalesce,
  column,
  concat,
  count,
  delete_,
  denseRank,
  groupBy,
  json,
  limit,
  literal,
  lock,
  lower,
  max,
  min,
  onConflict,
  orderBy,
  over,
  rank,
  rowNumber,
  update,
  upper,
  where
}
