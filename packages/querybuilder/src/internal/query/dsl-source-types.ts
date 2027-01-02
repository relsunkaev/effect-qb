import type * as Keys from "./conflict-keys.js"
import type { AssignmentRequirements, StoredAssignment } from "../coercion/assignment.js"
import type { BranchConstraint, PromotedBranch } from "../coercion/branch.js"
import type * as ExpressionAst from "../expression-ast.js"
import type * as Casing from "../casing.js"
import type { EmptyFacts } from "../predicate/analysis.js"
import type { TrueFormula } from "../predicate/formula.js"
import type * as Plan from "../row-set.js"
import type * as Expression from "../scalar.js"
import type { NonEmptyStringInput } from "../table-options.js"
import type * as Table from "../table.js"
import type * as QueryAst from "./ast.js"
import type {
  DialectAsExpression,
  DialectAsNumericExpression,
  DialectOfDialectInput,
  ProjectionAliasedExpression
} from "./dsl-expression-types.js"
import type { SetOperationResult } from "./dsl-selection-types.js"
import type { QueryDialectProfile } from "./literal.js"
import type * as CoreQuery from "./plan.js"
import type { SqlFeature } from "./requirements.js"

export type MutationStatement = "insert" | "update" | "delete"

export type DdlStatement = "createTable" | "createIndex" | "dropIndex" | "dropTable"

export type DdlColumnInput = string | readonly string[]

export type NormalizeDdlColumns<Columns extends DdlColumnInput> =
  Columns extends readonly [infer Head extends string, ...infer Tail extends string[]]
    ? readonly [Head, ...Tail]
    : Columns extends [infer Head extends string, ...infer Tail extends string[]]
      ? readonly [Head, ...Tail]
    : Columns extends readonly string[]
      ? Columns[number] extends never
        ? never
        : readonly [Columns[number], ...Columns[number][]]
      : Columns extends string
        ? readonly [Columns]
        : never

export type SchemaColumnNames<Target extends CoreQuery.SchemaTableLike> = Extract<keyof Target[typeof Table.TypeId]["fields"], string>

export type ValidateDdlColumns<
  Target extends CoreQuery.SchemaTableLike,
  Columns extends readonly string[]
> = Exclude<Columns[number], SchemaColumnNames<Target>> extends never ? Columns : never

export type ValidateDdlColumnInput<
  Target extends CoreQuery.SchemaTableLike,
  Columns extends DdlColumnInput
> = ValidateDdlColumns<Target, NormalizeDdlColumns<Columns>> extends never ? never : Columns

// A union in a tuple slot can choose the same column twice at runtime.
// Compare only concrete tuples, independently of column order.
type ConcreteColumns<Columns extends readonly string[]> =
  Columns extends readonly [infer Head extends string, ...infer Tail extends string[]]
    ? string extends Head ? false : true extends IsUnion<Head> ? false : ConcreteColumns<Tail>
    : Columns extends readonly [] ? true : false

export type SameColumnSet<
  Left extends readonly string[],
  Right extends readonly string[]
> = Left["length"] extends Right["length"]
  ? [Left[number], Right[number]] extends [Right[number], Left[number]]
    ? false extends ConcreteColumns<Left> | ConcreteColumns<Right> ? false : true
    : false
  : false

export type ConflictTargetArbiterError<
  Columns,
  AllowPartial extends boolean
> = {
  readonly __effect_qb_error__: "effect-qb: conflict target columns must match a primary key, unique constraint, or unique index"
  readonly __effect_qb_conflict_columns__: Columns
  readonly __effect_qb_partial_target__: AllowPartial
  readonly __effect_qb_hint__: "Declare the target columns as primaryKey/unique, add a table-level Unique.make(...), or use a simple Pg.Index.uniqueIndex(...)"
}

export type CreateTableOptions = {
  readonly ifNotExists?: boolean
}

export type DropTableOptions = {
  readonly ifExists?: boolean
}

type TableDialectConstraint<Target extends CoreQuery.TableLike, Dialect extends string> =
  Dialect extends "postgres" | "mysql" ? Exclude<CoreQuery.TableDialectOf<Target>, Dialect> extends never ? unknown : never : unknown

type EnabledFlag<Options, Key extends string> =
  Options extends Record<Key, infer Flag> ? true extends Flag ? true : never : never

type DdlColumnFeatures<Column> =
  | (Column extends { readonly metadata: { readonly dbType: { readonly __effect_qb_ddl_feature__: infer F } } } ? Extract<F, SqlFeature> : never)
  | (Column extends { readonly __effect_qb_ddl_requirements__?: infer Requirements }
      ? Extract<Requirements, SqlFeature> : never)
  | (Column extends { readonly metadata: { readonly identity: object } } ? "identityColumn" : never)
  | (Column extends { readonly metadata: { readonly dbType: { readonly element: unknown } } } ? "arrayColumn" : never)
  | (Column extends { readonly metadata: { readonly references: infer Ref } }
      ? true extends (EnabledFlag<Ref, "deferrable"> | EnabledFlag<Ref, "initiallyDeferred">)
        ? "deferrableForeignKey" : never
      : never)
  | (Column extends { readonly metadata: { readonly uniqueConstraint: infer Unique } }
      ? (true extends (EnabledFlag<Unique, "deferrable"> | EnabledFlag<Unique, "initiallyDeferred">)
          ? "deferrableUnique" : never)
        | (true extends EnabledFlag<Unique, "nullsNotDistinct"> ? "uniqueNullsNotDistinct" : never)
      : never)

type DdlColumnDialect<Column> = Column extends { readonly __effect_qb_ddl_dialect__?: infer Dialect }
  ? Extract<Dialect, string> : never

type TableColumn<Target extends CoreQuery.SchemaTableLike> = Target[typeof Table.TypeId]["fields"][keyof Target[typeof Table.TypeId]["fields"]]

type CreateFeatures<Target extends CoreQuery.SchemaTableLike> =
  Table.CheckFeaturesOf<Target> | DdlColumnFeatures<TableColumn<Target>>
  | import("../ddl-validation.js").GeneratedFeatures<Target[typeof Table.TypeId]["fields"]>

type DdlResult<
  Target extends CoreQuery.SchemaTableLike,
  Statement extends DdlStatement,
  Feature extends CoreQuery.QueryRequirement,
  Flag extends boolean
> = CoreQuery.QueryPlan<
  {},
  never,
  {},
  Statement extends "createTable"
    ? CoreQuery.NormalizeDialect<CoreQuery.TableDialectOf<Target> | Table.CheckDialectsOf<Target> | DdlColumnDialect<TableColumn<Target>>>
    : CoreQuery.TableDialectOf<Target>,
  never,
  never,
  never,
  TrueFormula,
  "ddl" | (true extends Flag ? Feature : never)
    | (Statement extends "createTable" ? CreateFeatures<Target> : never),
  Statement,
  Target
>

export type CreateTableApi<Dialect extends string> = <
  Target extends CoreQuery.SchemaTableLike, const Flag extends boolean = false
>(
  target: Target & TableDialectConstraint<Target, Dialect>,
  options?: CreateTableOptions & { readonly ifNotExists?: Flag }
) => DdlResult<Target, "createTable", "createTableIfNotExists", Flag>

export type DropTableApi<Dialect extends string> = <
  Target extends CoreQuery.SchemaTableLike, const Flag extends boolean = false
>(
  target: Target & TableDialectConstraint<Target, Dialect>,
  options?: DropTableOptions & { readonly ifExists?: Flag }
) => DdlResult<Target, "dropTable", "dropTableIfExists", Flag>

export type CreateIndexApi<Dialect extends string> = <
  Target extends CoreQuery.SchemaTableLike,
  const Columns extends DdlColumnInput,
  Name extends string = string,
  const Flag extends boolean = false
>(
  target: Target & TableDialectConstraint<Target, Dialect>,
  columns: Columns & ValidateDdlColumnInput<Target, Columns>,
  options?: {
    readonly name?: NonEmptyStringInput<Name>
    readonly unique?: boolean
    readonly ifNotExists?: Dialect extends "mysql" ? never : Flag
  }
) => DdlResult<Target, "createIndex", "createIndexIfNotExists", Flag>

export type DropIndexApi<Dialect extends string> = <
  Target extends CoreQuery.SchemaTableLike,
  const Columns extends DdlColumnInput,
  Name extends string = string,
  const Flag extends boolean = false
>(
  target: Target & TableDialectConstraint<Target, Dialect>,
  columns: Columns & ValidateDdlColumnInput<Target, Columns>,
  options?: {
    readonly name?: NonEmptyStringInput<Name>
    readonly ifExists?: Dialect extends "mysql" ? never : Flag
  }
) => DdlResult<Target, "dropIndex", "dropIndexIfExists", Flag>

export type TruncateApi<Dialect extends string, MutationTable extends Table.AnyTable<string>> = <
  Target extends MutationTable,
  const Flag extends boolean = false
>(
  target: Target & TableDialectConstraint<Target, Dialect>,
  options?: {
    readonly restartIdentity?: Dialect extends "mysql" | "sqlite" ? never : Flag
    readonly cascade?: Dialect extends "mysql" | "sqlite" ? never : Flag
  }
) => CoreQuery.QueryPlan<
  {},
  never,
  {},
  CoreQuery.TableDialectOf<Target>,
  never,
  never,
  never,
  TrueFormula,
  "write" | "truncate" | (true extends Flag ? "truncateOptions" : never),
  "truncate",
  Target,
  "ready",
  EmptyFacts
