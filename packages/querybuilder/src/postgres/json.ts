import type { AstBackedExpression } from "../internal/query/dsl-expression-types.js"
import {
  accessPathOf, isExpression, isTarget, normalizeTarget, pathMutation,
  type JsonAccessExpression, type MutationOptions
} from "../internal/json/path-operation.js"
import type {
  JsonAccessEdit, JsonAccessEditGuard, JsonAccessEditOutput,
  JsonDeleteGuard, JsonDeleteOutputOf, JsonInsertGuard, JsonInsertOutputOf, JsonMutationResult,
  JsonPathGuard, JsonPathOutputOf, JsonSetGuard, JsonSetOutputOf
} from "../internal/query/dsl-json-types.js"
import type { StoredOf, WithoutStoredJson } from "../internal/json/storage.js"
import type * as Expression from "../internal/scalar.js"
import type * as ExpressionAst from "../internal/expression-ast.js"
import type { CheckJsonPath, JsonPathUsageError } from "../internal/json/errors.js"
import * as JsonPath from "../internal/json/path.js"
import type { JsonEditRoot, JsonTextResult } from "../internal/json/types.js"
import type { MergeAggregation, MergeDialect, MergeNullabilityTuple } from "../internal/query/plan-types.js"
import type { LiteralStringInput } from "../internal/table-options.js"
import type {
  JsonAccessBase, JsonAccessSegments, JsonObjectKeyOf, WithJsonPathAccess
} from "../internal/json/path-access.js"
import type { postgresDatatypes } from "./datatypes/index.js"
import * as Dsl from "./internal/dsl.js"

type PostgresJsonExpression<Runtime = unknown> = Expression.Scalar<
  Runtime,
  Expression.DbType.Json<"postgres" | "standard", "json" | "jsonb">,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type PostgresJsonbExpression<Runtime = unknown> = Expression.Scalar<
  Runtime,
  Expression.DbType.Json<"postgres", "jsonb">,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type AnyJsonExpression<Runtime = unknown> = Expression.Scalar<
  Runtime,
  Expression.DbType.Json<any, any>,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type ExactJsonPathInput = JsonPath.ExactSegment | JsonPath.Path<any>

type JsonPathPredicateExpression = Expression.Scalar<
  string | null,
  Expression.DbType.Any,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type JsonPathPredicateQuery = JsonPath.Path<any> | JsonPathPredicateExpression | string

type JsonPathPredicateQueryInput<Query extends JsonPathPredicateQuery> =
  Query extends string ? LiteralStringInput<Query> : Query

type ExactJsonPathUsageError<Target> = {
  readonly __effect_qb_error__: "effect-qb: postgres json helpers only accept exact key/index paths"
  readonly __effect_qb_json_path__: Target
  readonly __effect_qb_hint__: "Use Postgres.Jsonb.key(), wildcard(), slice(), or descend() in a pipe when you need jsonb path traversal"
}

type ExactJsonPathGuard<Target> = Target extends JsonPath.Path<any>
  ? JsonPath.IsExactPath<Target> extends true ? unknown : ExactJsonPathUsageError<Target>
  : Target extends JsonPath.ExactSegment
    ? unknown
    : ExactJsonPathUsageError<Target>

type JsonSetOutputWithCreateMissing<
  Root,
  Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment,
  Next,
  Operation extends string,
  CreateMissing extends boolean
> = false extends CreateMissing
  ? Root | JsonSetOutputOf<Root, Target, Next, Operation>
  : JsonSetOutputOf<Root, Target, Next, Operation>

type JsonbOnlyUsageError<
  Operation extends string,
  Value extends PostgresJsonExpression<any>
> = {
  readonly __effect_qb_error__: "effect-qb: postgres jsonb helpers require a jsonb expression"
  readonly __effect_qb_json_operation__: Operation
  readonly __effect_qb_received_kind__: Expression.DbTypeOf<Value>["kind"]
  readonly __effect_qb_hint__: "Use Column.jsonb(...), Cast.to(..., Type.jsonb()), or Postgres.Jsonb.toJsonb(...)"
}

type JsonbBaseGuard<
  Base extends PostgresJsonExpression<any>,
  Operation extends string
> = Expression.DbTypeOf<Base> extends Expression.DbType.Json<"postgres", "jsonb">
  ? unknown
  : JsonbOnlyUsageError<Operation, Base>

type JsonPathSegmentsOf<Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment> =
  Target extends JsonPath.Path<infer Segments extends readonly JsonPath.CanonicalSegment[]> ? Segments :
    Target extends JsonPath.CanonicalSegment ? readonly [Target] :
      readonly []

type JsonGetAccessKind<Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment> =
  Target extends JsonPath.Path<any>
    ? JsonPath.IsExactPath<Target> extends true ? "jsonPath" : "jsonTraverse"
    : Target extends JsonPath.ExactSegment ? "jsonGet" : "jsonAccess"

