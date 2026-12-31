import { pipeArguments, type Pipeable } from "effect/Pipeable"

import type * as Cte from "./query/cte-types.js"
import { recursiveRestrictions } from "./query/recursive-step.js"
import { RecursiveId, RecursiveRestrictions } from "./query/ast.js"
import type { SupportedDialect } from "./query/requirements.js"
import type { SetOperationResult } from "./query/dsl-selection-types.js"
import type { LiteralStringInput } from "./table-options.js"
import * as RowSet from "./row-set.js"
import {
  type CompletePlan,
  type CteSource,
  type DerivedSelectionOf,
  type DerivedSource,
  type NormalizeDialect,
  type PlanDialectOf,
  type SetCompatiblePlan,
  type LateralSource,
  type Plan,
  makeExpression,
  getAst,
  currentRequiredList,
  type ProjectionRow,
  type SelectionOfPlan
} from "./query/plan.js"
import type * as ExpressionAst from "./expression-ast.js"
import { withJsonPathAccess } from "./json/path-access.js"
import { setProjectionPath } from "./projections.js"
import { inheritProjection, projectionColumns, projectionScope } from "./projection-model.js"
import { LateralScopeId } from "./implication-runtime.js"

const DerivedProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  }
}

export const reboundedColumns = <
  PlanValue extends Plan.Any,
  Alias extends string,
  Dialect extends string = never
>(
  plan: PlanValue,
  alias: Alias,
  dialect?: Dialect,
  physical?: Pick<ExpressionAst.ColumnNode, "baseTableName" | "schemaName" | "casing">
): DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], ProjectionRow<PlanValue>, Dialect> => {
  const selection: Record<string, unknown> = {}
  for (const [index, projection] of projectionColumns(plan).entries()) {
    if (projection.presence) continue
    const column = makeExpression({
      runtime: undefined as never,
      dbType: projection.dbType,
      runtimeSchema: projection.codec,
      driverValueMapping: projection.driverValueMapping,
      nullability: projection.nullability,
      dialect: dialect ?? projection.dialect,
      kind: "scalar",
      dependencies: {
        [alias]: true
      } as Record<Alias, true>
    }, {
      kind: "column",
      tableName: alias,
      columnName: projection.alias,
      ...physical
    } satisfies ExpressionAst.ColumnNode<Alias, string>)
    setProjectionPath(selection, projection.path, withJsonPathAccess(inheritProjection(column, plan, index)))
  }
  return selection as DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], ProjectionRow<PlanValue>, Dialect>
}

export const makeDerivedSource = <
  PlanValue extends Plan.Any,
  Alias extends string
>(
  plan: CompletePlan<PlanValue>,
  alias: Alias
): DerivedSource<PlanValue, Alias> => {
  const columns = reboundedColumns(plan, alias)
  return {
    ...DerivedProto,
    ...columns,
    kind: "derived",
    name: alias,
    baseName: alias,
    dialect: plan[RowSet.TypeId].dialect,
    plan,
    required: undefined,
    columns
  } as unknown as DerivedSource<PlanValue, Alias>
}

export const makeCteSource = <
  PlanValue extends Plan.Any,
  Alias extends string
>(
  plan: CompletePlan<PlanValue>,
  alias: Alias,
  recursive = false
): CteSource<PlanValue, Alias> => {
  const statement = getAst(plan)
  const write = statement.kind === "insert" || statement.kind === "update" || statement.kind === "delete"
  if (!write && statement.kind !== "select" && statement.kind !== "set") {
    throw new TypeError("A CTE requires SELECT, a set expression, INSERT, UPDATE or DELETE")
  }
  const columns = reboundedColumns(plan, alias)
  return {
    ...DerivedProto,
    ...columns,
    ...(write && !Object.keys(columns).length ? { effectOnly: true } : {}),
    kind: "cte",
    name: alias,
    baseName: alias,
    dialect: plan[RowSet.TypeId].dialect,
    plan,
    recursive,
    required: undefined,
    columns
  } as unknown as CteSource<PlanValue, Alias>
}

