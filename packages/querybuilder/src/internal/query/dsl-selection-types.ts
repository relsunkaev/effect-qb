import type { TrueFormula } from "../predicate/formula.js"
import type * as Expression from "../scalar.js"
import type { NonEmptyStringInput } from "../table-options.js"
import type * as Table from "../table.js"
import type * as QueryAst from "./ast.js"
import type {
  AvailableNames,
  DialectAsNumericExpression,
  DialectOfDialectInput,
  DialectOfDialectNumericInput,
  JoinPresenceFormula,
  PlanAssumptionsAfterHaving,
  PlanAssumptionsAfterJoin,
  PlanAssumptionsAfterWhere,
  PlanFactsAfterHaving,
  PlanFactsAfterJoin,
  PlanFactsAfterWhere
} from "./dsl-expression-types.js"
import type {
  ClausePresenceWitnessKeys,
  ClauseSource,
  FromInput,
  FromPlan,
  MutationLockModeForStatement,
  MutationOrderLimitSupported,
  RequireSelectStatement,
  RequireWhereStatement,
  SourceDialectConstraint,
  SourceRequirementConstraint
} from "./dsl-source-types.js"
import type * as CoreQuery from "./plan.js"

export type SelectionRootObjectError<Selection> = Selection & {
  readonly __effect_qb_error__: "effect-qb: selections must be projection objects"
  readonly __effect_qb_hint__: "Use select({ value: expression }) or returning({ value: expression })"
}

export type SelectionRootObjectConstraint<Selection> =
  Selection extends Expression.Any ? SelectionRootObjectError<Selection> : unknown

export type SelectionNestedEmptyError<Selection> = Selection & {
  readonly __effect_qb_error__: "effect-qb: projection objects cannot contain empty nested selections"
}

export type SelectionHasEmptyNestedObject<Selection, IsRoot extends boolean> =
  Selection extends Expression.Any
    ? false
    : Selection extends Record<string, any>
      ? [Extract<keyof Selection, string>] extends [never]
        ? IsRoot extends true ? false : true
        : true extends {
            [K in Extract<keyof Selection, string>]: SelectionHasEmptyNestedObject<Selection[K], false>
          }[Extract<keyof Selection, string>]
          ? true
          : false
      : false

export type SelectionNestedNonEmptyConstraint<Selection> =
  SelectionHasEmptyNestedObject<Selection, true> extends true ? SelectionNestedEmptyError<Selection> : unknown

/** Resolve each branch before leaving its join scope, keeping correlated fields together. */
type SetProjectionFacts<Operands extends CoreQuery.Plan.Any> = {
  readonly setResultRow: CoreQuery.ResultRow<Operands>
  readonly setRuntimeRow: CoreQuery.RuntimeResultRow<Operands>
}

export type SetOperationResult<
  LeftPlanValue extends CoreQuery.Plan.Any,
  RightPlanValue extends CoreQuery.Plan.Any,
  Feature extends "setAll" | "setIntersection" = never
> = CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<LeftPlanValue>,
  never,
  {},
  CoreQuery.PlanDialectOf<LeftPlanValue> | CoreQuery.PlanDialectOf<RightPlanValue>,
  CoreQuery.GroupedOfPlan<LeftPlanValue>,
  never,
  never,
  TrueFormula,
  CoreQuery.PlanRequirements<LeftPlanValue> | CoreQuery.PlanRequirements<RightPlanValue> | Feature,
  "set",
  any,
  "ready",
  // UNION can emit either operand. INTERSECT and EXCEPT only filter the left result.
  CoreQuery.CommonSetFacts<LeftPlanValue, RightPlanValue> & SetProjectionFacts<
    [Feature] extends [never] ? LeftPlanValue | RightPlanValue : LeftPlanValue
  >
>

export type DistinctApi = () =>
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & RequireSelectStatement<PlanValue>
  ) => CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.RequiredOfPlan<PlanValue>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue>,
    CoreQuery.GroupedOfPlan<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.OutstandingOfPlan<PlanValue>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue>,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  >

