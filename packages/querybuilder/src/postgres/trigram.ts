import type { IdentifierInput } from "./internal/schema-identifier.js"
import { standardDatatypes as Type } from "../standard/datatypes/index.js"
import { array } from "./type.js"
import { define, type Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { postgresDatatypes as PgType } from "./datatypes/index.js"

type Text = ReturnType<typeof Type.text>
type Score<Name extends string, SqlSchema extends string> = Routine<readonly [Text, Text], ReturnType<typeof PgType.float4>, "propagate", false, true, Name, SqlSchema, "pg_trgm", string, "immutable">
type Match<Name extends string, SqlSchema extends string> = Routine<readonly [Text, Text], ReturnType<typeof PgType.bool>, "propagate", false, true, Name, SqlSchema, "pg_trgm", string, "stable">

export interface Trigram<SqlSchema extends string = string> {
  readonly showTrigrams: Routine<readonly [Text], ReturnType<typeof array<Text>>, "propagate", false, true, "show_trgm", SqlSchema, "pg_trgm", string, "immutable">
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

const options = <SqlSchema extends string = "">(schema?: IdentifierInput<SqlSchema>) => {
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
  return { common, text, score, match, distance }
}

type Options<S extends string> = ReturnType<typeof options<S>>

const showTrigramsFor = <S extends string>({ common, text }: Options<S>) =>
  define({ ...common, name: "show_trgm", parameters: [text], returns: array(text) })
const similarityFor = <S extends string>({ score }: Options<S>) =>
  define({ ...score, name: "similarity" })
const wordSimilarityFor = <S extends string>({ score }: Options<S>) =>
  define({ ...score, name: "word_similarity" })
const strictWordSimilarityFor = <S extends string>({ score }: Options<S>) =>
  define({ ...score, name: "strict_word_similarity" })
const matchesFor = <S extends string>({ match }: Options<S>) =>
  binary({ ...match, operator: "%" })
const wordMatchesFor = <S extends string>({ match }: Options<S>) =>
  binary({ ...match, operator: "<%" })
const wordMatchedByFor = <S extends string>({ match }: Options<S>) =>
  binary({ ...match, operator: "%>" })
const strictWordMatchesFor = <S extends string>({ match }: Options<S>) =>
  binary({ ...match, operator: "<<%" })
const strictWordMatchedByFor = <S extends string>({ match }: Options<S>) =>
  binary({ ...match, operator: "%>>" })
const distanceFor = <S extends string>({ distance }: Options<S>) =>
  binary({ ...distance, operator: "<->" })
const wordDistanceFor = <S extends string>({ distance }: Options<S>) =>
  binary({ ...distance, operator: "<<->" })
const reverseWordDistanceFor = <S extends string>({ distance }: Options<S>) =>
  binary({ ...distance, operator: "<->>" })
const strictWordDistanceFor = <S extends string>({ distance }: Options<S>) =>
  binary({ ...distance, operator: "<<<->" })
const reverseStrictWordDistanceFor = <S extends string>({ distance }: Options<S>) =>
  binary({ ...distance, operator: "<->>>" })

/** pg_trgm expressions for a specific installation schema, or the current search path. */
export const make = <SqlSchema extends string = "">(schema?: IdentifierInput<SqlSchema>): Trigram<SqlSchema> => {
  const opts = options<SqlSchema>(schema)
  return {
    showTrigrams: showTrigramsFor(opts),
    similarity: similarityFor(opts),
    wordSimilarity: wordSimilarityFor(opts),
    strictWordSimilarity: strictWordSimilarityFor(opts),
    matches: matchesFor(opts),
    wordMatches: wordMatchesFor(opts),
    wordMatchedBy: wordMatchedByFor(opts),
    strictWordMatches: strictWordMatchesFor(opts),
    strictWordMatchedBy: strictWordMatchedByFor(opts),
    distance: distanceFor(opts),
    wordDistance: wordDistanceFor(opts),
    reverseWordDistance: reverseWordDistanceFor(opts),
    strictWordDistance: strictWordDistanceFor(opts),
    reverseStrictWordDistance: reverseStrictWordDistanceFor(opts)
  }
}

const defaults = /*#__PURE__*/ options()

export const showTrigrams: Trigram<"">["showTrigrams"] = /*#__PURE__*/ showTrigramsFor<"">(defaults)
export const similarity: Trigram<"">["similarity"] = /*#__PURE__*/ similarityFor<"">(defaults)
export const wordSimilarity: Trigram<"">["wordSimilarity"] = /*#__PURE__*/ wordSimilarityFor<"">(defaults)
export const strictWordSimilarity: Trigram<"">["strictWordSimilarity"] = /*#__PURE__*/ strictWordSimilarityFor<"">(defaults)
export const matches: Trigram<"">["matches"] = /*#__PURE__*/ matchesFor<"">(defaults)
export const wordMatches: Trigram<"">["wordMatches"] = /*#__PURE__*/ wordMatchesFor<"">(defaults)
export const wordMatchedBy: Trigram<"">["wordMatchedBy"] = /*#__PURE__*/ wordMatchedByFor<"">(defaults)
export const strictWordMatches: Trigram<"">["strictWordMatches"] = /*#__PURE__*/ strictWordMatchesFor<"">(defaults)
export const strictWordMatchedBy: Trigram<"">["strictWordMatchedBy"] = /*#__PURE__*/ strictWordMatchedByFor<"">(defaults)
export const distance: Trigram<"">["distance"] = /*#__PURE__*/ distanceFor<"">(defaults)
export const wordDistance: Trigram<"">["wordDistance"] = /*#__PURE__*/ wordDistanceFor<"">(defaults)
export const reverseWordDistance: Trigram<"">["reverseWordDistance"] = /*#__PURE__*/ reverseWordDistanceFor<"">(defaults)
export const strictWordDistance: Trigram<"">["strictWordDistance"] = /*#__PURE__*/ strictWordDistanceFor<"">(defaults)
export const reverseStrictWordDistance: Trigram<"">["reverseStrictWordDistance"] = /*#__PURE__*/ reverseStrictWordDistanceFor<"">(defaults)
