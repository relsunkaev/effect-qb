import type * as ExpressionAst from "../expression-ast.js"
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
import type * as CoreQuery from "./plan.js"
import type { SqlFeature } from "./requirements.js"

export type MutationStatement = "insert" | "update" | "delete"

export type DdlStatement = "createTable" | "createIndex" | "dropIndex" | "dropTable"

export type TransactionStatement = "transaction" | "commit" | "rollback" | "savepoint" | "rollbackTo" | "releaseSavepoint"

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
  Statement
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
  any,
  "ready",
  EmptyFacts
>

export type UpsertConflictOptions = {
  readonly update?: Record<string, unknown>
}

export type RequiredKeys<Shape> = Extract<{
  [K in keyof Shape]-?: {} extends Pick<Shape, K> ? never : K
}[keyof Shape], string>

export type ValuesRowInput = Record<string, CoreQuery.ExpressionInput>

export type ValuesRowsInput = readonly [ValuesRowInput, ...ValuesRowInput[]]

export type ValuesColumnInput<Row, Key extends PropertyKey> =
  Row extends ValuesRowInput
    ? Key extends keyof Row ? Row[Key] : never
    : never

export type ValuesRowShapeMismatch<
  First extends ValuesRowInput,
  Row extends ValuesRowInput
> =
  | Exclude<Extract<keyof Row, string>, Extract<keyof First, string>>
  | Exclude<Extract<keyof First, string>, Extract<keyof Row, string>>

export type ValuesRowsShapeMismatchesFor<
  First extends ValuesRowInput,
  Row
> = Row extends ValuesRowInput ? ValuesRowShapeMismatch<First, Row> : never

export type ValuesRowsShapeMismatches<Rows extends ValuesRowsInput> =
  Rows extends readonly [infer First extends ValuesRowInput, ...infer Rest extends ValuesRowInput[]]
    ? ValuesRowsShapeMismatchesFor<First, Rest[number]>
    : never

export type ValuesRowsColumnKeys<Rows extends ValuesRowsInput> =
  Rows extends readonly [infer First extends ValuesRowInput, ...ValuesRowInput[]]
    ? Extract<keyof First, string>
    : never

/** Standalone row sources have no enclosing SQL scope. */
type IndependentValues<Value> = [RequiredFromInput<Extract<Value, CoreQuery.ExpressionInput>>] extends [never]
  ? unknown
  : { readonly __effect_qb_error__: "effect-qb: values and unnest expressions cannot depend on outer sources" }

export type ValuesRowsShapeInput<Rows extends ValuesRowsInput> =
  [ValuesRowsColumnKeys<Rows>] extends [never]
    ? {
        readonly __effect_qb_error__: "effect-qb: values rows must project at least one column"
      }
    : [ValuesRowsShapeMismatches<Rows>] extends [never]
      ? IndependentValues<Rows[number][keyof Rows[number]]>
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

export type UnnestColumnsInput = Record<string, readonly [CoreQuery.ExpressionInput, ...CoreQuery.ExpressionInput[]]>

export type IsNever<Value> = [Value] extends [never] ? true : false

export type IsUnion<Value, All = Value> = Value extends any
  ? ([All] extends [Value] ? false : true)
  : never

export type UnnestColumnKeys<Columns extends UnnestColumnsInput> =
  Extract<keyof Columns, string>

export type UnnestColumnLengths<Columns extends UnnestColumnsInput> =
  Columns[UnnestColumnKeys<Columns>]["length"]

export type UnnestColumnsShapeInput<Columns extends UnnestColumnsInput> =
  IsNever<UnnestColumnKeys<Columns>> extends true
    ? {
        readonly __effect_qb_error__: "effect-qb: unnest requires at least one column array"
      }
    : IsUnion<UnnestColumnLengths<Columns>> extends true
        ? {
            readonly __effect_qb_error__: "effect-qb: unnest column arrays must have the same length"
            readonly __effect_qb_column_lengths__: UnnestColumnLengths<Columns>
          }
        : IndependentValues<Columns[UnnestColumnKeys<Columns>][number]>