export type GroupByApi = <Values extends readonly [CoreQuery.GroupByInput, ...CoreQuery.GroupByInput[]]>(
  ...values: Values
) =>
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & RequireSelectStatement<PlanValue>
  ) => CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    Exclude<CoreQuery.RequiredOfPlan<PlanValue> | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<Values>>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.TupleDialect<Values>,
    CoreQuery.GroupedOfPlan<PlanValue> | CoreQuery.GroupedKeysFromValues<Values>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    Exclude<CoreQuery.OutstandingOfPlan<PlanValue> | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<Values>>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Values[number]>,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  >

export type WhereApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Predicate extends CoreQuery.PredicateInput>(
    predicate: Predicate
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & RequireWhereStatement<PlanValue>
    ) => CoreQuery.QueryPlan<
      CoreQuery.SelectionOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.PlanDialectOf<PlanValue> | DialectOfDialectInput<Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.GroupedOfPlan<PlanValue>,
      CoreQuery.ScopedNamesOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
      PlanAssumptionsAfterWhere<PlanValue, Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Predicate>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      PlanFactsAfterWhere<PlanValue, Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>
    >

export type FromApi<EngineDialect extends string, MutationTable extends Table.AnyTable<string>> = <Source extends FromInput>(
  source: Source
) => FromPlan<MutationTable, ClauseSource<Source>, EngineDialect>

type JoinConstraint<PlanValue extends CoreQuery.Plan.Any, Source extends CoreQuery.SourceLike, Dialect extends string> =
  (CoreQuery.StatementOfPlan<PlanValue> extends ("select" | "update" | (Dialect extends "sqlite" ? never : "delete"))
    ? unknown : never) &
  (keyof CoreQuery.AvailableOfPlan<PlanValue> extends never ? never : unknown) &
  (CoreQuery.SourceNameOf<Source> extends CoreQuery.ScopedNamesOfPlan<PlanValue> ? never : unknown) &
  SourceRequirementConstraint<PlanValue, Source> &
  SourceDialectConstraint<Source, Dialect>

type JoinRequirements<PlanValue extends CoreQuery.Plan.Any, Source> =
  | CoreQuery.PlanRequirements<PlanValue>
  | CoreQuery.SourceRequirements<Source>
  | (CoreQuery.StatementOfPlan<PlanValue> extends "update" ? "joinedUpdate"
      : CoreQuery.StatementOfPlan<PlanValue> extends "delete" ? "joinedDelete" : never)

type CrossJoinPlan<Dialect extends string, Source extends CoreQuery.SourceLike> =
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & JoinConstraint<PlanValue, Source, Dialect>
  ) => CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.AddJoinRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, never, "cross", CoreQuery.SourceRequiredOf<Source>>,
    CoreQuery.AddAvailable<
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.SourceNameOf<Source>,
      "required",
      TrueFormula,
      ClausePresenceWitnessKeys<Source>
    >,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<Source>,
    CoreQuery.GroupedOfPlan<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue> | CoreQuery.SourceNameOf<Source>,
    CoreQuery.AddJoinRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, never, "cross", CoreQuery.SourceRequiredOf<Source>>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    JoinRequirements<PlanValue, Source>,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  >

export type CrossJoinApi<Dialect extends string> = <Source extends CoreQuery.SourceLike>(
  table: Source
) => CrossJoinPlan<Dialect, ClauseSource<Source>>

type JoinPlan<
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Kind extends QueryAst.JoinKind,
  Source extends CoreQuery.SourceLike,
  Predicate extends CoreQuery.PredicateInput
