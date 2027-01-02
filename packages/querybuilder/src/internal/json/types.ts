import type { Brand } from "effect/Brand"
import type { IntegerInRange, IntegerOrder } from "../literal-number.js"
import type * as Expression from "../scalar.js"
import type * as ExpressionAst from "../expression-ast.js"
import type { StoredJsonValueOf, StoredOf } from "./storage.js"
import type * as JsonPath from "./path.js"
import type { JsonPathUsageError } from "./errors.js"

// Exact PostgreSQL path positions are signed int32. MySQL also supports
// unsigned positions and last-relative offsets, SQLite accepts safe integers.
type PositionRequirement<Index extends number | undefined> = Index extends number
  ? IntegerInRange<JsonIndexNumber<Index>, -2147483648, 2147483647> extends true
    ? never
    : IntegerInRange<JsonIndexNumber<Index>, -4294967296, 4294967295> extends true
      ? "jsonWideIndex" : "jsonLargeIndex"
  : never

type Negative<Index extends number> = `${Index}` extends `-${string}` ? true : false

// Ordering between an absolute and a last-relative endpoint depends on
// the array length. MySQL rejects reversed endpoints in the same direction.
type SliceOrder<Start, End> = Start extends number ? End extends number
  ? Negative<Start> extends Negative<End>
    ? IntegerOrder<Start, End> extends 1 ? "jsonDescendingSlice" : never
    : never
  : never : never

type PathRequirement<Segment> = 0 extends (1 & Segment) ? never
  : Segment extends JsonPath.IndexSegment<infer Position> ? PositionRequirement<Position>
  : Segment extends JsonPath.SliceSegment<infer Start, infer End>
    ? "jsonSlice" | PositionRequirement<Start | End>
      | SliceOrder<JsonIndexNumber<Extract<Start, number>>, JsonIndexNumber<Extract<End, number>>>
  : Segment extends { readonly kind: "wildcard" } ? "jsonWildcard"
  : Segment extends { readonly kind: "descend" } ? "jsonDescend"
  : never

type RecursivePath<Segments extends readonly unknown[]> =
  Segments extends readonly [infer Head, ...infer Tail]
    ? Head extends JsonPath.DescendSegment
      ? Tail extends [] | [JsonPath.DescendSegment, ...unknown[]] ? "jsonUnboundedDescend" : RecursivePath<Tail>
      : RecursivePath<Tail>
    : never

type PathRequirements<Segments extends readonly unknown[]> =
  PathRequirement<Segments[number]> |
  ([Extract<Segments[number], JsonPath.DescendSegment>] extends [never] ? never : RecursivePath<Segments>)

type InsertRequirement<Segments, After> =
  Segments extends readonly [...unknown[], infer Last]
    ? Last extends JsonPath.IndexSegment ? After extends true ? "jsonInsertAfter" : "jsonInsertArrayIndex"
      : never
    : never

/** Only this node's syntax. The plan traversal already visits its operands. */
export type JsonRequirements<Node> =
  Node extends { readonly segments: infer Segments extends readonly unknown[] }
    ? PathRequirements<Segments>
      | (Node extends { readonly kind: "jsonInsert"; readonly insertAfter: infer After }
          ? InsertRequirement<Segments, After> : never)
  : Node extends { readonly kind: "jsonPathExists"; readonly query: { readonly segments: infer Segments extends readonly unknown[] } }
    ? PathRequirements<Segments>
  : Node extends { readonly kind: "jsonStripNulls" | "jsonPathMatch" } ? Node["kind"]
  : Node extends { readonly kind: "contains" | "containedBy"; readonly left: infer Left extends Expression.Any }
    ? Expression.DbTypeOf<Left> extends Expression.DbType.Json<any, any> ? "jsonContainment" : never
  : never

export type JsonPrimitive = string | number | boolean | null

export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

type NormalizeJsonTuple<Values extends readonly unknown[]> =
  Values extends readonly []
    ? readonly []
    : Values extends readonly [infer Head, ...infer Tail]
      ? readonly [NormalizeJsonLiteral<Head>, ...NormalizeJsonTuple<Tail>]
      : readonly NormalizeJsonLiteral<Values[number]>[]

