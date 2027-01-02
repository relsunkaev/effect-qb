import type { Disconnected } from "./connected.js"
import type { SetCount, SetRow, SetSelection } from "./set-operation.js"
import type { PostgresGroupable, PostgresSortable } from "../datatypes/capabilities.js"
import type { IntegerInRange } from "../literal-number.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import type { AssumeFormulaTrue, FactsOfFormula } from "../predicate/analysis.js"
import type { AssumeFactsTrue } from "../predicate/context.js"
import type { PredicateFormula, TrueFormula } from "../predicate/formula.js"
import type * as Expression from "../scalar.js"
import type { NonEmptyStringInput } from "../table-options.js"
import type * as Table from "../table.js"
import type * as QueryAst from "./ast.js"
import type {
  AvailableNames,
  DialectAsExpression,
  DialectAsNumericExpression
} from "./dsl-expression-types.js"
import type {
  ClausePresenceWitnessKeys,
  ClauseSource,
  ClauseTableTypeId,
  ForeignColumn,
  JoinIssue,
  DistinctSource,
  CheckPhysicalNames,
  TableBinding,
  FromInput,
  FromPlan,
  MutationLockModeForStatement,
  MutationOrderLimitSupported,
  RequireMutationStatement,
  RequireSelectStatement,
  RequireWhereStatement,
  SourceDialectConstraint,
  SourceRequirementConstraint,
  WriteSource
} from "./dsl-source-types.js"
import type * as CoreQuery from "./plan.js"
import type { Presence, PresenceGroup } from "../presence.js"

export type SelectionRootObjectError<Selection> = Selection & {
  readonly __effect_qb_error__: "effect-qb: selections must be projection objects"
  readonly __effect_qb_hint__: "Use select({ value: expression }) or returning({ value: expression })"
}

export type SelectionRootObjectConstraint<Selection> =
  [Extract<Selection, Expression.Any | PresenceGroup>] extends [never] ? unknown : SelectionRootObjectError<Selection>

export type SelectionNestedEmptyError<Selection> = Selection & {
  readonly __effect_qb_error__: "effect-qb: projection objects cannot contain empty nested selections"
}

// A projection with only optional keys may have no SQL columns at runtime.
type MayBeEmpty<Selection> = Selection extends unknown
  ? Partial<Selection> extends Pick<Selection, Extract<keyof Selection, string | number>> ? true : false
  : never

// Spreading includeIf(flag, optional(...)) directly into an object makes its
// presence bit optional. A required sibling could then disappear with the group.
type PresenceIssue<Selection> = "$present" extends keyof Selection
  ? Selection extends PresenceGroup ? never
    : [Extract<Selection["$present"], Presence>] extends [never] ? never : "partial"
  : never

type SelectionIssue<Selection, IsRoot extends boolean> =
  Selection extends Expression.Any
    ? never
    : Selection extends Record<string, any>
      ? PresenceIssue<Selection>
        | (IsRoot extends true ? never : MayBeEmpty<Selection> extends true ? "empty" : never)
        | ([CoreQuery.FlatFields<Selection>] extends [never]
            ? {
                [K in Extract<keyof Selection, string | number>]: SelectionIssue<Selection[K], false>
              }[Extract<keyof Selection, string | number>]
            : never)
      : never

export type SelectionNestedNonEmptyConstraint<Selection> =
  "partial" extends SelectionIssue<Selection, true>
    ? { readonly __effect_qb_error__: "effect-qb: conditionally include the whole optional group under a key" }
    : "empty" extends SelectionIssue<Selection, true> ? SelectionNestedEmptyError<Selection> : unknown

/** Resolve each branch before leaving its join scope, keeping correlated fields together. */
type SetProjectionFacts<P extends CoreQuery.Plan.Any, Selection> = {
  readonly setOrigins: CoreQuery.SetOrigins<P>
  readonly setResultRow: P extends unknown ? SetRow<CoreQuery.ResultRow<P>, CoreQuery.SelectionOfPlan<P>, Selection> : never
  readonly setProjectionRow: P extends unknown ? SetRow<CoreQuery.ProjectionRow<P>, CoreQuery.SelectionOfPlan<P>, Selection> : never
  readonly setRuntimeRow: P extends unknown ? SetRow<CoreQuery.RuntimeResultRow<P>, CoreQuery.SelectionOfPlan<P>, Selection> : never
}