type JsonTextAccessKind<Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment> =
  Target extends JsonPath.Path<any>
    ? JsonPath.IsExactPath<Target> extends true ? "jsonPathText" : "jsonTraverseText"
    : Target extends JsonPath.ExactSegment ? "jsonGetText" : "jsonAccessText"

type PostgresTextDb = ReturnType<typeof postgresDatatypes.text>
type PostgresBoolDb = ReturnType<typeof postgresDatatypes.boolean>

type DialectOf<Value extends Expression.Any> = Value[typeof Expression.TypeId]["dialect"]
type ScalarKindOf<Value extends Expression.Any> =
  Extract<Expression.KindOf<Value>, "scalar"> extends never
    ? Expression.KindOf<Value>
    : Extract<Expression.KindOf<Value>, "scalar">

type JsonResultExpression<
  Runtime,
  Db extends Expression.DbType.Json<any, any>,
  Kind extends Expression.ScalarKind,
  Dependencies extends Expression.BindingId,
  Ast extends ExpressionAst.Any,
  Dialect extends string
> = AstBackedExpression<Runtime, WithoutStoredJson<Db>, Expression.Nullability, Dialect, Kind, Dependencies, Ast>

type JsonDbOf<Base extends PostgresJsonExpression<any>> =
  Expression.DbTypeOf<Base> extends Expression.DbType.Json<"postgres", infer Variant>
    ? Expression.DbType.Json<"postgres", Variant>
    : Expression.DbType.Json<"postgres", "json">

type JsonGetResultExpression<
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment,
  Operation extends string
> = WithJsonPathAccess<JsonResultExpression<
  JsonPathOutputOf<StoredOf<Base>, Target, Operation>,
  JsonDbOf<Base>,
  Expression.KindOf<Base>,
  Expression.DependenciesOf<Base>,
  ExpressionAst.JsonAccessNode<JsonGetAccessKind<Target>, Base, JsonPathSegmentsOf<Target>>,
  DialectOf<Base>
>>

type JsonTextRuntime<
  Base extends AnyJsonExpression<any>,
  Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment
> =
  JsonTextResult<Exclude<JsonPathOutputOf<StoredOf<Base>, Target, "json.text">, JsonPathUsageError<any, any, any, any> | null>> |
  (null extends JsonPathOutputOf<StoredOf<Base>, Target, "json.text"> ? null : never)

type JsonTextResultExpression<
  Base extends AnyJsonExpression<any>,
  Target extends JsonPath.Path<any> | JsonPath.CanonicalSegment
> = AstBackedExpression<
  JsonTextRuntime<Base, Target>,
  PostgresTextDb,
  Expression.Nullability,
  DialectOf<Base>,
  Expression.KindOf<Base>,
  Expression.DependenciesOf<Base>,
  ExpressionAst.JsonAccessNode<JsonTextAccessKind<Target>, Base, JsonPathSegmentsOf<Target>>
>

type JsonTextValueRuntime<Value extends Expression.Any> =
  (Exclude<StoredOf<Value>, JsonPathUsageError<any, any, any, any> | null> extends infer Runtime
    ? Runtime extends string ? Runtime : string
    : string) |
  (null extends StoredOf<Value> ? null : never)

type JsonTextValueNullability<Value extends Expression.Any> =
  null extends JsonTextValueRuntime<Value> ? "maybe" : "never"

type JsonAccessTextResultExpression<Value extends AnyJsonExpression<any>> =
  Value extends JsonAccessExpression
    ? AstBackedExpression<
        JsonTextValueRuntime<Value>,
        PostgresTextDb,
        JsonTextValueNullability<Value>,
        DialectOf<Value>,
        ScalarKindOf<Value>,
        Expression.DependenciesOf<Value>,
        ExpressionAst.JsonAccessNode<
          "jsonPathText",
          JsonAccessBase<Value>,
          JsonAccessSegments<Value>
        >
      >
    : JsonTextTerminalExpression<Value>

type JsonTextTerminalExpression<
  Base extends AnyJsonExpression<any>
> = AstBackedExpression<
  string | null,
  PostgresTextDb,
  Expression.Nullability,
  DialectOf<Base>,
  Expression.KindOf<Base>,
  Expression.DependenciesOf<Base>,
  ExpressionAst.JsonAccessNode<"jsonPathText", Base>
>

type JsonPredicateExpression<Base extends PostgresJsonExpression<any>> = AstBackedExpression<
  boolean,
  PostgresBoolDb,
  Expression.NullabilityOf<Base>,
  DialectOf<Base>,
  Expression.KindOf<Base>,
  Expression.DependenciesOf<Base>,
  ExpressionAst.JsonKeyPredicateNode<ExpressionAst.JsonKeyPredicateKind, Base>
>

type JsonPathPredicateResult<
  Base extends Expression.Any,
  Query,
  Nullable extends Expression.Nullability = Query extends Expression.Any
    ? MergeNullabilityTuple<[Base, Query]>
    : Expression.NullabilityOf<Base>,
  Kind extends ExpressionAst.JsonQueryPredicateKind = "jsonPathExists"
