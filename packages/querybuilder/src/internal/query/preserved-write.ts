import type * as Schema from "effect/Schema"
import type { WithStoredJson } from "../json/storage.js"
import type * as Scalar from "../scalar.js"
import type * as Table from "../table.js"
import * as Ast from "./ast.js"
import type * as Query from "./plan.js"

declare const written: unique symbol

/** Type-only metadata for single-row inline assignments. */
export interface Write<T extends Table.AnyTable, V> {
  readonly [written]: readonly [T, V]
}

export const preserved: unique symbol = Symbol.for("effect-qb/PreservedWrite")
// A custom codec can normalize a value even when both sides are strings.
// Retain this distinction through modifiers and column binding.
export type MappedWrite<Db> = Db & { readonly __effect_qb_mapped_write__?: true }
export type WithColumnCodec<Db extends Scalar.DbType.Any, Codec extends Schema.Top> =
  MappedWrite<WithStoredJson<Db, Schema.Codec.Encoded<Codec>, Schema.Schema.Type<Codec>>>

export const isPreserved = (plan: Query.Plan.Any): boolean => preserved in plan[Ast.TypeId]
