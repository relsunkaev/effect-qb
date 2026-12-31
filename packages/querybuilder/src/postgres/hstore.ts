import * as Schema from "effect/Schema"
import { type IdentifierInput, qualify, type Qualified } from "./internal/schema-identifier.js"
import { standardDatatypes as Type } from "../standard/datatypes/index.js"
import * as Ast from "../internal/expression-ast.js"
import type { IsUnion } from "../internal/query/dsl-source-types.js"
import type { AstBackedExpression } from "../internal/query/dsl-expression-types.js"
import { makeExpression } from "../internal/query/plan.js"
import * as Scalar from "../internal/scalar.js"
import { literal, type Literal } from "./internal/extension-expression.js"
import type { Inputs, PgType, Routine, RoutineExpression } from "./internal/routine.js"
import { binary } from "./operator.js"
import { define as defineType, type DefinedType } from "./type.js"
import { postgresDatatypes as Pg } from "./datatypes/index.js"

// Consumers can export inferred calls from this entry point alone.
export type { DbType } from "../internal/scalar.js"
export type { RoutineExpression }
export type { DefinedTypeBase } from "./type.js"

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

const entries = /*#__PURE__*/ Schema.declare<Entries>(isEntries, { title: "PostgreSQL hstore" })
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

type Store<S extends string> = DefinedType<Qualified<S, "hstore">, typeof entries, "hstore">
type Text = ReturnType<typeof Type.text>
type Bool = ReturnType<typeof Pg.bool>
type Operator<S extends string, Op extends string, Right extends PgType, Result extends PgType> =
  Routine<readonly [Store<S>, Right], Result, Op extends "->" ? "maybe" : "propagate", false, true, Op, S, "hstore">

// A structural object can hide undeclared properties. Only the explicit
// entry list proves a closed key set. Later entries overwrite earlier ones.
type Pair = readonly [string, string | null]
type Fields<Pairs extends readonly Pair[], Result extends Entries = {}> =
  number extends Pairs["length"] ? Entries
    : Pairs extends readonly [...infer Rest extends readonly Pair[], infer P extends Pair]
      ? {} extends Record<P[0], never> ? Entries : true extends IsUnion<P[0]> ? Entries
        : Fields<Rest, P[0] extends keyof Result ? Result : Result & { readonly [K in P[0]]: P[1] }>
      : { readonly [K in keyof Result]: Result[K] }
declare const Keys: unique symbol
interface Closed<Map> { readonly [Keys]: Map }
export type MapLiteral<S extends string, Map> = Literal<Store<S>, Map> & Closed<Map>
type Call = Scalar.Any & { readonly [Ast.TypeId]: Ast.Any }
export type Output<E extends Call, Value> = AstBackedExpression<
  NonNullable<Value>, Scalar.DbTypeOf<E>,
  [Value] extends [null] ? "always" : null extends Value ? "maybe" : "never",
  "postgres", Scalar.KindOf<E>, Scalar.DependenciesOf<E>, E[typeof Ast.TypeId]
>
export type Changed<E extends Call, Map> = Output<E, Map> & Closed<Map>
type Refine<E extends Call, Op extends string, Left, Right> =
  Left extends Closed<infer L> ? string extends keyof L ? E
    : Op extends "||"
      ? Right extends Closed<infer R> ? string extends keyof R ? E : Changed<E, Omit<L, keyof R> & R> : E
      : Right extends string ? {} extends Record<Right, never> ? E
        : Op extends "-" ? Changed<E, Omit<L, Right>>
        : Op extends "?" ? Output<E, Right extends keyof L ? true : false>
        : Output<E, Right extends keyof L ? L[Right] : null>
      : E
  : E
type Tracked<S extends string, Op extends string, Right extends PgType, Result extends PgType,
  Args extends readonly PgType[] = readonly [Store<S>, Right]> =
  <const Values extends readonly unknown[]>(...args: Values & Inputs<Args, false>) =>
    Refine<RoutineExpression<Values, Result, Op extends "->" ? "maybe" : "propagate", false, true, Op, S, Args, "hstore">,
      Op, Values[0], Values[1]>