>

export type RequiredKeys<Shape> = CoreQuery.MutationRequiredKeys<Shape>

export type ValuesRowsInput = CoreQuery.ValuesRowsInput

// Validate each row's declared fields without requiring a string index signature.
type ValuesFields<Rows extends ValuesRowsInput> = {
  [I in keyof Rows]: Record<keyof Rows[I], CoreQuery.ExpressionInput>
}

export type ValuesColumnInput<Row, Key extends PropertyKey> =
  Row extends object
    ? Key extends keyof Row ? Extract<Row[Key], CoreQuery.ExpressionInput> : never
    : never

export type ValuesRowShapeMismatch<
  First extends object,
  Row extends object
> =
  | Exclude<Extract<keyof Row, string>, Extract<keyof First, string>>
  | Exclude<Extract<keyof First, string>, Extract<keyof Row, string>>

export type ValuesRowsShapeMismatchesFor<
  First extends object,
  Row
> = Row extends object ? ValuesRowShapeMismatch<First, Row> : never

export type ValuesRowsShapeMismatches<Rows extends ValuesRowsInput> =
  Rows extends readonly [infer First extends object, ...infer Rest extends object[]]
    ? ValuesRowsShapeMismatchesFor<First, Rest[number]>
    : never

export type ValuesRowsColumnKeys<Rows extends ValuesRowsInput> =
  Rows extends readonly [infer First extends object, ...object[]]
    ? Extract<keyof First, string>
    : never

/** Standalone row sources have no enclosing SQL scope or grouping context. */
type IndependentValues<Value> =
  [RequiredFromInput<Extract<Value, CoreQuery.ExpressionInput>>] extends [never]
    ? Expression.KindOf<Extract<Value, Expression.Any>> extends "scalar" ? unknown
      : { readonly __effect_qb_error__: "effect-qb: values and unnest require scalar expressions" }
    : { readonly __effect_qb_error__: "effect-qb: values and unnest expressions cannot depend on outer sources" }

type SourceProfile = QueryDialectProfile<
  string, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any, Expression.DbType.Any
>

// Both APIs ultimately project a sequence of cells per column. Keep whole
// batches separate so choosing one of two valid inputs does not mix them.
type ValuesByColumn<Rows extends ValuesRowsInput> = Rows extends unknown ? {
  [K in keyof Rows[0]]: { [I in keyof Rows]: ValuesColumnInput<Rows[I], K> }
} : never

type SourceExpression<Cell, P extends SourceProfile> = DialectAsExpression<
  Extract<Cell, CoreQuery.ExpressionInput>, P["dialect"], P["textDb"], P["numericDb"], P["boolDb"], P["timestampDb"], P["nullDb"]
>

type SourceCells<Columns> = Columns extends unknown
  ? Columns[keyof Columns] extends readonly (infer Cell)[] ? Cell : never
  : never

type InvalidColumn<Items, Key, P extends SourceProfile> = Items extends readonly [unknown] ? never
  : Items extends readonly unknown[]
    ? unknown extends BranchConstraint<SourceExpression<Items[number], P>, P["dialect"]>
      ? never : Key
    : never

type InvalidSourceColumns<Columns, P extends SourceProfile> = Columns extends unknown ? {
  [K in keyof Columns]-?: InvalidColumn<Columns[K], K, P>
}[keyof Columns] : never

type SourceColumnsInput<Columns, P extends SourceProfile> =
  IndependentValues<SourceCells<Columns>> & ([InvalidSourceColumns<Columns, P>] extends [never] ? unknown : {
    readonly __effect_qb_error__: "effect-qb: values and unnest require a common SQL type per column"
    readonly __effect_qb_mismatched_columns__: InvalidSourceColumns<Columns, P>
  })

export type ValuesRowsShapeInput<Rows extends ValuesRowsInput, P extends SourceProfile> =
  [ValuesRowsColumnKeys<Rows>] extends [never]
    ? {
        readonly __effect_qb_error__: "effect-qb: values rows must project at least one column"
      }
    : [ValuesRowsShapeMismatches<Rows>] extends [never]
      ? ValuesFields<Rows> & SourceColumnsInput<ValuesByColumn<Rows>, P>
    : {
        readonly __effect_qb_error__: "effect-qb: values rows must project the same columns"
        readonly __effect_qb_mismatched_columns__: ValuesRowsShapeMismatches<Rows>
      }

export type ValuesRowsDialect<
  Rows extends ValuesRowsInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Rows[number][keyof Rows[number]] extends infer Value extends CoreQuery.ExpressionInput
  ? DialectOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  : never

export type UnnestColumnsInput<Columns> = Record<keyof Columns, readonly [CoreQuery.ExpressionInput, ...CoreQuery.ExpressionInput[]]>

export type IsNever<Value> = [Value] extends [never] ? true : false

export type IsUnion<Value, All = Value> = Value extends any
  ? ([All] extends [Value] ? false : true)
  : never

export type UnnestColumnKeys<Columns extends UnnestColumnsInput<Columns>> =
  Extract<keyof Columns, string>

export type UnnestColumnLengths<Columns extends UnnestColumnsInput<Columns>> =
  Columns[UnnestColumnKeys<Columns>]["length"]

export type UnnestColumnsShapeInput<Columns extends UnnestColumnsInput<Columns>, P extends SourceProfile> =
  IsNever<UnnestColumnKeys<Columns>> extends true
    ? {
        readonly __effect_qb_error__: "effect-qb: unnest requires at least one column array"
      }
    : IsUnion<UnnestColumnLengths<Columns>> extends true
        ? {
            readonly __effect_qb_error__: "effect-qb: unnest column arrays must have the same length"
            readonly __effect_qb_column_lengths__: UnnestColumnLengths<Columns>
          }
        : SourceColumnsInput<Columns, P>

export type UnnestColumnsDialect<
  Columns extends UnnestColumnsInput<Columns>,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Columns[UnnestColumnKeys<Columns>][number] extends infer Value extends CoreQuery.ExpressionInput
  ? DialectOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  : never

// SQL NULL contributes to nullability only. Projected numeric literals
// retain their own floating-point cast, even next to an integer column.
type ConcreteCells<Cells> =
  Exclude<Cells, { readonly [Expression.TypeId]: { readonly dbType: { readonly family: "null" } } }>

type SourceColumn<
  Cells extends Expression.Any,
  Db extends Expression.DbType.Any = PromotedBranch<Expression.DbTypeOf<ConcreteCells<Cells>>>
> = [ConcreteCells<Cells>] extends [never] ? Cells
  : [Expression.DbTypeOf<Cells>, IsUnion<Expression.NullabilityOf<Cells>>] extends [Db, false] ? Cells
  : Expression.Scalar<
      [Expression.DbTypeOf<ConcreteCells<Cells>>] extends [Db]
        ? Expression.RuntimeOf<ConcreteCells<Cells>>
        : Expression.RuntimeOfDbType<Db>,
      Db,
      [Expression.NullabilityOf<Cells>] extends ["never"] ? "never"
        : [Expression.NullabilityOf<Cells>] extends ["always"] ? "always" : "maybe",
      CoreQuery.DialectOf<Cells>, "scalar", never
    >

type ProjectedColumn<Items, P extends SourceProfile> = Items extends readonly unknown[]
  ? Items["length"] extends 1 ? SourceExpression<Items[number], P>
    : SourceColumn<SourceExpression<Items[number], P>>
  : never

type RowSourceProjection<Columns, P extends SourceProfile> = {
  readonly [K in keyof Columns]: ProjectedColumn<Columns[K], P>
}

export type ValuesOutputShape<
  Rows extends ValuesRowsInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = RowSourceProjection<ValuesByColumn<Rows>, QueryDialectProfile<
  Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb
>>

export type UnnestOutputShape<
  Columns extends UnnestColumnsInput<Columns>,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = RowSourceProjection<Columns, QueryDialectProfile<
  Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb
>>

type StepValue<Step> =
  Step extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<infer Value> } ? Value : Step

export type GenerateSeriesStep<Step> = [Extract<StepValue<NoInfer<Step>>, 0>] extends [never] ? unknown
  : { readonly __effect_qb_error__: "effect-qb: generateSeries step cannot be zero" }

export type GenerateSeriesOutputShape<
  Start extends CoreQuery.NumericExpressionInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  readonly value: DialectAsNumericExpression<Start, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
}

export type GenerateSeriesUnsupportedError<Dialect extends string> = {
  readonly __effect_qb_error__: "effect-qb: generateSeries(...) is only supported by the postgres dialect"
  readonly __effect_qb_dialect__: Dialect
  readonly __effect_qb_hint__: "Use postgres.Query.generateSeries(...) or emulate a series with a recursive CTE"
}

export type DistinctOnUnsupportedError<Dialect extends string> = {
  readonly __effect_qb_error__: "effect-qb: distinctOn(...) is only supported by the postgres dialect"
  readonly __effect_qb_dialect__: Dialect
  readonly __effect_qb_hint__: "Use postgres.Query.distinctOn(...) or regular distinct()/grouping logic"
}

