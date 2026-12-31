import * as Schema from "effect/Schema"
import { standardDatatypes as Type } from "../standard/datatypes/index.js"
import * as Scalar from "../internal/scalar.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { withMetadata } from "./internal/extension-expression.js"
import { custom } from "./column.js"
import { define, type Inputs, type PgType, type Routine, type RoutineExpression } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { postgresDatatypes as Pg } from "./datatypes/index.js"

// Consumers can export inferred calls from this entry point alone.
export type { DbType } from "../internal/scalar.js"
export type { RoutineExpression }

// PostgreSQL parses and canonicalizes both textual representations on input.
type Vector = ReturnType<typeof Pg.tsvector> & { readonly exactStringEquality: false }
type Query = ReturnType<typeof Pg.tsquery> & { readonly exactStringEquality: false }
// Decode text at the driver boundary. Search operators and indexes still
// receive native values even if the driver lacks their binary codecs.
const driverValueMapping = { selectSql: projectText }
const vector: Vector = { .../*#__PURE__*/ Pg.tsvector(), exactStringEquality: false, driverValueMapping }
const query: Query = { .../*#__PURE__*/ Pg.tsquery(), exactStringEquality: false, driverValueMapping }

/** Stores PostgreSQL's serialized tsvector. Use toVector to parse a document. */
export const vectorColumn = (): ReturnType<typeof custom<typeof Schema.String, Vector>> => custom(Schema.String, vector)
/** Stores PostgreSQL's serialized tsquery, useful for saved searches. */
export const queryColumn = (): ReturnType<typeof custom<typeof Schema.String, Query>> => custom(Schema.String, query)

type Search<Args extends readonly PgType[], Result extends PgType, Name extends string> =
  Routine<Args, Result, "propagate", false, true, Name, "", string, string, "immutable">
type Parse = readonly [ReturnType<typeof Pg.regconfig>, ReturnType<typeof Type.text>]
type Match = readonly [Vector, Query]
type Score = ReturnType<typeof Pg.float4>

// Use the same unqualified built-in names as PostgreSQL's pg_get_expr so
// introspecting a generated search column does not produce a migration.
const common = { readOnly: true, nullability: "propagate", volatility: "immutable" } as const
const parse = { ...common, parameters: [/*#__PURE__*/ Pg.regconfig(), /*#__PURE__*/ Type.text()], returns: query } as const
const score = { ...common, parameters: [vector, query], returns: /*#__PURE__*/ Pg.float4() } as const

/** Parse a document using an explicit text search configuration. */
export const toVector: Search<Parse, Vector, "to_tsvector"> =
  /*#__PURE__*/ (() => define({ ...parse, name: "to_tsvector", returns: vector }))()
/** Require all non-stop words, ignoring punctuation. */
export const plainQuery: Search<Parse, Query, "plainto_tsquery"> =
  /*#__PURE__*/ (() => define({ ...parse, name: "plainto_tsquery" }))()
/** Match words in sequence, accounting for stop words between them. */
export const phraseQuery: Search<Parse, Query, "phraseto_tsquery"> =
  /*#__PURE__*/ (() => define({ ...parse, name: "phraseto_tsquery" }))()
/** Parse search-box input with quotes, OR and minus signs. */
export const webSearchQuery: Search<Parse, Query, "websearch_to_tsquery"> =
  /*#__PURE__*/ (() => define({ ...parse, name: "websearch_to_tsquery" }))()
/** Parse PostgreSQL query syntax. Malformed input raises a database error. */
export const toQuery: Search<Parse, Query, "to_tsquery"> =
  /*#__PURE__*/ (() => define({ ...parse, name: "to_tsquery" }))()

export const matches: Search<Match, ReturnType<typeof Pg.bool>, "@@"> =
  /*#__PURE__*/ (() => binary({ ...common, operator: "@@", left: vector, right: query, result: Pg.bool() }))()
export const rank: Search<Match, Score, "ts_rank"> = /*#__PURE__*/ (() => define({ ...score, name: "ts_rank" }))()
/** Cover density ranking uses the positions stored in the vector. */
export const rankCd: Search<Match, Score, "ts_rank_cd"> = /*#__PURE__*/ (() => define({ ...score, name: "ts_rank_cd" }))()

declare const SerializedType: unique symbol
/** Canonical PostgreSQL output, distinct from unparsed document text. */
export type Serialized<Kind extends "tsvector" | "tsquery", Config extends string> =
  string & { readonly [SerializedType]: readonly [Kind, Config] }