> = AstBackedExpression<
  Nullable extends "never" ? boolean : boolean | null,
  PostgresBoolDb,
  Nullable,
  Query extends Expression.Any ? MergeDialect<"postgres", DialectOf<Query>> : "postgres",
  Query extends Expression.Any ? MergeAggregation<Expression.KindOf<Base>, Expression.KindOf<Query>> : Expression.KindOf<Base>,
  Expression.DependenciesOf<Base> | (Query extends Expression.Any ? Expression.DependenciesOf<Query> : never),
  ExpressionAst.JsonQueryPredicateNode<Kind, Base,
    Query extends JsonPath.CanonicalSegment | JsonPath.Path<any> ? JsonPath.Path<JsonPathSegmentsOf<Query>> : Extract<Query, Expression.Any | string>>
>

type JsonbPathInput = JsonPath.Path<any> | JsonPath.CanonicalSegment | string

type JsonbPathExistsArgs =
  | readonly [access: PostgresJsonbExpression<any> & JsonAccessExpression]
  | readonly [query: JsonbPathInput]
  | readonly [base: PostgresJsonbExpression<any>, query: JsonbPathInput | JsonPathPredicateExpression]

type JsonbPathExistsResult<Args extends JsonbPathExistsArgs> =
  Args extends readonly [infer Base extends PostgresJsonbExpression<any>, infer Query]
    ? JsonPathPredicateResult<Base, Query>
    : Args extends readonly [infer Access extends PostgresJsonbExpression<any>]
      ? JsonPathPredicateResult<JsonAccessBase<Access>, JsonPath.Path<JsonAccessSegments<Access>>>
      : <Base extends PostgresJsonbExpression<any>>(base: Base) => JsonPathPredicateResult<Base, Args[0]>

type JsonbDeleteResult<
  Base extends PostgresJsonbExpression<any>,
  Target extends ExactJsonPathInput,
  Operation extends string
> = WithJsonPathAccess<JsonResultExpression<
  JsonDeleteOutputOf<JsonEditRoot<Base>, Target, Operation>,
  Expression.DbTypeOf<Base>,
  Expression.KindOf<Base>,
  Expression.DependenciesOf<Base>,
  ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Base, JsonPathSegmentsOf<Target>>,
  DialectOf<Base>
>>

// Keep the complete source and path unions until every alternative passes
// the same check. Distributing a guard first lets one valid arm erase errors.
type DeleteTarget = JsonPath.ExactSegment | JsonPath.Path<readonly JsonPath.ExactSegment[]>
type JsonbDeleteArgs =
  | [access: PostgresJsonbExpression<any> & JsonAccessExpression]
  | [path: DeleteTarget]
  | [base: PostgresJsonbExpression<any>, path: DeleteTarget]

type JsonbDeleteCheck<Args, Op extends "json.delete" | "json.remove"> =
  Args extends [infer Base extends PostgresJsonbExpression<any>, infer Target extends DeleteTarget]
    ? JsonDeleteOutputOf<JsonEditRoot<Base>, Target, Op>
    : Args extends [infer Value]
      ? Value extends PostgresJsonbExpression<any> & JsonAccessExpression
        ? JsonAccessEditOutput<Value, Op>
        : never
      : never

// Keep the destination constraint when the stored shape is still generic.
// An intersection with any would also accept a document without a path.
type EditAccess<Value, Op extends "json.set" | "json.insert"> =
  unknown extends JsonAccessEditGuard<Value, Op> ? unknown : JsonAccessEditGuard<Value, Op>

type JsonbDelete<Operation extends "json.delete" | "json.remove"> = <
  const Args extends JsonbDeleteArgs
>(
  ...args: Args & (JsonbDeleteArgs extends Args ? unknown : CheckJsonPath<JsonbDeleteCheck<Args, Operation>>)
) => Args extends [infer Base extends PostgresJsonbExpression<any>, infer Target extends DeleteTarget]
  ? JsonbDeleteResult<Base, Target, Operation>
  : Args extends [infer First extends DeleteTarget]
    ? <Doc extends PostgresJsonbExpression<any>>(
        base: Doc & JsonDeleteGuard<JsonEditRoot<NoInfer<Doc>>, First, Operation>
      ) => JsonbDeleteResult<Doc, First, Operation>
    : Args extends [infer Access extends PostgresJsonbExpression<any>]
      ? JsonAccessEdit<Access, Operation>
      : never

type JsonTextCallResult<
  First,
  Second,
  AllowedTarget extends JsonPath.CanonicalSegment | JsonPath.Path<any>
> =
  First extends AllowedTarget
    ? <Base extends PostgresJsonExpression<any>>(base: Base) => JsonTextResultExpression<Base, First>
    : First extends PostgresJsonExpression<any>
      ? [Second] extends [undefined]
        ? JsonAccessTextResultExpression<First>
        : Second extends AllowedTarget
          ? JsonTextResultExpression<First, Second>
          : never
      : never

