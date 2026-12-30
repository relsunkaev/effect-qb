import type * as Schema from "effect/Schema"
import * as Ast from "../../internal/expression-ast.js"
import type { AstBackedExpression } from "../../internal/query/dsl-expression-types.js"
import { makeExpression } from "../../internal/query/plan.js"
import * as Scalar from "../../internal/scalar.js"
import type { PgType } from "./routine.js"

type Parameter<Db extends PgType, Value> =
  AstBackedExpression<Value, Db, "never", "postgres", "scalar", never, Ast.LiteralNode<Value>>

export type Literal<Db extends PgType, Value> =
  AstBackedExpression<Value, Db, "never", "postgres", "scalar", never, Ast.CastNode<Parameter<Db, Value>, Db>>

/** Bind with the extension's codec, then type the parameter even when used alone. */
export const literal = <Db extends PgType & { readonly codec: Schema.Top }, Value>(
  dbType: Db, value: Value
): Literal<Db, Value> => {
  const state = {
    runtime: value, dbType, runtimeSchema: dbType.codec, driverValueMapping: dbType.driverValueMapping,
    dialect: "postgres", kind: "scalar", nullability: "never"
  } as const
  const input = makeExpression(state, { kind: "literal", value })
  return makeExpression(state, { kind: "cast", value: input, target: dbType })
}

/** Keep the original expression and its shared type witness immutable. */
export const withMetadata = <Value extends Scalar.Any & { readonly [Ast.TypeId]: Ast.Any }, Extra extends object>(
  value: Value, extra: Extra
): AstBackedExpression<
  Scalar.RuntimeOf<Value>, Scalar.DbTypeOf<Value> & Extra, Scalar.NullabilityOf<Value>,
  Value[typeof Scalar.TypeId]["dialect"], Scalar.KindOf<Value>, Scalar.DependenciesOf<Value>, Value[typeof Ast.TypeId]
> => {
  const state = value[Scalar.TypeId]
  return makeExpression({ ...state, dbType: { ...state.dbType, ...extra } }, value[Ast.TypeId])
}
