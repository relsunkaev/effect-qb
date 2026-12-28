import { pipeArguments, type Pipeable } from "effect/Pipeable"

import * as RowSet from "./row-set.js"
import {
  type CompletePlan,
  type CteSource,
  type DerivedSelectionOf,
  type DerivedSource,
  type LateralSource,
  type Plan,
  makeExpression,
  currentRequiredList,
  type ResultRow,
  type SelectionOfPlan
} from "./query/plan.js"
import * as ExpressionAst from "./expression-ast.js"
import { withJsonPathAccess } from "./json/path-access.js"
import { setProjectionPath } from "./projections.js"
import { inheritProjection, projectionColumns } from "./projection-model.js"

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
  dialect?: Dialect
): DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], ResultRow<PlanValue>, Dialect> => {
  const selection: Record<string, unknown> = {}
  for (const projection of projectionColumns(plan)) {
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
      columnName: projection.alias
    } satisfies ExpressionAst.ColumnNode<Alias, string>)
    setProjectionPath(selection, projection.path, withJsonPathAccess(inheritProjection(column, projection)))
  }
  return selection as DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], ResultRow<PlanValue>, Dialect>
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
  const columns = reboundedColumns(plan, alias)
  return {
    ...DerivedProto,
    ...columns,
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
    name: alias,
    baseName: alias,
    dialect: plan[RowSet.TypeId].dialect,
    plan,
    required: currentRequiredList(plan[RowSet.TypeId].required),
    columns
  } as unknown as LateralSource<PlanValue, Alias>
}