interface JsonbBaseSegmentOperation<Segment extends JsonPath.CanonicalSegment> {
  <Base extends PostgresJsonbExpression<any>>(
    base: Base & JsonPathGuard<StoredOf<NoInfer<Base>>, Segment, "json.get">
  ): JsonGetResultExpression<Base, Segment, "json.get">
}

interface JsonbKeySegmentOperation<Key extends string>
  extends JsonbBaseSegmentOperation<JsonPath.KeySegment<Key>>, JsonPath.KeySegment<Key> {}

interface JsonbIndexSegmentOperation<Index extends number>
  extends JsonbBaseSegmentOperation<JsonPath.IndexSegment<Index>>, JsonPath.IndexSegment<Index> {}

interface JsonbWildcardSegmentOperation
  extends JsonbBaseSegmentOperation<JsonPath.WildcardSegment>, JsonPath.WildcardSegment {}

interface JsonbSliceSegmentOperation<
  Start extends number | undefined,
  End extends number | undefined
> extends JsonbBaseSegmentOperation<JsonPath.SliceSegment<Start, End>>, JsonPath.SliceSegment<Start, End> {}

interface JsonbDescendSegmentOperation
  extends JsonbBaseSegmentOperation<JsonPath.DescendSegment>, JsonPath.DescendSegment {}

type JsonbSegmentOperation<Segment extends JsonPath.CanonicalSegment> =
  Segment extends JsonPath.KeySegment<infer Key extends string> ? JsonbKeySegmentOperation<Key> :
    Segment extends JsonPath.IndexSegment<infer Index extends number> ? JsonbIndexSegmentOperation<Index> :
      Segment extends JsonPath.WildcardSegment ? JsonbWildcardSegmentOperation :
        Segment extends JsonPath.SliceSegment<infer Start extends number | undefined, infer End extends number | undefined> ? JsonbSliceSegmentOperation<Start, End> :
          Segment extends JsonPath.DescendSegment ? JsonbDescendSegmentOperation :
            never

const emptyPath = /*#__PURE__*/ JsonPath.path()

const jsonGetDirect = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target>
): JsonGetResultExpression<Base, Target, "json.get"> =>
  Dsl.jsonGet(base as never, normalizeTarget(target) as never) as unknown as JsonGetResultExpression<Base, Target, "json.get">

const jsonTextDirect = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target>
): JsonTextResultExpression<Base, Target> =>
  Dsl.jsonText(base as never, normalizeTarget(target) as never) as unknown as JsonTextResultExpression<Base, Target>

const jsonbGetDirect = <
  Base extends PostgresJsonbExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.get">
): JsonGetResultExpression<Base, Target, "json.get"> =>
  Dsl.jsonGet(base as Base, normalizeTarget(target)) as unknown as JsonGetResultExpression<Base, Target, "json.get">

const jsonbTextDirect = <
  Base extends PostgresJsonbExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.text">
): JsonTextResultExpression<Base, Target> =>
  Dsl.jsonText(base as Base, normalizeTarget(target)) as unknown as JsonTextResultExpression<Base, Target>

const jsonbSegmentOperation = <Segment extends JsonPath.CanonicalSegment>(
  segment: Segment
): JsonbSegmentOperation<Segment> =>
  Object.assign(
    ((base: PostgresJsonbExpression<any>) => jsonbGetDirect(base as never, segment as never)) as unknown as JsonbSegmentOperation<Segment>,
    segment
  )

export const get = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonExpression<any>) => jsonGetDirect(base as never, first as never)
    }
    return first
  }
  return jsonGetDirect(args[0] as never, args[1] as never)
}) as unknown as {
    <Base extends PostgresJsonExpression<any>, Target extends ExactJsonPathInput>(
      base: Base,
      target: Target & ExactJsonPathGuard<Target> & JsonPathGuard<StoredOf<Base>, Target, "json.get">
    ): JsonGetResultExpression<Base, Target, "json.get">
    <Target extends ExactJsonPathInput>(
      target: Target & ExactJsonPathGuard<Target>
    ): <Base extends PostgresJsonExpression<any>>(
      base: Base & JsonPathGuard<StoredOf<NoInfer<Base>>, Target, "json.get">
    ) => JsonGetResultExpression<Base, Target, "json.get">
    <Base>(base: Base & PostgresJsonExpression<any>): Base & PostgresJsonExpression<any>
  }

export const access = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target> & JsonPathGuard<StoredOf<Base>, Target, "json.access">
): ReturnType<typeof Dsl.jsonAccess<Base, Target>> => Dsl.jsonAccess<Base, Target>(base, normalizeTarget(target))

export const traverse = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target> & JsonPathGuard<StoredOf<Base>, Target, "json.traverse">
): ReturnType<typeof Dsl.jsonTraverse<Base, Target>> => Dsl.jsonTraverse<Base, Target>(base, normalizeTarget(target))

export const text = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonExpression<any>) => jsonTextDirect(base as never, first as never)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    return access === undefined
      ? Dsl.jsonText(first as never, emptyPath as never)
      : jsonTextDirect(access.base as never, access.path as never)
  }
  return jsonTextDirect(args[0] as never, args[1] as never)
}) as unknown as <Base extends PostgresJsonExpression<any>>(base: Base) => JsonAccessTextResultExpression<Base>