> = <PlanValue extends CoreQuery.Plan.Any>(
  plan: PlanValue & JoinConstraint<PlanValue, Source, Dialect>
) => CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<PlanValue>,
  CoreQuery.AddJoinRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, Predicate, Kind, CoreQuery.SourceRequiredOf<Source>>,
  CoreQuery.AvailableAfterJoin<
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.SourceNameOf<Source>,
    Kind,
    JoinPresenceFormula<Kind, Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
    ClausePresenceWitnessKeys<Source>
  >,
  CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<Source> | DialectOfDialectInput<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  CoreQuery.GroupedOfPlan<PlanValue>,
  CoreQuery.ScopedNamesOfPlan<PlanValue> | CoreQuery.SourceNameOf<Source>,
  CoreQuery.AddJoinRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, Predicate, Kind, CoreQuery.SourceRequiredOf<Source>>,
  PlanAssumptionsAfterJoin<PlanValue, Predicate, Kind, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>,
  JoinRequirements<PlanValue, Source> | CoreQuery.ExpressionRequirements<Predicate>
    | (Kind extends "full" ? "fullJoin" : Kind extends "right" ? "rightJoin" : never),
  CoreQuery.StatementOfPlan<PlanValue>,
  CoreQuery.MutationTargetOfPlan<PlanValue>,
  CoreQuery.InsertSourceStateOfPlan<PlanValue>,
  PlanFactsAfterJoin<PlanValue, Predicate, Kind, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
>

export type JoinApi<
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any
> = <Kind extends QueryAst.JoinKind, Source extends CoreQuery.SourceLike, Predicate extends CoreQuery.PredicateInput>(
  kind: Kind,
  table: Source,
  on: Predicate
) => JoinPlan<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Kind, ClauseSource<Source>, Predicate>

export type BinaryJoinApi<
  Dialect extends string,
  TextDb extends Expression.DbType.Any,
  NumericDb extends Expression.DbType.Any,
  BoolDb extends Expression.DbType.Any,
  TimestampDb extends Expression.DbType.Any,
  NullDb extends Expression.DbType.Any,
  Kind extends QueryAst.JoinKind
> = <Source extends CoreQuery.SourceLike, Predicate extends CoreQuery.PredicateInput>(
  table: Source,
  on: Predicate
) => JoinPlan<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, Kind, ClauseSource<Source>, Predicate>

export type HavingApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Predicate extends CoreQuery.HavingPredicateInput>(
    predicate: Predicate
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & RequireSelectStatement<PlanValue>
    ) => CoreQuery.QueryPlan<
      CoreQuery.SelectionOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.PlanDialectOf<PlanValue> | DialectOfDialectInput<Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.GroupedOfPlan<PlanValue>,
      CoreQuery.ScopedNamesOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
      PlanAssumptionsAfterHaving<PlanValue, Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Predicate>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      PlanFactsAfterHaving<PlanValue, Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>
    >

export type OrderByApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.ExpressionInput>(
    value: Value,
    direction?: CoreQuery.OrderDirection
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & MutationOrderLimitSupported<PlanValue, EngineDialect>
    ) => CoreQuery.QueryPlan<
      CoreQuery.SelectionOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Value>,
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.PlanDialectOf<PlanValue> | DialectOfDialectInput<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.GroupedOfPlan<PlanValue>,
      CoreQuery.ScopedNamesOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Value>,
      CoreQuery.AssumptionsOfPlan<PlanValue>,
      CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Value> | (CoreQuery.StatementOfPlan<PlanValue> extends "update" | "delete" ? "mysqlMutationOrder" : never),
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      CoreQuery.FactsOfPlan<PlanValue>
    >

type LockOptions =
  | { readonly nowait?: boolean; readonly skipLocked?: false }
  | { readonly nowait?: false; readonly skipLocked?: boolean }

type LockResult<PlanValue extends CoreQuery.Plan.Any, Requirement extends CoreQuery.QueryRequirement> =
  CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.RequiredOfPlan<PlanValue>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue>,
    CoreQuery.GroupedOfPlan<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.OutstandingOfPlan<PlanValue>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | Requirement,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  >

export interface LockApi<Dialect extends string> {
  (mode: "update" | "share", options?: LockOptions): <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & (CoreQuery.StatementOfPlan<PlanValue> extends "select" ? unknown : never)
  ) => LockResult<PlanValue, "locking" | "rowLocking">
  <Mode extends MutationLockModeForStatement<"update" | "delete", Dialect>>(
    mode: Mode,
    options?: LockOptions
  ): <PlanValue extends CoreQuery.Plan.Any>(
    plan: PlanValue & (Mode extends MutationLockModeForStatement<CoreQuery.StatementOfPlan<PlanValue>, Dialect> ? unknown : never)
  ) => LockResult<PlanValue, "mysqlMutationModifier">
}