export type SetOperationResult<
  LeftPlanValue extends CoreQuery.Plan.Any,
  RightPlanValue extends CoreQuery.Plan.Any,
  Feature extends "setAll" | "setIntersection" = never,
  Kind extends QueryAst.SetOperatorKind = [Feature] extends [never] ? "union" : "intersect",
  All extends boolean = false,
  Selection = SetSelection<CoreQuery.SelectionOfPlan<LeftPlanValue>, CoreQuery.SelectionOfPlan<RightPlanValue>>
> = CoreQuery.QueryPlan<
  Selection,
  never,
  {},
  CoreQuery.PlanDialectOf<LeftPlanValue> | CoreQuery.PlanDialectOf<RightPlanValue>,
  CoreQuery.GroupedOfPlan<LeftPlanValue>,
  never,
  never,
  TrueFormula,
  CoreQuery.NestedRequirements<LeftPlanValue | RightPlanValue> | Feature | "localLockRestriction"
    | import("./cte-types.js").SetReferences<LeftPlanValue, RightPlanValue, Feature, Kind>
    | ([Kind, All] extends ["union", true] ? never : GroupRequirement<Selection>)
    | ("localRowLock" extends CoreQuery.PlanRequirements<LeftPlanValue | RightPlanValue> ? "extendedRowLocking" : never),
  "set",
  any,
  "ready",
  // UNION can emit either operand. INTERSECT and EXCEPT only filter the left result.
  ("set" extends CoreQuery.StatementOfPlan<LeftPlanValue | RightPlanValue>
    ? import("../predicate/analysis.js").EmptyFacts : CoreQuery.CommonSetFacts<LeftPlanValue, RightPlanValue>) &
    SetProjectionFacts<Kind extends "union" ? LeftPlanValue | RightPlanValue : LeftPlanValue, Selection> & {
      readonly setCount: SetCount<CoreQuery.RowCount<LeftPlanValue>, CoreQuery.RowCount<RightPlanValue>, Kind, All>
    }
>

// Exported modifiers need names for their input and output as well as the
// callable itself. TypeScript lifts both through higher-order calls like when().
export type SelectInputPlan<
  PlanValue extends CoreQuery.Plan.Any, Values extends readonly CoreQuery.GroupByInput[] = []
> = PlanValue & RequireSelectStatement<PlanValue> & CoreQuery.NoGroupingAggregate<Values[number], CoreQuery.ScopedNamesOfPlan<PlanValue>> & ([ForeignColumn<
  Values[number], CoreQuery.AvailableOfPlan<PlanValue>[CoreQuery.TupleDependencies<Values>]["_boundTable"]
>] extends [never] ? unknown : never)

type ReturningSelectionNonEmptyConstraint<Selection> =
  Selection extends Expression.Any ? unknown : true extends MayBeEmpty<Selection>
    ? Selection & { readonly __effect_qb_error__: "effect-qb: returning(...) requires at least one selected expression" }
    : unknown

// A class or interface may declare all of its fields without a string
// index signature. Preserve each expression and map only record containers.
type ProjectionFields<S> = S extends CoreQuery.SelectionShape ? S
  : S extends object ? { [K in keyof S]: ProjectionFields<S[K]> } : S
export type ReturningShape<S, Fields = ProjectionFields<S>> =
  [Fields] extends [CoreQuery.SelectionShape] ? Fields : never

export type ReturningSelection<Input, Selection extends CoreQuery.SelectionShape = ReturningShape<Input>> =
  Input & Selection &
  SelectionRootObjectConstraint<Selection> &
  SelectionNestedNonEmptyConstraint<Selection> &
  ReturningSelectionNonEmptyConstraint<Selection> &
  CoreQuery.NoGroupingAggregate<Selection, string> &
  CoreQuery.SelectionProjectionAliasCollisionConstraint<Selection>

