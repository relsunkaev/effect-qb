/** Standard SQL column-definition DSL. */
export * as Column from "./standard/column.js"
export type {
  BaseSelectType, BoundColumn, ColumnCheck, ColumnDefinition, ColumnIndexOptions, ColumnUniqueOptions,
  DdlExpression, JsonColumnDefinition
} from "./internal/column-state.js"
/** Standard SQL cast helpers. */
export * as Cast from "./standard/cast.js"
/** Standard SQL datatype witnesses and coercion families. */
export * as Datatypes from "./standard/datatypes/index.js"
/** Portable database-type constructors for casts and typed references. */
export { type as Type } from "./standard/type.js"
/** Shared scalar SQL interfaces and DB-type descriptors. */
export * as Scalar from "./internal/scalar.js"
export type { BigIntString, ColumnDependencies, DbType, DriverValueMapping, InstantString, LocalDateString, LocalTimeString, LocalDateTimeString, OffsetTimeString, DecimalString, Scalar as ScalarExpression } from "./internal/scalar.js"
/** Typed custom SQL expressions and safely quoted identifiers. */
export * as Fragment from "./internal/fragment.js"
/** Standard SQL function expressions. */
export * as Function from "./standard/function/index.js"
/** Modify an aggregate call. Each renderer checks its dialect's supported clauses. */
export * as Aggregate from "./aggregate.js"
export type { Filter as AggregateFilter, ModifiedAggregate, Ordering as AggregateOrdering } from "./aggregate.js"
/** Standard SQL JSON expression helpers and path segments. */
export * as Json from "./standard/json.js"
export type { StoredJson, StoredShape } from "./internal/json/storage.js"
export type { MappedWrite, WithColumnCodec } from "./internal/query/preserved-write.js"
/** Standard SQL typed query execution contracts. */
export * as Executor from "./internal/executor.js"
export type { Guarded, Precise, PreparedQuery, PreparedStatement, QueryPolicyError, RowDecodeError } from "./internal/executor.js"
/** Shared logical row-set interfaces. */
export * as RowSet from "./internal/row-set.js"
/** Opt into checks on row bounds, source bindings, joins, ordering and preserved writes. */
export * as Checked from "./standard/checked.js"
/** Standard SQL query-construction DSL. */
export * as Query from "./standard/query.js"
// Inferred plans exported by composite projects must be nameable via the public package.
export type { BinaryResult as NumericBinaryResult, UnaryResult as NumericUnaryResult } from "./internal/numeric.js"
export type { WindowResult } from "./internal/analytics.js"
export type { Source } from "./internal/row-set.js"
export type {
  AsCurriedInput, AsCurriedResult, BoundRelations, ClauseTable, FromPlan, WriteSource, InsertFromConstraint, InsertFromResult, MergeResult,
  SelectFromConstraint, SelectFromResult,
  UnnestOutputShape, UpdateFromConstraint, UpdateFromResult, ValuesOutputShape
} from "./internal/query/dsl-source-types.js"
export type {
  CrossJoinPlan, CrossJoinResult, DistinctModifier, GroupByModifier, GroupByResult, JoinInputPlan, JoinPlan, JoinResult,
  LockInputPlan, LockModifier, OrderingInputPlan, OrderingModifier, OrderingResult, PredicateInputPlan, PredicateModifier,
  PredicateResult, ReturningInputPlan, ReturningModifier, ReturningResult, SelectInputPlan, SetOperationResult,
  WithPlanRequirements
} from "./internal/query/dsl-selection-types.js"
export type {
  AstBackedExpression, BinaryPredicateExpression, CaseBranch, CaseExpression, CastResult, DialectExpressionTuple,
  ProjectionAliasedExpression, SubqueryPredicateExpression, VariadicBooleanExpression, WindowedExpression
} from "./internal/query/dsl-expression-types.js"
export type { Comparison, StandardQueryProfile, TextPredicate } from "./standard/query.js"
export type { DialectLiteralExpression } from "./internal/query/literal.js"
export type { AggregateResult } from "./internal/dialect-numeric.js"
export type {
  BinaryNode, ColumnNode, ExcludedNode, ExistsNode, InSubqueryNode, JsonAccessNode, JsonKeyPredicateKind, JsonKeyPredicateNode, LiteralNode, QuantifiedComparisonNode, ScalarSubqueryNode,
  UnaryNode, VariadicNode, WindowOrderByNode
} from "./internal/expression-ast.js"
export type { JsonArrayOutput, JsonDb, JsonMutationResult, JsonObjectOutput, JsonValueExpression } from "./internal/query/dsl-json-types.js"
export type { KeySegment, IndexSegment } from "./internal/json/path.js"
export type { RenderedQuery } from "./internal/renderer.js"
export type {
  AddAvailable, AvailableAfterJoin, CheckPhysicalNamesOfPlan, BooleanExpressionInput, DerivedLeafExpression, DerivedProjectionCompatiblePlan, DerivedTableCompatiblePlan,
  Plan, PlanRequirements, ProjectionRow, SelectionShape, TableFunctionSource, UnnestSource, ValuesInput, ValuesSource
} from "./internal/query/plan-types.js"
export type { EmptyContext, Context as PredicateContext } from "./internal/predicate/context.js"
export type { AllFormula, AnyFormula, AtomFormula, FalseFormula, NotFormula, TrueFormula } from "./internal/predicate/formula.js"
export type {
  EqColumnAtom, EqLiteralAtom, StrictComparisonAtom, LiteralSetAtom, NeqLiteralAtom, NonNullAtom, NullAtom, UnknownAtom
} from "./internal/predicate/atom.js"
/** Inspect scopes, dependencies and requirements without rendering SQL. */
export * as Analysis from "./internal/query/analysis.js"
/** Reusable projection metadata, result schemas and row decoding. */
export * as Projection from "./standard/projection.js"
/** Opt into nullable groups in decoded rows. */
export * as Selection from "./selection.js"
export type { OptionalSelection, Presence } from "./selection.js"
export type { CompiledProjection, ProjectionColumn, ProjectionOrigin } from "./internal/row-decoder.js"
/** Reusable plans with typed, named inputs. */
export * as Statement from "./statement.js"
export type { ExecutablePlan, Parameter, UnboundPlan } from "./statement.js"
export type { BoundQuery, CompiledStatement, CompileError, ParameterEncodingError, QueryRenderError } from "./internal/compiler.js"
/** Standard SQL table-definition DSL. */
export * as Table from "./standard/table.js"
export type {
  AnyTable, AppliedIndex, BoundColumns, ConflictArbiter, IndexOption, PrimaryKeyModifier, SelectedOption, SelectionSpec, TableDefinition, TableOption
} from "./internal/table.js"
/** Standard SQL table-level primary-key options. */
export * as PrimaryKey from "./standard/primary-key.js"
/** Standard SQL table-level unique-constraint options. */
export * as Unique from "./standard/unique.js"
/** Standard SQL table-level index options. */
export * as Index from "./standard/index.js"
/** Standard SQL table-level foreign-key options. */
export * as ForeignKey from "./standard/foreign-key.js"
/** Standard SQL table-level check-constraint options. */
export * as Check from "./standard/check.js"
/** Standard SQL built-in renderer entrypoint. */
export * as Renderer from "./standard/renderer.js"
export type { InsertSourceState } from "./internal/query/plan-types.js"
export type { OrderDirection } from "./internal/query/ast.js"