export const accessText = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target> & JsonPathGuard<StoredOf<Base>, Target, "json.accessText">
): ReturnType<typeof Dsl.jsonAccessText<Base, Target>> => Dsl.jsonAccessText<Base, Target>(base, normalizeTarget(target))

export const traverseText = <
  Base extends PostgresJsonExpression<any>,
  Target extends ExactJsonPathInput
>(
  base: Base,
  target: Target & ExactJsonPathGuard<Target> & JsonPathGuard<StoredOf<Base>, Target, "json.traverseText">
): ReturnType<typeof Dsl.jsonTraverseText<Base, Target>> => Dsl.jsonTraverseText<Base, Target>(base, normalizeTarget(target))

export const buildObject = Dsl.jsonBuildObject

export const buildArray = Dsl.jsonBuildArray

export const toJson = Dsl.jsonToJson

export const typeOf = Dsl.jsonTypeOf

export const length = Dsl.jsonLength

export const keys = Dsl.jsonKeys

export const stripNulls = Dsl.jsonStripNulls

export const pathMatch = <
  Base extends PostgresJsonExpression<any>,
  Query extends JsonPathPredicateQuery
>(
  base: Base,
  query: Query & JsonPathPredicateQueryInput<Query>
) => Dsl.jsonPathMatch<Base, Query>(base, query as JsonPathPredicateQueryInput<Query>) as unknown as JsonPathPredicateResult<Base, Query, "maybe", "jsonPathMatch">

export const delete_ = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base,
  target: Target & JsonDeleteGuard<JsonEditRoot<Base>, Target, "json.delete">
): JsonResultExpression<
  JsonDeleteOutputOf<JsonEditRoot<Base>, Target, "json.delete">,
  Expression.DbTypeOf<Base>, Expression.KindOf<Base>, Expression.DependenciesOf<Base>,
  ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Base, JsonPathSegmentsOf<Target>>, DialectOf<Base>
> => Dsl.jsonDelete(base as any, normalizeTarget(target) as any) as unknown as JsonResultExpression<
  JsonDeleteOutputOf<JsonEditRoot<Base>, Target, "json.delete">,
  Expression.DbTypeOf<Base>, Expression.KindOf<Base>, Expression.DependenciesOf<Base>,
  ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Base, JsonPathSegmentsOf<Target>>, DialectOf<Base>
>

export const remove = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base,
  target: Target & JsonDeleteGuard<JsonEditRoot<Base>, Target, "json.remove">
): JsonResultExpression<
  JsonDeleteOutputOf<JsonEditRoot<Base>, Target, "json.remove">,
  Expression.DbTypeOf<Base>, Expression.KindOf<Base>, Expression.DependenciesOf<Base>,
  ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Base, JsonPathSegmentsOf<Target>>, DialectOf<Base>
> => Dsl.jsonRemove(base as any, normalizeTarget(target) as any) as unknown as JsonResultExpression<
  JsonDeleteOutputOf<JsonEditRoot<Base>, Target, "json.remove">,
  Expression.DbTypeOf<Base>, Expression.KindOf<Base>, Expression.DependenciesOf<Base>,
  ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Base, JsonPathSegmentsOf<Target>>, DialectOf<Base>
>

export { delete_ as delete }

/** Postgres shared JSON helpers for exact paths and functions that work on both json and jsonb. */
export const json = {
  get,
  access,
  traverse,
  text,
  accessText,
  traverseText,
  buildObject,
  buildArray,
  toJson,
  typeOf,
  length,
  keys,
  stripNulls,
  pathMatch,
  delete: delete_,
  remove
}

export const jsonbFocus = JsonPath.focus

export const jsonbReplace = <
  Target extends JsonPath.NonEmptyFocus,
  Next extends Parameters<typeof Dsl.jsonSet>[2],
  CreateMissing extends boolean = true
>(
  target: Target,
  next: Next,
  options?: { readonly createMissing?: CreateMissing }
) => <Base extends PostgresJsonExpression<any>>(
  base: Base & JsonbBaseGuard<NoInfer<Base>, "jsonb.replace"> & JsonSetGuard<JsonEditRoot<NoInfer<Base>>, Target, NoInfer<Next>, "json.set">
): JsonMutationResult<"jsonSet", JsonSetOutputWithCreateMissing<JsonEditRoot<Base>, Target, Next, "json.set", CreateMissing>, Base, Next, JsonPathSegmentsOf<Target>, CreateMissing> => Dsl.jsonSet(base as never, normalizeTarget(target) as never, next as never, options as never) as never

export const jsonbKey = <const Key extends string>(value: Key): JsonbSegmentOperation<JsonPath.KeySegment<Key>> =>
  jsonbSegmentOperation(JsonPath.key(value))

