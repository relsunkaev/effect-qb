import type * as Expression from "../scalar.js"
import type { IntegerInRange } from "../literal-number.js"
import type { CheckJsonPath } from "./errors.js"
import type {
  JsonBuildArray as JsonBuildArrayResult,
  JsonBuildObject as JsonBuildObjectResult,
  JsonDeleteAtPath,
  JsonInsertAtPath,
  JsonIndexNumber,
  JsonLiteralInput,
  JsonStripNullsResult as JsonStripNullsResultValue,
  JsonValueAtPath,
  JsonSetAtPath
} from "./types.js"
import type { JsonKeysResult as JsonKeysResultValue, JsonLengthResult as JsonLengthResultValue, JsonTextResult as JsonTextResultValue, JsonTypeName as JsonTypeNameValue } from "./types.js"

export const SegmentTypeId: unique symbol = Symbol.for("effect-qb/JsonPathSegment")

export type SegmentTypeId = typeof SegmentTypeId

export const TypeId: unique symbol = Symbol.for("effect-qb/JsonPath")

export type TypeId = typeof TypeId

type SegmentState<Kind extends string> = {
  readonly kind: Kind
}

export interface KeySegment<Key extends string = string> {
  readonly [SegmentTypeId]: SegmentState<"key">
  readonly kind: "key"
  readonly key: Key
}

export interface IndexSegment<Index extends number = number> {
  readonly [SegmentTypeId]: SegmentState<"index">
  readonly kind: "index"
  readonly index: Index
}

export interface WildcardSegment {
  readonly [SegmentTypeId]: SegmentState<"wildcard">
  readonly kind: "wildcard"
}

export interface SliceSegment<
  Start extends number | undefined = number | undefined,
  End extends number | undefined = number | undefined
> {
  readonly [SegmentTypeId]: SegmentState<"slice">
  readonly kind: "slice"
  readonly start: Start
  readonly end: End
}

export interface DescendSegment {
  readonly [SegmentTypeId]: SegmentState<"descend">
  readonly kind: "descend"
}

export type CanonicalSegment =
  | KeySegment
  | IndexSegment
  | WildcardSegment
  | SliceSegment
  | DescendSegment

export type AnySegment = any

export type ExactSegment = KeySegment | IndexSegment

type PathState<Segments extends readonly CanonicalSegment[]> = {
  readonly segments: Segments
}

export interface Path<Segments extends readonly CanonicalSegment[] = readonly CanonicalSegment[]> {
  readonly [TypeId]: PathState<Segments>
  readonly segments: Segments
}

export type JsonPath<Segments extends readonly CanonicalSegment[] = readonly CanonicalSegment[]> = Path<Segments>

export type JsonPathSegments = readonly CanonicalSegment[]

export type JsonPrimitive = JsonLiteralInput

export type JsonLiteral = JsonLiteralInput

export type JsonInput = Expression.Any | JsonLiteral

const makeSegment = <Segment extends CanonicalSegment>(segment: Segment): Segment => segment

export const key = <Key extends string>(value: Key): KeySegment<Key> =>
  makeSegment({
    [SegmentTypeId]: {
      kind: "key"
    },
    kind: "key",
    key: value
  } as KeySegment<Key>)

export type IndexInput<
  Index extends number | undefined,
  Low extends number = -9007199254740991,
  High extends number = 9007199254740991
> = Index & (IntegerInRange<JsonIndexNumber<Extract<NoInfer<Index>, number>>, Low, High> extends true ? unknown : never)

const checkedIndex = <Index extends number>(value: Index): Index => {
  if (!Number.isSafeInteger(value)) throw new RangeError("JSON positions must be safe integers")
  return value
}

export const index = <Index extends number>(value: Index): IndexSegment<Index> =>
  makeSegment({
    [SegmentTypeId]: {
      kind: "index"
    },
    kind: "index",
    index: checkedIndex(value)
  } as IndexSegment<Index>)

export const wildcard = (): WildcardSegment =>
  makeSegment({
    [SegmentTypeId]: {
      kind: "wildcard"
    },
    kind: "wildcard"
  })

const checkedSliceIndex = (value: number): number => {
  if (value < -4294967296 || value > 4294967295) throw new RangeError("JSON slice offset is outside the 32-bit range")
  return checkedIndex(value)
}