export type LimitApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & MutationOrderLimitSupported<PlanValue, EngineDialect>
    ) => CoreQuery.QueryPlan<
      CoreQuery.SelectionOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.PlanDialectOf<PlanValue> | DialectOfDialectNumericInput<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.GroupedOfPlan<PlanValue>,
      CoreQuery.ScopedNamesOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
      CoreQuery.AssumptionsOfPlan<PlanValue>,
      CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Value> | (CoreQuery.StatementOfPlan<PlanValue> extends "update" | "delete" ? "mysqlMutationLimit" : never),
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      CoreQuery.FactsOfPlan<PlanValue>
    >

export type OffsetApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & RequireSelectStatement<PlanValue>
    ) => CoreQuery.QueryPlan<
      CoreQuery.SelectionOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.PlanDialectOf<PlanValue> | DialectOfDialectNumericInput<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>,
      CoreQuery.GroupedOfPlan<PlanValue>,
      CoreQuery.ScopedNamesOfPlan<PlanValue>,
      CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>,
      CoreQuery.AssumptionsOfPlan<PlanValue>,
      CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Value>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      CoreQuery.FactsOfPlan<PlanValue>
    >

export type AttachInsertSourceApi<MutationTable extends Table.AnyTable<string>> = (
    plan: CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTable, "missing">,
    source: CoreQuery.AnyValuesInput | CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.CompletePlan<CoreQuery.Plan.Any>
  ) => CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTable, "ready">

type TransactionIsolation<Dialect extends string> =
  Dialect extends "mysql" | "sqlite" ? never : "read committed" | "repeatable read" | "serializable"

export type TransactionApi<Dialect extends string> = <
  Isolation extends TransactionIsolation<Dialect> | undefined = undefined,
  ReadOnly extends (Dialect extends "sqlite" ? never : boolean) | undefined = undefined
>(options?: { readonly isolationLevel?: Isolation; readonly readOnly?: ReadOnly }) => CoreQuery.QueryPlan<
  {},
  never,
  {},
  Dialect,
  never,
  never,
  never,
  TrueFormula,
  "transaction"
    | ([Isolation | ReadOnly] extends [undefined] ? never : "transactionOptions")
    | ([Isolation] extends [undefined] ? never : "transactionIsolation"),
  "transaction"
>

export type CommitApi<EngineDialect extends string> = () => CoreQuery.QueryPlan<
    {},
    never,
    {},
    EngineDialect,
    never,
    never,
    never,
    TrueFormula,
    "transaction",
    "commit"
  >

export type RollbackApi<EngineDialect extends string> = () => CoreQuery.QueryPlan<
    {},
    never,
    {},
    EngineDialect,
    never,
    never,
    never,
    TrueFormula,
    "transaction",
    "rollback"
  >

export type SavepointApi<EngineDialect extends string> = <Name extends string>(name: NonEmptyStringInput<Name>) => CoreQuery.QueryPlan<
    {},
    never,
    {},
    EngineDialect,
    never,
    never,
    never,
    TrueFormula,
    "transaction",
    "savepoint"
  >

export type RollbackToApi<EngineDialect extends string> = <Name extends string>(name: NonEmptyStringInput<Name>) => CoreQuery.QueryPlan<
    {},
    never,
    {},
    EngineDialect,
    never,
    never,
    never,
    TrueFormula,
    "transaction",
    "rollbackTo"
  >

export type ReleaseSavepointApi<EngineDialect extends string> = <Name extends string>(name: NonEmptyStringInput<Name>) => CoreQuery.QueryPlan<
    {},
    never,
    {},
    EngineDialect,
    never,
    never,
    never,
    TrueFormula,
    "transaction",
    "releaseSavepoint"
  >