export const jsonbIndex = <const Index extends number>(value: JsonPath.IndexInput<Index, -2147483648, 2147483647>): JsonbSegmentOperation<JsonPath.IndexSegment<Index>> =>
  jsonbSegmentOperation(JsonPath.index<Index>(value))

export const jsonbWildcard = (): JsonbSegmentOperation<JsonPath.WildcardSegment> =>
  jsonbSegmentOperation(JsonPath.wildcard())

export const jsonbSlice = <
  const Start extends number | undefined = undefined,
  const End extends number | undefined = undefined
>(
  start?: JsonPath.IndexInput<Start, -2147483648, 2147483647>,
  end?: JsonPath.IndexInput<End, -2147483648, 2147483647>
): JsonbSegmentOperation<JsonPath.SliceSegment<Start, End>> =>
  jsonbSegmentOperation(JsonPath.slice<Start, End>(start, end))

export const jsonbDescend = (): JsonbSegmentOperation<JsonPath.DescendSegment> =>
  jsonbSegmentOperation(JsonPath.descend())

export const jsonbGet = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonbExpression<any>) => jsonbGetDirect(base as never, first as never)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    return access === undefined
      ? first
      : jsonbGetDirect(access.base as never, access.path as never)
  }
  return jsonbGetDirect(args[0] as never, args[1] as never)
}) as unknown as {
  <Base>(
    base: Base & PostgresJsonbExpression<any>
  ): Base & PostgresJsonbExpression<any>
  <Base extends PostgresJsonbExpression<any>, Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>>(
    base: Base,
    target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.get">
  ): JsonGetResultExpression<Base, Target, "json.get">
  <Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>>(
    target: Target
  ): <Base extends PostgresJsonbExpression<any>>(
    base: Base & JsonPathGuard<StoredOf<NoInfer<Base>>, Target, "json.get">
  ) => JsonGetResultExpression<Base, Target, "json.get">
}

export const jsonbAccess = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.access">,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.access">
): ReturnType<typeof Dsl.jsonAccess<Base, Target>> => Dsl.jsonAccess<Base, Target>(base as Base, normalizeTarget(target))

export const jsonbTraverse = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.traverse">,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.traverse">
): ReturnType<typeof Dsl.jsonTraverse<Base, Target>> => Dsl.jsonTraverse<Base, Target>(base as Base, normalizeTarget(target))

export const jsonbText = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonbExpression<any>) => jsonbTextDirect(base as never, first as never)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    return access === undefined
      ? Dsl.jsonText(first as never, emptyPath as never)
      : jsonbTextDirect(access.base as never, access.path as never)
  }
  return jsonbTextDirect(args[0] as never, args[1] as never)
}) as unknown as <Base extends PostgresJsonbExpression<any>>(base: Base) => JsonAccessTextResultExpression<Base>

export const jsonbAccessText = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.accessText">,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.accessText">
): ReturnType<typeof Dsl.jsonAccessText<Base, Target>> => Dsl.jsonAccessText<Base, Target>(base as Base, normalizeTarget(target))

export const jsonbTraverseText = <
  Base extends PostgresJsonExpression<any>,
  Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.traverseText">,
  target: Target & JsonPathGuard<StoredOf<Base>, Target, "json.traverseText">
): ReturnType<typeof Dsl.jsonTraverseText<Base, Target>> => Dsl.jsonTraverseText<Base, Target>(base as Base, normalizeTarget(target))

export const jsonbContains = <
  Left extends PostgresJsonExpression<any>,
  Right extends Parameters<typeof Dsl.jsonContains>[1]
>(
  left: Left & JsonbBaseGuard<Left, "jsonb.contains">,
  right: Right
) => Dsl.jsonContains(left as Left, right)

export const jsonbContainedBy = <
  Left extends PostgresJsonExpression<any>,
  Right extends Parameters<typeof Dsl.jsonContainedBy>[1]
>(
  left: Left & JsonbBaseGuard<Left, "jsonb.containedBy">,
  right: Right
) => Dsl.jsonContainedBy(left as Left, right)

export const jsonbHasKey = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [key] = args
    return (base: PostgresJsonExpression<any>) => Dsl.jsonHasKey(base as never, key as never)
  }
  const [base, key] = args
  return Dsl.jsonHasKey(base as never, key as never)
}) as {
  <Base extends PostgresJsonExpression<any>, Key extends JsonObjectKeyOf<Base>>(
    base: Base & JsonbBaseGuard<Base, "jsonb.hasKey">,
    key: Key
  ): JsonPredicateExpression<Base>
  <Key extends string>(
    key: Key
  ): <Base extends PostgresJsonExpression<any>>(
    base: Base & JsonbBaseGuard<Base, "jsonb.hasKey"> & (Key extends JsonObjectKeyOf<Base> ? unknown : never)
  ) => JsonPredicateExpression<Base>
}