export type InsertPlanStatementError<
  PlanValue extends CoreQuery.Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: insert sources only accept select-like query plans"
  readonly __effect_qb_statement__: CoreQuery.StatementOfPlan<PlanValue>
  readonly __effect_qb_hint__: "Use select(...), a set operator, or a CTE/subquery built from them"
}

export type InsertPlanSelectionShapeError<
  PlanValue extends CoreQuery.Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: insert sources require a flat selection object"
  readonly __effect_qb_selection__: CoreQuery.SelectionOfPlan<PlanValue>
  readonly __effect_qb_hint__: "Project a flat object like select({ id: ..., email: ... }) with column-name keys"
}

export type UpdateValuesNonEmptyError<Values> = Values & {
  readonly __effect_qb_error__: "effect-qb: update statements require at least one assignment"
}

// Check each union branch separately. Comparing {} directly also sees
// inherited Object methods, which can hide an omitted column like toString.
type EmptyAssignment<Values> = Values extends unknown
  ? [RequiredKeys<Values>] extends [never] ? true : false
  : never

export type UpdateValuesNonEmptyConstraint<Values> =
  true extends EmptyAssignment<Values>
    ? UpdateValuesNonEmptyError<Values>
    : unknown

// A multi-table SET may skip a target, but every branch needs at least one
// target whose assignment object cannot be empty.
type NestedAssignments<Values> = Values extends unknown
  ? true extends {
      [K in RequiredKeys<Values>]: true extends EmptyAssignment<Values[K]> ? false : true
    }[RequiredKeys<Values>] ? true : false
  : never

export type NestedUpdateValuesNonEmptyConstraint<Values> =
  NestedAssignments<Values> extends true ? unknown : UpdateValuesNonEmptyError<Values>

export type InsertShapeExtraKeys<TargetShape, SourceShape> = Exclude<Extract<keyof SourceShape, string>, Extract<keyof TargetShape, string>>

export type InsertShapeMissingKeys<TargetShape, SourceShape> = Exclude<RequiredKeys<TargetShape>, Extract<keyof SourceShape, string>>

export type InsertShapeMismatchedKeys<TargetShape, SourceShape> = Extract<{
  [K in Extract<keyof SourceShape, keyof TargetShape>]:
    SourceShape[K] extends TargetShape[K] ? never : K
}[Extract<keyof SourceShape, keyof TargetShape>], string>

export type IsFlatExpressionSelection<Selection> = Selection extends Record<string, any>
  ? Extract<{
      [K in keyof Selection]:
        Selection[K] extends Expression.Any ? never : K
    }[keyof Selection], string> extends never
    ? true
    : false
  : false

export type InsertSourceRequired<Source> =
  Source extends CoreQuery.Plan.Any ? CoreQuery.RequiredOfPlan<Source> : never

export type InsertSourceDialect<Source> =
  Source extends CoreQuery.Plan.Any ? CoreQuery.PlanDialectOf<Source> :
    Source extends CoreQuery.SourceLike ? CoreQuery.SourceDialectOf<Source> :
      never

// A required property with value undefined is still present at runtime,
// even for consumers that disable exactOptionalPropertyTypes.
type MixedTarget = { readonly constraint: unknown } & ({ readonly columns: unknown } | { readonly where: unknown })
export type ConflictConstraintNameConstraint<Target> =
  [Extract<Target, MixedTarget>] extends [never]
    ? Target extends { readonly constraint: infer Constraint extends string }
      ? { readonly constraint: NonEmptyStringInput<Constraint> } : unknown
    : never

export type ConflictTargetHasPredicate<Target> =
  Target extends { readonly where: CoreQuery.PredicateInput } ? true : false

type ConflictUpdates<Options> =
  Options extends unknown ? Exclude<Options[Extract<keyof Options, "update">], undefined> : never

export type ConflictActionUpdateNonEmptyConstraint<Options> =
  UpdateValuesNonEmptyConstraint<ConflictUpdates<Options>>

type MatchingColumn<E extends Expression.Any> = {
  readonly [Expression.TypeId]: {
    readonly runtime: Expression.RuntimeOf<E>
    readonly dbType: Expression.DbTypeOf<E>
    readonly nullability: Expression.NullabilityOf<E>
  }
}
export type InsertColumnIssue<T, E extends Expression.Any, Node extends ExpressionAst.ColumnNode | ExpressionAst.ExcludedNode> =
  T extends Table.AnyTable
    ? T[typeof Plan.TypeId]["selection"] extends Record<Node["columnName"], MatchingColumn<E>>
      ? Exclude<Node["tableName"], T[typeof Table.TypeId]["name"]>
      | (Node extends ExpressionAst.ExcludedNode
        ? string extends T[typeof Table.TypeId]["name"] ? Node["columnName"] : never
        : never)
      | Exclude<Node["baseTableName"], T[typeof Table.TypeId]["baseName"] | undefined>
      | Exclude<Node["columnName"], keyof T[typeof Table.TypeId]["fields"]>
      | Exclude<Node["schemaName"], T[typeof Table.TypeId]["schemaName"] | undefined>
      : Node["columnName"]
    : Node["columnName"]

// EXCLUDED still identifies the insert target inside a correlated SELECT.
type ExcludedIssue<Target, Requirement> =
  Requirement extends { readonly excluded: "shadowed" }
    ? { readonly __effect_qb_error__: "effect-qb: a local source shadows EXCLUDED" }
  : Requirement extends { readonly excluded: infer E extends Expression.Any }
    ? E extends { readonly [ExpressionAst.TypeId]: infer Node extends ExpressionAst.ExcludedNode }
      ? [InsertColumnIssue<Target, E, Node>] extends [never] ? never
        : { readonly __effect_qb_error__: "effect-qb: EXCLUDED column does not belong to the insert target" }
      : never
    : never

// UPDATE can acquire more sources through FROM. Check only references
// already bound by the target and leave unrelated names for later clauses.
type TargetScope<Target, Input extends Expression.Any> = Target extends CoreQuery.MutationTargetLike
  ? [CoreQuery.NoGroupingAggregate<Input, string>] extends [never]
    ? { readonly __effect_qb_error__: "effect-qb: aggregates cannot belong to a write" }
  : [CoreQuery.SourceNameOf<Target> & Expression.DependenciesOf<Input>] extends [never] ? never
  : [ForeignColumn<Input, TableBinding<ClauseSource<Target>>>] extends [never] ? never
    : { readonly __effect_qb_error__: "effect-qb: column does not belong to the mutation target" }
  : never

// An action may be built before its target is known. Check the actual table
// when the modifier is applied, including every branch of a conditional action.
type InvalidAssignment<Mode extends "insert" | "update", Target, Values> =
  Target extends CoreQuery.MutationTargetLike
    ? Values extends object
      ? Values extends CoreQuery.MutationValuesInput<Mode, Target, Values>
        ? never
        : { readonly __effect_qb_error__: "effect-qb: invalid mutation assignments"
            readonly __effect_qb_expected__: CoreQuery.MutationValuesInput<Mode, Target, Values> }
      : never
    : never

export type ActionConstraint<Mode extends "insert" | "update", Target, Values> =
  RequireNoErrors<InvalidAssignment<Mode, Target, Values>> &
  (Mode extends "update" ? RequireNoErrors<
    ExcludedIssue<Target, CoreQuery.MutationRequirements<Values>> | TargetScope<Target, AssignmentExpressions<Values>>
  > : unknown)

// A nested generic expression may delay inference of the supplied keys.
// Require at least one writable target column even in that case.
type InlineNonEmpty<Target extends CoreQuery.MutationTargetLike, Values, Keys extends PropertyKey = keyof Table.UpdateOf<Target>> =
  keyof Values extends never ? { [K in Keys]: Record<K, unknown> }[Keys] : UpdateValuesNonEmptyConstraint<Values>

// A union's shared columns alone cannot express the required inputs of each target.
export type InlineMutationValues<
  Mode extends "insert" | "update",
  Target extends CoreQuery.MutationTargetLike,
  Values extends object
> = Values & NoInfer<CoreQuery.MutationValuesInput<Mode, Target, Values>> &
  (Mode extends "update" ? InlineNonEmpty<Target, Values> : unknown) &
  (true extends IsUnion<Target> ? ActionConstraint<Mode, Target, Values>
    : Mode extends "update" ? RequireNoErrors<TargetScope<Target, AssignmentExpressions<Values>>> : unknown)

export type ConflictUpdateConstraint<Target, Options> =
  ActionConstraint<"update", Target, ConflictUpdates<Options>> &
  RequireNoErrors<ExcludedIssue<Target, CoreQuery.ExpressionRequirements<WhereExpression<Options>>>
    | TargetScope<Target, WhereExpression<Options>>>

// Each branch can update a different subset of tables. Check the writable
// fields against their own target and the expressions against all targets.
type MultiUpdateIssues<Targets extends readonly CoreQuery.MutationTargetLike[], Values> =
  Values extends unknown
    ? Exclude<keyof Values & string, CoreQuery.SourceNameOf<Targets[number]>> extends never
      ? {
          [T in Targets[number] as CoreQuery.SourceNameOf<T>]:
            InvalidAssignment<"update", T, Values[CoreQuery.SourceNameOf<T> & keyof Values]>
            | TargetScope<T, AssignmentExpressions<Values[keyof Values]>>
        }[CoreQuery.SourceNameOf<Targets[number]>]
      : { readonly __effect_qb_error__: "effect-qb: unknown update target" }
    : never

