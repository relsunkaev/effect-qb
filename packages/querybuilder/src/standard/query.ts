import type * as Expression from "../internal/scalar.js"

// Keep inferred declarations nameable without importing the root entry point.
export type { AppendOrder } from "../internal/query/ordering.js"
export type { StandardQueryProfile } from "./internal/dsl.js"
export type { DialectColumnExpression } from "../internal/query/literal.js"
export type { Comparison, TextPredicate } from "../internal/query/dsl-runtime.js"

export { select } from "./internal/select.js"
export {
  // Read queries
  from,
  innerJoin,
  leftJoin,
  rightJoin,
  fullJoin,
  crossJoin,
  where,
  groupBy,
  having,
  orderBy,
  limit,
  offset,
  distinct,
  lock,

  // Sources and subqueries
  values,
  unnest,
  as,
  with_ as with,
  withRecursive,
  lateral,
  scalar,
  exists,
  inSubquery,
  compareAny,
  compareAll,

  // Set operations
  union,
  unionAll,
  intersect,
  intersectAll,
  except,
  exceptAll,

  // Mutations
  insert,
  update,
  upsert,
  delete_ as delete,
  merge,
  onConflict,
  excluded,
  returning,

  // Expressions and predicates
  literal,
  column,
  cast,
  eq,
  neq,
  lt,
  lte,
  gt,
  gte,
  isNull,
  isNotNull,
  isDistinctFrom,
  isNotDistinctFrom,
  like,
  ilike,
  collate,
  regexMatch,
  regexIMatch,
  regexNotMatch,
  regexNotIMatch,
  and,
  or,
  not,
  all,
  any,
  case_ as case,
  match,
  in_ as in,
  notIn,
  between,
  contains,
  containedBy,
  overlaps,
  concat,
  coalesce,

  // Aggregates and windows
  count,
  max,
  min,
  over,
  rowNumber,
  rank,
  denseRank,

  // Transactions
  transaction,
  commit,
  rollback,
  savepoint,
  rollbackTo,
  releaseSavepoint,

  // Schema changes
  createTable,
  dropTable,
  createIndex,
  dropIndex,
  truncate
} from "./internal/dsl.js"

export {
  abs,
  add,
  multiply,
  negate,
  subtract
} from "../internal/numeric.js"

export { andAll, orAll } from "../internal/dynamic.js"
export { includeIf, when } from "../internal/query/conditional.js"
export {
  firstValue,
  lag,
  lastValue,
  lead,
  type OffsetOptions,
  type WindowOrderSpec,
  type WindowOrderTerm
} from "../internal/analytics.js"

export { allowAllRows, union_query_capabilities } from "../internal/query/plan.js"
export { resultSchema } from "../internal/projection-schema.js"
export {
  analyze,
  visit,
  type QueryAnalysis,
  type QueryVisitor,
  type SourceDependency,
  type TableAccess,
  type UnboundedMutation
} from "../internal/query/analysis.js"
export {
  isUnsupportedCapabilityError,
  sqlFeatures,
  supportsFeature,
  UnsupportedCapabilityError,
  type SqlFeature,
  type SupportedDialect
} from "../internal/query/requirements.js"

export type MutationInputOf<Shape> = {
  readonly [K in keyof Shape]:
    | Shape[K]
    | Expression.Scalar<Shape[K], Expression.DbType.Any, Expression.Nullability, "standard", Expression.ScalarKind, Expression.BindingId>
}

export type {
  AnyTableFunctionSource,
  AnyUnnestSource,
  AnyValuesSource,
  CapabilitiesOfPlan,
  CompletePlan,
  CteSource,
  DialectCompatiblePlan,
  DerivedSourceRequiredError,
  DialectsOf,
  EffectiveNullability,
  ExpressionInput,
  ExpressionOutput,
  GroupByInput,
  HavingPredicateInput,
  MergeCapabilities,
  MergeCapabilityTuple,
  MutationTargetLike,
  NumericExpressionInput,
  OrderDirection,
  OutputOfSelection,
  PredicateInput,
  QueryCapability,
  QueryPlan,
  QueryRequirement,
  QueryStatement,
  RequirementsOf,
  ResultRow,
  ResultRows,
  RuntimeResultRow,
  RuntimeResultRows,
  SchemaTableLike,
  SetCompatiblePlan,
  SetCompatibleRightPlan,
  SetOperator,
  SourceCapabilitiesOf,
  SourceRequiredOf,
  SourceRequirementError,
  StatementOfPlan,
  StringExpressionInput
} from "../internal/query/plan.js"

export type { UpdatedColumns, RowCount, InsertedValues, ConflictRequirements, NestedRequirements, AvailableOfPlan, ScopedNamesOfPlan } from "../internal/query/plan.js"
export type { Report, Names } from "../internal/query/analysis.js"
export type { DistinctSource, JoinIssue, ConflictModifier } from "../internal/query/dsl-source-types.js"
export { scoped, type Scoped } from "../internal/query/scoped-source.js"
export type { Body as CteBody, Definition as CteDefinition, Binding as CteBinding, EffectCte } from "../internal/query/cte-types.js"
export type { UnorderedPage } from "../internal/query/page-lint.js"