export type UnnestColumnsDialect<
  Columns extends UnnestColumnsInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = Columns[UnnestColumnKeys<Columns>][number] extends infer Value extends CoreQuery.ExpressionInput
  ? DialectOfDialectInput<Value, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
  : never

export type UnnestRowShape<Shape extends Record<string, readonly unknown[]>> = {
  readonly [K in keyof Shape]: Shape[K] extends readonly (infer Item)[] ? Item : never
}

export type ValuesOutputShape<
  Rows extends ValuesRowsInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  readonly [K in keyof Rows[0]]: DialectAsExpression<ValuesColumnInput<Rows[number], K>, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
}

export type UnnestOutputShape<
  Columns extends UnnestColumnsInput,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = {
  readonly [K in keyof Columns]: DialectAsExpression<Columns[K][number], Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
}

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

export type UpdateValuesNonEmptyConstraint<Values> =
  {} extends Values
    ? UpdateValuesNonEmptyError<Values>
    : unknown

// A multi-table SET may skip a target, but every branch needs at least one
// target whose assignment object cannot be empty.
type NestedAssignments<Values> = Values extends unknown
  ? true extends {
      [K in RequiredKeys<Values>]: {} extends Values[K] ? false : true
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

export type FlatSelectionKeys<Selection> = Extract<keyof Selection, string>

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

export type ConflictConstraintNameConstraint<Target> =
  Target extends { readonly constraint: infer Constraint extends string }
    ? { readonly constraint: NonEmptyStringInput<Constraint> }
    : unknown

export type ConflictTargetHasPredicate<Target> =
  Target extends { readonly where: CoreQuery.PredicateInput } ? true : false

type ConflictUpdates<Options> =
  Options extends unknown ? Exclude<Options[Extract<keyof Options, "update">], undefined> : never

export type ConflictActionUpdateNonEmptyConstraint<Options> =
  UpdateValuesNonEmptyConstraint<ConflictUpdates<Options>>

// An action may be built before its target is known. Check the actual table
// when the modifier is applied, including every branch of a conditional action.
type InvalidAssignment<Mode extends "insert" | "update", Target, Values> =
  Target extends CoreQuery.MutationTargetLike
    ? Values extends Record<string, unknown>
      ? Values extends CoreQuery.MutationValuesInput<Mode, Target, Values>
        ? never
        : { readonly __effect_qb_error__: "effect-qb: invalid mutation assignments"
            readonly __effect_qb_expected__: CoreQuery.MutationValuesInput<Mode, Target, Values> }
      : never
    : never

export type ActionConstraint<Mode extends "insert" | "update", Target, Values> =
  RequireNoErrors<InvalidAssignment<Mode, Target, Values>>

// A union's shared columns alone cannot express the required inputs of each target.
export type InlineMutationValues<
  Mode extends "insert" | "update",
  Target extends CoreQuery.MutationTargetLike,
  Values extends Record<string, unknown>
> = CoreQuery.MutationValuesInput<Mode, Target, Values> &
  (true extends IsUnion<Target> ? ActionConstraint<Mode, Target, Values> : unknown)

export type ConflictUpdateConstraint<Target, Options> =
  ActionConstraint<"update", Target, ConflictUpdates<Options>>

export type MultiUpdateConstraint<Targets extends readonly CoreQuery.MutationTargetLike[], Values> =
  RequireNoErrors<{
    [T in Targets[number] as CoreQuery.SourceNameOf<T>]:
      InvalidAssignment<"update", T, Values[CoreQuery.SourceNameOf<T> & keyof Values]>
  }[CoreQuery.SourceNameOf<Targets[number]>]>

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

export type NestedMutationRequiredFromValues<Values> =
  Values extends unknown ? MutationRequiredFromValues<Values[keyof Values]> : never

export type NestedMutationDialectFromValues<
  Values,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> =
  Values extends CoreQuery.ExpressionInput
    ? DialectOfDialectInput<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
    : Values extends Record<string, unknown>
      ? {
          [K in keyof Values]: NestedMutationDialectFromValues<Values[K], Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
        }[keyof Values]
      : never

export type KnownMutationDialectFromValues<
  Values,
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = NestedMutationDialectFromValues<Values, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb> extends infer Current
  ? Current extends string
    ? string extends Current ? never : Current
    : never
  : never

export type MutationAssignments<Shape extends Record<string, unknown>> = {
  readonly [K in keyof Shape]: QueryAst.AssignmentClause
}

export type AstOf<Value extends Expression.Any> =
  Value extends { readonly [ExpressionAst.TypeId]: infer Ast extends ExpressionAst.Any }
    ? Ast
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

declare const ClauseTableTypeId: unique symbol

/** Keep physical identity and field names without carrying each column's codec through every join. */
export interface ClauseTable<
  Name extends string, Dialect extends string, WitnessKeys extends string,
  Schema extends string | undefined = string | undefined, Keys extends string = string
> extends Plan.RowSet<unknown, never, {}, Dialect> {
  readonly [ClauseTableTypeId]: WitnessKeys
  readonly [Table.TypeId]: {
    readonly name: Name
    readonly baseName: string
    readonly schemaName: Schema
    readonly fieldNames: Keys
  }
}

/** Project each table to its clause metadata before typing the pipe callback. */
export type ClauseSource<Source extends FromInput> =
  0 extends (1 & Source) ? Source :
    Source extends CoreQuery.TableLike<any, any>
      ? Source extends { readonly kind: "values" | "unnest" } ? Source : ClauseTable<
          Source[typeof Table.TypeId]["name"],
          Source[typeof Plan.TypeId]["dialect"],
          CoreQuery.PresenceWitnessKeysOfSource<Source>,
          Source[typeof Table.TypeId]["schemaName"],
          keyof Source[typeof Plan.TypeId]["selection"] & string
        >
      : Source

export type ClausePresenceWitnessKeys<Source extends CoreQuery.SourceLike> =
  0 extends (1 & Source) ? CoreQuery.PresenceWitnessKeysOfSource<Source> :
    Source extends { readonly [ClauseTableTypeId]: infer Keys extends string }
      ? Keys
      : CoreQuery.PresenceWitnessKeysOfSource<Source>

export type SourceDialectConstraint<
  CurrentSource extends CoreQuery.SourceLike,
  Dialect extends string
> = [CoreQuery.SourceDialectOf<CurrentSource>] extends [never]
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

export type TableBinding<Source> = Source extends { readonly [Table.TypeId]: infer Binding } ? Binding : never

// Collect operands independently of the plan. Recursing over both at once
// forces TypeScript to expand generic modifiers such as when(enabled, where).
type ColumnOf<S> = S extends Expression.Any
  ? CoreQuery.AstOf<S> extends ExpressionAst.ColumnNode ? CoreQuery.AstOf<S>
    : ExpressionAst.Any["kind"] extends CoreQuery.AstOf<S>["kind"] ? never
    : ColumnOf<CoreQuery.ExpressionChildren<CoreQuery.AstOf<S>>>
  : never

type PhysicalBinding = { readonly name: string; readonly schemaName: unknown; readonly fieldNames: string }
type ColumnMismatch<C, Source extends PhysicalBinding> =
  C extends ExpressionAst.ColumnNode<Source["name"], infer Field, infer Schema>
    ? string extends Schema ? never : Exclude<Schema, Source["schemaName"] | undefined> | Exclude<Field, Source["fieldNames"]>
    : never

// Only walk expressions referencing this binding. Other dependencies may
// belong to later joins or a correlated outer query.
export type ForeignColumn<S, Source> = Source extends PhysicalBinding
  ? 0 extends (1 & S) ? never
    : S extends Expression.Any
      ? Source["name"] extends CoreQuery.DependenciesOf<S> ? ColumnMismatch<ColumnOf<S>, Source> : never
      : S extends Record<string, unknown> ? ForeignColumn<S[keyof S], Source> : never
  : never

// Comparisons of two columns in the same schema are the common join case.
type ColumnIn<Schema> = { readonly [ExpressionAst.TypeId]: { readonly kind: "column"; readonly schemaName?: Schema } }
type SameSchemaComparison<Schema> = {
  readonly [ExpressionAst.TypeId]: { readonly left: ColumnIn<Schema>; readonly right: ColumnIn<Schema> }
}
export type JoinIssue<P, S> = S extends { readonly schemaName: infer Schema }
  ? P extends SameSchemaComparison<Schema> ? never : ForeignColumn<P, S>
  : never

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
  CoreQuery.FactsOfPlan<PlanValue>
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
    ClausePresenceWitnessKeys<CurrentSource>
  >,
  CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<CurrentSource>,
  CoreQuery.GroupedOfBranch<PlanValue>,
  CoreQuery.ScopedNamesOfPlan<PlanValue> | CoreQuery.SourceNameOf<CurrentSource>,
  Exclude<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.SourceNameOf<CurrentSource>>,
  CoreQuery.AssumptionsOfPlan<PlanValue>,
  "joinedUpdate" | CoreQuery.PlanRequirements<PlanValue> | CoreQuery.SourceRequirements<CurrentSource>,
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
  CoreQuery.PlanRequirements<PlanValue> | (CurrentSource extends CoreQuery.Plan.Any
    ? CoreQuery.NestedRequirements<CurrentSource>
    : CoreQuery.SourceRequirements<CurrentSource>),
  CoreQuery.StatementOfPlan<PlanValue>,
  CoreQuery.MutationTargetOfPlan<PlanValue>,
  "ready",
  CoreQuery.FactsOfPlan<PlanValue>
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
  Inserts
> = Target extends unknown ? Source extends unknown ? CoreQuery.QueryPlan<
  {},
  MergeRequired<Target, Source, Conditions, Updates, MissingCondition, Inserts>,
  CoreQuery.AddAvailable<CoreQuery.AddAvailable<{}, CoreQuery.SourceNameOf<Target>>, CoreQuery.SourceNameOf<Source>>,
  CoreQuery.TableDialectOf<Target> | CoreQuery.SourceDialectOf<Source>
    | CoreQuery.DialectOf<MergeExpressions<Conditions | MissingCondition, Updates | Inserts>>,
  never,
  CoreQuery.SourceNameOf<Target> | CoreQuery.SourceNameOf<Source>,
  MergeRequired<Target, Source, Conditions, Updates, MissingCondition, Inserts>,
  TrueFormula,
  "write" | "merge" | CoreQuery.SourceRequirements<Source>
    | CoreQuery.ExpressionRequirements<MergeExpressions<Conditions | MissingCondition, Updates | Inserts>>,
  "merge",
  any,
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

export type FromPlan<MutationTable extends Table.AnyTable<string>, Source extends FromInput, Dialect extends string> =
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & FromPlanConstraint<MutationTable, PlanValue, Source, Dialect>
  ) => FromPlanResult<PlanValue, Source, Dialect>