type NormalizeJsonObject<ObjectType extends object> = {
  readonly [Key in keyof ObjectType as Key extends string ? Key : never]:
    NormalizeJsonLiteral<Exclude<ObjectType[Key], undefined>>
}

export type NormalizeJsonLiteral<Value> =
  0 extends (1 & Value) ? any :
  [Value] extends [never] ? never :
    Value extends Expression.Any ? NormalizeJsonLiteral<StoredOf<Value>> :
    Value extends JsonPrimitive ? Value :
      Value extends undefined | bigint | symbol | Date | ((...args: readonly any[]) => any) ? never :
        Value extends readonly unknown[] ? NormalizeJsonTuple<Value> :
          Value extends object ? NormalizeJsonObject<Value> :
            never

export type JsonLiteralInput = JsonPrimitive | readonly JsonLiteralInput[] | {
  readonly [key: string]: JsonLiteralInput
}

type StripNull<Value> = Exclude<Value, null>

// String and template index signatures admit an empty record. Only a
// required, named property guarantees that inserting this key is a no-op.
type RequiredKeys<Root> = keyof {
  [K in keyof Root as {} extends Record<K, never> ? never
    : {} extends Pick<Root, K> ? never : K]: Root[K]
}

// A branded string still addresses its underlying key or set of keys.
type JsonKey<Key extends string> = Key extends Brand<any> ? Extract<Brand.Unbranded<Key>, string>
  : keyof Key extends keyof string ? Key
  : Key extends (infer K extends string) & Omit<Key, keyof string>
    ? keyof K extends keyof string ? K : string
    : string

// Both reads and edits normalize the entire root before descending. Index
// into that shape directly instead of rebuilding the subtree at every hop.
// An optional member still contributes undefined when indexed in TypeScript.
type KeyStep<
  Root,
  Key extends string,
  Operation extends string,
  Missing
> = Root extends readonly unknown[]
  ? JsonPathUsageError<Operation, Root, JsonPath.KeySegment<Key>, "key segments cannot be applied to arrays">
  : Root extends object
    ? Key extends keyof Root
      ? Exclude<Root[Key], undefined> |
        (Key extends RequiredKeys<Root> ? never : Missing)
      : [keyof Root & Key] extends [never] ? Missing : Exclude<Root[keyof Root & Key], undefined> | Missing
    : JsonPathUsageError<Operation, Root, JsonPath.KeySegment<Key>, "key segments require an object-like json value">

type TupleIndex<
  Values extends readonly unknown[],
  Index extends number,
  Count extends readonly unknown[] = []
> = Values extends readonly [infer Head, ...infer Tail]
  ? Count["length"] extends Index
    ? Head
    : TupleIndex<Tail, Index, [...Count, unknown]>
  : never

type TupleIndexFromEnd<
  Values extends readonly unknown[],
  Distance extends number,
  Count extends readonly unknown[] = [unknown]
> = Values extends readonly [...infer Rest, infer Last]
  ? Count["length"] extends Distance
    ? Last
    : TupleIndexFromEnd<Rest, Distance, [...Count, unknown]>
  : never

type TupleIndexAt<
  Values extends readonly unknown[],
  Index extends number
> = `${Index}` extends `-${infer Distance extends number}`
  ? TupleIndexFromEnd<Values, Distance>
  : TupleIndex<Values, Index>

type DropTupleIndex<
  Values extends readonly unknown[],
  Index extends number,
  Count extends readonly unknown[] = []
> = Values extends readonly [infer Head, ...infer Tail]
  ? Count["length"] extends Index
    ? readonly [...Tail]
    : readonly [Head, ...DropTupleIndex<Tail, Index, [...Count, unknown]>]
  : readonly []

type DropTupleIndexFromEnd<
  Values extends readonly unknown[],
  Distance extends number,
  Count extends readonly unknown[] = [unknown]
> = Values extends readonly [...infer Rest, infer Last]
  ? Count["length"] extends Distance
    ? readonly [...Rest]
    : readonly [...DropTupleIndexFromEnd<Rest, Distance, [...Count, unknown]>, Last]
  : readonly []

type DropTupleIndexAt<
  Values extends readonly unknown[],
  Index extends number
> = `${Index}` extends `-${infer Distance extends number}`
  ? DropTupleIndexFromEnd<Values, Distance>
  : DropTupleIndex<Values, Index>

