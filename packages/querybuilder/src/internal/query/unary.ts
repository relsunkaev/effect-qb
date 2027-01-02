import { postgresSortable } from "../datatypes/capabilities.js"
import type { UnaryNode } from "../expression-ast.js"
import * as Scalar from "../scalar.js"
import type { AstBackedExpression } from "./dsl-expression-types.js"
import { makeExpression, type DialectOf } from "./plan.js"

/** A NULL test always returns a Boolean, even for an absent outer-join source. */
export const nullTest = <
  Kind extends "isNull" | "isNotNull", Value extends Scalar.Any, Db extends Scalar.DbType.Any
>(kind: Kind, value: Value, dbType: Db): AstBackedExpression<
  boolean, Db, "never", DialectOf<Value>, Scalar.KindOf<Value>, Scalar.DependenciesOf<Value>, UnaryNode<Kind, Value>
> => {
  const source = value[Scalar.TypeId]
  return makeExpression({
    runtime: true, dbType, nullability: "never", dialect: source.dialect,
    kind: source.kind, dependencies: source.dependencies
  }, { kind, value })
}

export const changeCase = <
  Kind extends "upper" | "lower", Value extends Scalar.Any, Db extends Scalar.DbType.Any, Dialect extends string
>(kind: Kind, value: Value, profile: { readonly textDb: Db; readonly dialect: Dialect }): AstBackedExpression<
  string, Db, Scalar.NullabilityOf<Value>, Dialect, Scalar.KindOf<Value>, Scalar.DependenciesOf<Value>, UnaryNode<Kind, Value>
> => {
  const source = value[Scalar.TypeId]
  return makeExpression({
    runtime: "", dbType: profile.textDb, nullability: source.nullability, dialect: profile.dialect,
    kind: source.kind, dependencies: source.dependencies
  }, { kind, value })
}

export const assertAggregateInput = (input: Scalar.Any): void => {
  if (input[Scalar.TypeId].kind === "window") throw new TypeError("An aggregate cannot contain a window function")
}

export const extremum = <Kind extends "min" | "max", Value extends Scalar.AggregateInput>(
  kind: Kind, value: Value
): AstBackedExpression<
  Scalar.RuntimeOf<Value>, Scalar.DbTypeOf<Value>, "maybe", DialectOf<Value>, "aggregate",
  Scalar.DependenciesOf<Value>, UnaryNode<Kind, Value>
> => {
  assertAggregateInput(value)
  const source = value[Scalar.TypeId]
  if (source.dbType.dialect === "postgres" && !postgresSortable(source.dbType)) {
    throw new TypeError(`PostgreSQL does not support ${kind} on ${source.dbType.kind}`)
  }
  return makeExpression({
    runtime: undefined as Scalar.RuntimeOf<Value>, dbType: source.dbType, nullability: "maybe",
    dialect: source.dialect, kind: "aggregate", dependencies: source.dependencies
  }, { kind, value })
}
