import type { EqColumnAtom, EqLiteralAtom, LiteralSetAtom, NeqLiteralAtom, NonNullAtom, NullAtom, PredicateAtom, StrictComparisonAtom, UnknownAtom } from "./atom.js"
import type { AllFormula, AnyFormula, AtomFormula, FalseFormula, NotFormula, PredicateFormula, TrueFormula } from "./formula.js"

type Polarity = "positive" | "negative"

export interface Context<
  NonNullKeys extends string = never,
  NullKeys extends string = never,
  EqLiterals = {},
  NeqLiterals = {},
  LiteralSets = {},
  JsonLiteralSets = {},
  SourceNames extends string = never,
  Contradiction extends boolean = false,
  Unknown extends boolean = false
> {
  readonly nonNullKeys: NonNullKeys
  readonly nullKeys: NullKeys
  readonly eqLiterals: EqLiterals
  readonly neqLiterals: NeqLiterals
  readonly literalSets: LiteralSets
  readonly jsonLiteralSets: JsonLiteralSets
  readonly sourceNames: SourceNames
  readonly contradiction: Contradiction
  readonly unknown: Unknown
}

export type EmptyContext = Context
type AnyContext = Context<
  string,
  string,
  Record<string, string>,
  Record<string, string>,
  Record<string, string>,
  Record<string, Record<string, string>>,
  string,
  boolean,
  boolean
>

type Frame<
  Formula extends PredicateFormula = PredicateFormula,
  Direction extends Polarity = Polarity
> = {
  readonly formula: Formula
  readonly polarity: Direction
}

// Only escaped keys require scanning for the first unescaped dot.
type SourceNameOfKey<Key extends string> = string extends Key
  ? string
  : Key extends `${string}\\${string}`
    ? EscapedSourceName<Key>
    : Key extends `${infer Name}.${string}` ? Name : never

type EscapedSourceName<
  Key extends string,
  Current extends string = ""
> = string extends Key
  ? string
  : Key extends `\\.${infer Rest}`
    ? EscapedSourceName<Rest, `${Current}.`>
    : Key extends `\\\\${infer Rest}`
      ? EscapedSourceName<Rest, `${Current}\\`>
      : Key extends `.${string}`
        ? Current
        : Key extends `${infer Character}${infer Rest}`
          ? EscapedSourceName<Rest, `${Current}${Character}`>
          : never

type EqLiteralValueOf<
  EqLiterals,
  Key extends string
> = EqLiterals extends Record<string, string>
  ? Key extends keyof EqLiterals
    ? EqLiterals[Key]
    : never
  : never

type NeqLiteralValuesOf<
  NeqLiterals,
  Key extends string
> = NeqLiterals extends Record<string, string>
  ? Key extends keyof NeqLiterals
    ? NeqLiterals[Key]
    : never
  : never

type MergeEqLiteralMaps<Left, Right> = {
  readonly [K in Extract<keyof Left | keyof Right, string>]:
    K extends keyof Left
      ? K extends keyof Right
        ? Left[K] extends Right[K]
          ? Left[K]
          : never
        : Left[K]
      : K extends keyof Right
        ? Right[K]
        : never
}

type MergeNeqLiteralMaps<Left, Right> = {
  readonly [K in Extract<keyof Left | keyof Right, string>]:
    K extends keyof Left
      ? K extends keyof Right
        ? Left[K] | Right[K]
        : Left[K]
      : K extends keyof Right
        ? Right[K]
        : never
}

type MergeLiteralSetMaps<Left, Right> = {
  readonly [K in Extract<keyof Left | keyof Right, string>]:
    K extends keyof Left
      ? K extends keyof Right
        ? Extract<Left[K], Right[K]>
        : Left[K]
      : K extends keyof Right
        ? Right[K]
        : never
}

type MergeJsonLiteralSetPathMaps<Left, Right> = {
  readonly [K in Extract<keyof Left | keyof Right, string>]:
    K extends keyof Left
      ? K extends keyof Right
        ? Extract<Left[K], Right[K]>
        : Left[K]
      : K extends keyof Right
        ? Right[K]
        : never
}

type MergeJsonLiteralSetMaps<Left, Right> = {
  readonly [K in Extract<keyof Left | keyof Right, string>]:
    K extends keyof Left
      ? K extends keyof Right
        ? MergeJsonLiteralSetPathMaps<Left[K], Right[K]>
        : Left[K]
      : K extends keyof Right
        ? Right[K]
        : never
}

type FilterNeverValues<Map> = {
  readonly [K in keyof Map as Map[K] extends never ? never : K]: Map[K]
}