export type ReturningApi = <const Input extends object>(
  selection: ReturningSelection<Input>
) => ReturningModifier<ReturningShape<Input>>

// The incoming plan and clause arguments determine each modifier's result.
// Inferring back through a pipe callback would revisit all earlier clauses.
export interface ReturningModifier<Selection extends CoreQuery.SelectionShape> {
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: ReturningInputPlan<PlanValue>
  ): NoInfer<ReturningResult<PlanValue, Selection>>
}

export type ReturningInputPlan<PlanValue extends CoreQuery.Plan.Any> = PlanValue & RequireMutationStatement<PlanValue> &
  ("localReturning" extends CoreQuery.PlanRequirements<PlanValue> ? never : unknown)

export type ReturningResult<PlanValue extends CoreQuery.Plan.Any, Selection extends CoreQuery.SelectionShape> =
  PlanValue extends unknown ? ReturningBranch<PlanValue, Selection> : never

type ReturningBranch<PlanValue extends CoreQuery.Plan.Any, Selection extends CoreQuery.SelectionShape> =
  CoreQuery.QueryPlan<
    Selection,
    CoreQuery.RequiredOfPlan<PlanValue> | Exclude<CoreQuery.ExtractRequired<Selection>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.ExtractDialect<Selection>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.OutstandingOfPlan<PlanValue> | Exclude<CoreQuery.ExtractRequired<Selection>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | "returning" | "localReturning" | CoreQuery.SelectionRequirements<Selection>,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  >

type GroupRequirement<S> = 0 extends (1 & S) ? never :
  S extends Expression.Any ? false extends PostgresGroupable<Expression.DbTypeOf<S>> ? "nonPostgresGrouping" : never
  : S extends object ? string extends keyof S ? never : GroupRequirement<S[keyof S]> : never

export type DistinctApi = () => DistinctModifier
export interface DistinctModifier {
  <PlanValue extends CoreQuery.Plan.Any>(plan: SelectInputPlan<PlanValue> &
    ([Extract<CoreQuery.PlanRequirements<PlanValue>, "localDistinct" | { readonly distinctOn: unknown }>] extends [never] ? unknown : never)
  ): WithPlanRequirements<PlanValue, "localLockRestriction" | "localDistinct" | GroupRequirement<CoreQuery.SelectionOfPlan<PlanValue>>>
}

export type GroupByApi = <Values extends readonly [CoreQuery.GroupByInput, ...CoreQuery.GroupByInput[]]>(
  ...values: Values
) => GroupByModifier<Values>

// Apply each modifier to the original branches separately. Reading the facts
// or source modes from the combined plan can make an optional join required.
export type GroupByResult<PlanValue extends CoreQuery.Plan.Any, Values extends readonly CoreQuery.GroupByInput[]> =
  PlanValue extends unknown ? Values extends unknown ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    Exclude<CoreQuery.RequiredOfPlan<PlanValue> | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<Values>>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.TupleDialect<Values>,
    CoreQuery.GroupedOfBranch<PlanValue> | CoreQuery.GroupedKeysFromValues<Values>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    Exclude<CoreQuery.OutstandingOfPlan<PlanValue> | CoreQuery.RequiredFromDependencies<CoreQuery.TupleDependencies<Values>>, AvailableNames<CoreQuery.AvailableOfPlan<PlanValue>>>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Values[number]> | "localLockRestriction" | GroupRequirement<Values[number]>
      | (Exclude<CoreQuery.TupleDependencies<Values>, CoreQuery.ScopedNamesOfPlan<PlanValue>> extends never
          ? never : { readonly correlatedClause: Values[number] }),
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  > : never : never

export interface GroupByModifier<Values extends readonly CoreQuery.GroupByInput[]> {
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: SelectInputPlan<PlanValue, Values>
  ): NoInfer<GroupByResult<PlanValue, Values>>
}

export type PredicateInputPlan<
  PlanValue extends CoreQuery.Plan.Any, Clause extends "where" | "having", Predicate extends Expression.Any = never
