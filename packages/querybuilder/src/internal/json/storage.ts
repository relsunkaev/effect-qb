import type * as Expression from "../scalar.js"

declare const StoredShape: unique symbol

/** Associates a JSON database type with its encoded representation. */
export interface StoredJson<Encoded> {
  readonly [StoredShape]: Encoded
}

/** Schema encoding belongs to a whole JSON value, not to a SQL path result. */
export type WithStoredJson<Db extends Expression.DbType.Any, Encoded> =
  Db extends Expression.DbType.Json<any, any>
    ? WithoutStoredJson<Db> & StoredJson<Encoded>
    : Db

export type WithoutStoredJson<Db extends Expression.DbType.Any> =
  Db extends StoredJson<unknown> ? Omit<Db, typeof StoredShape> : Db

export type StoredOf<Value extends Expression.Any> =
  Expression.DbTypeOf<Value> extends StoredJson<infer Encoded>
    ? Encoded | (Expression.NullabilityOf<Value> extends "never" ? never : null)
    : Expression.RuntimeOf<Value>

/** The encoded JSON value, without SQL nullability added by a column wrapper. */
export type StoredJsonValueOf<Value extends Expression.Any> =
  Expression.DbTypeOf<Value> extends StoredJson<infer Encoded>
    ? Encoded
    : Expression.RuntimeOf<Value>