type Configured<Db extends Vector | Query, Config extends string> = Db & {
  readonly textSearchConfig: Config
  readonly codec: Schema.Codec<Serialized<Db["kind"], Config>, Serialized<Db["kind"], Config>>
}
type SearchColumn<Db extends Vector | Query, C extends string, D extends Configured<Db, C> = Configured<Db, C>> =
  ReturnType<typeof custom<D["codec"], D>>

type Document = Inputs<Parse, false>[1]
type RawDocument<Input> = [Extract<
  Input extends Scalar.Any ? Scalar.RuntimeOf<Input> : Input, { readonly [SerializedType]: unknown }
>] extends [never] ? unknown : never
type Parser<C extends string, Db extends Vector | Query, Name extends string> =
  <const Input extends Document>(text: Input & RawDocument<NoInfer<Input>>) =>
    RoutineExpression<readonly [C, Input], Configured<Db, C>, "propagate", false, true, Name, "", Parse, string, string, "immutable">

type Operand<C extends string> = null | {
  readonly [Scalar.TypeId]: { readonly dbType: { readonly textSearchConfig: C } }
}
type Compare<C extends string, Db extends PgType, Name extends string> =
  <const Values extends readonly unknown[]>(
    ...values: Values & Inputs<Match, false> & readonly [Operand<C>, Operand<C>]
  ) => RoutineExpression<Values, Db, "propagate", false, true, Name, "", Match, string, string, "immutable">

export interface Configuration<C extends string> {
  readonly vectorColumn: () => SearchColumn<Vector, C>
  readonly queryColumn: () => SearchColumn<Query, C>
  readonly toVector: Parser<C, Vector, "to_tsvector">
  readonly plainQuery: Parser<C, Query, "plainto_tsquery">
  readonly phraseQuery: Parser<C, Query, "phraseto_tsquery">
  readonly webSearchQuery: Parser<C, Query, "websearch_to_tsquery">
  readonly toQuery: Parser<C, Query, "to_tsquery">
  readonly matches: Compare<C, ReturnType<typeof Pg.bool>, "@@">
  readonly rank: Compare<C, Score, "ts_rank">
  readonly rankCd: Compare<C, Score, "ts_rank_cd">
}

/**
 * Link a stored search column, parsers and ranking to one regconfig name.
 * PostgreSQL does not store a configuration in a tsvector. A column here
 * declares how it is maintained. Use the ordinary functions for mixed searches.
 */
export const config = <const C extends string>(name: NonEmptyStringInput<C>): Configuration<C> => {
  if (typeof name !== "string" || !name.length || name.includes("\0")) throw new TypeError("Invalid text search configuration")
  const metadata = <Kind extends "tsvector" | "tsquery">() => ({
    textSearchConfig: name as C,
    codec: Schema.declare<Serialized<Kind, C>>((value: unknown): value is Serialized<Kind, C> => typeof value === "string")
  })
  const terms = metadata<"tsvector">()
  const parsed = metadata<"tsquery">()
  const parser = <Db extends Vector | Query, N extends string>(
    fn: Search<Parse, Db, N>, extra: ReturnType<typeof metadata<Db["kind"]>>
  ) => ((text: Document) => withMetadata(fn(name, text), extra)) as Parser<C, Db, N>
  const compare = <Db extends PgType, N extends string>(fn: Search<Match, Db, N>) =>
    ((...values: Inputs<Match, false>) => {
      for (const value of values) {
        if (value === null) continue
        const db = typeof value === "object" && Scalar.TypeId in value ? value[Scalar.TypeId].dbType : undefined
        if (!db || !("textSearchConfig" in db) || db.textSearchConfig !== name) {
          throw new TypeError("Expected matching text search configurations")
        }
      }
      return fn<typeof values>(...values)
    }) as Compare<C, Db, N>
  return {
    vectorColumn: () => custom(terms.codec, { ...vector, ...terms }),
    queryColumn: () => custom(parsed.codec, { ...query, ...parsed }),
    toVector: parser(toVector, terms),
    plainQuery: parser(plainQuery, parsed),
    phraseQuery: parser(phraseQuery, parsed),
    webSearchQuery: parser(webSearchQuery, parsed),
    toQuery: parser(toQuery, parsed),
    matches: compare(matches),
    rank: compare(rank),
    rankCd: compare(rankCd)
  }
}