type SetTupleIndex<
  Values extends readonly unknown[],
  Index extends number,
  Next,
  Count extends readonly unknown[] = []
> = Values extends readonly [infer Head, ...infer Tail]
  ? Count["length"] extends Index
    ? readonly [Next, ...Tail]
    : readonly [Head, ...SetTupleIndex<Tail, Index, Next, [...Count, unknown]>]
  : readonly NormalizeJsonLiteral<Next>[]

type SetTupleIndexFromEnd<
  Values extends readonly unknown[],
  Distance extends number,
  Next,
  Count extends readonly unknown[] = [unknown]
> = Values extends readonly [...infer Rest, infer Last]
  ? Count["length"] extends Distance
    ? readonly [...Rest, NormalizeJsonLiteral<Next>]
    : readonly [...SetTupleIndexFromEnd<Rest, Distance, Next, [...Count, unknown]>, Last]
  : readonly NormalizeJsonLiteral<Next>[]

type SetTupleIndexAt<
  Values extends readonly unknown[],
  Index extends number,
  Next
> = `${Index}` extends `-${infer Distance extends number}`
  ? SetTupleIndexFromEnd<Values, Distance, Next>
  : SetTupleIndex<Values, Index, Next>

type InsertTupleIndex<
  Values extends readonly unknown[],
  Index extends number,
  Next,
  After extends boolean,
  Count extends readonly unknown[] = []
> = Values extends readonly [infer Head, ...infer Tail]
  ? Count["length"] extends Index
    ? After extends true
      ? readonly [Head, NormalizeJsonLiteral<Next>, ...Tail]
      : readonly [NormalizeJsonLiteral<Next>, Head, ...Tail]
    : readonly [Head, ...InsertTupleIndex<Tail, Index, Next, After, [...Count, unknown]>]
  : readonly NormalizeJsonLiteral<Next>[]

type InsertTupleIndexFromEnd<
  Values extends readonly unknown[],
  Distance extends number,
  Next,
  After extends boolean,
  Count extends readonly unknown[] = [unknown]
> = Values extends readonly [...infer Rest, infer Last]
  ? Count["length"] extends Distance
    ? After extends true
      ? readonly [...Rest, Last, NormalizeJsonLiteral<Next>]
      : readonly [...Rest, NormalizeJsonLiteral<Next>, Last]
    : readonly [...InsertTupleIndexFromEnd<Rest, Distance, Next, After, [...Count, unknown]>, Last]
  : readonly NormalizeJsonLiteral<Next>[]

type InsertTupleIndexAt<
  Values extends readonly unknown[],
  Index extends number,
  Next,
  After extends boolean
> = `${Index}` extends `-${infer Distance extends number}`
  ? InsertTupleIndexFromEnd<Values, Distance, Next, After>
  : InsertTupleIndex<Values, Index, Next, After>

// An index can carry a numeric brand. Infer the underlying number or
// literal before comparing it with tuple positions.
type NumericIndex<I extends number> =
  I extends (infer N extends number) & Omit<I, keyof number>
    ? keyof N extends keyof number ? N : number
    : number

export type JsonIndexNumber<I extends number> =
  NumericIndex<I extends Brand<any> ? Extract<Brand.Unbranded<I>, number> : I>

type Position<Segment> = Segment extends JsonPath.IndexSegment<infer I> ? JsonIndexNumber<I> : never

type IndexStep<
  Root,
  Index extends number,
  Operation extends string,
  Missing
> = Root extends readonly unknown[]
  // A dynamic index can select any position or miss the tuple. Distribute
  // literal unions before lookup so each position, including a miss, survives.
  ? number extends Root["length"] | Index
    ? Root[number] | Missing
    : Index extends number
      ? TupleIndexAt<Root, Index> | (TupleIndexAt<Root, Index> extends never ? Missing : never)
      : never
  : JsonPathUsageError<Operation, Root, JsonPath.IndexSegment<Index>, "index segments require an array-like json value">

type StepValue<
  Root,
  Segment extends JsonPath.CanonicalSegment,
  Operation extends string,
  Missing = null
> = Segment extends JsonPath.KeySegment<infer Key extends string>
  ? KeyStep<Root, JsonKey<Key>, Operation, Missing>
  : Segment extends JsonPath.IndexSegment
    ? IndexStep<Root, Position<Segment>, Operation, Missing>
    : Root | Missing

