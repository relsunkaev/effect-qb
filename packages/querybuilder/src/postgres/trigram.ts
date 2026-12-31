import type { IdentifierInput } from "./internal/schema-identifier.js"
import { type as Type } from "../standard/type.js"
import { define } from "./function/index.js"
import type { Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { type as PgType } from "./type-namespace.js"

type Text = ReturnType<typeof Type.text>
type Score<Name extends string, SqlSchema extends string> = Routine<readonly [Text, Text], ReturnType<typeof PgType.float4>, "propagate", false, true, Name, SqlSchema, "pg_trgm", string, "immutable">
type Match<Name extends string, SqlSchema extends string> = Routine<readonly [Text, Text], ReturnType<typeof PgType.bool>, "propagate", false, true, Name, SqlSchema, "pg_trgm", string, "stable">

export interface Trigram<SqlSchema extends string = string> {
  readonly showTrigrams: Routine<readonly [Text], ReturnType<typeof PgType.array<Text>>, "propagate", false, true, "show_trgm", SqlSchema, "pg_trgm", string, "immutable">
  readonly similarity: Score<"similarity", SqlSchema>
  readonly wordSimilarity: Score<"word_similarity", SqlSchema>
  readonly strictWordSimilarity: Score<"strict_word_similarity", SqlSchema>
  readonly matches: Match<"%", SqlSchema>
  readonly wordMatches: Match<"<%", SqlSchema>
  readonly wordMatchedBy: Match<"%>", SqlSchema>
  readonly strictWordMatches: Match<"<<%", SqlSchema>
  readonly strictWordMatchedBy: Match<"%>>", SqlSchema>
  readonly distance: Score<"<->", SqlSchema>
  readonly wordDistance: Score<"<<->", SqlSchema>
  readonly reverseWordDistance: Score<"<->>", SqlSchema>
  readonly strictWordDistance: Score<"<<<->", SqlSchema>
  readonly reverseStrictWordDistance: Score<"<->>>", SqlSchema>
}

/** pg_trgm expressions for a specific installation schema, or the current search path. */
export const make = <SqlSchema extends string = "">(schema?: IdentifierInput<SqlSchema>): Trigram<SqlSchema> => {
  const common = {
    extension: "pg_trgm",
    readOnly: true,
    volatility: "immutable",
    ...(schema === undefined ? {} : { schema }),
    nullability: "propagate"
  } as const
  const text = Type.text()
  const score = { ...common, parameters: [text, text], returns: PgType.float4() } as const
  const operands = { ...common, left: text, right: text }
  // Threshold operators read per-session settings, while the distance and
  // similarity functions depend only on their operands.
  const match = { ...operands, result: PgType.bool(), volatility: "stable" } as const
  const distance = { ...operands, result: PgType.float4() }
  return {
    showTrigrams: define({ ...common, name: "show_trgm", parameters: [text], returns: PgType.array(text) }),
    similarity: define({ ...score, name: "similarity" }),
    wordSimilarity: define({ ...score, name: "word_similarity" }),
    strictWordSimilarity: define({ ...score, name: "strict_word_similarity" }),
    matches: binary({ ...match, operator: "%" }),
    wordMatches: binary({ ...match, operator: "<%" }),
    wordMatchedBy: binary({ ...match, operator: "%>" }),
    strictWordMatches: binary({ ...match, operator: "<<%" }),
    strictWordMatchedBy: binary({ ...match, operator: "%>>" }),
    distance: binary({ ...distance, operator: "<->" }),
    wordDistance: binary({ ...distance, operator: "<<->" }),
    reverseWordDistance: binary({ ...distance, operator: "<->>" }),
    strictWordDistance: binary({ ...distance, operator: "<<<->" }),
    reverseStrictWordDistance: binary({ ...distance, operator: "<->>>" })
  }
}

export const {
  showTrigrams, similarity, wordSimilarity, strictWordSimilarity,
  matches, wordMatches, wordMatchedBy, strictWordMatches, strictWordMatchedBy,
  distance, wordDistance, reverseWordDistance, strictWordDistance, reverseStrictWordDistance
} = make()