export const jsonbKeyExists = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [key] = args
    return (base: PostgresJsonExpression<any>) => Dsl.jsonKeyExists(base as never, key as never)
  }
  const [base, key] = args
  return Dsl.jsonKeyExists(base as never, key as never)
}) as {
  <Base extends PostgresJsonExpression<any>, Key extends JsonObjectKeyOf<Base>>(
    base: Base & JsonbBaseGuard<Base, "jsonb.keyExists">,
    key: Key
  ): JsonPredicateExpression<Base>
  <Key extends string>(
    key: Key
  ): <Base extends PostgresJsonExpression<any>>(
    base: Base & JsonbBaseGuard<Base, "jsonb.keyExists"> & (Key extends JsonObjectKeyOf<Base> ? unknown : never)
  ) => JsonPredicateExpression<Base>
}

export const jsonbHasAnyKeys = ((base: PostgresJsonExpression<any>, ...keys: readonly string[]) =>
  Dsl.jsonHasAnyKeys(base as never, ...(keys as [string, ...string[]]))) as {
  <Base extends PostgresJsonExpression<any>, Keys extends readonly [JsonObjectKeyOf<Base>, ...JsonObjectKeyOf<Base>[]]>(
    base: Base & JsonbBaseGuard<Base, "jsonb.hasAnyKeys">,
    ...keys: Keys
  ): JsonPredicateExpression<Base>
}

export const jsonbHasAllKeys = ((base: PostgresJsonExpression<any>, ...keys: readonly string[]) =>
  Dsl.jsonHasAllKeys(base as never, ...(keys as [string, ...string[]]))) as {
  <Base extends PostgresJsonExpression<any>, Keys extends readonly [JsonObjectKeyOf<Base>, ...JsonObjectKeyOf<Base>[]]>(
    base: Base & JsonbBaseGuard<Base, "jsonb.hasAllKeys">,
    ...keys: Keys
  ): JsonPredicateExpression<Base>
}

export const jsonbDelete = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonbExpression<any>) => Dsl.jsonDelete(base as any, normalizeTarget(first) as any)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    if (access === undefined) {
      throw new Error("Jsonb.delete requires a piped JSON path or an explicit target")
    }
    return Dsl.jsonDelete(access.base as any, access.path as any)
  }
  return Dsl.jsonDelete(args[0] as any, normalizeTarget(args[1] as JsonPath.CanonicalSegment | JsonPath.Path<any>) as any)
}) as unknown as JsonbDelete<"json.delete">

export const jsonbRemove = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first)) {
      return (base: PostgresJsonbExpression<any>) => Dsl.jsonRemove(base as any, normalizeTarget(first) as any)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    if (access === undefined) {
      throw new Error("Jsonb.remove requires a piped JSON path or an explicit target")
    }
    return Dsl.jsonRemove(access.base as any, access.path as any)
  }
  return Dsl.jsonRemove(args[0] as any, normalizeTarget(args[1] as JsonPath.CanonicalSegment | JsonPath.Path<any>) as any)
}) as unknown as JsonbDelete<"json.remove">

export const jsonbSet = /*#__PURE__*/ pathMutation("Jsonb.set", Dsl.jsonSet) as {
  <Next extends Parameters<typeof Dsl.jsonSet>[2], CreateMissing extends boolean = true, Options extends object = object>(
    next: Next,
    options?: MutationOptions<Next, Options, "createMissing", CreateMissing>
  ): <Base extends PostgresJsonbExpression<any> & JsonAccessExpression>(
    base: Base & NoInfer<EditAccess<Base, "json.set">>
  ) => JsonAccessEdit<Base, "json.set", Next, CreateMissing>
  <Base extends PostgresJsonbExpression<any> & JsonAccessExpression, Next extends Parameters<typeof Dsl.jsonSet>[2], CreateMissing extends boolean = true>(
    base: Base & NoInfer<EditAccess<Base, "json.set">>,
    next: Next,
    options?: {
      readonly createMissing?: CreateMissing
    }
  ): JsonAccessEdit<Base, "json.set", Next, CreateMissing>
  <Base extends PostgresJsonbExpression<any>, Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>, Next extends Parameters<typeof Dsl.jsonSet>[2], CreateMissing extends boolean = true>(
    base: Base,
    target: Target & JsonSetGuard<JsonEditRoot<Base>, Target, NoInfer<Next>, "json.set">,
    next: Next,
    options?: {
      readonly createMissing?: CreateMissing
    }
  ): JsonMutationResult<"jsonSet", JsonSetOutputWithCreateMissing<JsonEditRoot<Base>, Target, Next, "json.set", CreateMissing>, Base, Next, JsonPathSegmentsOf<Target>, CreateMissing>
}