// An edited named property can coexist with a record index signature only
// when that signature also accepts its new value. Retain explicit siblings.
type WriteKey<Root, Key extends string, Value> = {
  readonly [K in keyof Root as K extends Key ? never : K]: Key extends K ? Root[K] | Value : Root[K]
} & { readonly [K in Key]: Value }

// A dynamic key might leave every known member alone. Insertion additionally
// preserves any member that is guaranteed to be present.
type WriteDynamicKey<Root, Key extends string, Value, Insert extends boolean> = {
  readonly [K in keyof Root]: [K & Key] extends [never] ? Root[K]
    : Insert extends true ? K extends RequiredKeys<Root> ? Root[K] : Root[K] | Value
    : Root[K] | Value
} & { readonly [K in Key]: Exclude<Root[keyof Root & Key], undefined> | Value }

type EditKey<Root, Key extends string, Value, Insert extends boolean> =
  Key extends unknown
    ? {} extends Record<Key, never> ? WriteDynamicKey<Root, Key, Value, Insert>
      : Insert extends false ? WriteKey<Root, Key, Value>
      : Key extends RequiredKeys<Root> ? Root
      : WriteKey<Root, Key, (Key extends keyof Root ? Exclude<Root[Key], undefined> : never) | Value>
    : never

type DeleteKey<Root, Key extends string> = Key extends unknown
  ? {} extends Record<Key, never>
    // Only matching named properties become optional. An index signature
    // already permits missing entries and must not acquire undefined values.
    ? { readonly [K in keyof Root as K extends Key & RequiredKeys<Root> ? never : K]: Root[K] }
      & { readonly [K in keyof Root as K extends Key & RequiredKeys<Root> ? K : never]?: Root[K] }
    : { readonly [K in keyof Root as K extends Key ? never : K]: Root[K] }
  : never

type StepSet<
  Root,
  Segment extends JsonPath.CanonicalSegment,
  Next,
  Operation extends string,
  Index extends number = Position<Segment>
> = Segment extends JsonPath.KeySegment<infer Key extends string>
  ? Root extends readonly unknown[]
    ? JsonPathUsageError<Operation, Root, Segment, "key segments cannot update arrays">
    : Root extends object
      ? EditKey<Root, JsonKey<Key>, NormalizeJsonLiteral<Next>, false>
      : JsonPathUsageError<Operation, Root, Segment, "key segments require an object-like json value">
  : Segment extends JsonPath.IndexSegment
    ? Root extends readonly unknown[]
      ? number extends Root["length"] | Index
        ? readonly (NormalizeJsonLiteral<Root[number]> | NormalizeJsonLiteral<Next>)[]
        : Index extends number ? SetTupleIndexAt<Root, Index, Next> : never
      : JsonPathUsageError<Operation, Root, Segment, "index segments require an array-like json value">
    : JsonPathUsageError<Operation, Root, Segment, "mutation paths require exact key/index segments">

type StepDelete<
  Root,
  Segment extends JsonPath.CanonicalSegment,
  Operation extends string,
  Index extends number = Position<Segment>
> = Segment extends JsonPath.KeySegment<infer Key extends string>
  ? Root extends readonly unknown[]
    ? JsonPathUsageError<Operation, Root, Segment, "key segments cannot delete from arrays">
    : Root extends object
      ? DeleteKey<Root, JsonKey<Key>>
      : JsonPathUsageError<Operation, Root, Segment, "key segments require an object-like json value">
  : Segment extends JsonPath.IndexSegment
    ? Root extends readonly unknown[]
      ? number extends Root["length"] ? Root
        : number extends Index ? readonly Root[number][]
        : Index extends number ? DropTupleIndexAt<Root, Index> : never
      : JsonPathUsageError<Operation, Root, Segment, "index segments require an array-like json value">
    : JsonPathUsageError<Operation, Root, Segment, "mutation paths require exact key/index segments">

type StepInsert<
  Root,
  Segment extends JsonPath.CanonicalSegment,
  Next,
  After extends boolean,
  Operation extends string,
  Index extends number = Position<Segment>