type JsonKeyParts<Key extends string> = string extends Key
  ? never
  : Key extends `${infer ColumnKey}#json:${infer Path}`
    ? readonly [ColumnKey, Path]
    : never

type LiteralSetMapAfterAdd<
  LiteralSets,
  Key extends string,
  Values extends string
> = [JsonKeyParts<Key>] extends [never]
  ? FilterNeverValues<MergeLiteralSetMaps<LiteralSets, { readonly [K in Key]: Values }>>
  : LiteralSets

type JsonLiteralSetMapAfterAdd<
  JsonLiteralSets,
  Key extends string,
  Values extends string
> = JsonKeyParts<Key> extends readonly [infer ColumnKey extends string, infer Path extends string]
  ? MergeJsonLiteralSetMaps<
      JsonLiteralSets,
      { readonly [C in ColumnKey]: { readonly [P in Path]: Values } }
    >
  : JsonLiteralSets

type MarkContradiction<Ctx extends AnyContext> = Context<
  Ctx["nonNullKeys"],
  Ctx["nullKeys"],
  Ctx["eqLiterals"],
  Ctx["neqLiterals"],
  Ctx["literalSets"],
  Ctx["jsonLiteralSets"],
  Ctx["sourceNames"],
  true,
  Ctx["unknown"]
>

type MarkUnknown<Ctx extends AnyContext> = Context<
  Ctx["nonNullKeys"],
  Ctx["nullKeys"],
  Ctx["eqLiterals"],
  Ctx["neqLiterals"],
  Ctx["literalSets"],
  Ctx["jsonLiteralSets"],
  Ctx["sourceNames"],
  Ctx["contradiction"],
  true
>

type NonNullContradiction<Ctx extends AnyContext, Key extends string, Other extends string> =
  [Extract<Key, Ctx["nullKeys"]> | Extract<Other, Ctx["nullKeys"]>] extends [never] ? Ctx["contradiction"] : true

// Equality guarantees both keys in one step. Keep them separate while
// testing known NULLs so a widened key cannot absorb a literal key.
type AddNonNull<
  Ctx extends AnyContext,
  Key extends string,
  Other extends string = never
> = Context<
  Ctx["nonNullKeys"] | Key | Other,
  Ctx["nullKeys"],
  Ctx["eqLiterals"],
  Ctx["neqLiterals"],
  Ctx["literalSets"],
  Ctx["jsonLiteralSets"],
  Ctx["sourceNames"] | SourceNameOfKey<Key> | SourceNameOfKey<Other>,
  NonNullContradiction<Ctx, Key, Other>,
  Ctx["unknown"]
>

type AddNull<
  Ctx extends AnyContext,
  Key extends string
> = Context<
  Ctx["nonNullKeys"],
  Ctx["nullKeys"] | Key,
  Ctx["eqLiterals"],
  Ctx["neqLiterals"],
  Ctx["literalSets"],
  Ctx["jsonLiteralSets"],
  Ctx["sourceNames"],
  Key extends Ctx["nonNullKeys"] ? true : Ctx["contradiction"],
  Ctx["unknown"]
>

type AddLiteralSet<
  Ctx extends AnyContext,
  Key extends string,
  Values extends string
> = Context<
  Ctx["nonNullKeys"] | Key,
  Ctx["nullKeys"],
  Ctx["eqLiterals"],
  Ctx["neqLiterals"],
  LiteralSetMapAfterAdd<Ctx["literalSets"], Key, Values>,
  JsonLiteralSetMapAfterAdd<Ctx["jsonLiteralSets"], Key, Values>,
  Ctx["sourceNames"] | SourceNameOfKey<Key>,
  EqLiteralValueOf<Ctx["eqLiterals"], Key> extends infer EqValue
    ? [EqValue] extends [never]
      ? Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
      : EqValue extends Values
        ? Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
        : true
    : true,
  Ctx["unknown"]
>

type AddEqLiteral<
  Ctx extends AnyContext,
  Key extends string,
  Value extends string
> = Context<
  Ctx["nonNullKeys"] | Key,
  Ctx["nullKeys"],
  FilterNeverValues<MergeEqLiteralMaps<Ctx["eqLiterals"], { readonly [K in Key]: Value }>>,
  Ctx["neqLiterals"],
  LiteralSetMapAfterAdd<Ctx["literalSets"], Key, Value>,
  JsonLiteralSetMapAfterAdd<Ctx["jsonLiteralSets"], Key, Value>,
  Ctx["sourceNames"] | SourceNameOfKey<Key>,
  EqLiteralValueOf<Ctx["eqLiterals"], Key> extends never
    ? NeqLiteralValuesOf<Ctx["neqLiterals"], Key> extends infer NeqValues
      ? Value extends NeqValues
        ? true
        : Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
      : true
    : EqLiteralValueOf<Ctx["eqLiterals"], Key> extends Value
      ? NeqLiteralValuesOf<Ctx["neqLiterals"], Key> extends infer NeqValues
        ? Value extends NeqValues
          ? true
          : Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
        : true
      : true,
  Ctx["unknown"]