// A seed literal describes the first row. Later iterations can produce other
// values of the same shape, including inside nested selections.
type RecursiveRow<Value> = Value extends number ? number
  : Value extends string ? string
  : Value extends boolean ? boolean
  : Value extends bigint ? bigint
  : Value extends object ? { readonly [K in keyof Value]: RecursiveRow<Value[K]> }
  : Value

// Infer both projections before comparing the widened rows. Checking either
// direction in isolation makes the checker expand a generic plan's entire AST.
type CompatibleStep<Seed extends Plan.Any, Step extends Plan.Any> =
  NormalizeDialect<PlanDialectOf<Seed> | PlanDialectOf<Step>> extends SupportedDialect | "standard"
    ? [RecursiveRow<ProjectionRow<Step>>, RecursiveRow<ProjectionRow<Seed>>] extends
        [RecursiveRow<ProjectionRow<Seed>>, RecursiveRow<ProjectionRow<Step>>] ? unknown : never
    : never

export interface RecursiveCteApi<Dialect extends string> {
  <Alias extends string>(alias: LiteralStringInput<Alias>):
    <P extends Plan.Any>(plan: Cte.Body<P>) => NoInfer<Cte.Definition<P, Alias>>
  <P extends Plan.Any, Alias extends string>(plan: Cte.Body<P>, alias: LiteralStringInput<Alias>):
    NoInfer<Cte.Definition<P, Alias>>
  /** The step may reference the recursive result only inside this definition. */
  <Seed extends Plan.Any, Alias extends string, Step extends Plan.Any>(
    seed: Seed & NoInfer<[Seed] extends [SetCompatiblePlan<Seed, Dialect>] ? unknown : never>,
    alias: LiteralStringInput<Alias>,
    step: (self: NoInfer<CteSource<Seed, Alias, RecursiveRow<ProjectionRow<Seed>>> & { readonly __effect_qb_recursive__: true }>) =>
      Step & NoInfer<[Step] extends [SetCompatiblePlan<Step, Dialect>]
        ? CompatibleStep<Seed, Step> & Cte.StepConstraint<Seed, Step, Alias> : never>
  ): CteSource<SetOperationResult<Seed, Step, never, "union", true>, Alias> & {
    readonly __effect_qb_definition__: true
    readonly __effect_qb_unavailable__: Cte.Unavailable<Seed, Step>
  }
}

export const recursiveCte = <Dialect extends string>(
  buildSet: (kind: "union", all: boolean, left: Plan.Any, right: Plan.Any) => CompletePlan<Plan.Any>
): RecursiveCteApi<Dialect> => {
  const define = (
    plan: CompletePlan<Plan.Any> | string,
    alias?: string,
    step?: (self: CteSource<Plan.Any, string>) => Plan.Any
  ) => {
    if (typeof plan === "string") return (value: CompletePlan<Plan.Any>) => makeCteSource(value, plan, true)
    if (!step) return makeCteSource(plan, alias!, true)
    const token = Symbol(alias)
    const self = Object.assign(makeCteSource(plan, alias!), { [RecursiveId]: token })
    const term = step(self)
    const combined = buildSet("union", true, plan, term)
    return Object.assign(makeCteSource(combined, alias!, true), {
      [RecursiveId]: token,
      [RecursiveRestrictions]: recursiveRestrictions(plan, term, combined, token)
    })
  }
  return define as unknown as RecursiveCteApi<Dialect>
}

export const makeLateralSource = <
  PlanValue extends Plan.Any,
  Alias extends string
>(
  plan: PlanValue,
  alias: Alias
): LateralSource<PlanValue, Alias> => {
  const columns = reboundedColumns(plan, alias)
  return {
    ...DerivedProto,
    ...columns,
    kind: "lateral",
    [LateralScopeId]: projectionScope,
    name: alias,
    baseName: alias,
    dialect: plan[RowSet.TypeId].dialect,
    plan,
    required: currentRequiredList(plan[RowSet.TypeId].required),
    columns
  } as unknown as LateralSource<PlanValue, Alias>
}