> = Segment extends JsonPath.IndexSegment
  ? Root extends readonly unknown[]
    ? number extends Root["length"] | Index
      ? readonly (NormalizeJsonLiteral<Root[number]> | NormalizeJsonLiteral<Next>)[]
      : Index extends number ? InsertTupleIndexAt<Root, Index, Next, After> : never
    : JsonPathUsageError<Operation, Root, Segment, "index segments require an array-like json value">
  : Segment extends JsonPath.KeySegment<infer Key extends string>
    ? Root extends readonly unknown[]
      ? JsonPathUsageError<Operation, Root, Segment, "key segments cannot insert into arrays">
      : Root extends object
        ? EditKey<Root, JsonKey<Key>, NormalizeJsonLiteral<Next>, true>
        : JsonPathUsageError<Operation, Root, Segment, "key segments require an object-like json value">
    : JsonPathUsageError<Operation, Root, Segment, "mutation paths require exact key/index segments">

type RecurseValue<
  Current,
  Segments extends readonly JsonPath.CanonicalSegment[],
  Operation extends string,
  Missing = null
> = Segments extends readonly [infer Head extends JsonPath.CanonicalSegment, ...infer Tail extends readonly JsonPath.CanonicalSegment[]]
  ? (StepValue<StripNull<Current>, Head, Operation, Missing> | (null extends Current ? Missing : never)) extends infer Next
    ? Tail extends readonly [] ? Next
      : Next extends JsonPathUsageError<any, any, any, any> ? Next
      : RecurseValue<Next, Tail, Operation, Missing>
    : never
  : NormalizeJsonLiteral<Current>

// Distribute literal positions before looking up a parent. An edit can only
// write a child back to the position from which it was read.
type EditSegment<
  Head extends JsonPath.CanonicalSegment,
  Value = Head extends JsonPath.IndexSegment ? Position<Head>
    : Head extends JsonPath.KeySegment<infer Key> ? Key : Head
> = Value extends number ? JsonPath.IndexSegment<Value>
  : Value extends string ? JsonPath.KeySegment<Value> : Head

// Validate the whole path before a missing parent can short-circuit it.
type RecurseEdit<
  Current,
  Segments extends readonly JsonPath.CanonicalSegment[],
  Operation extends string,
  Action extends "set" | "delete" | "insert",
  Next = never,
  After extends boolean = false
> = Segments extends readonly [infer Head extends JsonPath.ExactSegment, ...infer Tail extends readonly JsonPath.ExactSegment[]]
  ? Tail extends readonly []
    ? Action extends "delete" ? StepDelete<Current, Head, Operation>
      : Action extends "insert" ? StepInsert<Current, Head, Next, After, Operation>
      : StepSet<Current, Head, Next, Operation>
    // Match the complete path first so a union never mixes one path's
    // parent with another path's suffix.
    : EditSegment<Head> extends infer Parent
      ? Parent extends JsonPath.ExactSegment
        ? Current extends unknown
          ? StepValue<Current, Parent, Operation> extends infer Child
            // A missing or null parent leaves this document unchanged.
            ? Child extends null ? Current
              : Child extends JsonPathUsageError<any, any, any, any> ? Child
              : RecurseEdit<Child, Tail, Operation, Action, Next, After> extends infer Updated
                ? Updated extends JsonPathUsageError<any, any, any, any> ? Updated
                  : StepSet<Current, Parent, Updated, Operation>
                : never
            : never
          : never
        : JsonPathUsageError<Operation, Current, Parent, "mutation paths require exact key/index segments">
      : never
  : Segments extends readonly [] ? NormalizeJsonLiteral<Action extends "set" ? Next : Current>
  : JsonPathUsageError<Operation, Current, Segments, "mutation paths require exact key/index segments">

export type JsonValueAtPath<
  Root,
  PathValue extends JsonPath.Path<any>,
  Operation extends string = "json.get",
  Missing = null
> = RecurseValue<NormalizeJsonLiteral<Root>, JsonPath.SegmentsOf<PathValue>, Operation, Missing>

// PostgreSQL propagates SQL NULL from a nullable column or a path miss.
// A stored JSON null is a scalar, so it must still fail the edit guard.
export type JsonEditRoot<Base extends Expression.Any> = Base extends {
  readonly [ExpressionAst.TypeId]: ExpressionAst.JsonAccessNode<ExpressionAst.JsonAccessKind, infer Source, infer Segments>
} ? RecurseValue<NormalizeJsonLiteral<StoredJsonValueOf<Source>>, Segments, "json.get", never>
  : Base extends { readonly [ExpressionAst.TypeId]: { readonly jsonEditRoot: infer Root } } ? Root
  : StoredJsonValueOf<Base>