>

type AddNeqLiteral<
  Ctx extends AnyContext,
  Key extends string,
  Value extends string
> = Context<
  Ctx["nonNullKeys"] | Key,
  Ctx["nullKeys"],
  Ctx["eqLiterals"],
  FilterNeverValues<MergeNeqLiteralMaps<Ctx["neqLiterals"], { readonly [K in Key]: Value }>>,
  Ctx["literalSets"],
  Ctx["jsonLiteralSets"],
  Ctx["sourceNames"] | SourceNameOfKey<Key>,
  EqLiteralValueOf<Ctx["eqLiterals"], Key> extends infer EqValue
    ? [EqValue] extends [never]
      ? Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
      : EqValue extends Value
        ? true
        : Key extends Ctx["nullKeys"] ? true : Ctx["contradiction"]
    : true,
  Ctx["unknown"]
>

// A join usually compares columns before any literals are known. Inspect
// each alternative because a union of nonempty maps can have no shared keys.
type LiteralKeys<Map> = Map extends unknown ? keyof Map : never

type ApplyEqColumnWithLiterals<
  Ctx extends AnyContext,
  Left extends string,
  Right extends string
> =
  EqLiteralValueOf<Ctx["eqLiterals"], Left> extends infer LeftValue
    ? EqLiteralValueOf<Ctx["eqLiterals"], Right> extends infer RightValue
      ? [LeftValue] extends [never]
        ? [RightValue] extends [never]
          ? AddNonNull<Ctx, Left, Right>
          : RightValue extends string
            ? AddEqLiteral<AddNonNull<Ctx, Left, Right>, Left, RightValue>
            : MarkContradiction<Ctx>
        : [RightValue] extends [never]
          ? LeftValue extends string
            ? AddEqLiteral<AddNonNull<Ctx, Left, Right>, Right, LeftValue>
            : MarkContradiction<Ctx>
          : LeftValue extends RightValue
            ? LeftValue extends string
              ? RightValue extends string
                ? AddEqLiteral<AddEqLiteral<AddNonNull<Ctx, Left, Right>, Left, LeftValue>, Right, RightValue>
                : MarkContradiction<Ctx>
              : MarkContradiction<Ctx>
            : MarkContradiction<Ctx>
      : never
    : never

type ApplyAtom<
  Ctx extends AnyContext,
  Atom extends PredicateAtom
> =
  Atom extends EqColumnAtom<infer Left extends string, infer Right extends string>
    ? [LiteralKeys<Ctx["eqLiterals"]>] extends [never]
      ? AddNonNull<Ctx, Left, Right>
      : ApplyEqColumnWithLiterals<Ctx, Left, Right>
    : Atom extends NullAtom<infer Key extends string>
      ? AddNull<Ctx, Key>
      : Atom extends NonNullAtom<infer Key extends string>
        ? AddNonNull<Ctx, Key>
        : Atom extends EqLiteralAtom<infer Key extends string, infer Value extends string>
          ? AddEqLiteral<Ctx, Key, Value>
          : Atom extends NeqLiteralAtom<infer Key extends string, infer Value extends string>
            ? AddNeqLiteral<Ctx, Key, Value>
            : Atom extends LiteralSetAtom<infer Key extends string, infer Values extends string>
              ? AddLiteralSet<Ctx, Key, Values>
              : Atom extends StrictComparisonAtom<infer Keys extends string>
                ? AddNonNull<Ctx, Keys>
                : Atom extends UnknownAtom<any>
                  ? MarkUnknown<Ctx>
                  : Ctx

type ApplyNegativeAtom<
  Ctx extends AnyContext,
  Atom extends PredicateAtom