export type MultiUpdateConstraint<Targets extends readonly CoreQuery.MutationTargetLike[], Values> =
  RequireNoErrors<MultiUpdateIssues<Targets, Values>>

export type MultiUpdateRequirements<Targets extends readonly CoreQuery.MutationTargetLike[], Values> =
  Values extends unknown
    ? CoreQuery.MutationRequirements<Values[keyof Values]> | UpdateSourceRequirement<Targets[number], Values[keyof Values]>
    : never

// Distribute over assignment objects before reading their keys. Literals and
// omitted properties contribute no source, but a possible expression still does.
type AssignmentExpressions<Values> =
  Values extends unknown ? Extract<Values[keyof Values], Expression.Any> : never

type WhereExpression<Input> =
  Input extends { readonly where?: infer Predicate } ? Extract<Predicate, Expression.Any> : never

type ConflictExpressions<Options, Target> = AssignmentExpressions<ConflictUpdates<Options>> | WhereExpression<Options | Target>

export type ConflictRequired<Options, Target> = RequiredFromInput<ConflictExpressions<Options, Target>>

export type ConflictDialect<Options, Target> = CoreQuery.DialectOf<ConflictExpressions<Options, Target>>

export type MergeWhenMatchedDelete<
  Predicate extends CoreQuery.PredicateInput | undefined = undefined
> = {
  readonly delete: true
  readonly predicate?: Predicate
  readonly update?: never
}

export type RequireSelectStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends "select" ? unknown : never

export type RequirePendingInsertStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends "insert"
    ? CoreQuery.InsertSourceStateOfPlan<PlanValue> extends "missing" ? unknown : never
    : never

export type RequireWhereStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends "select" | "update" | "delete" ? unknown : never

export type RequireMutationStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends MutationStatement ? unknown : never

export type RequireInsertStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends "insert" ? unknown : never

export type RequireUpdateFromStatement<PlanValue extends CoreQuery.Plan.Any> =
  CoreQuery.StatementOfPlan<PlanValue> extends "update" ? unknown : never

export type MutationOrderLimitSupported<PlanValue extends CoreQuery.Plan.Any, Dialect extends string> =
  CoreQuery.StatementOfPlan<PlanValue> extends "select"
    ? unknown
    : Dialect extends "mysql"
      ? CoreQuery.StatementOfPlan<PlanValue> extends "update" | "delete" ? unknown : never
      : never

export type MutationRequiredFromValues<Values> = RequiredFromInput<AssignmentExpressions<Values>>

// An assignment may refer to a table introduced later by UPDATE ... FROM.
// Keep those expressions until the completed plan can check their bindings.
export type UpdateSourceRequirement<Target extends CoreQuery.MutationTargetLike, Values> =
  Exclude<MutationRequiredFromValues<Values>, CoreQuery.SourceNameOf<Target>> extends never
    ? never : { readonly correlatedClause: AssignmentExpressions<Values> }

export type NestedMutationRequiredFromValues<Values> =
  Values extends unknown ? MutationRequiredFromValues<Values[keyof Values]> : never

// Only multi-table UPDATE has a second level of assignments. Never follow
// a user payload (which may be recursive) past that boundary.
type AssignmentOperand<V> = V extends CoreQuery.ExpressionInput ? V
  : V extends object ? Extract<V[keyof V], CoreQuery.ExpressionInput> : never
type AssignmentOperands<Row> = Row extends unknown ? AssignmentOperand<Row[keyof Row]> : never

export type KnownMutationDialectFromValues<
  Values,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = DialectOfDialectInput<AssignmentOperands<Values>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> extends infer Current
  ? Current extends string
    ? string extends Current ? never : Current
    : never
  : never

export type RequiredFromInput<Value extends CoreQuery.ExpressionInput> =
  Value extends Expression.Any
    ? CoreQuery.RequiredFromDependencies<CoreQuery.DependenciesOf<Value>>
    : never

export type MutationLockModeForStatement<
  Statement extends QueryAst.QueryStatement,
  Dialect extends string
> = Statement extends "select"
  ? "update" | "share"
  : Dialect extends "mysql"
    ? Statement extends "update"
      ? "lowPriority" | "ignore"
      : Statement extends "delete"
        ? "lowPriority" | "quick" | "ignore"
          : never
      : never

export type InsertDirectSource =
  | CoreQuery.AnyValuesInput
  | CoreQuery.Plan.Any

export type FromInput = CoreQuery.SourceLike | InsertDirectSource

export declare const ClauseTableTypeId: unique symbol

/** Retain the selection for lazy column lookup. Never expand all fields for a join. */
export interface ClauseTable<
  Name extends string, Dialect extends string, WitnessKeys extends string,
  Schema extends string | undefined = string | undefined, Keys extends string = string,
  BaseName extends string = Name,
  PrimaryKey extends string = never,
  Columns = unknown,
  Physical extends string = Name,
  WriteKeys = never,
  PhysicalBase extends string = BaseName
> extends Plan.RowSet<unknown, never, {}, Dialect> {
  readonly [ClauseTableTypeId]: WitnessKeys
  // Key evidence is consumed by strict writes and scalar cardinality.
  readonly _writeKeys?: WriteKeys
  readonly [Table.TypeId]: {
    readonly name: Name
    readonly baseName: BaseName
    readonly schemaName: Schema
    readonly fields: Keys
    readonly columns: Columns
    readonly physical: Physical
    readonly physicalBase: PhysicalBase
    readonly aliased: Name extends BaseName ? false : true
    readonly primaryKey: PrimaryKey
    readonly uniqueKeys: WriteKeys
  }
}

// Aliases can share the original table's field contracts. Avoid carrying a
// separate object full of methods and JSON paths through each self join.
// Explicit brands and inherited foreign keys are resolved on the bound column.
type NeedsBoundColumn<Field> = Field extends { readonly metadata: infer M }
  ? "keyBrand" extends keyof M ? true
    : M extends { readonly brand: unknown } ? true
    : M extends { readonly references: undefined } ? false : true
  : false
type Signature<K, V extends Expression.Any> =
  readonly [K, Expression.RuntimeOf<V>, Expression.NullabilityOf<V>, Expression.DbTypeOf<V>]
type AliasColumns<Fields, Bound> = {
  [K in keyof Fields]: Fields[K] extends Expression.Any
    ? true extends NeedsBoundColumn<Fields[K]>
      ? K extends keyof Bound ? Bound[K] extends Expression.Any ? Signature<K, Bound[K]> : never : never
      : Signature<K, Fields[K]>
    : never
}[keyof Fields]

/** Project each table to its clause metadata before typing the pipe callback. */
export type ClauseSource<Source extends FromInput> =
  0 extends (1 & Source) ? Source :
    Source extends CoreQuery.TableLike<any, any>
      ? Source extends { readonly kind: "values" | "unnest" } ? Source
        : Source[typeof Table.TypeId] extends { readonly kind: "view" } ? Source
        : BoundSource<Source>
      : Source

// Keep metadata lookups indexed. Testing a bare type parameter here
// would split a union of definitions and change inference for erased tables.
type Binding<S extends CoreQuery.TableLike<any, any>> = S[typeof Table.TypeId]

type BoundSource<
  Source extends CoreQuery.TableLike<any, any>,
  Selection = Source[typeof Plan.TypeId]["selection"]
> = ClauseTable<
  Binding<Source>["name"],
  Source[typeof Plan.TypeId]["dialect"],
  CoreQuery.PresenceWitnessKeysOfSource<Source>,
  Binding<Source>["schemaName"],
  keyof Selection & string,
  Binding<Source>["baseName"],
  Binding<Source> extends { readonly primaryKey: readonly (infer K extends string)[]; readonly conflictArbiters: readonly (infer A)[] }
    // A second DEFERRABLE UNIQUE on the same columns does not defer the primary key.
    ? Extract<A, { readonly scope: "deferrable" }> extends never ? K
      : Source extends Table.AnyTable ? "deferrablePrimaryKey" extends Table.CheckFeaturesOf<Source> ? never : K : never
    : never,
  Binding<Source> extends { readonly kind: "alias"; readonly fields: infer F }
    ? Source extends { readonly __effect_qb_owner__: symbol } ? Selection
      : AliasColumns<F, true extends NeedsBoundColumn<F[keyof F]> ? Selection : never>
    : Selection,
  Binding<Source> extends { readonly kind: "alias" } ? Binding<Source>["name"]
    : Casing.Name<Casing.Of<Source>, "tables", Binding<Source>["baseName"]>,
  Source extends { readonly [Table.options]: unknown } ? Source :
    Binding<Source> extends { readonly conflictArbiters: readonly (infer A)[] } ? A : never,
  Casing.Name<Casing.Of<Source>, "tables", Binding<Source>["baseName"]>
>

// Class selectors require extra inference. Resolve them only for writes.
// A keyless table cannot be proved by any ON predicate.
type WriteTable<B, Keys, On> = [Keys] extends [never]
  ? { readonly writeSource: false; readonly writeOn: never }
  : B extends { readonly name: infer Name; readonly baseName: infer Base; readonly schemaName: infer Schema }
    ? {
        readonly writeSource: { readonly name: Name; readonly baseName: Base; readonly schemaName: Schema; readonly keys: Keys }
        readonly writeOn: On
      }
    : never

