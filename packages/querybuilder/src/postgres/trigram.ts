import { type as Type } from "../standard/type.js"
import { define } from "./function/index.js"
import type { Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { type as PgType } from "./type.js"

type Text = ReturnType<typeof Type.text>
type Score = Routine<readonly [Text, Text], ReturnType<typeof PgType.float4>, "propagate", false, true>
type Match = Routine<readonly [Text, Text], ReturnType<typeof PgType.bool>, "propagate", false, true>

export interface Trigram {
  readonly similarity: Score
  readonly wordSimilarity: Score
  readonly strictWordSimilarity: Score
  readonly matches: Match
  readonly wordMatches: Match
  readonly strictWordMatches: Match
  readonly distance: Score
  readonly wordDistance: Score
  readonly strictWordDistance: Score
}

/** pg_trgm expressions for a specific installation schema, or the current search path. */
export const make = (schema?: string): Trigram => {
  const common = {
    extension: "pg_trgm",
    readOnly: true,
    ...(schema === undefined ? {} : { schema }),
    nullability: "propagate"
  } as const
  const text = Type.text()
  const similarity = (name: string) => define({
    ...common, name, parameters: [text, text], returns: PgType.float4()
  })
  const operator = <Result extends ReturnType<typeof PgType.float4 | typeof PgType.bool>>(op: string, result: Result) =>
    binary({ ...common, operator: op, left: text, right: text, result })
  return {
    similarity: similarity("similarity"),
    wordSimilarity: similarity("word_similarity"),
    strictWordSimilarity: similarity("strict_word_similarity"),
    matches: operator("%", PgType.bool()),
    wordMatches: operator("<%", PgType.bool()),
    strictWordMatches: operator("<<%", PgType.bool()),
    distance: operator("<->", PgType.float4()),
    wordDistance: operator("<<->", PgType.float4()),
    strictWordDistance: operator("<<<->", PgType.float4())
  }
}

export const {
  similarity, wordSimilarity, strictWordSimilarity,
  matches, wordMatches, strictWordMatches,
  distance, wordDistance, strictWordDistance
} = make()