export type PublicNonStructuredFromApi<EngineDialect extends string, MutationTable extends Table.AnyTable<string>> = <Source extends Exclude<FromInput, CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.AnyTableFunctionSource>>(
  source: Source
) => FromPlan<MutationTable, ClauseSource<Source>, EngineDialect>

export type SetOperationApi<EngineDialect extends string, Feature extends "setAll" | "setIntersection" = never> = <
    LeftPlanValue extends CoreQuery.Plan.Any,
    RightPlanValue extends CoreQuery.Plan.Any
  >(
    left: CoreQuery.SetCompatiblePlan<LeftPlanValue, EngineDialect>,
    right: CoreQuery.SetCompatibleRightPlan<LeftPlanValue, RightPlanValue, EngineDialect>
  ) => SetOperationResult<LeftPlanValue, RightPlanValue, Feature>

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
    ? SameColumnSet<Arbiter["columns"], Columns> extends true
      ? Arbiter["scope"] extends "deferrable" ? false
        : Arbiter["scope"] extends "unconditional" ? true
        : AllowPartial extends true ? true : never
      : never
    : never
  : never

export type HasConflictArbiter<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends readonly string[],
  AllowPartial extends boolean
> = string extends Extract<keyof Target[typeof Table.TypeId]["fields"], string>
  ? true
  : Columns extends unknown
    ? MatchingConflictArbiter<MutationTable, Target, Columns, AllowPartial> extends infer Matches
      ? [Matches] extends [never] ? false : [Matches] extends [true] ? true : false
      : false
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