export type WriteSource<Source, On = never> =
  Source extends { readonly [ClauseTableTypeId]: unknown; readonly [Table.TypeId]: infer B; readonly _writeKeys?: infer K }
    ? WriteTable<B, K extends Table.AnyTable ? ConflictArbitersOf<Table.AnyTable, K> : K, On>
    : { readonly writeSource: Source; readonly writeOn: On }

export type ClausePresenceWitnessKeys<Source extends CoreQuery.SourceLike> =
  0 extends (1 & Source) ? CoreQuery.PresenceWitnessKeysOfSource<Source> :
    Source extends { readonly [ClauseTableTypeId]: infer Keys extends string }
      ? Keys
      : CoreQuery.PresenceWitnessKeysOfSource<Source>

export type SourceDialectConstraint<
  CurrentSource extends CoreQuery.SourceLike,
  Dialect extends string
> = [Dialect] extends ["standard"]
  ? unknown
  : Exclude<CoreQuery.SourceDialectOf<CurrentSource>, Dialect | "standard"> extends never
    ? unknown
    : Dialect extends "standard"
      ? unknown
      : never

export type SourceRequirementConstraint<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.SourceLike
> = [CoreQuery.SourceRequiredOf<CurrentSource>] extends [never]
  ? unknown
  : Exclude<CoreQuery.SourceRequiredOf<CurrentSource>, CoreQuery.ScopedNamesOfPlan<PlanValue>> extends never
    ? unknown
    : CoreQuery.SourceRequirementError<CurrentSource>

// The derived column carries its flattened SQL alias. Stop at the column
// itself so properties of a JSON value never become SQL columns.
type ProjectionId<Node> = Node extends { readonly projected: infer Signature }
  ? readonly [Signature, Node extends { readonly owner: infer Owner } ? Owner : undefined] : never

type ProjectedColumns<Fields> =
  Fields extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly projected: unknown } } ? ProjectionId<Node>
  : Fields extends object ? string extends keyof Fields ? unknown : ProjectedColumns<Fields[keyof Fields]>
  : never

// A derived source binds the same SQL namespace, but has no physical table.
export type TableBinding<Source> = Source extends { readonly [Table.TypeId]: infer Binding }
  ? Binding extends { readonly kind: "view"; readonly baseName: infer Base }
    ? Binding & { readonly physical: Base; readonly fields: ProjectedColumns<Source[typeof Plan.TypeId & keyof Source] extends { readonly selection: infer Selection } ? Selection : never> }
    : Binding
  : Source extends { readonly name: infer Name extends string; readonly columns: infer Fields }
    ? { readonly name: Name; readonly physical: Name; readonly baseName: undefined; readonly schemaName: undefined; readonly fields: ProjectedColumns<Fields> }
    : never

// Distribute before projecting the target so each mutation branch retains
// its own binding and consumer declarations expose the concrete Source.
export type MutationAvailable<Target extends CoreQuery.MutationTargetLike> = Target extends unknown
  ? CoreQuery.AddAvailable<{}, CoreQuery.SourceNameOf<Target>, "required", TrueFormula, never, TableBinding<ClauseSource<Target>>>
  : never

// MERGE and multi-table writes bind all relations at once. Keep the
// physical identity of each one, including tables introduced by an alias.
export type MutationBindings<Sources extends CoreQuery.SourceLike> =
  TableBinding<ClauseSource<Sources>> extends infer B extends { readonly name: string }
    ? BoundRelations<B> : never

export type BoundRelations<Bindings extends { readonly name: string }> = {
  [B in Bindings as B["name"]]: Plan.Source<B["name"], "required", TrueFormula, never, B>
}

// Collect operands independently of the plan. Recursing over both at once
// forces TypeScript to expand generic modifiers such as when(enabled, where).
type ModifierInputs<N> = N extends { readonly modifiers: infer M }
  ? (M extends { readonly filter: infer Filter } ? Filter : never)
    | (M extends { readonly orderBy: readonly { readonly value: infer Term }[] } ? Term : never)
  : never
type CorrelatedColumns<N> = N extends { readonly plan: infer P extends CoreQuery.Plan.Any }
  ? [CoreQuery.RequiredOfPlan<P>] extends [never] ? never
    : Extract<ColumnOf<CoreQuery.SelectionOfPlan<P>[keyof CoreQuery.SelectionOfPlan<P>] | CoreQuery.ClauseInputs<P>>,
        { readonly tableName: CoreQuery.RequiredOfPlan<P> }>
  : never
type Operand<S> = S extends { readonly __effect_qb_column_input__: infer Original } ? Original : S
type ColumnOf<S> = S extends Expression.Any
  ? CoreQuery.AstOf<S> extends ExpressionAst.ColumnNode ? CoreQuery.AstOf<S> & { readonly operand: Operand<S> }
    : ExpressionAst.Any["kind"] extends CoreQuery.AstOf<S>["kind"] ? never
    : ColumnOf<CoreQuery.ExpressionChildren<CoreQuery.AstOf<S>> | ModifierInputs<CoreQuery.AstOf<S>>>
      | CorrelatedColumns<CoreQuery.AstOf<S>>
  : never

type SourceBinding = { readonly name: string; readonly baseName: unknown; readonly schemaName: unknown; readonly fields: unknown }
// Physical name and field membership alone cannot identify a decoder.
// Compare only the referenced column, in both directions (brands and nullable
// unions are otherwise assignable to a less precise type).
type OwnerOf<Node> = Node extends { readonly owner: infer Token } ? Token : undefined
type ContractIssue<C, Source, Field extends string> =
  Source extends { readonly columns: infer Columns }
    ? C extends { readonly operand: infer E extends Expression.Any }
      ? [Columns] extends [readonly unknown[]]
        ? C extends { readonly owner: symbol } ? Field : Signature<Field, E> extends Columns
          ? Extract<Columns, readonly [Field, ...unknown[]]> extends Signature<Field, E> ? never : Field
          : Field
        : Field extends keyof Columns
          ? Columns[Field] extends infer Actual extends Expression.Any
            ? [E, Actual] extends [Actual, E] ? never
              : Actual extends MatchingColumn<E> ? E extends MatchingColumn<Actual>
                ? [OwnerOf<C>, OwnerOf<CoreQuery.AstOf<Actual>>] extends [OwnerOf<CoreQuery.AstOf<Actual>>, OwnerOf<C>] ? never : Field
                : Field : Field
            : never
          : never
      : never
    : never

type ColumnMismatch<C, Source extends SourceBinding> =
  C extends ExpressionAst.ColumnNode<Source["name"], infer Field, infer Schema, infer Base>
    ? string extends Base
      ? string extends Field ? never
        : C extends { readonly projected: unknown }
          ? ProjectionId<C> extends Source["fields"] ? never : Field
          : Source["baseName"] extends undefined ? Field : never
      : Exclude<Base, Source["baseName"]> | Exclude<Schema, Source["schemaName"] | undefined> | Exclude<Field, Source["fields"]>
        | ContractIssue<C, Source, Field>
    : never

// Only walk expressions referencing this binding. Other dependencies may
// belong to later joins or a correlated outer query.
export type ForeignColumn<S, Source> = Source extends SourceBinding
  ? 0 extends (1 & S) ? never
    : S extends Expression.Any
      ? Source["name"] extends CoreQuery.DependenciesOf<S>
        ? S extends ColumnOperand
          ? Source extends { readonly columns: unknown }
            ? false extends Matches<S, Source["columns"], Source> ? ColumnMismatch<ColumnOf<S>, Source> : never
            : ColumnMismatch<ColumnOf<S>, Source>
          : ColumnMismatch<ColumnOf<S>, Source>
        : never
      : S extends Record<string, unknown>
        // Compare an entire bound field map once. Isolate the inferred
        // record so TS needn't expand a generic projection on every branch.
        ? S extends infer RecordValue
          ? RecordValue extends Record<string, ColumnOperand>
            ? Source extends { readonly columns: infer Fields }
              ? [RecordValue, Fields] extends [Fields, RecordValue] ? never : ForeignColumn<S[keyof S], Source>
              : ForeignColumn<S[keyof S], Source>
            : ForeignColumn<S[keyof S], Source>
          : never
        : never
  : never

// Exact bound columns need no recursive AST walk in projections or joins.
// Subsets and wrapped columns still use the full physical/codec checks.
type ColumnOperand = { readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode }
type ColumnPair = { readonly [ExpressionAst.TypeId]: { readonly left: ColumnOperand; readonly right: ColumnOperand } }
type SameOperand<A, B> = [A, B] extends [B, A] ? true : false

// Distribute over the operands first. Read each node once and check it as
// a whole so alternative table identities cannot match independently.
type Matches<Input extends ColumnOperand, Columns, S extends SourceBinding> = Input extends unknown
  ? Input[typeof ExpressionAst.TypeId]["tableName"] extends S["name"]
    ? [Columns] extends [readonly unknown[]]
      ? MatchesAlias<Input, Columns, S, Input[typeof ExpressionAst.TypeId]>
      : SameOperand<Input, Columns[keyof Columns & Input[typeof ExpressionAst.TypeId]["columnName"]]>
    : true
  : never