> =
  PlanValue & (Clause extends "where"
    ? RequireWhereStatement<PlanValue> & ([Predicate] extends [CoreQuery.SimpleNonPgExpression] ? unknown
      : CoreQuery.NoGroupingAggregate<Predicate, CoreQuery.ScopedNamesOfPlan<PlanValue>>)
    : RequireSelectStatement<PlanValue>) &
  ([ForeignColumn<
    Predicate, CoreQuery.AvailableOfPlan<PlanValue>[CoreQuery.DependenciesOf<Predicate>]["_boundTable"]
  >] extends [never] ? unknown : never)

// WHERE and HAVING filter the final row, regardless of modifier order.
// Only INNER JOIN adds conditional evidence to the global assumptions.
// Keep the filters separately until a RIGHT or FULL JOIN null-extends it.
type Filters<F extends PredicateFormula> =
  F extends { readonly filters: infer W extends PredicateFormula } ? W : F

type Filtered<F extends PredicateFormula, P extends PredicateFormula> =
  F extends { readonly filters: infer W extends PredicateFormula }
    ? AssumeFormulaTrue<F, P> & { readonly filters: AssumeFormulaTrue<W, P> }
    : AssumeFormulaTrue<F, P>

// Capture each branch once. Otherwise pipe instantiates every state accessor
// against a fresh generic input as well as the concrete plan.
export type PredicateResult<
  Input extends CoreQuery.Plan.Any, Predicate extends Expression.Any, Clause extends "where" | "having" = "where"
> =
  Input extends infer PlanValue extends CoreQuery.Plan.Any ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.DialectOf<Predicate>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Predicate>,
    Filtered<CoreQuery.AssumptionsOfPlan<PlanValue>,
      CoreQuery.ResultPredicate<CoreQuery.StatementOfPlan<PlanValue>, CoreQuery.MutationTargetOfPlan<PlanValue>, Predicate>
    >,
    CoreQuery.PlanRequirements<PlanValue> | CoreQuery.ExpressionRequirements<Predicate>
      | (CoreQuery.StatementOfPlan<PlanValue> extends "update" | "delete" ? { readonly writeWhere: Predicate } : never)
      | (Clause extends "where" ? {
          readonly where: FormulaOfPredicate<Predicate> extends TrueFormula ? "true" : "filtered"
          readonly equalities?: import("./row-count.js").EqualityKeys<Predicate>
        } : never)
      | (Clause extends "having" ? "localLockRestriction" | { readonly having: Predicate }
        : Exclude<CoreQuery.DependenciesOf<Predicate>, CoreQuery.ScopedNamesOfPlan<PlanValue>> extends never
          ? never : { readonly correlatedClause: Predicate }),
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    AssumeFactsTrue<CoreQuery.FactsOfPlan<PlanValue>,
      CoreQuery.ResultPredicate<CoreQuery.StatementOfPlan<PlanValue>, CoreQuery.MutationTargetOfPlan<PlanValue>, Predicate>
    >
  > : never

export interface PredicateModifier<Clause extends "where" | "having", Predicate extends Expression.Any> {
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: PredicateInputPlan<PlanValue, Clause, Predicate>
  ): NoInfer<PredicateResult<PlanValue, Predicate, Clause>>
}

export type WhereApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Predicate extends CoreQuery.PredicateInput>(
  predicate: Predicate
) => PredicateModifier<"where", DialectAsExpression<Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>

export type FromApi<EngineDialect extends string, MutationTable extends Table.AnyTable<string>> = <Source extends FromInput>(
  source: Source
) => FromPlan<MutationTable, ClauseSource<Source>, EngineDialect>

// Infer the plan from the input alone. Reusable joins can otherwise expand
// every possible binding while inferring a pipe callback. Check the whole
// input before distributing the result, including duplicates on one branch.
type JoinScope<
  Input extends CoreQuery.Plan.Any, Source extends CoreQuery.SourceLike, Dialect extends string,
  Predicate extends CoreQuery.PredicateInput,
  Available extends Record<string, import("../row-set.js").AnySource> = CoreQuery.AvailableOfPlan<Input>