> =
  Atom extends NullAtom<infer Key extends string>
    ? AddNonNull<Ctx, Key>
    : Atom extends NonNullAtom<infer Key extends string>
      ? AddNull<Ctx, Key>
      : Atom extends EqLiteralAtom<infer Key extends string, infer Value extends string>
        ? AddNeqLiteral<Ctx, Key, Value>
        : Atom extends NeqLiteralAtom<infer Key extends string, infer Value extends string>
          ? AddEqLiteral<Ctx, Key, Value>
          : Atom extends LiteralSetAtom<infer Key extends string, any>
            ? AddNonNull<Ctx, Key>
            : Atom extends EqColumnAtom<infer Left extends string, infer Right extends string>
              ? AddNonNull<Ctx, Left, Right>
              : Atom extends StrictComparisonAtom<infer Keys extends string>
                ? AddNonNull<Ctx, Keys>
                : Atom extends UnknownAtom<any>
                  ? MarkUnknown<Ctx>
                  : Ctx

type FramesFromItems<
  Items extends readonly PredicateFormula[],
  Direction extends Polarity
> = Items extends readonly [
  infer Head extends PredicateFormula,
  ...infer Tail extends readonly PredicateFormula[]
]
  ? readonly [Frame<Head, Direction>, ...FramesFromItems<Tail, Direction>]
  : readonly []

type IntersectEqLiteralMaps<
  Left,
  Right
> = FilterNeverValues<{
  readonly [K in Extract<keyof Left, keyof Right>]: Left[K] extends Right[K] ? Left[K] : never
}>

type IntersectNeqLiteralMaps<
  Left,
  Right
> = FilterNeverValues<{
  readonly [K in Extract<keyof Left, keyof Right>]:
    Extract<Left[K], Right[K]> extends never ? never : Extract<Left[K], Right[K]>
}>

type UnionLiteralSetMaps<
  Left,
  Right
> = FilterNeverValues<{
  readonly [K in Extract<keyof Left, keyof Right>]: Left[K] | Right[K]
}>

type UnionJsonLiteralSetPathMaps<
  Left,
  Right
> = FilterNeverValues<{
  readonly [K in Extract<keyof Left, keyof Right>]: Left[K] | Right[K]
}>

type UnionJsonLiteralSetMaps<
  Left,
  Right
> = {
  readonly [K in Extract<keyof Left, keyof Right>]: UnionJsonLiteralSetPathMaps<Left[K], Right[K]>
}

type IntersectContexts<
  Left extends AnyContext,
  Right extends AnyContext
> = Context<
  Extract<Left["nonNullKeys"], Right["nonNullKeys"]>,
  Extract<Left["nullKeys"], Right["nullKeys"]>,
  IntersectEqLiteralMaps<Left["eqLiterals"], Right["eqLiterals"]>,
  IntersectNeqLiteralMaps<Left["neqLiterals"], Right["neqLiterals"]>,
  UnionLiteralSetMaps<Left["literalSets"], Right["literalSets"]>,
  UnionJsonLiteralSetMaps<Left["jsonLiteralSets"], Right["jsonLiteralSets"]>,
  Extract<Left["sourceNames"], Right["sourceNames"]>,
  Left["contradiction"] extends true
    ? Right["contradiction"]
    : Right["contradiction"] extends true
      ? Left["contradiction"]
      : false,
  Left["unknown"] extends true ? true : Right["unknown"] extends true ? true : false
>

type AnalyzeAnyBranches<
  Ctx extends AnyContext,
  Items extends readonly PredicateFormula[],
  Direction extends Polarity,
  Current extends AnyContext | never = never,
  Seen extends readonly unknown[] = []
> = Seen["length"] extends 20
  ? MarkUnknown<Ctx>
  : Items extends readonly [
  infer Head extends PredicateFormula,
  ...infer Tail extends readonly PredicateFormula[]
]
  ? AnalyzeBranch<Ctx, Head, Direction> extends infer Branch extends AnyContext
    ? Branch["contradiction"] extends true
      ? AnalyzeAnyBranches<Ctx, Tail, Direction, Current, readonly [...Seen, unknown]>
      : [Current] extends [never]
        ? AnalyzeAnyBranches<Ctx, Tail, Direction, Branch, readonly [...Seen, unknown]>
        : AnalyzeAnyBranches<Ctx, Tail, Direction, IntersectContexts<Current, Branch>, readonly [...Seen, unknown]>
    : never
  : [Current] extends [never]
    ? MarkContradiction<Ctx>
    : Current

type Flip<Direction extends Polarity> = Direction extends "positive" ? "negative" : "positive"

// Start at the first frame without allocating a one-element stack for every join.
type AnalyzeBranch<
  Ctx extends AnyContext,
  Formula extends PredicateFormula,
  Direction extends Polarity
> = Ctx["contradiction"] extends true ? Ctx : AnalyzeFrame<Ctx, Formula, Direction, []>