type MatchesAlias<
  Input extends ColumnOperand,
  Columns,
  S extends SourceBinding,
  Node extends ExpressionAst.ColumnNode
> = Input extends Expression.Any
  ? [Node] extends [ExpressionAst.ColumnNode<S["name"], infer Key, S["schemaName"] & (string | undefined), S["baseName"] & string>]
    ? [Node] extends [{ readonly owner: symbol }] ? false
      : Extract<Columns, readonly [Key, ...unknown[]]> extends Signature<Key, Input>
        ? Signature<Key, Input> extends Columns ? true : false
        : false
    : false
  : false

export type JoinIssue<P, S> = S extends SourceBinding
  ? S extends { readonly columns: unknown }
    ? P extends ColumnPair
      ? false extends (
          Matches<P[typeof ExpressionAst.TypeId]["left"], S["columns"], S>
          | Matches<P[typeof ExpressionAst.TypeId]["right"], S["columns"], S>
        )
        ? ForeignColumn<P, S> : never
      : ForeignColumn<P, S>
    : ForeignColumn<P, S>
  : never

type Emitted<B> = B extends { readonly physical: infer Name extends string } ? string extends Name ? never : Name
  : B extends { readonly name: infer Name extends string } ? string extends Name ? never : Name : never

// In a chain of ordinary aliases all physical names are already keys
// of Available. Custom casing, a broad key or a plan without this proof
// requires the full lookup across the bindings in scope.
export type CheckPhysicalNames<Source extends CoreQuery.SourceLike> =
  TableBinding<Source> extends { readonly physical: infer Physical; readonly name: infer Name }
    ? [Physical, Name] extends [Name, Physical] ? false : true
    : true

type EmittedNames<Input extends CoreQuery.Plan.Any, A extends Record<string, Plan.AnySource> = CoreQuery.AvailableOfPlan<Input>> =
  true extends CoreQuery.CheckPhysicalNamesOfPlan<Input> ? A[keyof A]["_physicalName"]
    : string extends keyof A ? A[keyof A]["_physicalName"] : keyof A

export type DistinctSource<Input extends CoreQuery.Plan.Any, Source, Name = Emitted<TableBinding<Source>>> =
  [Name] extends [never] ? unknown
  : true extends (Name extends EmittedNames<Input>
      ? true : false) ? never : unknown

export type SelectFromConstraint<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.SourceLike
> =
  RequireSelectStatement<PlanValue> &
  // A projection may only reference a later join. Completeness is checked
  // when the plan is consumed, but FROM can never replace an existing source.
  ([CoreQuery.ScopedNamesOfPlan<PlanValue>] extends [never] ? unknown : never) &
  ([ForeignColumn<CoreQuery.SelectionOfPlan<PlanValue>, TableBinding<CurrentSource>>] extends [never] ? unknown : never) &
  (CoreQuery.SourceRequiredOf<CurrentSource> extends never ? unknown : CoreQuery.SourceRequirementError<CurrentSource>)

export type UpdateFromConstraint<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.SourceLike
> =
  RequireUpdateFromStatement<PlanValue> &
  (Extract<CoreQuery.SourceNameOf<CurrentSource>, CoreQuery.ScopedNamesOfPlan<PlanValue>> extends never ? unknown : never) &
  (CoreQuery.SourceRequiredOf<CurrentSource> extends never ? unknown : CoreQuery.SourceRequirementError<CurrentSource>)

export type SelectFromResult<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.SourceLike
> = CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<PlanValue>,
  Exclude<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.SourceNameOf<CurrentSource>>,
  CoreQuery.AddAvailable<{}, CoreQuery.SourceNameOf<CurrentSource>, "required", TrueFormula,
    ClausePresenceWitnessKeys<CurrentSource>, TableBinding<CurrentSource>>,
  CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<CurrentSource>,
  CoreQuery.GroupedOfPlan<PlanValue>,
  CoreQuery.SourceNameOf<CurrentSource>,
  Exclude<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.SourceNameOf<CurrentSource>>,
  CoreQuery.AssumptionsOfPlan<PlanValue>,
  CoreQuery.PlanRequirements<PlanValue> | CoreQuery.SourceRequirements<CurrentSource>,
  CoreQuery.StatementOfPlan<PlanValue>,
  CoreQuery.MutationTargetOfPlan<PlanValue>,
  CoreQuery.InsertSourceStateOfPlan<PlanValue>,
  CoreQuery.FactsOfPlan<PlanValue>,
  CheckPhysicalNames<CurrentSource>
>

export type UpdateFromResult<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.SourceLike
> = PlanValue extends unknown ? CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<PlanValue>,
  Exclude<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.SourceNameOf<CurrentSource>>,
  CoreQuery.AddAvailable<
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.SourceNameOf<CurrentSource>,
    "required",
    TrueFormula,
    ClausePresenceWitnessKeys<CurrentSource>,
    TableBinding<CurrentSource>
  >,
  CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<CurrentSource>,
  CoreQuery.GroupedOfBranch<PlanValue>,
  CoreQuery.ScopedNamesOfPlan<PlanValue> | CoreQuery.SourceNameOf<CurrentSource>,
  Exclude<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.SourceNameOf<CurrentSource>>,
  CoreQuery.AssumptionsOfPlan<PlanValue>,
  "joinedUpdate" | WriteSource<CurrentSource> | CoreQuery.PlanRequirements<PlanValue> | CoreQuery.SourceRequirements<CurrentSource>,
  CoreQuery.StatementOfPlan<PlanValue>,
  CoreQuery.MutationTargetOfPlan<PlanValue>,
  CoreQuery.InsertSourceStateOfPlan<PlanValue>,
  CoreQuery.FactsOfPlan<PlanValue>
> : never

export type InsertFromResult<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource,
  Dialect extends string
> = PlanValue extends unknown ? CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<PlanValue>,
  CoreQuery.RequiredOfPlan<PlanValue> | InsertSourceRequired<CurrentSource>,
  CoreQuery.AvailableOfPlan<PlanValue>,
  CoreQuery.PlanDialectOf<PlanValue> | InsertSourceDialect<CurrentSource>,
  CoreQuery.GroupedOfBranch<PlanValue>,
  CoreQuery.ScopedNamesOfPlan<PlanValue>,
  CoreQuery.OutstandingOfPlan<PlanValue> | InsertSourceRequired<CurrentSource>,
  CoreQuery.AssumptionsOfPlan<PlanValue>,
  CoreQuery.PlanRequirements<PlanValue> | InsertAssignmentRequirements<CoreQuery.MutationTargetOfPlan<PlanValue>, CurrentSource>
    | import("./inspection-types.js").InsertExtensions<PlanValue, CurrentSource> | (CurrentSource extends CoreQuery.Plan.Any
    ? CoreQuery.NestedRequirements<CurrentSource>
    : CoreQuery.SourceRequirements<CurrentSource>),
  CoreQuery.StatementOfPlan<PlanValue>,
  CoreQuery.MutationTargetOfPlan<PlanValue>,
  "ready",
  // Defer the tuple scan until a checked action requests it. Keeping the
  // property inline also avoids retaining the input plan in declarations.
  CoreQuery.FactsOfPlan<PlanValue> & (CurrentSource extends { readonly kind: "values" }
    ? { readonly duplicates: Keys.Duplicates<PlanValue, CurrentSource> } : {})
> : never

// Bind the plan once for all statement checks. Only the source distributes here.
export type FromPlanResult<
  Input extends CoreQuery.Plan.Any,
  CurrentSource extends FromInput,
  Dialect extends string
> = [Input] extends [infer PlanValue extends CoreQuery.Plan.Any]
  ? CurrentSource extends CoreQuery.SourceLike
    ? CoreQuery.StatementOfPlan<PlanValue> extends "select"
      ? SelectFromResult<PlanValue, CurrentSource>
      : CoreQuery.StatementOfPlan<PlanValue> extends "update"
        ? UpdateFromResult<PlanValue, CurrentSource>
        : CoreQuery.StatementOfPlan<PlanValue> extends "insert"
          ? CurrentSource extends CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource
            ? InsertFromResult<PlanValue, CurrentSource, Dialect>
            : never
          : never
    : CurrentSource extends InsertDirectSource
      ? CoreQuery.StatementOfPlan<PlanValue> extends "insert"
        ? InsertFromResult<PlanValue, CurrentSource, Dialect>
        : never
      : never
  : never

export type PublicStructuredFromResult<
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.AnyTableFunctionSource,
  Dialect extends string
> = FromPlanResult<PlanValue, CurrentSource, Dialect>

type MergeExpressions<Conditions, Values> = Extract<Conditions, Expression.Any> | AssignmentExpressions<Values>

type MergeRequired<
  Target extends CoreQuery.MutationTargetLike,
  Source extends CoreQuery.SourceLike,
  Conditions,
  Updates,
  MissingCondition,
  Inserts
> = Exclude<
  | Exclude<RequiredFromInput<MergeExpressions<Conditions, Updates>>, CoreQuery.SourceNameOf<Target>>
  | RequiredFromInput<MergeExpressions<MissingCondition, Inserts>>,
  CoreQuery.SourceNameOf<Source>