export type JsonSetAtPath<
  Root,
  PathValue extends JsonPath.Path<any>,
  Next,
  Operation extends string = "json.set"
> = RecurseEdit<NormalizeJsonLiteral<Root>, JsonPath.SegmentsOf<PathValue>, Operation, "set", Next>

export type JsonInsertAtPath<
  Root,
  PathValue extends JsonPath.Path<any>,
  Next,
  After extends boolean = false,
  Operation extends string = "json.insert"
> = RecurseEdit<NormalizeJsonLiteral<Root>, JsonPath.SegmentsOf<PathValue>, Operation, "insert", Next, After>

export type JsonDeleteAtPath<
  Root,
  PathValue extends JsonPath.Path<any>,
  Operation extends string = "json.delete"
> = RecurseEdit<NormalizeJsonLiteral<Root>, JsonPath.SegmentsOf<PathValue>, Operation, "delete">

type StripNullsTuple<Values extends readonly unknown[]> =
  Values extends readonly []
    ? readonly []
    : Values extends readonly [infer Head, ...infer Tail]
      ? readonly [JsonStripNullsResult<Head>, ...StripNullsTuple<Tail>]
      : readonly JsonStripNullsResult<Values[number]>[]

type StripNullsObject<ObjectType extends object> = (
  {
    readonly [Key in keyof ObjectType as Key extends string
      ? null extends NormalizeJsonLiteral<Exclude<ObjectType[Key], undefined>>
        ? never
        : Key
      : never]: JsonStripNullsResult<Exclude<ObjectType[Key], null>>
  } & {
    readonly [Key in keyof ObjectType as Key extends string
      ? null extends NormalizeJsonLiteral<Exclude<ObjectType[Key], undefined>>
        ? Key
        : never
      : never]?: JsonStripNullsResult<Exclude<ObjectType[Key], null>>
  }
)

export type JsonStripNullsResult<Value> =
  Value extends null ? null :
    Value extends readonly unknown[] ? StripNullsTuple<Value> :
      Value extends object ? StripNullsObject<Value> :
        Value

export type JsonBuildObject<
  Shape extends Record<string, unknown>
> = {
  readonly [K in keyof Shape]: NormalizeJsonLiteral<Shape[K]>
}

export type JsonBuildArray<
  Values extends readonly unknown[]
> = {
  readonly [K in keyof Values]: NormalizeJsonLiteral<Values[K]>
} & readonly unknown[]

export type JsonTextResult<Value> = Value extends JsonPrimitive ? `${Value}` : string

type JsonTypeNameOfNormalized<Value> =
  Value extends null ? "null"
    : Value extends string ? "string"
      : Value extends number ? "number"
        : Value extends boolean ? "boolean"
          : Value extends readonly unknown[] ? "array"
            : Value extends object ? "object"
              : "unknown"

export type JsonTypeName<Value> =
  [NormalizeJsonLiteral<Value>] extends [never]
    ? "unknown"
    : NormalizeJsonLiteral<Value> extends infer Normalized
      ? Normalized extends unknown
        ? JsonTypeNameOfNormalized<Normalized>
        : never
      : never

type JsonLengthResultOfNormalized<Value> =
  Value extends readonly unknown[] ? number :
    Value extends object ? number :
      null

export type JsonLengthResult<Value> =
  unknown extends Value ? number | null :
  [NormalizeJsonLiteral<Value>] extends [never]
    ? null
    : NormalizeJsonLiteral<Value> extends infer Normalized
      ? Normalized extends unknown
        ? JsonLengthResultOfNormalized<Normalized>
        : never
      : never

type JsonKeysResultOfNormalized<Value> =
  Value extends readonly unknown[]
    ? null
    : Value extends object
      ? readonly Extract<keyof Value, string>[]
      : null

export type JsonKeysResult<Value> =
  [NormalizeJsonLiteral<Value>] extends [never]
    ? null
    : NormalizeJsonLiteral<Value> extends infer Normalized
      ? Normalized extends unknown
        ? JsonKeysResultOfNormalized<Normalized>
        : never
      : never
