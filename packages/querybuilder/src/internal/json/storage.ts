import type * as Expression from "../scalar.js"

export declare const StoredShape: unique symbol

/** The value SQL contributes to JSON before any whole-column decoding. */
export interface StoredJson<Encoded> {
  readonly [StoredShape]: Encoded
}

/** Keep ordinary SQL witnesses unchanged when the codec is an identity. */
export type WithStoredJson<Db extends Expression.DbType.Any, Encoded, Decoded = Encoded> =
  Db extends Expression.DbType.Json<any, any> ? WithoutStoredJson<Db> & StoredJson<Encoded> :
    [Encoded, Decoded] extends [Decoded, Encoded] ? Db : WithoutStoredJson<Db> & StoredJson<Encoded>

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