// Carry only immutable, literal-only maps. A column, dynamic SQL key or
// ordinary object always uses PostgreSQL's conservative operator contract.
const closed = new WeakMap<object, Entries>()
const remember = <E extends Scalar.Any, Map extends Entries>(expr: E, fields: Map) => {
  closed.set(expr, fields)
  return expr as E & Closed<Map>
}
const track = <S extends string, Op extends string, Right extends PgType, Result extends PgType>(
  op: Op, call: Operator<S, Op, Right, Result>
): Tracked<S, Op, Right, Result> => {
  const run = (...args: Inputs<readonly [Store<S>, Right], false>) => {
    const result = call<typeof args>(...args)
    const [left, key] = args
    const fields = typeof left === "object" && left !== null ? closed.get(left) : undefined
    if (!fields) return result
    if (op === "||") {
      const extra = typeof key === "object" && key !== null ? closed.get(key) : undefined
      return extra ? remember(result, { ...fields, ...extra }) : result
    }
    if (typeof key !== "string") return result
    if (op === "-") {
      const next = { ...fields }
      delete next[key]
      return remember(result, next)
    }
    const present = Object.hasOwn(fields, key)
    const value = op === "?" ? present : present ? fields[key] : null
    return makeExpression({
      ...result[Scalar.TypeId],
      nullability: value == null ? "always" : "never",
      runtimeSchema: value == null ? undefined : Schema.Literal(value)
    }, result[Ast.TypeId])
  }
  return run as Tracked<S, Op, Right, Result>
}

export interface Hstore<S extends string> {
  readonly type: () => Store<S>
  readonly column: Store<S>["column"]
  /** Create an immutable hstore with a known, closed set of entries. */
  readonly fromEntries: <const Pairs extends readonly Pair[]>(
    ...pairs: Pairs
  ) => MapLiteral<S, Fields<Pairs>>
  /** Missing keys and null entries both return SQL NULL. */
  readonly get: Tracked<S, "->", Text, Text>
  /** A key with a null entry still exists. */
  readonly hasKey: Tracked<S, "?", Text, Bool>
  readonly contains: Operator<S, "@>", Store<S>, Bool>
  /** A key on the right replaces the same key on the left. */
  readonly merge: Tracked<S, "||", Store<S>, Store<S>>
  readonly remove: Tracked<S, "-", Text, Store<S>>
}

const witness = <S extends string = "">(schema?: IdentifierInput<S>): Store<S> =>
  defineType({
    name: qualify(schema, "hstore"),
    extension: "hstore",
    schema: entries,
    driverValueMapping: mapping
  })

const entriesFor = <S extends string>(store: Store<S>): Hstore<S>["fromEntries"] =>
  function fromEntries<const Pairs extends readonly Pair[]>(...pairs: Pairs) {
    if (pairs.some(pair => !Array.isArray(pair) || pair.length !== 2 || !validText(pair[0]) ||
        (pair[1] !== null && !validText(pair[1])))) throw new TypeError("Expected PostgreSQL hstore entries")
    const fields = Object.freeze(Object.fromEntries(pairs)) as Fields<Pairs>
    return remember(literal(store, fields), fields)
  }

const operators = <S extends string>(store: Store<S>, schema?: IdentifierInput<S>) => {
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "hstore",
    readOnly: true,
    nullability: "propagate",
    left: store
  } as const
  const text = Type.text()
  return {
    get: () => track("->", binary({ ...common, operator: "->", right: text, result: text, nullability: "maybe" })),
    hasKey: () => track("?", binary({ ...common, operator: "?", right: text, result: Pg.bool() })),
    contains: () => binary({ ...common, operator: "@>", right: store, result: Pg.bool() }),
    merge: () => track("||", binary({ ...common, operator: "||", right: store, result: store })),
    remove: () => track("-", binary({ ...common, operator: "-", right: text, result: store }))
  }
}

/** Qualify the type and all operators for an hstore installation outside the search path. */
export function make(): Hstore<"">
export function make<S extends string>(schema: IdentifierInput<S>): Hstore<S>
export function make<S extends string = "">(schema?: IdentifierInput<S>): Hstore<S> {
  const store = witness<S>(schema)
  const ops = operators<S>(store, schema)
  return {
    type: () => store,
    column: () => store.column(),
    fromEntries: entriesFor<S>(store),
    get: ops.get(),
    hasKey: ops.hasKey(),
    contains: ops.contains(),
    merge: ops.merge(),
    remove: ops.remove()
  }
}

const store = /*#__PURE__*/ witness()
const ops = /*#__PURE__*/ operators<"">(store)

export const type: Hstore<"">["type"] = () => store
export const column: Hstore<"">["column"] = () => store.column()
export const fromEntries = /*#__PURE__*/ entriesFor<"">(store)
export const get: Hstore<"">["get"] = /*#__PURE__*/ ops.get()
export const hasKey: Hstore<"">["hasKey"] = /*#__PURE__*/ ops.hasKey()
export const contains: Hstore<"">["contains"] = /*#__PURE__*/ ops.contains()
export const merge: Hstore<"">["merge"] = /*#__PURE__*/ ops.merge()
export const remove: Hstore<"">["remove"] = /*#__PURE__*/ ops.remove()