> = Input & NoInfer<
  CoreQuery.StatementOfPlan<Input> extends ("select" | "update" | (Dialect extends "sqlite" ? never : "delete"))
    ? keyof Available extends never ? never
      : Extract<CoreQuery.SourceNameOf<Source>, CoreQuery.ScopedNamesOfPlan<Input>> extends never
        ? [JoinIssue<Predicate, JoinBindings<Available, Predicate>>] extends [never]
          ? DistinctSource<Input, Source> : never
        : never
    : never
>

export type JoinInputPlan<
  Input extends CoreQuery.Plan.Any, Source extends CoreQuery.SourceLike, Dialect extends string,
  Predicate extends CoreQuery.PredicateInput = never
> = JoinScope<Input, Source, Dialect, Predicate> &
  SourceRequirementConstraint<Input, Source> &
  SourceDialectConstraint<Source, Dialect> &
  // Avoid collecting local names when neither operand can contain an aggregate.
  ([Predicate] extends [CoreQuery.SimpleNonPgExpression] ? unknown
    : CoreQuery.NoGroupingAggregate<Predicate, CoreQuery.ScopedNamesOfPlan<Input> | CoreQuery.SourceNameOf<Source>>)

// A predicate can refer to the new source and correlated outer columns. Only
// validate dependencies bound here. Missing names remain outstanding.
type JoinBindings<Available extends Record<string, import("../row-set.js").AnySource>, Predicate> =
  Predicate extends Expression.Any ? Available[keyof Available & CoreQuery.DependenciesOf<Predicate>]["_boundTable"] : never

type JoinRequirements<PlanValue extends CoreQuery.Plan.Any, Source, On = never> =
  | CoreQuery.PlanRequirements<PlanValue>
  | CoreQuery.SourceRequirements<Source>
  | (CoreQuery.StatementOfPlan<PlanValue> extends "update" ? "joinedUpdate" | WriteSource<Source, On>
      : CoreQuery.StatementOfPlan<PlanValue> extends "delete" ? "joinedDelete" | WriteSource<Source, On> : never)

export type CrossJoinResult<PlanValue extends CoreQuery.Plan.Any, Source extends CoreQuery.SourceLike> =
  PlanValue extends unknown ? Source extends unknown ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.AddJoinRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, never, CoreQuery.SourceRequiredOf<Source>>,
    CoreQuery.AddAvailable<
      CoreQuery.AvailableOfPlan<PlanValue>,
      CoreQuery.SourceNameOf<Source>,
      "required",
      TrueFormula,
      Source extends { readonly kind: "lateral"; readonly columns: infer Columns }
        ? CoreQuery.LateralWitnessKeys<Columns, PlanValue> : ClausePresenceWitnessKeys<Source>,
      TableBinding<Source>
    >,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<Source>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue> | CoreQuery.SourceNameOf<Source>,
    CoreQuery.AddJoinRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, CoreQuery.SourceNameOf<Source>, never, CoreQuery.SourceRequiredOf<Source>>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    JoinRequirements<PlanValue, Source>,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>,
    CoreQuery.CheckPhysicalNamesOfPlan<PlanValue> | CheckPhysicalNames<Source>
  > : never : never

export type CrossJoinPlan<Dialect extends string, Source extends CoreQuery.SourceLike> =
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: JoinInputPlan<PlanValue, Source, Dialect>
  ) => NoInfer<CrossJoinResult<PlanValue, Source>>

export type CrossJoinApi<Dialect extends string> = <Source extends CoreQuery.SourceLike>(
  table: Source
) => CrossJoinPlan<Dialect, ClauseSource<Source>>

// Convert the predicate once at the clause boundary. The result can be named
// by composite consumers without carrying all six dialect parameters per join.
export type JoinResult<
  Input extends CoreQuery.Plan.Any,
  Kind extends QueryAst.JoinKind,
  Source extends CoreQuery.SourceLike,
  Predicate extends Expression.Any