>

/** NOT MATCHED can only reference the source. Both arms constrain the dialect. */
export type MergeResult<
  Target extends CoreQuery.MutationTargetLike,
  Source extends CoreQuery.SourceLike,
  Conditions,
  Updates,
  MissingCondition,
  Inserts,
  On = Conditions
> = Target extends unknown ? Source extends unknown ? CoreQuery.QueryPlan<
  {},
  MergeRequired<Target, Source, Conditions, Updates, MissingCondition, Inserts>,
  MutationBindings<Target | Source>,
  CoreQuery.TableDialectOf<Target> | CoreQuery.SourceDialectOf<Source>
    | CoreQuery.DialectOf<MergeExpressions<Conditions | MissingCondition, Updates | Inserts>>,
  never,
  CoreQuery.SourceNameOf<Target> | CoreQuery.SourceNameOf<Source>,
  MergeRequired<Target, Source, Conditions, Updates, MissingCondition, Inserts>,
  TrueFormula,
  "write" | "merge" | CoreQuery.SourceRequirements<Source> | WriteSource<ClauseSource<Source>, On>
    | { readonly correlatedClause: MergeExpressions<Conditions | MissingCondition, Updates | Inserts> }
    | AssignmentRequirements<Target, Updates | Inserts>
    | CoreQuery.ExpressionRequirements<MergeExpressions<Conditions | MissingCondition, Updates | Inserts>>,
  "merge",
  Target,
  "ready",
  EmptyFacts
> : never : never

export type AsCurriedInput<Dialect extends string> =
  | CoreQuery.ExpressionInput
  | CoreQuery.ValuesInput<any, any, Dialect>
  | CoreQuery.Plan.Any

export type AsCurriedResult<
  Value,
  Alias extends string,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> =
  Value extends CoreQuery.ValuesInput<
    infer Rows extends ValuesRowsInput,
    infer Selection extends CoreQuery.SelectionShape,
    Dialect
  > ? CoreQuery.ValuesSource<Rows, Selection, Alias, Dialect>
    : Value extends CoreQuery.Plan.Any
      ? CoreQuery.DerivedSource<Value, Alias>
      : Value extends CoreQuery.ExpressionInput
        ? ProjectionAliasedExpression<
          DialectAsExpression<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
          Alias
        >
        : never

type InsertRowsSource = CoreQuery.AnyValuesInput | CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource
type InsertFromSource = CoreQuery.Plan.Any | InsertRowsSource
type RequireNoErrors<Errors> = [Errors] extends [never] ? unknown : Errors

// Collect only the failing pairs. A successful branch returning unknown would
// absorb the errors from every other possible source or target in the union.
type InsertFromErrors<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Source extends InsertFromSource,
  Dialect extends string
> = Target extends unknown
  ? Source extends unknown
    ? InsertSourceOfTargetInput<MutationTable, Target, Source, Dialect> extends infer Expected
      ? Source extends Expected ? never : Expected
      : never
    : never
  : never

export type InsertFromConstraint<
  MutationTable extends Table.AnyTable<string>,
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource,
  Dialect extends string
> = [CurrentSource] extends [InsertFromSource]
  ? CoreQuery.MutationTargetOfPlan<PlanValue> extends infer Target extends MutationTable
    ? RequirePendingInsertStatement<PlanValue> &
      Keys.SourceCheck<PlanValue, CurrentSource> &
      SourceDialectConstraint<Extract<CurrentSource, CoreQuery.SourceLike>, Dialect> &
      RequireNoErrors<InsertFromErrors<MutationTable, Target, CurrentSource, Dialect>>
    : never
  : never

export type FromPlanConstraint<
  MutationTable extends Table.AnyTable<string>,
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends FromInput,
  Dialect extends string
> = CoreQuery.StatementOfPlan<PlanValue> extends "insert"
  ? InsertFromConstraint<MutationTable, PlanValue, CurrentSource, Dialect>
  : [CurrentSource] extends [CoreQuery.SourceLike]
    ? SourceDialectConstraint<CurrentSource, Dialect> & (
        CoreQuery.StatementOfPlan<PlanValue> extends "select"
          ? SelectFromConstraint<PlanValue, CurrentSource>
          : CoreQuery.StatementOfPlan<PlanValue> extends "update"
            ? UpdateFromConstraint<PlanValue, CurrentSource>
            : never
      )
    : never

export type PublicStructuredFromConstraint<
  MutationTable extends Table.AnyTable<string>,
  PlanValue extends CoreQuery.Plan.Any,
  CurrentSource extends CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.AnyTableFunctionSource,
  Dialect extends string
> = FromPlanConstraint<MutationTable, PlanValue, CurrentSource, Dialect>

// Infer the plan from the argument. Inferring from the result as well would
// expand every arm of a recursive CTE before the next clause sees it.
export type FromPlan<MutationTable extends Table.AnyTable<string>, Source extends FromInput, Dialect extends string> =
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & NoInfer<FromPlanConstraint<MutationTable, PlanValue, Source, Dialect>>
  ) => NoInfer<FromPlanResult<PlanValue, Source, Dialect>>

export type PublicNonStructuredFromApi<EngineDialect extends string, MutationTable extends Table.AnyTable<string>> = <Source extends Exclude<FromInput, CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.AnyTableFunctionSource>>(
  source: Source
) => FromPlan<MutationTable, ClauseSource<Source>, EngineDialect>

export type SetOperationApi<
  EngineDialect extends string, Kind extends QueryAst.SetOperatorKind = "union", All extends boolean = false
> = <
    LeftPlanValue extends CoreQuery.Plan.Any,
    RightPlanValue extends CoreQuery.Plan.Any
  >(
    left: CoreQuery.SetCompatiblePlan<LeftPlanValue, EngineDialect>,
    right: CoreQuery.SetCompatibleRightPlan<LeftPlanValue, RightPlanValue, EngineDialect>
  ) => SetOperationResult<LeftPlanValue, RightPlanValue,
    Kind extends "union" ? never : All extends true ? "setAll" : "setIntersection", Kind, All>

export type MutationTargetTuple<MutationTable extends Table.AnyTable<string>> = readonly [MutationTable, MutationTable, ...MutationTable[]]

export type MutationTargetInput<MutationTable extends Table.AnyTable<string>> = MutationTable | MutationTargetTuple<MutationTable>

export type ValidateTargetColumns<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends readonly string[]
> = Exclude<Columns[number], Extract<keyof Target[typeof Table.TypeId]["fields"], string>> extends never ? Columns : never

export type ValidateTargetColumnInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends DdlColumnInput
> = ValidateTargetColumns<MutationTable, Target, NormalizeDdlColumns<Columns>> extends never ? never : Columns

export type ConflictArbitersOf<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable> =
  Target[typeof Table.TypeId]["conflictArbiters"][number] | Table.DeclaredConflictArbiters<Target>

export type MatchingConflictArbiter<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends readonly string[],
  AllowPartial extends boolean
> = ConflictArbitersOf<MutationTable, Target> extends infer Arbiter extends Table.ConflictArbiter
  ? Arbiter extends Table.ConflictArbiter
    ? Arbiter["scope"] extends "deferrable"
      ? Columns["length"] extends Arbiter["columns"]["length"]
        ? Columns[number] extends Arbiter["columns"][number] ? false : never
        : never
      : SameColumnSet<Arbiter["columns"], Columns> extends true
        ? Arbiter["scope"] extends "unconditional" ? true
        : AllowPartial extends true ? true : never
        : never
    : never
  : never

export type HasConflictArbiter<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends readonly string[],
  AllowPartial extends boolean
> = Target extends unknown
  ? string extends Extract<keyof Target[typeof Table.TypeId]["fields"], string>
    ? true
    : Columns extends unknown
      ? MatchingConflictArbiter<MutationTable, Target, Columns, AllowPartial> extends infer Matches
        ? [Matches] extends [never] ? false : [Matches] extends [true] ? true : false
        : false
      : never
  : never

export type ValidateConflictColumnInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends DdlColumnInput,
  AllowPartial extends boolean
> = ValidateTargetColumnInput<MutationTable, Target, Columns> extends never
  ? never
  : HasConflictArbiter<MutationTable, Target, NormalizeDdlColumns<Columns>, AllowPartial> extends true
    ? Columns
    : ConflictTargetArbiterError<NormalizeDdlColumns<Columns>, AllowPartial>

type ConflictColumnIssue<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends DdlColumnInput,
  AllowPartial extends boolean
> = [Columns] extends [ValidateConflictColumnInput<MutationTable, Target, Columns, AllowPartial>]
  ? never : ConflictTargetArbiterError<NormalizeDdlColumns<Columns>, AllowPartial>

export type InsertShapeCompatibilityError<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  SourceShape
> = {
  readonly __effect_qb_error__: "effect-qb: insert source is not compatible with the target table insert payload"
  readonly __effect_qb_target_insert_shape__: Table.InsertOf<Target>
  readonly __effect_qb_actual_source_shape__: SourceShape
  readonly __effect_qb_extra_columns__: InsertShapeExtraKeys<Table.InsertOf<Target>, SourceShape>
  readonly __effect_qb_missing_required_columns__: InsertShapeMissingKeys<Table.InsertOf<Target>, SourceShape>
  readonly __effect_qb_mismatched_columns__: InsertShapeMismatchedKeys<Table.InsertOf<Target>, SourceShape>
  readonly __effect_qb_hint__: "Project only known insert columns, include every required column, and make each projected value assignable to the target insert type"
}

