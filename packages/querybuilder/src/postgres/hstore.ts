import * as Schema from "effect/Schema"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { qualify, type Qualified } from "./internal/schema-identifier.js"
import { type as Type } from "../standard/type.js"
import type { PgType, Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { type as Pg, type DefinedType } from "./type.js"

/** A present key can have a null value. A missing key has no property. */
export type Entries = Readonly<Record<string, string | null>>

const validText = (value: unknown): value is string =>
  typeof value === "string" && value.isWellFormed() && !value.includes("\0")

const isEntries = (value: unknown): value is Entries => {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return (prototype === Object.prototype || prototype === null) &&
    Object.entries(value).every(([key, item]) => validText(key) && (item === null || validText(item)))
}

const entries = Schema.declare<Entries>(isEntries, { title: "PostgreSQL hstore" })
const quote = (value: string) => '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"'

const mapping = {
  // Quote even the string "NULL". Only unquoted NULL denotes a null entry.
  toDriver(value: unknown) {
    if (!isEntries(value)) throw new TypeError("Expected PostgreSQL hstore entries")
    return Object.entries(value).map(([key, item]) =>
      quote(key) + "=>" + (item === null ? "NULL" : quote(item))
    ).join(",")
  },
  // PostgreSQL's lossless cast preserves both string and null entries. Keep
  // hstore inside the query so its operators still see the native type.
  selectSql: (sql: string) => `(${sql})::pg_catalog.jsonb`
}

type Store<S extends string> = DefinedType<Qualified<S, "hstore">, typeof entries>
type Text = ReturnType<typeof Type.text>
type Bool = ReturnType<typeof Pg.bool>
type Operator<S extends string, Op extends string, Right extends PgType, Result extends PgType> =
  Routine<readonly [Store<S>, Right], Result, Op extends "->" ? "maybe" : "propagate", false, true, Op, S>

export interface Hstore<S extends string> {
  readonly type: () => Store<S>
  readonly column: Store<S>["column"]
  /** Missing keys and null entries both return SQL NULL. */
  readonly get: Operator<S, "->", Text, Text>
  /** A key with a null entry still exists. */
  readonly hasKey: Operator<S, "?", Text, Bool>
  readonly contains: Operator<S, "@>", Store<S>, Bool>
  /** A key on the right replaces the same key on the left. */
  readonly merge: Operator<S, "||", Store<S>, Store<S>>
  readonly remove: Operator<S, "-", Text, Store<S>>
}

/** Qualify the type and all operators for an hstore installation outside the search path. */
export function make(): Hstore<"">
export function make<S extends string>(schema: NonEmptyStringInput<S>): Hstore<S>
export function make<S extends string = "">(schema?: S) {
  const store = Pg.define({
    name: qualify(schema, "hstore"),
    extension: "hstore",
    schema: entries,
    driverValueMapping: mapping
  })
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "hstore",
    readOnly: true,
    nullability: "propagate",
    left: store
  } as const
  const text = Type.text()
  return {
    type: () => store,
    column: () => store.column(),
    get: binary({ ...common, operator: "->", right: text, result: text, nullability: "maybe" }),
    hasKey: binary({ ...common, operator: "?", right: text, result: Pg.bool() }),
    contains: binary({ ...common, operator: "@>", right: store, result: Pg.bool() }),
    merge: binary({ ...common, operator: "||", right: store, result: store }),
    remove: binary({ ...common, operator: "-", right: text, result: store })
  }
}

export const { type, column, get, hasKey, contains, merge, remove } = make()
