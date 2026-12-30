import { mergeDialect } from "../coercion/dialect.js"
import { isDomain } from "../datatypes/guards.js"
import type * as Ast from "../expression-ast.js"
import { runtimeSchemaForDbType } from "../runtime/schema.js"
import * as Scalar from "../scalar.js"
import type { SafeSqlIdentifierPathInput } from "../table-options.js"
import type { AstBackedExpression, MergeAggregationTuple } from "./dsl-expression-types.js"
import { isExpressionValue } from "./dsl-runtime.js"
import { assertExtract, type ExtractInput } from "./extract.js"
import * as Query from "./plan.js"
import type { SupportedDialect } from "./requirements.js"

type Inputs = readonly Query.ExpressionInput[]
type Arg<D extends SupportedDialect, V> = V extends Scalar.Any ? V
  : AstBackedExpression<V, Scalar.DbType.Any, V extends null ? "always" : "never", D, "scalar", never, Ast.LiteralNode<V>>
type Args<D extends SupportedDialect, Values extends Inputs> = {
  readonly [K in keyof Values]: Arg<D, Values[K]>
}

const temporal = {
  current_date: "currentDate", current_time: "currentTime", current_timestamp: "currentTimestamp",
  localtime: "localTime", localtimestamp: "localTimestamp", now: "now"
} as const
type TimeFunctions = {
  postgres: typeof import("../../postgres/function/temporal.js")
  mysql: typeof import("../../mysql/function/temporal.js")
  sqlite: typeof import("../../sqlite/function/temporal.js")
}
type Types = {
  postgres: typeof import("../../postgres/datatypes/index.js").postgresDatatypes
  mysql: typeof import("../../mysql/datatypes/index.js").mysqlDatatypes
  sqlite: typeof import("../../sqlite/datatypes/index.js").sqliteDatatypes
}
type ExtractDb = {
  postgres: ReturnType<Types["postgres"]["numeric"]>
  mysql: ReturnType<Types["mysql"]["bigint"]>
  sqlite: ReturnType<Types["sqlite"]["integer"]>
}

type Base<Db> = Db extends { readonly base: infer Inner } ? Base<Inner> : Db
type PgCaseInput<X> = X extends string | null ? true : X extends Scalar.Any
  ? Base<Scalar.DbTypeOf<X>> extends { readonly family: "text" | "null" | "range" | "multirange" } ? true : false
  : false

type CaseName<D> = "lower" | "upper" | (D extends "postgres" ? "pg_catalog.lower" | "pg_catalog.upper" : never)

type InvalidCall<D extends SupportedDialect, N extends string, V extends Inputs> =
  N extends keyof typeof temporal ? V extends readonly [] ? never : true
    : N extends "array" ? true
    : N extends "extract" ? [ExtractInput<D, V>] extends [never] ? true : never
    : N extends CaseName<D>
      ? V extends readonly [infer X] ? D extends "postgres" ? false extends PgCaseInput<X> ? true : never : never : true
    : N extends (D extends "postgres" ? "nextval" | "pg_catalog.nextval" | "uuid_generate_v4" : never) ? true
    : never

type ResultDb<D extends SupportedDialect, N extends string, A extends readonly Scalar.Any[]> =
  N extends keyof typeof temporal ? Scalar.DbTypeOf<ReturnType<TimeFunctions[D][typeof temporal[N]]>>
    : N extends "extract" ? ExtractDb[D]
    : N extends CaseName<D>
      ? Base<Scalar.DbTypeOf<A[0]>> extends { readonly family: "range" | "multirange" }
        ? Scalar.DbType.Any : ReturnType<Types[D]["text"]>
    : Scalar.DbType.Any

type Nullability<D extends SupportedDialect, N extends string, A extends readonly Scalar.Any[]> =
  N extends keyof typeof temporal ? "never"
    : N extends "extract" ? D extends "postgres" ? Scalar.NullabilityOf<A[1]> :
      Scalar.NullabilityOf<A[1]> extends "always" ? "always" : "maybe"
    : N extends CaseName<D>
      ? Base<Scalar.DbTypeOf<A[0]>> extends { readonly family: "range" | "multirange" } ? "maybe" : Scalar.NullabilityOf<A[0]>
    : "maybe"

