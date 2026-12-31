import * as Schema from "effect/Schema"
import { BoundColumnTypeId, type AnyBoundColumn } from "../column-state.js"
import * as Ast from "../expression-ast.js"
import type { StoredJson } from "../json/storage.js"
import * as Scalar from "../scalar.js"
import * as Table from "../table-state.js"
import type { AstBackedExpression } from "./dsl-expression-types.js"
import type { ReturningInputPlan, ReturningResult, ReturningSelection, ReturningShape, WithPlanRequirements } from "./dsl-selection-types.js"
import * as Query from "./plan.js"
import { preserved, type Write } from "./preserved-write.js"
import { returning } from "./selection.js"

type Primitive<Kind> = Kind extends "int" | "int2" | "int4" | "integer" | "smallint" ? number
  : Kind extends "text" | "varchar" ? string
  : Kind extends "boolean" | "bool" ? boolean
  : never

type Assigned<V> = V extends { readonly [Ast.TypeId]: Ast.LiteralNode<infer Value> } ? Value : V

type Narrow<C extends AnyBoundColumn, V, Value = Assigned<V>,
  Kind = Scalar.DbTypeOf<C>["kind"], Family = Primitive<Kind>> =
  0 extends (1 & Value) ? C
    : [Family] extends [never] ? C
    : "__effect_qb_mapped_write__" extends keyof Scalar.DbTypeOf<C> ? C
    : Scalar.DbTypeOf<C> extends StoredJson<unknown> ? C
    : [Value] extends [Family | null] ? AstBackedExpression<
        NonNullable<Value>, Scalar.DbTypeOf<C>,
        [Value] extends [null] ? "always" : null extends Value ? "maybe" : "never",
        Scalar.DbTypeOf<C>["dialect"], "scalar", Scalar.DependenciesOf<C>, C[typeof Ast.TypeId]
      > & { readonly __effect_qb_column_input__: C } : C

type ProjectColumn<C extends AnyBoundColumn, Target extends Table.AnyTable, Values,
  Binding extends C[typeof BoundColumnTypeId] = C[typeof BoundColumnTypeId],
  T extends Target[typeof Table.TypeId] = Target[typeof Table.TypeId],
  K extends string = Binding["columnName"]> =
  string extends T["name"] | Binding["tableName"] | K | keyof Values ? C
  : true extends C["metadata"]["generated"] ? C
  : Binding extends { readonly tableName: T["name"]; readonly baseTableName: T["baseName"]; readonly schemaName?: T["schemaName"] }
    ? K extends keyof Values ? {} extends Pick<Values, K> ? C : Narrow<C, Values[K]> : C
    : C

type Project<S, Target extends Table.AnyTable, Values> =
  S extends AnyBoundColumn ? ProjectColumn<S, Target, Values>
    : S extends Scalar.Any ? S : { [K in keyof S]: Project<S[K], Target, Values> }

type Result<P extends Query.Plan.Any, S extends Query.SelectionShape> =
  P extends unknown ? "localConflict" extends Query.PlanRequirements<P> ? ReturningResult<P, S>
    : Query.MutationTargetOfPlan<P> extends Write<infer T, infer V>
      ? V extends unknown
        ? Project<S, T, V> extends infer Fields extends Query.SelectionShape
          ? WithPlanRequirements<ReturningResult<P, Fields>, "localPreserved"> : never
        : never
      : ReturningResult<P, S>
    : never

type Input<P extends Query.Plan.Any> = ReturningInputPlan<P> &
  (Query.StatementOfPlan<P> extends "insert" | "update" ? unknown : never)

export interface ReturningPreserved<S extends Query.SelectionShape> {
  <P extends Query.Plan.Any>(plan: Input<P>): Result<P, S>
}

const matches = (kind: string, value: unknown): value is string | boolean | number | null => {
  switch (kind) {
    case "int": case "int2": case "int4": case "integer": case "smallint":
      return value === null || typeof value === "number"
    case "text": case "varchar":
      return value === null || typeof value === "string"
    case "boolean": case "bool":
      return value === null || typeof value === "boolean"
    default: return false
  }
}

const project = (selection: Query.SelectionShape, target: Table.AnyTable, assignments: Map<string, Scalar.Any>): Query.SelectionShape => {
  if (!(Scalar.TypeId in selection)) return Object.freeze(Object.fromEntries(
    Object.entries(selection).map(([name, field]) => [name, project(field, target, assignments)])
  ))
  if (!(BoundColumnTypeId in selection)) return selection
  const column = selection as AnyBoundColumn
  const binding = column[BoundColumnTypeId]
  const table = target[Table.TypeId]
  if (column.metadata.generated || binding.tableName !== table.name ||
      binding.baseTableName !== table.baseName || binding.schemaName !== table.schemaName) return selection
  const input = assignments.get(binding.columnName) as (Scalar.Any & { readonly [Ast.TypeId]: Ast.Any }) | undefined
  const node = input?.[Ast.TypeId]
  if (node?.kind !== "literal" || node.encodingFailure) return selection
  const state = column[Scalar.TypeId]
  const value = node.value
  if (!matches(state.dbType.kind, value)) return selection
  if (state.runtimeSchema?.ast.encoding || state.driverValueMapping) return selection
  const expression = Query.makeExpression({
    ...state, nullability: value === null ? "always" : "never",
    runtimeSchema: value === null ? undefined : Schema.Literal(value)
  }, column[Ast.TypeId])
  return Object.defineProperty(expression, "__effect_qb_column_input__", { value: column })
}

/**
 * Assert that returned integer, boolean and text literals survive storage
 * and triggers unchanged. Decoding verifies the assignments. Use returning()
 * for writes that may rewrite values or use a transforming codec.
 *
 * Computed, generated and omitted columns, INSERT sources and conflict
 * paths keep their ordinary output types. Attach conflicts before RETURNING.
 */
export const returningPreserved = <const S extends object>(
  selection: ReturningSelection<S>
): ReturningPreserved<ReturningShape<S>> => {
  const attach = returning<S>(selection) as (plan: Query.Plan.Any) => Query.Plan.Any
  return ((plan: Query.Plan.Any) => {
    const ast = Query.getAst(plan)
    if (ast.kind !== "insert" && ast.kind !== "update") throw new TypeError("Expected INSERT or UPDATE")
    const result = attach(plan)
    if (ast.conflict || ast.insertSource || (ast.targets?.length ?? 0) > 1 ||
        Query.getQueryState(plan).insertSource === "missing") return result
    const target = (ast.into ?? ast.target)!.source as Table.AnyTable
    const assignments = new Map((ast.values ?? ast.set ?? []).map(entry => [entry.columnName, entry.value]))
    const select = project(Query.getAst(result).select, target, assignments)
    const next = Query.updatePlan(result, { ast: { select }, additionalRequired: [] })
    Object.assign(Query.getAst(next), { [preserved]: true })
    return next
  }) as ReturningPreserved<ReturningShape<S>>
}