export const slice = <
  Start extends number | undefined = undefined,
  End extends number | undefined = undefined
>(
  start?: Start,
  end?: End
): SliceSegment<Start, End> =>
  makeSegment({
    [SegmentTypeId]: {
      kind: "slice"
    },
    kind: "slice",
    start: start === undefined ? undefined : checkedSliceIndex(start),
    end: end === undefined ? undefined : checkedSliceIndex(end)
  } as SliceSegment<Start, End>)

export const descend = (): DescendSegment =>
  makeSegment({
    [SegmentTypeId]: {
      kind: "descend"
    },
    kind: "descend"
  })

export const path = <Segments extends readonly CanonicalSegment[]>(
  ...segments: Segments
): Path<Segments> => ({
  [TypeId]: {
    segments
  },
  segments
})

export const makeJsonPath = path

export type SegmentsOf<Value extends Path<any>> = Value[typeof TypeId]["segments"]

export type IsExactSegment<Segment extends CanonicalSegment> = Segment extends ExactSegment ? true : false

export type IsExactPath<PathValue extends Path<any>> =
  SegmentsOf<PathValue> extends readonly [infer Head extends CanonicalSegment, ...infer Tail extends readonly CanonicalSegment[]]
    // Property access builds a path of exact keys and indices. Check them
    // together while preserving the existing rules for open-ended paths.
    ? IsExactSegment<Head | Tail[number]> extends true ? true
      : IsExactSegment<Head> extends true
        // Distribute over tails of different lengths before checking the next segment.
        ? Tail extends readonly [] ? true : IsExactPath<Path<Tail>>
        : false
    : true

export type JsonPathValue<
  Root,
  PathValue extends Path<any>,
  Operation extends string = "json.get"
> = JsonValueAtPath<Root, PathValue, Operation>

export type JsonPathOutput<
  Root,
  PathValue extends Path<any>,
  Operation extends string = "json.get"
> = JsonValueAtPath<Root, PathValue, Operation>

export type JsonPathCompatible<
  Root,
  PathValue extends Path<any>,
  Operation extends string = "json.get"
> = CheckJsonPath<JsonValueAtPath<Root, PathValue, Operation>, PathValue>

export type JsonPathUpdate<
  Root,
  PathValue extends Path<any>,
  Next,
  Operation extends string = "json.set"
> = JsonSetAtPath<Root, PathValue, Next, Operation>

export type JsonPathDelete<
  Root,
  PathValue extends Path<any>,
  Operation extends string = "json.delete"
> = JsonDeleteAtPath<Root, PathValue, Operation>

export type JsonBuildObject<
  Shape extends Record<string, JsonInput>
> = JsonBuildObjectResult<Shape>

export type JsonBuildArray<
  Values extends readonly JsonInput[]
> = JsonBuildArrayResult<Values>

export type JsonTextResult<Value> = JsonTextResultValue<Value>

export type JsonTypeName<Value> = JsonTypeNameValue<Value>

export type JsonLengthResult<Value> = JsonLengthResultValue<Value>

export type JsonKeysResult<Value> = JsonKeysResultValue<Value>

export type JsonStripNullsResult<Value> = JsonStripNullsResultValue<Value>

export type JsonValueOfInput<Input> =
  Input extends Expression.Any
    ? Expression.RuntimeOf<Input>
    : Input extends JsonLiteral
      ? Input
      : never

/** Reusable exact location; its input shape is inferred when an operation uses it. */
export interface Focus<Segments extends readonly ExactSegment[]> extends Path<Segments> {
  key<const Key extends string>(value: Key): Focus<readonly [...Segments, KeySegment<Key>]>
  index<const Index extends number>(value: IndexInput<Index>): Focus<readonly [...Segments, IndexSegment<Index>]>
}

const makeFocus = <Segments extends readonly ExactSegment[]>(segments: Segments): Focus<Segments> => ({
  ...path(...segments),
  key: <const Key extends string>(value: Key) => makeFocus([...segments, key(value)] as const),
  index: <const Index extends number>(value: Index) => makeFocus([...segments, index(value)] as const)
})

export const focus = (): Focus<readonly []> => makeFocus([] as const)

export type NonEmptyFocus = Focus<readonly [ExactSegment, ...ExactSegment[]]>