> = Input extends infer PlanValue extends CoreQuery.Plan.Any
  ? Source extends unknown ? JoinBranch<PlanValue, Kind, Source, Predicate>["plan"] : never
  : never

// Look up the plan only after distributing over the input branches. Keeping
// the clause metadata together avoids eagerly expanding the full plan in pipe.
interface JoinBranch<
  PlanValue extends CoreQuery.Plan.Any,
  Kind extends QueryAst.JoinKind,
  Source extends CoreQuery.SourceLike,
  Predicate extends Expression.Any
> {
  readonly name: CoreQuery.SourceNameOf<Source>
  readonly required: CoreQuery.SourceRequiredOf<Source>
  readonly available: CoreQuery.AvailableOfPlan<PlanValue>
  readonly plan: CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.AddJoinRequired<CoreQuery.RequiredOfPlan<PlanValue>, this["available"], this["name"], Predicate, this["required"]>,
    CoreQuery.AvailableAfterJoin<
      this["available"],
      this["name"],
      Kind,
      Kind extends "inner" | "left"
        ? CoreQuery.ResultPredicate<CoreQuery.StatementOfPlan<PlanValue>, CoreQuery.MutationTargetOfPlan<PlanValue>, Predicate>
        : TrueFormula,
      ClausePresenceWitnessKeys<Source>,
      TableBinding<Source>
    >,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.SourceDialectOf<Source> | CoreQuery.DialectOf<Predicate>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    // An unresolved ON reference can be correlated to an outer query. Reserve
    // its name so a subsequent local join cannot accidentally satisfy it.
    CoreQuery.ScopedNamesOfPlan<PlanValue> | this["name"] | CoreQuery.DependenciesOf<Predicate>,
    CoreQuery.AddJoinRequired<CoreQuery.OutstandingOfPlan<PlanValue>, this["available"], this["name"], Predicate, this["required"]>,
    Kind extends "inner"
      ? AssumeFormulaTrue<CoreQuery.AssumptionsOfPlan<PlanValue>,
          CoreQuery.ResultPredicate<CoreQuery.StatementOfPlan<PlanValue>, CoreQuery.MutationTargetOfPlan<PlanValue>, Predicate>
        > & {
          readonly filters: Filters<CoreQuery.AssumptionsOfPlan<PlanValue>>
        }
      : Kind extends "right" | "full" ? Filters<CoreQuery.AssumptionsOfPlan<PlanValue>> : CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | CoreQuery.SourceRequirements<Source>
      | (CoreQuery.StatementOfPlan<PlanValue> extends "update" ? "joinedUpdate" | WriteSource<Source, Predicate>
          : CoreQuery.StatementOfPlan<PlanValue> extends "delete" ? "joinedDelete" | WriteSource<Source, Predicate> : never)
      | CoreQuery.ExpressionRequirements<Predicate>
      | Disconnected<Predicate, keyof this["available"], this["name"]>
      | (Kind extends "left" | "right" | "full" ? "localLockRestriction" : never)
      | (Kind extends "full" ? "fullJoin" : Kind extends "right" ? "rightJoin" : never),
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    Kind extends "inner"
      ? AssumeFactsTrue<CoreQuery.FactsOfPlan<PlanValue>,
          CoreQuery.ResultPredicate<CoreQuery.StatementOfPlan<PlanValue>, CoreQuery.MutationTargetOfPlan<PlanValue>, Predicate>
        >
      : Kind extends "right" | "full" ? FactsOfFormula<Filters<CoreQuery.AssumptionsOfPlan<PlanValue>>> : CoreQuery.FactsOfPlan<PlanValue>,
    CoreQuery.CheckPhysicalNamesOfPlan<PlanValue> | CheckPhysicalNames<Source>
  >
}