// Check the shape before inferring. A mixed union of join conditions
// otherwise compares every pair of atoms even when the match will fail.
type AtomOf<Formula> = [Formula] extends [AtomFormula<infer Atom extends PredicateAtom>] ? Atom : never

type AnalyzeFrame<
  Ctx extends AnyContext,
  Formula extends PredicateFormula,
  Direction extends Polarity,
  Tail extends readonly Frame[]
> = [Formula] extends [TrueFormula]
  ? Direction extends "positive"
    ? AnalyzeStack<Ctx, Tail>
    : MarkContradiction<Ctx>
  : [Formula] extends [FalseFormula]
    ? Direction extends "positive"
      ? MarkContradiction<Ctx>
      : AnalyzeStack<Ctx, Tail>
    : [Formula] extends [AtomFormula<PredicateAtom>]
      ? Direction extends "positive"
        ? AnalyzeStack<ApplyAtom<Ctx, AtomOf<Formula>>, Tail>
        : AnalyzeStack<ApplyNegativeAtom<Ctx, AtomOf<Formula>>, Tail>
      : [Formula] extends [NotFormula<infer Item extends PredicateFormula>]
        ? AnalyzeStack<Ctx, readonly [Frame<Item, Flip<Direction>>, ...Tail]>
        : [Formula] extends [AllFormula<infer Items extends readonly PredicateFormula[]>]
          ? Direction extends "positive"
            ? AnalyzeStack<Ctx, readonly [...FramesFromItems<Items, "positive">, ...Tail]>
            : AnalyzeStack<AnalyzeAnyBranches<Ctx, Items, "negative">, Tail>
          : [Formula] extends [AnyFormula<infer Items extends readonly PredicateFormula[]>]
            ? Direction extends "positive"
              ? AnalyzeStack<AnalyzeAnyBranches<Ctx, Items, "positive">, Tail>
              : AnalyzeStack<Ctx, readonly [...FramesFromItems<Items, "negative">, ...Tail]>
            : AnalyzeStack<MarkUnknown<Ctx>, Tail>

export type AnalyzeStack<
  Ctx extends AnyContext,
  Stack extends readonly Frame[]
> = Stack extends readonly [] ? Ctx : Ctx["contradiction"] extends true
  ? Ctx
  : Stack extends readonly [
      infer Head extends Frame,
      ...infer Tail extends readonly Frame[]
    ]
    ? AnalyzeFrame<Ctx, Head["formula"], Head["polarity"], Tail>
    : Ctx

export type AnalyzeFormula<Formula extends PredicateFormula> =
  AnalyzeBranch<EmptyContext, Formula, "positive">

export type PredicateContext = AnyContext

export type AssumeFactsTrue<
  Ctx extends PredicateContext,
  Formula extends PredicateFormula
> = AnalyzeBranch<Ctx, Formula, "positive">

export type AssumeFactsFalse<
  Ctx extends PredicateContext,
  Formula extends PredicateFormula
> = AnalyzeBranch<Ctx, Formula, "negative">

// Presence needs only the source names and contradiction flag. For a plain
// column equality, avoid rebuilding all the literal maps for each join.
type JoinAtomFacts<Ctx extends AnyContext, Atom extends PredicateAtom> =
  0 extends (1 & Atom) ? ApplyAtom<Ctx, Atom>
  : [LiteralKeys<Ctx["eqLiterals"]>] extends [never]
    ? Atom extends EqColumnAtom<string, string>
      ? {
          readonly sourceNames: Ctx["sourceNames"] | SourceNameOfKey<Atom["left"]> | SourceNameOfKey<Atom["right"]>
          readonly contradiction: NonNullContradiction<Ctx, Atom["left"], Atom["right"]>
        }
      : ApplyAtom<Ctx, Atom>
    : ApplyAtom<Ctx, Atom>

export type JoinFacts<Ctx extends AnyContext, Formula extends PredicateFormula> =
  Ctx["contradiction"] extends true ? Ctx
  : [Formula] extends [TrueFormula] ? Ctx
  : [Formula] extends [AtomFormula<PredicateAtom>] ? JoinAtomFacts<Ctx, AtomOf<Formula>>
  : AssumeFactsTrue<Ctx, Formula>

// Only a known NULL or literal can disprove a join on column equality.
export type UnconstrainedPresence<Ctx extends PredicateContext, Formula> =
  [Formula] extends [TrueFormula | AtomFormula<EqColumnAtom<string, string>> | undefined]
    ? [Ctx["nullKeys"] | LiteralKeys<Ctx["eqLiterals"]>] extends [never]
      ? Ctx["contradiction"] extends false ? true : false
      : false
    : false