export type ConflictColumnPlanConstraint<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Columns extends DdlColumnInput,
  AllowPartial extends boolean
> = ValidateTargetColumnInput<MutationTable, Target, Columns> extends never
  ? never
  : HasConflictArbiter<MutationTable, Target, NormalizeDdlColumns<Columns>, AllowPartial> extends true
    ? unknown
    : ConflictTargetArbiterError<NormalizeDdlColumns<Columns>, AllowPartial>

export type InsertRowInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable> = CoreQuery.MutationInputOf<Table.InsertOf<Target>>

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

type InsertRowsSourceInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Source extends InsertRowsSource,
  Row = Source extends CoreQuery.AnyValuesInput
    ? CoreQuery.OutputOfSelection<Source["selection"], {}>
    : Source extends CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource
      ? CoreQuery.OutputOfSelection<Source["columns"], CoreQuery.AddAvailable<{}, CoreQuery.SourceNameOf<Source>>>
      : never
> = IsInsertShapeCompatible<MutationTable, Target, Row> extends true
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

export type InsertSelectSource<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  PlanValue extends CoreQuery.Plan.Any,
  Dialect extends string
> = CoreQuery.StatementOfPlan<PlanValue> extends "select" | "set"
  ? IsFlatExpressionSelection<CoreQuery.SelectionOfPlan<PlanValue>> extends true
    ? IsInsertShapeCompatible<MutationTable, Target, CoreQuery.ResultRow<PlanValue>> extends true
      ? CoreQuery.CompletePlan<PlanValue>
      : InsertShapeCompatibilityError<MutationTable, Target, CoreQuery.ResultRow<PlanValue>>
    : InsertPlanSelectionShapeError<PlanValue>
  : InsertPlanStatementError<PlanValue>

export type InsertSourceInput<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  Dialect extends string,
  PlanValue extends CoreQuery.Plan.Any = CoreQuery.Plan.Any
> =
  | CoreQuery.AnyValuesInput
  | CoreQuery.AnyValuesSource
  | InsertRowsSourceInput<MutationTable, Target, CoreQuery.AnyUnnestSource>
  | InsertSelectSource<MutationTable, Target, PlanValue, Dialect>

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

export type ConflictTargetPlanConstraint<
  MutationTable extends Table.AnyTable<string>,
  Target extends MutationTable,
  ConflictTarget
> =
  ConflictTarget extends { readonly constraint: string }
    ? unknown
    : ConflictTarget extends { readonly columns: infer Columns extends DdlColumnInput }
      ? ConflictColumnPlanConstraint<MutationTable, Target, Columns, ConflictTargetHasPredicate<ConflictTarget>>
      : ConflictTarget extends DdlColumnInput
        ? ConflictColumnPlanConstraint<MutationTable, Target, ConflictTarget, false>
        : unknown
