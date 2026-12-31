import * as Expression from "../scalar.js"
import * as Table from "../table-state.js"
import type { ConflictArbitersOf, IsUnion } from "./dsl-source-types.js"
import type { PredicateInput } from "./plan.js"
import type { ColumnList } from "../table-options.js"

export const owner: unique symbol = Symbol.for("effect-qb/ConflictOwner")
type Reference<T> = {
  readonly table: T
  readonly name: string | undefined
  readonly columns?: ColumnList
  readonly predicate?: Table.DdlExpressionLike
  readonly external?: true
}
type Owned<T, Name extends string | undefined = undefined> = {
  readonly [owner]: Reference<T> & { readonly name: Name }
}

type Arbiter<T extends Table.AnyTable> = ConflictArbitersOf<Table.AnyTable, T>
type KnownName<K> = K extends { readonly name?: infer N extends string }
  ? string extends N ? never : true extends IsUnion<N> ? never : N : never
type NamedConstraint<T extends Table.AnyTable> =
  KnownName<Extract<Arbiter<T>, { readonly constraint: true; readonly scope: "unconditional" }>>
type NamedIndex<T extends Table.AnyTable> =
  Extract<Arbiter<T>, { readonly constraint: false; readonly scope: "unconditional" } |
    { readonly constraint: false; readonly scope: "partial"; readonly predicate: PredicateInput }>

type MissingName<T, Name, Kind> = T extends Table.AnyTable
  ? Exclude<Name, Kind extends "constraint" ? NamedConstraint<T> : KnownName<NamedIndex<T>>> : never
type Shared<T, Name, Kind> = [MissingName<T, Name, Kind>] extends [never] ? unknown : never

export interface ConflictConstraint<T, Name extends string> extends Owned<T, Name> { readonly constraint: Name }

/** Select an immediate primary or unique constraint declared on this table. */
export const conflictConstraint = <T extends Table.AnyTable, const Name extends NamedConstraint<NoInfer<T>>>(
  table: T, constraint: Name & NoInfer<Shared<T, Name, "constraint">>
): ConflictConstraint<T, Name> => {
  const keys = table[Table.TypeId].conflictArbiters
  if (!keys.some(k => k.name === constraint && k.constraint && k.scope === "unconditional")) {
    throw new TypeError("Expected a declared, non-deferrable primary or unique constraint")
  }
  return { [owner]: { table, name: constraint }, constraint }
}

type PredicateOf<K> = K extends { readonly predicate: infer P } ? P : undefined

export interface ConflictIndex<T extends Table.AnyTable, Name extends string> extends Owned<T, Name> {
  readonly index: Name
  readonly columns: Extract<NamedIndex<T>, { readonly name?: Name }>["columns"]
  readonly where: PredicateOf<Extract<NamedIndex<T>, { readonly name?: Name }>>
}

/** Reuse the final column keys and the exact predicate of a declared unique index. */
export const conflictIndex = <T extends Table.AnyTable, const Name extends KnownName<NamedIndex<NoInfer<T>>>>(
  table: T, index: Name & NoInfer<Shared<T, Name, "index">>
): ConflictIndex<T, Name> => {
  const key = table[Table.TypeId].conflictArbiters.find(k => k.name === index && !k.constraint)
  if (!key) throw new TypeError("Expected a declared unique index with column keys")
  const predicate = key.predicate
  if (key.scope === "partial" && (!predicate || !(Expression.TypeId in predicate))) {
    throw new TypeError("A partial conflict index requires a typed predicate")
  }
  const columns = Object.freeze([...key.columns] as const)
  return {
    [owner]: { table, name: index, columns, predicate }, index, columns, where: predicate
  } as unknown as ConflictIndex<T, Name>
}

export interface ExternalConflictIndex<T, Columns, Predicate> extends Owned<T> {
  readonly external: true
  readonly columns: Columns
  readonly where: Predicate
}

/** Assert that the database manages a matching partial index outside this declaration. */
export const externalConflictIndex = <
  T extends Table.AnyTable,
  const Columns extends ColumnList,
  Predicate extends PredicateInput
>(
  table: T, columns: Columns & readonly (keyof T[typeof Table.TypeId]["fields"] & string)[], where: Predicate
): ExternalConflictIndex<T, Columns, Predicate> =>
  ({ [owner]: { table, name: undefined, external: true }, external: true, columns, where })

export const referenceOf = (input: object): Reference<Table.AnyTable> | undefined =>
  (input as { readonly [owner]?: Reference<Table.AnyTable> })[owner]