export type JoinPlan<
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
  plan: JoinInputPlan<PlanValue, Source, Dialect, Predicate> &
    (Extract<Kind, "right" | "full"> extends never ? unknown : [CoreQuery.SourceRequiredOf<Source>] extends [never] ? unknown : never)
) => NoInfer<JoinResult<PlanValue, Kind,
  // Resolve a lateral source against the input scope before the join can
  // extend it with NULLs. Ordinary tables already carry their witnesses.
  Source extends { readonly kind: "lateral"; readonly columns: infer Columns }
    ? Source & { readonly [ClauseTableTypeId]: CoreQuery.LateralWitnessKeys<Columns, PlanValue> }
    : Source,
  Predicate extends Expression.Any ? Predicate : DialectAsExpression<Predicate, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>>>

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
  on: Predicate & ([JoinIssue<Predicate, TableBinding<ClauseSource<Source>>>] extends [never] ? unknown : never)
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
  on: Predicate & ([JoinIssue<Predicate, TableBinding<ClauseSource<Source>>>] extends [never] ? unknown : never)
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
) => PredicateModifier<"having", DialectAsExpression<Predicate, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>

type MutationRequirement<Clause extends string, Statement> =
  Statement extends "update" | "delete"
    ? Clause extends "orderBy" ? "mysqlMutationOrder" : Clause extends "limit" ? "mysqlMutationLimit" : never
    : never

type PageSize<Value> = Value extends number ? Value
  : Value extends Expression.Any ? CoreQuery.AstOf<Value> extends { readonly kind: "literal"; readonly value: infer N extends number } ? N : number
  : number

type PageInput<Value, Dialect> = IntegerInRange<PageSize<Value>,
  Dialect extends "sqlite" | "standard" ? -9007199254740991 : 0, 9007199254740991> extends false ? never
  : Value extends Expression.Any ? CoreQuery.KindOf<Value> extends "scalar" ? unknown : never : unknown

type PageRequirement<Clause, Value> =
  | { readonly page: Clause; readonly size: PageSize<Value>; readonly variable: Value extends Expression.Any ? CoreQuery.DependenciesOf<Value> : never }
  | (Value extends Expression.Any ? CoreQuery.AstOf<Value> extends { readonly kind: "literal" | "parameter" } ? never : "computedPage" : never)
  | (IntegerInRange<PageSize<Value>, 0, 9007199254740991> extends true ? never : "sqliteNegativePage")

export type OrderingInputPlan<PlanValue extends CoreQuery.Plan.Any, Clause extends string, Dialect extends string> =
  PlanValue & (Clause extends "offset" ? RequireSelectStatement<PlanValue> : MutationOrderLimitSupported<PlanValue, Dialect>)

export type OrderingResult<PlanValue extends CoreQuery.Plan.Any, Clause extends "limit" | "offset" | "orderBy", Value extends Expression.Any, Direction extends CoreQuery.OrderDirection = CoreQuery.OrderDirection> =
  PlanValue extends unknown ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.AddExpressionRequired<CoreQuery.RequiredOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Value>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue> | CoreQuery.DialectOf<Value>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.AddExpressionRequired<CoreQuery.OutstandingOfPlan<PlanValue>, CoreQuery.AvailableOfPlan<PlanValue>, Value>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    (Clause extends "orderBy" ? import("./ordering.js").AppendOrder<CoreQuery.PlanRequirements<PlanValue>, Value, Direction>
      : CoreQuery.PlanRequirements<PlanValue>) | CoreQuery.ExpressionRequirements<Value> | MutationRequirement<Clause, CoreQuery.StatementOfPlan<PlanValue>>
      | (Clause extends "orderBy" ?
          (false extends PostgresSortable<Expression.DbTypeOf<Value>> ? "nonPostgresOrdering" : never)
          : PageRequirement<Clause, Value>)
      | (CoreQuery.KindOf<Value> extends "aggregate" | "window" ? "localLockRestriction" : never),
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  > : never

export type PageConstraint<P extends CoreQuery.Plan.Any, Clause extends string, Value extends Expression.Any> =
  Clause extends "orderBy" ? unknown :
    [Extract<CoreQuery.PlanRequirements<P>, { readonly page: Clause }> |
      Extract<CoreQuery.DependenciesOf<Value>, keyof CoreQuery.AvailableOfPlan<P>>] extends [never] ? unknown : never

