import * as Schema from "effect/Schema"
import { type as Type } from "../standard/type.js"
import { custom } from "./column.js"
import { define, type PgType, type Routine } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { type as Pg } from "./type.js"

// PostgreSQL parses and canonicalizes both textual representations on input.
type Vector = ReturnType<typeof Pg.tsvector> & { readonly exactStringEquality: false }
type Query = ReturnType<typeof Pg.tsquery> & { readonly exactStringEquality: false }
// Decode text at the driver boundary. Search operators and indexes still
// receive native values even if the driver lacks their binary codecs.
const driverValueMapping = { selectSql: projectText }
const vector: Vector = { ...Pg.tsvector(), exactStringEquality: false, driverValueMapping }
const query: Query = { ...Pg.tsquery(), exactStringEquality: false, driverValueMapping }

/** Stores PostgreSQL's serialized tsvector. Use toVector to parse a document. */
export const vectorColumn = (): ReturnType<typeof custom<typeof Schema.String, Vector>> => custom(Schema.String, vector)
/** Stores PostgreSQL's serialized tsquery, useful for saved searches. */
export const queryColumn = (): ReturnType<typeof custom<typeof Schema.String, Query>> => custom(Schema.String, query)

type Search<Args extends readonly PgType[], Result extends PgType, Name extends string> =
  Routine<Args, Result, "propagate", false, true, Name, "">
type Parse = readonly [ReturnType<typeof Pg.regconfig>, ReturnType<typeof Type.text>]
type Match = readonly [Vector, Query]
type Score = ReturnType<typeof Pg.float4>

// Use the same unqualified built-in names as PostgreSQL's pg_get_expr so
// introspecting a generated search column does not produce a migration.
const common = { readOnly: true, nullability: "propagate" } as const
const parse = { ...common, parameters: [Pg.regconfig(), Type.text()], returns: query } as const
const score = { ...common, parameters: [vector, query], returns: Pg.float4() } as const

/** Parse a document using an explicit text search configuration. */
export const toVector: Search<Parse, Vector, "to_tsvector"> =
  define({ ...parse, name: "to_tsvector", returns: vector })
/** Require all non-stop words, ignoring punctuation. */
export const plainQuery: Search<Parse, Query, "plainto_tsquery"> =
  define({ ...parse, name: "plainto_tsquery" })
/** Match words in sequence, accounting for stop words between them. */
export const phraseQuery: Search<Parse, Query, "phraseto_tsquery"> =
  define({ ...parse, name: "phraseto_tsquery" })
/** Parse search-box input with quotes, OR and minus signs. */
export const webSearchQuery: Search<Parse, Query, "websearch_to_tsquery"> =
  define({ ...parse, name: "websearch_to_tsquery" })
/** Parse PostgreSQL query syntax. Malformed input raises a database error. */
export const toQuery: Search<Parse, Query, "to_tsquery"> =
  define({ ...parse, name: "to_tsquery" })

export const matches: Search<Match, ReturnType<typeof Pg.bool>, "@@"> =
  binary({ ...common, operator: "@@", left: vector, right: query, result: Pg.bool() })
export const rank: Search<Match, Score, "ts_rank"> = define({ ...score, name: "ts_rank" })
/** Cover density ranking uses the positions stored in the vector. */
export const rankCd: Search<Match, Score, "ts_rank_cd"> = define({ ...score, name: "ts_rank_cd" })