export const jsonbInsert = /*#__PURE__*/ pathMutation("Jsonb.insert", Dsl.jsonInsert) as {
  <Next extends Parameters<typeof Dsl.jsonInsert>[2], InsertAfter extends boolean = false, Options extends object = object>(
    next: Next,
    options?: MutationOptions<Next, Options, "insertAfter", InsertAfter>
  ): <Base extends PostgresJsonbExpression<any> & JsonAccessExpression>(
    base: Base & NoInfer<EditAccess<Base, "json.insert">>
  ) => JsonAccessEdit<Base, "json.insert", Next, InsertAfter>
  <Base extends PostgresJsonbExpression<any> & JsonAccessExpression, Next extends Parameters<typeof Dsl.jsonInsert>[2], InsertAfter extends boolean = false>(
    base: Base & NoInfer<EditAccess<Base, "json.insert">>,
    next: Next,
    options?: {
      readonly insertAfter?: InsertAfter
    }
  ): JsonAccessEdit<Base, "json.insert", Next, InsertAfter>
  <Base extends PostgresJsonbExpression<any>, Target extends JsonPath.CanonicalSegment | JsonPath.Path<any>, Next extends Parameters<typeof Dsl.jsonInsert>[2], InsertAfter extends boolean = false>(
    base: Base,
    target: Target & JsonInsertGuard<JsonEditRoot<Base>, Target, NoInfer<Next>, NoInfer<InsertAfter>, "json.insert">,
    next: Next,
    options?: {
      readonly insertAfter?: InsertAfter
    }
  ): JsonMutationResult<"jsonInsert", JsonInsertOutputOf<JsonEditRoot<Base>, Target, Next, InsertAfter, "json.insert">, Base, Next, JsonPathSegmentsOf<Target>, InsertAfter>
}

export const jsonbConcat = Dsl.jsonConcat

export const jsonbMerge = Dsl.jsonMerge

export const jsonbBuildObject = Dsl.jsonbBuildObject

export const jsonbBuildArray = Dsl.jsonbBuildArray

export const jsonbToJsonb = Dsl.jsonToJsonb

export const jsonbTypeOf = <
  Base extends PostgresJsonExpression<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.typeOf">
) => Dsl.jsonTypeOf(base as Base)

export const jsonbLength = <
  Base extends PostgresJsonExpression<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.length">
) => Dsl.jsonLength(base as Base)

export const jsonbKeys = <
  Base extends PostgresJsonExpression<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.keys">
) => Dsl.jsonKeys(base as Base)

export const jsonbStripNulls = <
  Base extends PostgresJsonExpression<any>
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.stripNulls">
): ReturnType<typeof Dsl.jsonStripNulls<Base>> => Dsl.jsonStripNulls(base as Base)

export const jsonbPathExists = ((...args: readonly [unknown] | readonly [unknown, unknown]) => {
  if (args.length === 1) {
    const [first] = args
    if (isTarget(first) || typeof first === "string") {
      return (base: PostgresJsonbExpression<any>) => Dsl.jsonPathExists(base as any, isTarget(first) ? normalizeTarget(first) as any : first as any)
    }
    const access = isExpression(first) ? accessPathOf(first) : undefined
    if (access === undefined) {
      throw new Error("Jsonb.pathExists requires a piped JSON path or an explicit query")
    }
    return Dsl.jsonPathExists(access.base as any, access.path as any)
  }
  const [base, query] = args
  return Dsl.jsonPathExists(base as any, isTarget(query) ? normalizeTarget(query) as any : query as any)
}) as unknown as <const Args extends JsonbPathExistsArgs>(
  ...args: Args & { readonly [K in keyof Args]: Args[K] extends string ? LiteralStringInput<Args[K]> : Args[K] }
) => JsonbPathExistsResult<Args>

export const jsonbPathMatch = <
  Base extends PostgresJsonExpression<any>,
  Query extends JsonPathPredicateQuery
>(
  base: Base & JsonbBaseGuard<Base, "jsonb.pathMatch">,
  query: Query & JsonPathPredicateQueryInput<Query>
) => Dsl.jsonPathMatch<Base, Query>(base, query as JsonPathPredicateQueryInput<Query>) as unknown as JsonPathPredicateResult<Base, Query, "maybe", "jsonPathMatch">

export const jsonb = {
  focus: jsonbFocus,
  replace: jsonbReplace,
  key: jsonbKey,
  index: jsonbIndex,
  wildcard: jsonbWildcard,
  slice: jsonbSlice,
  descend: jsonbDescend,
  get: jsonbGet,
  access: jsonbAccess,
  traverse: jsonbTraverse,
  text: jsonbText,
  accessText: jsonbAccessText,
  traverseText: jsonbTraverseText,
  contains: jsonbContains,
  containedBy: jsonbContainedBy,
  hasKey: jsonbHasKey,
  keyExists: jsonbKeyExists,
  hasAnyKeys: jsonbHasAnyKeys,
  hasAllKeys: jsonbHasAllKeys,
  delete: jsonbDelete,
  remove: jsonbRemove,
  set: jsonbSet,
  insert: jsonbInsert,
  concat: jsonbConcat,
  merge: jsonbMerge,
  buildObject: jsonbBuildObject,
  buildArray: jsonbBuildArray,
  toJsonb: jsonbToJsonb,
  typeOf: jsonbTypeOf,
  length: jsonbLength,
  keys: jsonbKeys,
  stripNulls: jsonbStripNulls,
  pathExists: jsonbPathExists,
  pathMatch: jsonbPathMatch
}