export interface OrderingModifier<Clause extends "orderBy" | "limit" | "offset", Dialect extends string, Value extends Expression.Any, Direction extends CoreQuery.OrderDirection = CoreQuery.OrderDirection> {
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: OrderingInputPlan<PlanValue, Clause, Dialect> & PageConstraint<PlanValue, Clause, Value>
  ): NoInfer<OrderingResult<PlanValue, Clause, Value, Direction>>
}

export type OrderByApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.ExpressionInput, Direction extends CoreQuery.OrderDirection = "asc">(
    value: Value,
    direction?: Direction
  ) => OrderingModifier<"orderBy", EngineDialect, DialectAsExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>, Direction>

type LockOptions =
  | { readonly nowait?: boolean; readonly skipLocked?: false }
  | { readonly nowait?: false; readonly skipLocked?: boolean }

export type WithPlanRequirements<PlanValue extends CoreQuery.Plan.Any, Requirement extends CoreQuery.PlanRequirement> =
  PlanValue extends unknown ? CoreQuery.QueryPlan<
    CoreQuery.SelectionOfPlan<PlanValue>,
    CoreQuery.RequiredOfPlan<PlanValue>,
    CoreQuery.AvailableOfPlan<PlanValue>,
    CoreQuery.PlanDialectOf<PlanValue>,
    CoreQuery.GroupedOfBranch<PlanValue>,
    CoreQuery.ScopedNamesOfPlan<PlanValue>,
    CoreQuery.OutstandingOfPlan<PlanValue>,
    CoreQuery.AssumptionsOfPlan<PlanValue>,
    CoreQuery.PlanRequirements<PlanValue> | Requirement,
    CoreQuery.StatementOfPlan<PlanValue>,
    CoreQuery.MutationTargetOfPlan<PlanValue>,
    CoreQuery.InsertSourceStateOfPlan<PlanValue>,
    CoreQuery.FactsOfPlan<PlanValue>
  > : never

export type LockInputPlan<PlanValue extends CoreQuery.Plan.Any, Dialect extends string, Mode extends string> =
  PlanValue & ("localLock" extends CoreQuery.PlanRequirements<PlanValue> ? never : unknown) & (Mode extends "update" | "share"
    ? CoreQuery.StatementOfPlan<PlanValue> extends "select" ? unknown : never
    : Mode extends MutationLockModeForStatement<CoreQuery.StatementOfPlan<PlanValue>, Dialect> ? unknown : never)

export interface LockModifier<Dialect extends string, Mode extends string> {
  <PlanValue extends CoreQuery.Plan.Any>(
    plan: LockInputPlan<PlanValue, Dialect, Mode>
  ): WithPlanRequirements<PlanValue, "localLock" | (Mode extends "update" | "share"
    ? "locking" | "rowLocking" | "localRowLock" | CoreQuery.SelectionLockRestriction<CoreQuery.SelectionOfPlan<PlanValue>>
    : "mysqlMutationModifier")>
}

export interface LockApi<Dialect extends string> {
  (mode: "update" | "share", options?: LockOptions): LockModifier<Dialect, "update" | "share">
  <Mode extends MutationLockModeForStatement<"update" | "delete", Dialect>>(
    mode: Mode,
    options?: LockOptions
  ): LockModifier<Dialect, Mode>
}

export type LimitApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value & PageInput<NoInfer<Value>, EngineDialect>
  ) => OrderingModifier<"limit", EngineDialect, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>

export type OffsetApi<
  EngineDialect extends string,
  ProfileTextDb extends Expression.DbType.Any,
  ProfileNumericDb extends Expression.DbType.Any,
  ProfileBoolDb extends Expression.DbType.Any,
  ProfileTimestampDb extends Expression.DbType.Any,
  ProfileNullDb extends Expression.DbType.Any
> = <Value extends CoreQuery.NumericExpressionInput>(
    value: Value & PageInput<NoInfer<Value>, EngineDialect>
  ) => OrderingModifier<"offset", EngineDialect, DialectAsNumericExpression<Value, EngineDialect, ProfileTextDb, ProfileNumericDb, ProfileBoolDb, ProfileTimestampDb, ProfileNullDb>>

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
