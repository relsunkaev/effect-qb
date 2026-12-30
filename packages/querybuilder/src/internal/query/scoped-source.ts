import type * as Ast from "../expression-ast.js"
import type { WithJsonPathAccess } from "../json/path-access.js"
import type * as Expression from "../scalar.js"
import type * as RowSet from "../row-set.js"
import type * as Table from "../table.js"
import type { EffectCte } from "./cte-types.js"
import type { SourceLike, Plan, PlanRequirements } from "./plan.js"
import { visitQuery } from "./visitor.js"

// Paths carry their original root. Rebuild them after attaching the owner.
type OwnedColumn<Field extends Expression.Any> =
  Expression.DbTypeOf<Field> extends Expression.DbType.Json<any, any>
    ? WithJsonPathAccess<{
      [K in keyof Field as Field[K] extends { readonly [Ast.TypeId]: Ast.JsonAccessNode } ? never : K]: Field[K]
    }>
    : Field

type Owned<Fields, Owner extends symbol> =
  Fields extends Expression.Any ? OwnedColumn<Fields & { readonly [Ast.TypeId]: { readonly owner: Owner } }>
    : { [K in keyof Fields]: Owned<Fields[K], Owner> }

type Columns<S> = S extends { readonly columns: infer Fields } ? Fields
  : S extends { readonly [RowSet.TypeId]: { readonly selection: infer Fields } } ? Fields : {}

/** A unique symbol distinguishes otherwise identical tables, projections and write CTEs. */
export type Scoped<S, Owner extends symbol> = {
  [K in keyof S]: K extends "columns" | keyof Columns<S> ? Owned<S[K], Owner>
    : K extends typeof RowSet.TypeId ? S[K] & { readonly selection: Owned<Columns<S>, Owner> }
    : S[K]
} & { readonly __effect_qb_owner__: Owner }

/** SQL aliases and projection nodes are unchanged. Physical table tokens are type-only. Projections retain node identity. */
export const scoped = <S extends SourceLike | EffectCte<Plan.Any, string>, const Owner extends symbol>(
  source: S & (S extends { readonly [Table.TypeId]: { readonly kind: "schema" | "alias" | "view" } } |
    { readonly kind: "derived" | "lateral" | "cte" | "values" | "unnest" | "tableFunction" } ? unknown : never),
  _owner: Owner & (symbol extends Owner ? never : unknown)
): Scoped<S, Owner> => source as unknown as Scoped<S, Owner>

/** Reject the free SQL identifiers accepted by column(). DDL has its own local column rules. */
export const requireBoundColumns = <P extends Plan.Any>(
  plan: P & ("unqualifiedColumn" extends PlanRequirements<NoInfer<P>> ? never : unknown)
): P => {
  visitQuery(plan, {
    expression(scope, _, node) {
      if (scope.ast.kind !== "createTable" && node.kind === "column" && node.tableName === "") {
        throw new TypeError(`Expected a bound column for '${node.columnName}'`)
      }
    }
  })
  return plan
}