interface Signature<
  D extends SupportedDialect, N extends string, V extends Inputs,
  A extends readonly Scalar.Any[] = Args<D, V>, Db extends Scalar.DbType.Any = ResultDb<D, N, A>
> extends AstBackedExpression<
  Scalar.DbType.Any extends Db ? unknown : Scalar.RuntimeOfDbType<Db>, Db, Nullability<D, N, A>,
  D, MergeAggregationTuple<A>, Query.TupleDependencies<A>,
  Ast.FunctionCallNode<N, A> & { readonly readOnly: Scalar.DbType.Any extends Db ? false : true }
> {}

export interface FunctionResult<D extends SupportedDialect, N extends string, V extends Inputs>
  extends Signature<D, N, V> {}

/** A union of names or operands must be valid on every branch. */
export type CallArguments<D extends SupportedDialect, Name extends string, V extends Inputs> =
  V & (Exclude<Query.DialectOf<Extract<V[number], Scalar.Any>>, "standard" | D> |
    (V extends Inputs ? InvalidCall<D, Lowercase<Name>, V> : never) extends never ? unknown : never)

export interface FunctionCallApi<D extends SupportedDialect> {
  <const Name extends string, const V extends Inputs>(
    name: Name & SafeSqlIdentifierPathInput<Name>,
    ...args: CallArguments<D, Name, V>
  ): FunctionResult<D, Lowercase<Name>, V>
}

type Implementation = {
  readonly dialect: SupportedDialect
  readonly literal: (value: Query.LiteralValue) => Scalar.Any
  readonly time: TimeFunctions[SupportedDialect]
  readonly extract: () => Scalar.DbType.Any
  readonly text: () => Scalar.DbType.Any
}

const arity = (name: string, args: readonly unknown[], expected: number) => {
  if (args.length !== expected) throw new TypeError(`${name} requires ${expected} argument(s)`)
}

/** Only recognized routines can claim a result codec or read-only behavior. */
export const functionCall = (engine: Implementation, name: string, values: Inputs): Scalar.Any & { readonly [Ast.TypeId]: Ast.FunctionCallNode } => {
  if (!/^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i.test(name)) throw new TypeError("Invalid SQL function name")
  const key = name.toLowerCase()
  if (key === "array") throw new TypeError("ARRAY constructors require PostgreSQL")
  if (Object.hasOwn(temporal, key)) {
    arity(key, values, 0)
    return engine.time[temporal[key as keyof typeof temporal]]()
  }
  const args = values.map(value => isExpressionValue(value) ? value : engine.literal(value))
  const dialect = mergeDialect(engine.dialect, ...args.map(value => value[Scalar.TypeId].dialect))
  let dbType: Scalar.DbType.Any | undefined
  let nullability: Scalar.Nullability = "maybe"
  if (key === "extract") {
    arity(key, args, 2)
    const source = args[1]!
    assertExtract(engine.dialect, args[0]!, source)
    dbType = engine.extract()
    const nullable = source[Scalar.TypeId].nullability
    if (dialect === "postgres" || nullable === "always") nullability = nullable
    name = key
  } else if (key === "lower" || key === "upper" ||
    dialect === "postgres" && (key === "pg_catalog.lower" || key === "pg_catalog.upper")) {
    arity(key, args, 1)
    const state = args[0]![Scalar.TypeId]
    let base = state.dbType
    while (isDomain(base)) base = base.base
    // PostgreSQL overloads these names for ranges. An empty or unbounded
    // range may yield NULL, and its endpoint need not be text.
    if (dialect !== "postgres" || base.family === "text" || base.family === "null") {
      dbType = engine.text()
      nullability = state.nullability
    } else if (base.family !== "range" && base.family !== "multirange") {
      throw new TypeError(`${key} requires a character string or range`)
    }
  }
  return Query.makeExpression({
    runtime: undefined,
    dbType: dbType ?? { dialect, kind: "unknown", runtime: "unknown" },
    runtimeSchema: dbType && runtimeSchemaForDbType(dbType),
    nullability, dialect, kind: Query.mergeAggregationManyRuntime(args),
    dependencies: Query.mergeManyDependencies(args)
  }, { kind: "function", name, readOnly: !!dbType, args })
}