// VALUES and UNNEST cells still contain application literals. A SELECT
// projection is already in SQL storage form and may have narrowed its row.
type OriginalRows<Source> = Source extends {
  readonly kind: infer Kind
  readonly [CoreQuery.QueryTypeId]?: { readonly inputs: infer Inputs }
} ? Kind extends "unnest"
    ? { [K in keyof Inputs]: Inputs[K] extends readonly (infer Element)[] ? Element : never }
    : Inputs extends readonly (infer Row)[] ? Row : never
  : never

type InsertAssignmentRequirements<Target, Source> = Source extends CoreQuery.Plan.Any
  ? AssignmentRequirements<Target, CoreQuery.SelectionOfPlan<Source>, CoreQuery.StatementOfPlan<Source> extends "set" ? "set" : "select">
  : AssignmentRequirements<Target, OriginalRows<Source>>

type InsertRowsSourceInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Source extends InsertRowsSource,
  Row = Source extends CoreQuery.AnyValuesInput
    ? CoreQuery.OutputOfSelection<Source["selection"], {}>
    : Source extends CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource
      ? CoreQuery.OutputOfSelection<Source["columns"], CoreQuery.AddAvailable<{}, CoreQuery.SourceNameOf<Source>>>
      : never
> = [OriginalRows<Source>] extends [never]
  ? IsInsertShapeCompatible<MutationTable, Target, Row> extends true ? Source : InsertShapeCompatibilityError<MutationTable, Target, Row>
  : [InsertShapeMissingKeys<Table.InsertOf<Target>, Row> | InvalidAssignment<"insert", Target, OriginalRows<Source>>] extends [never]
  ? Source
  : InsertShapeCompatibilityError<MutationTable, Target, Row>

export type IsInsertShapeCompatible<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable, SourceShape> =
  [InsertShapeExtraKeys<Table.InsertOf<Target>, SourceShape>] extends [never]
    ? [InsertShapeMissingKeys<Table.InsertOf<Target>, SourceShape>] extends [never]
      ? [InsertShapeMismatchedKeys<Table.InsertOf<Target>, SourceShape>] extends [never]
        ? true
        : false
      : false
    : false

type IncompatibleSelectFields<Target extends Table.AnyTable, Selection, Row, Fields = Target[typeof Table.TypeId]["fields"]> = {
  [K in keyof Selection & keyof Row & keyof Fields]-?: Selection[K] extends infer E extends Expression.Any
    ? Fields[K] extends infer Column extends Expression.Any
      ? StoredAssignment<Column, E, Row[K]> extends true ? never : K
      : K
    : K
}[keyof Selection & keyof Row & keyof Fields]

type SelectAssignments<Target extends Table.AnyTable, Source extends CoreQuery.Plan.Any,
  Row = CoreQuery.ResultRow<Source>> =
  | InsertShapeExtraKeys<Table.InsertOf<Target>, Row>
  | InsertShapeMissingKeys<Table.InsertOf<Target>, Row>
  | IncompatibleSelectFields<Target, CoreQuery.SelectionOfPlan<Source>, Row>

export type InsertSelectSource<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  PlanValue extends CoreQuery.Plan.Any,
  Dialect extends string
> = CoreQuery.StatementOfPlan<PlanValue> extends "select" | "set"
  ? IsFlatExpressionSelection<CoreQuery.SelectionOfPlan<PlanValue>> extends true
    ? [SelectAssignments<Target, PlanValue>] extends [never]
      ? CoreQuery.CompletePlan<PlanValue>
      : InsertShapeCompatibilityError<MutationTable, Target, CoreQuery.ResultRow<PlanValue>>
    : InsertPlanSelectionShapeError<PlanValue>
  : InsertPlanStatementError<PlanValue>

type InsertSourceOfTargetInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Source,
  Dialect extends string
> = Source extends InsertRowsSource
  ? InsertRowsSourceInput<MutationTable, Target, Source>
  : Source extends CoreQuery.Plan.Any
    ? InsertSelectSource<MutationTable, Target, Source, Dialect>
    : never

export type ConflictColumnTarget<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends DdlColumnInput
> = ValidateTargetColumnInput<MutationTable, Target, Columns>

// Only known, literal names can prove a match. The database may also have
// constraints that are managed outside the declared schema.
type DeferredName<Arbiter> = Arbiter extends {
  readonly scope: "deferrable"; readonly constraint: true; readonly name?: infer Name extends string
} ? string extends Name ? never : Name : never

type ConflictReferenceIssue<Target extends Table.AnyTable, ConflictTarget> =
  ConflictTarget extends { readonly [K in typeof import("./conflict-reference.js").owner]: { readonly table: infer T extends Table.AnyTable } }
    ? [Target[typeof Table.TypeId]] extends [T[typeof Table.TypeId]]
      ? ConflictTarget[typeof import("./conflict-reference.js").owner] extends { readonly name: infer N extends string }
        ? ConflictTarget extends import("./conflict-reference.js").ConflictConstraint<T, N>
          | import("./conflict-reference.js").ConflictIndex<T, N> ? never
          : { readonly __effect_qb_error__: "effect-qb: conflict reference has a different name, predicate or columns" }
        : never
      : { readonly __effect_qb_error__: "effect-qb: conflict reference belongs to a different table" }
    : never

type ConflictTargetIssue<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  ConflictTarget
> =
  ConflictTarget extends { readonly constraint: infer Name extends string }
    ? [Extract<Name, DeferredName<ConflictArbitersOf<MutationTable, Target>>>] extends [never] ? never
      : { readonly __effect_qb_error__: "effect-qb: a deferrable constraint cannot arbitrate a conflict" }
    : ConflictTarget extends import("./conflict-reference.js").ExternalConflictIndex<Table.AnyTable, DdlColumnInput, CoreQuery.PredicateInput>
      ? TargetScope<Target, WhereExpression<ConflictTarget>>
    : ConflictTarget extends { readonly columns: infer Columns extends DdlColumnInput }
      ? ConflictColumnIssue<MutationTable, Target, Columns, ConflictTargetHasPredicate<ConflictTarget>>
        | TargetScope<Target, WhereExpression<ConflictTarget>>
      : ConflictTarget extends DdlColumnInput
        ? ConflictColumnIssue<MutationTable, Target, ConflictTarget, false>
        : never

// Accumulate failures before narrowing the plan so a valid alternative
// cannot hide an invalid conflict target.
export type ConflictTargetPlanConstraint<
  MutationTable extends Table.AnyTable<string>, Target extends MutationTable, ConflictTarget
> = [ConflictTarget] extends [DdlColumnInput | { readonly columns: DdlColumnInput } | { readonly constraint: string }]
  ? RequireNoErrors<ConflictReferenceIssue<Target, ConflictTarget> | ConflictTargetIssue<MutationTable, Target, ConflictTarget>>
  : unknown // The dialect already reports unsupported target syntax at onConflict(...).

// A local marker prevents replacing an existing action. The engine feature
// alone would also reject an unrelated INSERT inside a modifying CTE.
export interface ConflictModifier<Target, Options> {
  <P extends CoreQuery.Plan.Any>(
    plan: P & RequireInsertStatement<P> &
      (Extract<CoreQuery.PlanRequirements<P>, "localConflict" | "localPreserved"> extends never ? unknown : never) &
      Keys.ActionCheck<P, Target, Options> &
      ConflictTargetPlanConstraint<Table.AnyTable, CoreQuery.MutationTargetOfPlan<P>, Target> &
      ConflictUpdateConstraint<CoreQuery.MutationTargetOfPlan<P>, Options>
  ): P extends unknown ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<P>,
    CoreQuery.RequiredOfPlan<P> | Exclude<ConflictRequired<Options, Target>, keyof CoreQuery.AvailableOfPlan<P>>,
    CoreQuery.AvailableOfPlan<P>,
    CoreQuery.PlanDialectOf<P> | ConflictDialect<Options, Target> | (Target extends undefined ? "mysql" : never),
    CoreQuery.GroupedOfPlan<P>,
    CoreQuery.ScopedNamesOfPlan<P>,
    CoreQuery.OutstandingOfPlan<P> | Exclude<ConflictRequired<Options, Target>, keyof CoreQuery.AvailableOfPlan<P>>,
    CoreQuery.AssumptionsOfPlan<P>,
    // Distribute before emit so the requirements don't serialize the
    // entire preceding plan and the insert target a second time.
    Exclude<CoreQuery.PlanRequirements<P> | "localConflict"
      | CoreQuery.ConflictRequirements<Target, Options, CoreQuery.MutationTargetOfPlan<P>>
      | (Target extends undefined ? "mysqlMutationModifier" : never), never>,
    CoreQuery.StatementOfPlan<P>,
    CoreQuery.MutationTargetOfPlan<P>,
    CoreQuery.InsertSourceStateOfPlan<P>,
    CoreQuery.FactsOfPlan<P> & (Options extends { readonly checkDuplicateKeys: true }
      ? { readonly checkingKeys: Keys.Checked<Target, Options> } : {})
  > : never
}
