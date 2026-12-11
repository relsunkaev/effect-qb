import type { TrueFormula } from "../predicate/formula.js"
import type * as Expression from "../scalar.js"
import type { NonEmptyStringInput } from "../table-options.js"
import type * as Table from "../table.js"
import type {
  AvailableNames,
  DialectAsNumericExpression,
  DialectOfDialectInput,
  DialectOfDialectNumericInput,
  PlanAssumptionsAfterHaving,
  PlanAssumptionsAfterWhere,
  PlanFactsAfterHaving,
  PlanFactsAfterWhere
} from "./dsl-expression-types.js"
import type {
  FromInput,
  FromPlanConstraint,
  FromPlanResult,
  MutationOrderLimitSupported,
  RequireSelectStatement,
  RequireWhereStatement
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

export type SetOperationResult<
  LeftPlanValue extends CoreQuery.Plan.Any,
  RightPlanValue extends CoreQuery.Plan.Any
> = CoreQuery.QueryPlan<
  CoreQuery.SelectionOfPlan<LeftPlanValue>,
  never,
  {},
  CoreQuery.PlanDialectOf<LeftPlanValue> | CoreQuery.PlanDialectOf<RightPlanValue>,
  CoreQuery.GroupedOfPlan<LeftPlanValue>,
  never,
  never,
  TrueFormula,
  CoreQuery.CapabilitiesOfPlan<LeftPlanValue> | CoreQuery.CapabilitiesOfPlan<RightPlanValue>,
  "set",
  any,
  "ready",
  CoreQuery.CommonSetFacts<LeftPlanValue, RightPlanValue>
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
    CoreQuery.CapabilitiesOfPlan<PlanValue>,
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
    CoreQuery.CapabilitiesOfPlan<PlanValue>,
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
      CoreQuery.CapabilitiesOfPlan<PlanValue>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      PlanFactsAfterWhere<PlanValue, Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>
    >

export type FromApi<EngineDialect extends string, MutationTable extends Table.AnyTable<string>> = <CurrentSource extends FromInput>(
    source: CurrentSource
  ) =>
    <PlanValue extends CoreQuery.Plan.Any>(
      plan: PlanValue & FromPlanConstraint<MutationTable, PlanValue, CurrentSource, EngineDialect>
    ) => FromPlanResult<PlanValue, CurrentSource, EngineDialect>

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
      CoreQuery.CapabilitiesOfPlan<PlanValue>,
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
      CoreQuery.CapabilitiesOfPlan<PlanValue>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      CoreQuery.FactsOfPlan<PlanValue>
    >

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
      CoreQuery.CapabilitiesOfPlan<PlanValue>,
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
      CoreQuery.CapabilitiesOfPlan<PlanValue>,
      CoreQuery.StatementOfPlan<PlanValue>,
      CoreQuery.MutationTargetOfPlan<PlanValue>,
      CoreQuery.InsertSourceStateOfPlan<PlanValue>,
      CoreQuery.FactsOfPlan<PlanValue>
    >

export type AttachInsertSourceApi<MutationTable extends Table.AnyTable<string>> = (
    plan: CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTable, "missing">,
    source: CoreQuery.AnyValuesInput | CoreQuery.AnyValuesSource | CoreQuery.AnyUnnestSource | CoreQuery.CompletePlan<CoreQuery.Plan.Any>
  ) => CoreQuery.QueryPlan<any, any, any, any, any, any, any, any, any, "insert", MutationTable, "ready">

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
