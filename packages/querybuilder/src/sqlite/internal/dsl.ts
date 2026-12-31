import { jsonSchema } from "../../internal/runtime/schema.js"
import { mergeDialect } from "../../internal/coercion/dialect.js"
import type { JsonMutationResult } from "../../internal/query/dsl-json-types.js"
import type { WhereApi as DialectWhereApi } from "../../internal/query/dsl-selection-types.js"
import type {
  ConflictModifier,
  ConflictColumnTarget as DialectConflictColumnTarget,
  MutationTargetInput as DialectMutationTargetInput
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
  JsonInsertGuard,
  JsonInsertOutputOf,
  JsonNullabilityOf,
  JsonPathInput,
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
import type { GroupByApi, ReturningApi } from "../../internal/query/dsl-selection-types.js"
import type { ConflictActionUpdateNonEmptyConstraint, ConflictConstraintNameConstraint, DdlColumnInput } from "../../internal/query/dsl-source-types.js"
import type { StoredOf } from "../../internal/json/storage.js"
import type { DialectLiteralExpression, QueryDialectProfile } from "../../internal/query/literal.js"
import { sqliteDatatypes } from "../datatypes/index.js"
import type { RuntimeOfDbType } from "../../internal/coercion/analysis.js"
import { assertAggregateInput, changeCase, extremum } from "../../internal/query/unary.js"
import * as ExpressionAst from "../../internal/expression-ast.js"
import type * as FunctionConstraint from "../../internal/function-constraints.js"
import { makeJsonMerge,type JsonMergeOperator } from "../../internal/json/merge.js"
import * as JsonPath from "../../internal/json/path.js"
import type { JsonLengthResult, JsonStripNullsResult, JsonTypeName } from "../../internal/json/types.js"
import * as QueryAst from "../../internal/query/ast.js"
import { makeWhere } from "../../internal/query/modifiers.js"
import { makeDslMutationRuntime } from "../../internal/query/mutations.js"
import * as CoreQuery from "../../internal/query/plan.js"
import { groupBy as groupByRuntime, returning as returningRuntime } from "../../internal/query/selection.js"
import * as Plan from "../../internal/row-set.js"
import * as Expression from "../../internal/scalar.js"
import * as Table from "../../internal/table-state.js"
import { validateWindowFrame, type WindowFrameConstraint, type WindowFrameFeature } from "../../internal/window-frame.js"

type MutationTargetLike = Table.AnyTable<Dialect | "standard">

type MutationTargetInput = DialectMutationTargetInput<MutationTargetLike>

type SqliteJsonLengthResult<Value> =
  JsonLengthResult<Value> extends null ? number : JsonLengthResult<Value>

type SqliteJsonTypeName<Value, Name = JsonTypeName<Value>> =
  Name extends "number" ? "integer" | "real" :
    Name extends "string" ? "text" :
      Name extends "boolean" ? "true" | "false" : Name

type SqliteUnsupportedJsonFeatureUsageError<Feature extends string> = {
  readonly __effect_qb_error__: "effect-qb: unsupported sqlite json feature"
  readonly __effect_qb_json_feature__: Feature
}

type SqliteUnsupportedJsonFeature<Feature extends string> = (
  feature: SqliteUnsupportedJsonFeatureUsageError<Feature>
) => never

type JsonPathInputEndsWithIndex<Target extends JsonPathInput> =
  Target extends JsonPath.IndexSegment<any> ? true :
    Target extends JsonPath.Path<infer Segments extends readonly JsonPath.CanonicalSegment[]>
      ? Segments extends readonly [...readonly JsonPath.CanonicalSegment[], JsonPath.IndexSegment<any>]
        ? true
        : false
      : false

type SqliteJsonInsertArrayIndexUsageError<Target> = Target & {
  readonly __effect_qb_error__: "effect-qb: sqlite json.insert(...) does not support array index paths"
}

type SqliteJsonInsertTargetGuard<Target extends JsonPathInput> =
  JsonPathInputEndsWithIndex<Target> extends true
    ? SqliteJsonInsertArrayIndexUsageError<Target>
    : unknown

type WindowSpecInput<
  PartitionBy extends readonly WindowPartitionInput[] = readonly WindowPartitionInput[],
  OrderBy extends readonly WindowOrderTermInput[] = readonly WindowOrderTermInput[],
  Frame extends ExpressionAst.WindowFrameNode = ExpressionAst.WindowFrameNode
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
  RuntimeOfDbType<ReturnType<typeof sqliteDatatypes.bigint>>,
  ReturnType<typeof sqliteDatatypes.bigint>,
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
type Dialect = "sqlite"

type TextDb = ReturnType<typeof sqliteDatatypes.text>

type NumericDb = ReturnType<typeof sqliteDatatypes.double>

type BoolDb = ReturnType<typeof sqliteDatatypes.boolean>

type TimestampDb = ReturnType<typeof sqliteDatatypes.timestamp>

type NullDb = Expression.DbType.Base<"sqlite", "null"> & {
  readonly family: "null"
  readonly runtime: "unknown"
  readonly compareGroup: "null"
  readonly traits: {}
}

type TypeWitnesses = typeof sqliteDatatypes

const profile: QueryDialectProfile<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, TypeWitnesses> = {
  dialect: "sqlite",
  textDb: sqliteDatatypes.text() as TextDb,
  numericDb: sqliteDatatypes.double() as NumericDb,
  boolDb: sqliteDatatypes.boolean() as BoolDb,
  timestampDb: sqliteDatatypes.timestamp() as TimestampDb,
  nullDb: {
    dialect: "sqlite",
    kind: "null",
    family: "null",
    runtime: "unknown",
    compareGroup: "null",
    traits: {}
  } as NullDb,
  type: sqliteDatatypes
}

const inputs = bindDialectInputs(profile)

const literal: <const Value extends CoreQuery.LiteralValue>(value: Value) =>
  DialectLiteralExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> = inputs.literal

const column = inputs.column

const { toDialectExpression, toDialectStringExpression } = inputs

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

const normalizeJsonPathInput = (value: JsonPathInput): readonly JsonPath.CanonicalSegment[] =>
  isJsonPathValue(value) ? value.segments : [value]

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

const jsonInsert = <
  Base extends JsonExpressionLike<any>,
  Target extends JsonPathInput,
  Next extends JsonValueInput,
  InsertAfter extends boolean = false
>(
  base: Base,
  target: Target & SqliteJsonInsertTargetGuard<Target> & JsonInsertGuard<StoredOf<Base>, Target, NoInfer<Next>, NoInfer<InsertAfter>, "json.insert">,
  next: Next,
  options: {
    readonly insertAfter?: InsertAfter
  } = {}
): JsonMutationResult<"jsonInsert", JsonInsertOutputOf<StoredOf<Base>, Target, Next, InsertAfter, "json.insert">, Base, Next> => {
  const segments = normalizeJsonPathInput(target)
  const insert = toJsonValueExpression(next)
  const insertAfter = options.insertAfter ?? false
  return buildJsonNodeExpression(
    [base, insert],
    {
      runtime: undefined as unknown as JsonInsertOutputOf<StoredOf<Base>, Target, Next, InsertAfter, "json.insert">,
      dbType: jsonDbTypeOf(base),
      nullability: insert[Expression.TypeId].nullability === "never" ? base[Expression.TypeId].nullability : "maybe"
    },
    {
      kind: "jsonInsert",
      base,
      segments,
      insert,
      insertAfter
    }
  ) as unknown as JsonMutationResult<"jsonInsert", JsonInsertOutputOf<StoredOf<Base>, Target, Next, InsertAfter, "json.insert">, Base, Next>
}

const jsonBinary = /* @__PURE__ */ makeJsonMerge(profile.dialect, jsonDb, toJsonValueExpression)

const jsonConcat: JsonMergeOperator<Dialect, typeof jsonDb> = /* @__PURE__ */ jsonBinary("jsonConcat")

const jsonMerge: JsonMergeOperator<Dialect, typeof jsonDb> = /* @__PURE__ */ jsonBinary("jsonMerge")

const jsonTypeOf = <Base extends JsonExpressionLike<any>>(
  base: Base
) => buildJsonNodeExpression(
  [base],
  {
    runtime: undefined as unknown as SqliteJsonTypeName<StoredOf<Base>>,
    dbType: profile.textDb as TextDb,
    nullability: base[Expression.TypeId].nullability
  },
  {
    kind: "jsonTypeOf",
    value: base
  }
)

const jsonLength = <Base extends JsonExpressionLike<any>>(
  base: Base
) => buildJsonNodeExpression(
  [base],
  {
    runtime: undefined as unknown as SqliteJsonLengthResult<StoredOf<Base>>,
    dbType: profile.numericDb as NumericDb,
    nullability: "maybe" as JsonNullabilityOf<SqliteJsonLengthResult<StoredOf<Base>>>
  },
  {
    kind: "jsonLength",
    value: base
  }
)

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
  insert: jsonInsert,
  concat: jsonConcat,
  merge: jsonMerge,
  typeOf: jsonTypeOf,
  length: jsonLength,
  stripNulls: jsonStripNulls as unknown as SqliteUnsupportedJsonFeature<"json.stripNulls">,
  pathMatch: jsonPathMatch as unknown as SqliteUnsupportedJsonFeature<"json.pathMatch">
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
  RuntimeOfDbType<ReturnType<typeof sqliteDatatypes.bigint>>,
  ReturnType<typeof sqliteDatatypes.bigint>,
  "never",
  DialectOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  "aggregate",
  DependenciesOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  ExpressionAst.UnaryNode<"count", DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>
> => {
  const expression = toDialectExpression(value)
  assertAggregateInput(expression)
  return CoreQuery.makeExpression({
    runtime: undefined as unknown as RuntimeOfDbType<ReturnType<typeof sqliteDatatypes.bigint>>,
    dbType: sqliteDatatypes.bigint(),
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
  const Frame extends ExpressionAst.WindowFrameNode = ExpressionAst.WindowFrameNode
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
    runtime: undefined as unknown as RuntimeOfDbType<ReturnType<typeof sqliteDatatypes.bigint>>,
    dbType: sqliteDatatypes.bigint(),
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

type SqliteConflictTargetError<Target> = Target & {
  readonly __effect_qb_error__: "effect-qb: sqlite does not support named conflict targets"
  readonly __effect_qb_hint__: "Use a column tuple target, a column target object, or rely on SQLite duplicate-key resolution"
}

type SqliteConflictWhereError<Values> = Values & {
  readonly __effect_qb_error__: "effect-qb: sqlite does not support conflict where(...) predicates"
  readonly __effect_qb_hint__: "Move the condition into the update assignment expressions or use the Postgres dialect"
}

type ConflictActionWhereWithoutUpdateError<Values> = Values & {
  readonly __effect_qb_error__: "effect-qb: conflict action where(...) requires update assignments"
  readonly __effect_qb_hint__: "Add update assignments or move the predicate into the conflict target"
}

type ConflictActionWhereInput<Dialect extends string> =
  Dialect extends "postgres" | "sqlite" ? CoreQuery.PredicateInput : SqliteConflictWhereError<CoreQuery.PredicateInput>

type ConflictColumnTarget<Target extends MutationTargetLike, Columns extends DdlColumnInput> = DialectConflictColumnTarget<MutationTargetLike, Target, Columns>

type SqliteConflictColumnTarget<
  Target extends MutationTargetLike,
  Columns extends DdlColumnInput
> = {
  readonly columns: ConflictColumnTarget<Target, Columns>
  readonly where?: CoreQuery.PredicateInput
  readonly constraint?: never
}

type ConflictTargetInput<
  Target extends MutationTargetLike,
  Dialect extends string,
  Columns extends DdlColumnInput = DdlColumnInput
> =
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
      : Dialect extends "sqlite"
        ? SqliteConflictColumnTarget<Target, Columns> | SqliteConflictTargetError<{
          readonly constraint: string
        }>
      : SqliteConflictTargetError<{
          readonly columns?: ConflictColumnTarget<Target, Columns>
          readonly where?: CoreQuery.PredicateInput
          readonly constraint?: string
        }>)

type ConflictActionInput<
  Target extends MutationTargetLike,
  Dialect extends string,
  UpdateValues extends CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined = CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined
> =
  | {
      readonly update: Exclude<UpdateValues, undefined>
      readonly where?: ConflictActionWhereInput<Dialect>
    }
  | {
      readonly update?: undefined
      readonly where?: ConflictActionWhereWithoutUpdateError<CoreQuery.PredicateInput>
    }

type WhereApi = DialectWhereApi<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>

const where: WhereApi = makeWhere(toDialectExpression)

const groupBy: GroupByApi = groupByRuntime

const returning: ReturningApi = returningRuntime

type OnConflictApi = <
  Target extends MutationTargetLike,
  const Columns extends DdlColumnInput,
  const UpdateValues extends CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined = CoreQuery.MutationInputOf<Table.UpdateOf<Target>> | undefined,
  const Options extends ConflictActionInput<Target, Dialect, UpdateValues> = {},
  const ConflictTarget extends ConflictTargetInput<Target, Dialect, Columns> = ConflictTargetInput<Target, Dialect, Columns>
>(
  target: ConflictTarget & ConflictConstraintNameConstraint<ConflictTarget>,
  options?: Options & ConflictActionUpdateNonEmptyConstraint<Options>
) => ConflictModifier<ConflictTarget, Options>

const mutationRuntime = makeDslMutationRuntime({
  profile,
  toDialectExpression,
  mutationTargetClauses,
  mutationAvailableSources,
  targetSourceDetails,
  sourceDetails
})

const onConflict = ((target: unknown, options: unknown = {}) =>
  (plan: CoreQuery.Plan.Any) =>
    mutationRuntime.onConflict(target, options)(plan)) as OnConflictApi

export {
  coalesce,
  column,
  concat,
  count,
  denseRank,
  groupBy,
  json,
  literal,
  lower,
  max,
  min,
  onConflict,
  over,
  rank,
  returning,
  rowNumber,
  upper,
  where
}
