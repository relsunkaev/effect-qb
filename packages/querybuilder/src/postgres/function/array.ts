import * as Schema from "effect/Schema"
import { branchDescriptor, type BranchConstraint, type PromotedBranch } from "../../internal/coercion/branch.js"
import { mergeDialect } from "../../internal/coercion/dialect.js"
import type * as Ast from "../../internal/expression-ast.js"
import type { AstBackedExpression, DialectExpressionArray, MergeAggregationTuple } from "../../internal/query/dsl-expression-types.js"
import { isExpressionValue } from "../../internal/query/dsl-runtime.js"
import { makeDialectLiteral } from "../../internal/query/literal.js"
import * as Query from "../../internal/query/plan.js"
import { runtimeSchemaForDbType } from "../../internal/runtime/schema.js"
import * as Scalar from "../../internal/scalar.js"
import { profile, type BoolDb, type NullDb, type NumericDb, type TextDb, type TimestampDb } from "../internal/profile.js"

export type ArrayValues = readonly [Query.ExpressionInput, ...Query.ExpressionInput[]]
type Inputs<V extends ArrayValues> = DialectExpressionArray<V, "postgres", TextDb, NumericDb, BoolDb, TimestampDb, NullDb>
export type ArrayConstraint<V extends ArrayValues> =
  Exclude<Query.DialectOf<Inputs<V>[number]>, "standard" | "postgres"> extends never
    ? BranchConstraint<Inputs<V>[number], "postgres"> : never

// PostgreSQL defaults an array of untyped NULLs to text[]. Numbers are
// explicitly typed when rendered, so a fractional value cannot be lost.
type Common<Db extends Scalar.DbType.Any> = [Exclude<Db, { readonly family: "null" }>] extends [never]
  ? TextDb : PromotedBranch<Exclude<Db, { readonly family: "null" }>>
type Item<A extends Scalar.Any, Db extends Scalar.DbType.Any> = Scalar.RuntimeOfDbType<Db> |
  (Scalar.NullabilityOf<A> extends "never" ? [Scalar.DependenciesOf<A>] extends [never] ? never : null : null)

interface ArrayResult<A extends readonly Scalar.Any[], Db extends Scalar.DbType.Any = Common<Scalar.DbTypeOf<A[number]>>>
  extends AstBackedExpression<
    readonly Item<A[number], Db>[], Scalar.DbType.Array<"postgres", Db, `${Db["kind"]}[]`>, "never", "postgres",
    MergeAggregationTuple<A>, Query.TupleDependencies<A>, Ast.FunctionCallNode<"array", A> & { readonly readOnly: true }
  > {}

export interface ArrayExpression<V extends ArrayValues> extends ArrayResult<Inputs<V>> {}

export const arrayExpression = (values: readonly Query.ExpressionInput[]): Scalar.Any => {
  if (values.length === 0) throw new TypeError("ARRAY requires at least one element")
  const args = values.map(value => isExpressionValue(value) ? value : makeDialectLiteral(profile, value))
  const dialect = mergeDialect("postgres", ...args.map(arg => arg[Scalar.TypeId].dialect))
  const element = branchDescriptor(args, dialect) ?? profile.textDb
  const nullable = args.some(arg => arg[Scalar.TypeId].nullability !== "never" ||
    Object.keys(arg[Scalar.TypeId].dependencies).length !== 0)
  const item = runtimeSchemaForDbType(element) ?? Schema.Unknown
  const dbType = { dialect, kind: `${element.kind}[]`, element }
  return Query.makeExpression({
    runtime: undefined, dbType, runtimeSchema: Schema.Array(nullable ? Schema.NullOr(item) : item),
    dialect, nullability: "never", kind: Query.mergeAggregationManyRuntime(args), dependencies: Query.mergeManyDependencies(args)
  }, { kind: "function", name: "array", args, readOnly: true })
}
