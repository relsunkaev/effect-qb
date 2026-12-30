import type { BranchConstraint } from "./coercion/branch.js"
import type { OperandCompatibilityError } from "./coercion/errors.js"
import type { PostgresSortable } from "./datatypes/capabilities.js"
import type * as Expression from "./scalar.js"

type BaseDbType<Db extends Expression.DbType.Any> =
  Db extends Expression.DbType.Domain<any, infer Base extends Expression.DbType.Any, any>
    ? BaseDbType<Base>
    : Db

export type OrderedInput<
  Value extends Expression.Any,
  Dialect extends string,
  Operator extends string
> = BaseDbType<Expression.DbTypeOf<Value>> extends infer Db extends Expression.DbType.Any
  ? Db extends { readonly traits: { readonly ordered: true } }
    ? Db extends { readonly dialect: "postgres" }
      ? false extends PostgresSortable<Db>
        ? OperandCompatibilityError<Operator, Db, Db, Dialect, "a sortable PostgreSQL type">
        : Value
      : Value
    : OperandCompatibilityError<Operator, Db, Db, Dialect, "an ordered db type">
  : never

export type CaseConversionInput<
  Value,
  Db extends Expression.DbType.Any,
  Dialect extends string,
  Operator extends string
> = BaseDbType<Db> extends infer Base extends Expression.DbType.Any
  ? Base extends { readonly family: "text" }
    ? Value
    : Dialect extends "mysql" | "sqlite"
      ? Base extends { readonly family: "uuid" }
        ? Value
        : OperandCompatibilityError<Operator, Base, Base, Dialect, "a character string db type">
      : OperandCompatibilityError<Operator, Base, Base, Dialect, "a character string db type">
  : never

export type CoalesceConstraint<
  Values extends readonly Expression.Any[],
  Dialect extends string
> = BranchConstraint<Values[number], Dialect>
