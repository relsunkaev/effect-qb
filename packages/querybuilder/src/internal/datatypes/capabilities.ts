import type * as Expression from "../scalar.js"
import { isArray, isComposite, isDomain } from "./guards.js"
import { postgresNonComparableKinds } from "./matrix.js"

// PostgreSQL 16 has separate operators, hash equality and btree ordering.
// For instance, xid hashes without sorting and box has a < operator without
// a default operator class. Arrays and composites delegate to their members.
const noInequality = [...postgresNonComparableKinds, "cid", "line", "xid"] as const
const noGrouping = [...postgresNonComparableKinds, "box", "circle", "line", "lseg", "path"] as const
const noSorting = [...noGrouping, "cid", "xid"] as const

type Supports<Db, Unsupported extends string> = 0 extends (1 & Db) ? true
  : Db extends { readonly base: infer Base } ? Supports<Base, Unsupported>
  : Db extends { readonly element: infer Item } ? Supports<Item, Unsupported>
  : Db extends { readonly fields: infer Fields } ? Supports<Fields[keyof Fields], Unsupported>
  : Db extends { readonly kind: Unsupported } ? false : true

export type PostgresSortable<Db> = Supports<Db, typeof noSorting[number]>
export type PostgresGroupable<Db> = Supports<Db, typeof noGrouping[number]>
export type PostgresInequality<Db> =
  Db extends { readonly element: unknown } | { readonly fields: unknown }
    ? PostgresSortable<Db> : Supports<Db, typeof noInequality[number]>

const supports = (db: Expression.DbType.Any, unsupported: readonly string[]): boolean =>
  isDomain(db) ? supports(db.base, unsupported)
  : isArray(db) ? supports(db.element, unsupported)
  : isComposite(db) ? Object.values(db.fields).every(field => supports(field, unsupported))
  : !unsupported.includes(db.kind)

export const postgresGroupable = (db: Expression.DbType.Any): boolean => supports(db, noGrouping)
export const postgresSortable = (db: Expression.DbType.Any): boolean => supports(db, noSorting)

export const assertInequality = (db: Expression.DbType.Any): void => {
  if (db.dialect === "mysql" || db.dialect === "sqlite") return
  if (!supports(db, isArray(db) || isComposite(db) ? noSorting : noInequality)) {
    throw new TypeError(`PostgreSQL does not support inequality comparisons on ${db.kind}`)
  }
}

type Descriptor<Value> =
  Value extends { readonly [Expression.TypeId]: { readonly dbType: infer Db } } ? Db : never

type RequiresSort<Value> = false extends PostgresSortable<Descriptor<Value>> ? "nonPostgresOrdering" : never

type Ordered<Terms> = Terms extends readonly { readonly value: unknown }[]
  ? RequiresSort<Terms[number]["value"]> : never

/** Window partitioning needs a sort even for hashable transaction IDs. */
export type PostgresNodeRequirements<Node> =
  Node extends { readonly kind: "window"; readonly partitionBy: readonly unknown[]; readonly orderBy: unknown }
    ? RequiresSort<Node["partitionBy"][number]> | Ordered<Node["orderBy"]>
    : Node extends { readonly modifiers: infer Modifiers }
      ? (Modifiers extends { readonly orderBy: infer Terms } ? Ordered<Terms> : never)
        | (Modifiers extends { readonly distinct: true }
            ? Node extends { readonly value: infer Value } ? RequiresSort<Value>
              : Node extends { readonly args: readonly (infer Value)[] } ? RequiresSort<Value> : never
            : never)
    : Node extends { readonly withinGroup: string; readonly args: readonly [...unknown[], infer Value] }
      ? RequiresSort<Value> : never
