import type * as ExpressionAst from "../expression-ast.js"
import type { CheckJsonPath } from "../json/errors.js"
import type { JsonAccessParts, WithJsonPathAccess } from "../json/path-access.js"
import type * as JsonPath from "../json/path.js"
import type { StoredJson, StoredOf, WithoutStoredJson } from "../json/storage.js"
import type {
  JsonDeleteAtPath,
  JsonEditRoot,
  JsonInsertAtPath,
  JsonLiteralInput,
  JsonSetAtPath,
  JsonValueAtPath,
  NormalizeJsonLiteral
} from "../json/types.js"
import type * as Expression from "../scalar.js"
import type { LiteralStringInput } from "../table-options.js"
import type { AstBackedExpression, MergeAggregationTuple } from "./dsl-expression-types.js"
import type * as CoreQuery from "./plan.js"

export type JsonRuntime<Value> = NormalizeJsonLiteral<Value> extends never
  ? unknown
  : NormalizeJsonLiteral<Value>

export type JsonDb<
  Dialect extends string,
  Kind extends string = "json"
> = Expression.DbType.Json<Dialect, Kind>

export type JsonExpression<
  Runtime,
  Db extends Expression.DbType.Any,
  Nullability extends Expression.Nullability,
  Dialect extends string,
  Aggregation extends Expression.ScalarKind,
  Dependencies extends Expression.BindingId,
  Ast extends ExpressionAst.Any
> = AstBackedExpression<
  Runtime,
  Db,
  Nullability,
  Dialect,
  Aggregation,
  Dependencies,
  Ast
>

export type JsonExpressionLike<Runtime = unknown> = Expression.Scalar<
  Runtime,
  Expression.DbType.Json<any, any>,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

export type JsonDbOfExpression<Value extends JsonExpressionLike<any>> = WithoutStoredJson<Expression.DbTypeOf<Value>>

export type JsonKindOfInput<
  Value,
  Fallback extends string = "json"
> = Value extends Expression.Any
  ? Expression.DbTypeOf<Value> extends Expression.DbType.Json<any, infer Kind> ? Kind : Fallback
  : Fallback

export type JsonConcatKind<
  Left,
  Right,
  EngineDialect extends string
> = EngineDialect extends "postgres"
  ? "jsonb"
  : JsonKindOfInput<Left> extends "jsonb"
    ? "jsonb"
    : JsonKindOfInput<Right> extends "jsonb"
      ? "jsonb"
      : "json"

export type JsonbKindForDialect<EngineDialect extends string> = EngineDialect extends "postgres" ? "jsonb" : "json"

export type JsonValueInput = JsonLiteralInput | Expression.Any

export type JsonPathInput = JsonPath.Path<any> | JsonPath.CanonicalSegment

export type JsonQueryInput = JsonPath.Path<any> | CoreQuery.StringExpressionInput

export type JsonQueryValue<Query extends JsonQueryInput> =
  Query extends string ? LiteralStringInput<Query> : Query

type JsonPredicateBranch<
  Kind extends ExpressionAst.JsonQueryPredicateKind,
  Db extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Inputs extends readonly [Expression.Any, ...Expression.Any[]],
  Query extends Expression.Any | JsonPath.Path<any>
> = AstBackedExpression<
  boolean, Db, Nullable,
  CoreQuery.TupleDialect<Inputs>,
  MergeAggregationTuple<Inputs>,
  CoreQuery.TupleDependencies<Inputs>,
  { kind: Kind, base: Inputs[0], query: Query }
>

/** Only expression-backed paths add an input to the enclosing SQL expression. */
export type JsonPathPredicate<
  Kind extends ExpressionAst.JsonQueryPredicateKind,
  Db extends Expression.DbType.Any,
  Nullable extends Expression.Nullability,
  Base extends JsonExpressionLike<any>,
  Query extends JsonQueryInput,
  PathExpression extends Expression.Any
> =
  | JsonPredicateBranch<Kind, Db, Nullable, readonly [Base], JsonQueryValue<Query> & JsonPath.Path<any>>
  | JsonPredicateBranch<Kind, Db, Nullable, readonly [Base, PathExpression], PathExpression>

export type JsonPathOutputOf<
  Root,
  Target extends JsonPathInput,
  Operation extends string
> = Target extends JsonPath.Path<any>
  ? JsonValueAtPath<Root, Target, Operation>
  : Target extends JsonPath.CanonicalSegment
    ? JsonValueAtPath<Root, JsonPath.Path<[Target]>, Operation>
    : never

export type JsonDeleteOutputOf<
  Root,
  Target extends JsonPathInput,
  Operation extends string
> = Target extends JsonPath.Path<any>
  ? JsonDeleteAtPath<Root, Target, Operation>
  : Target extends JsonPath.CanonicalSegment
    ? JsonDeleteAtPath<Root, JsonPath.Path<[Target]>, Operation>
    : never

export type JsonSetOutputOf<
  Root,
  Target extends JsonPathInput,
  Next,
  Operation extends string
> = Target extends JsonPath.Path<any>
  ? JsonSetAtPath<Root, Target, Next, Operation>
  : Target extends JsonPath.CanonicalSegment
    ? JsonSetAtPath<Root, JsonPath.Path<[Target]>, Next, Operation>
    : never

export type JsonInsertOutputOf<
  Root,
  Target extends JsonPathInput,
  Next,
  InsertAfter extends boolean,
  Operation extends string
> = Target extends JsonPath.Path<any>
  ? JsonInsertAtPath<Root, Target, Next, InsertAfter, Operation>
  : Target extends JsonPath.CanonicalSegment
    ? JsonInsertAtPath<Root, JsonPath.Path<[Target]>, Next, InsertAfter, Operation>
    : never

// Distribute the complete root/path pairs first, then collect diagnostics.
// Checking each branch separately would let a valid branch hide an invalid one.
type AccessEdit = "json.set" | "json.insert" | "json.remove" | "json.delete"
type EditOutput<Root, Segments extends readonly JsonPath.CanonicalSegment[], Op extends AccessEdit, Next, Flag extends boolean> =
  Op extends "json.set"
    ? JsonSetAtPath<Root, JsonPath.Path<Segments>, Next, Op> | (false extends Flag ? Root : never)
    : Op extends "json.insert"
      ? JsonInsertAtPath<Root, JsonPath.Path<Segments>, Next, Flag, Op>
      : JsonDeleteAtPath<Root, JsonPath.Path<Segments>, Op>

export type JsonAccessEditOutput<Value, Op extends AccessEdit, Parts = JsonAccessParts<Value>> =
  Parts extends readonly [infer Root extends Expression.Any, infer Segments extends readonly JsonPath.CanonicalSegment[]]
    ? EditOutput<JsonEditRoot<Root>, Segments, Op, unknown, true>
    : never

export type JsonAccessEditGuard<Value, Op extends AccessEdit> = CheckJsonPath<JsonAccessEditOutput<Value, Op>>

export type JsonAccessEdit<
  Value,
  Op extends AccessEdit,
  Next = never,
  Flag extends boolean = true,
  Parts = JsonAccessParts<Value>
> = Parts extends readonly [infer Root extends JsonExpressionLike<any>, infer Segments extends readonly JsonPath.CanonicalSegment[]]
  ? WithJsonPathAccess<Op extends "json.set" | "json.insert"
      ? JsonMutationResult<
          Op extends "json.set" ? "jsonSet" : "jsonInsert",
          EditOutput<JsonEditRoot<Root>, Segments, Op, Next, Flag>, Root, Next, Segments, Flag
        >
      : JsonExpression<
          EditOutput<JsonEditRoot<Root>, Segments, Op, Next, Flag>, JsonDbOfExpression<Root>, Expression.Nullability,
          CoreQuery.DialectOf<Root>, Expression.KindOf<Root>, Expression.DependenciesOf<Root>,
          ExpressionAst.JsonDeleteNode<ExpressionAst.JsonDeleteKind, Root, Segments>
        >>
  : never

export type JsonPathGuard<
  Root,
  Target extends JsonPathInput,
  Operation extends string
> = CheckJsonPath<JsonPathOutputOf<Root, Target, Operation>>

export type JsonDeleteGuard<
  Root,
  Target extends JsonPathInput,
  Operation extends string
> = CheckJsonPath<JsonDeleteOutputOf<Root, Target, Operation>>

export type JsonSetGuard<
  Root,
  Target extends JsonPathInput,
  Next,
  Operation extends string
> = CheckJsonPath<JsonSetOutputOf<Root, Target, Next, Operation>>

export type JsonInsertGuard<
  Root,
  Target extends JsonPathInput,
  Next,
  InsertAfter extends boolean,
  Operation extends string
> = CheckJsonPath<JsonInsertOutputOf<Root, Target, Next, InsertAfter, Operation>>

export type JsonNullabilityOf<Output> =
  null extends Output
    ? Exclude<Output, null> extends never ? "always" : "maybe"
    : "never"

export type JsonOutputOfInput<Value> = Value extends Expression.Any
  ? Expression.DbTypeOf<Value> extends { readonly element: StoredJson<infer Encoded> }
    ? Expression.RuntimeOf<Value> extends readonly (infer Item)[] | null
      ? readonly (JsonRuntime<Encoded> | Extract<Item, null>)[] | Extract<Expression.RuntimeOf<Value>, null>
      : JsonRuntime<StoredOf<Value>>
    : JsonRuntime<StoredOf<Value>>
  : JsonRuntime<Value>

export type JsonObjectOutput<Shape extends Record<string, JsonValueInput>> = {
  readonly [K in keyof Shape]: JsonOutputOfInput<Shape[K]>
}

export type JsonArrayOutput<Values extends readonly JsonValueInput[]> = {
  readonly [K in keyof Values]: JsonOutputOfInput<Values[K]>
}

export type JsonValueExpression<
  EngineDialect extends string,
  Value extends JsonValueInput> = Expression.Scalar<
    JsonOutputOfInput<Value>,
    Expression.DbType.Json<any, any>,
    JsonNullabilityOf<JsonOutputOfInput<Value>>,
    Value extends Expression.Any ? CoreQuery.DialectOf<Value> : EngineDialect,
    Value extends Expression.Any ? CoreQuery.KindOf<Value> : "scalar",
    Value extends Expression.Any ? CoreQuery.DependenciesOf<Value> : never
  > & {
    readonly __effect_qb_column_input__: Value
    readonly [ExpressionAst.TypeId]: Value extends JsonExpressionLike<any>
      ? Value extends { readonly [ExpressionAst.TypeId]: infer Node extends ExpressionAst.Any } ? Node : ExpressionAst.Any
      : Value extends Expression.Any ? ExpressionAst.JsonWrapNode<"jsonToJson" | "jsonToJsonb", Value>
      : ExpressionAst.LiteralNode<Value>
  }

export type JsonConversion<
  EngineDialect extends string,
    Value extends JsonValueInput,
    Db extends Expression.DbType.Json<any, any>,
    Kind extends "jsonToJson" | "jsonToJsonb"
  > = Value extends { readonly [Expression.TypeId]: { readonly dbType: { readonly variant: Db["variant"] } } }
    ? Value
    : WithJsonPathAccess<JsonExpression<
      JsonOutputOfInput<Value>,
      Db,
      Value extends Expression.Any ? Expression.NullabilityOf<Value> : Value extends null ? "always" : "never",
      Value extends Expression.Any ? CoreQuery.DialectOf<Value> : EngineDialect,
      Value extends Expression.Any ? CoreQuery.KindOf<Value> : "scalar",
      Value extends Expression.Any ? CoreQuery.DependenciesOf<Value> : never,
      Value extends Expression.Any ? ExpressionAst.JsonWrapNode<Kind, Value> : ExpressionAst.LiteralNode<Value>
    >>

/** JSON writes depend on the expression providing the replacement as well as the document. */
export type JsonMutationResult<
  Kind extends "jsonSet" | "jsonInsert",
  Runtime,
  Base extends JsonExpressionLike<any>,
  Next,
  Segments extends readonly unknown[] = readonly unknown[],
  Flag extends boolean = boolean,
  Db extends Expression.DbType.Json<any, any> = Expression.DbTypeOf<Base>,
  Operand extends Expression.Any = JsonValueExpression<CoreQuery.DialectOf<Base>, Extract<Next, JsonValueInput>>
> = JsonExpression<
  Runtime,
  WithoutStoredJson<Db>,
  Expression.Nullability,
  CoreQuery.NormalizeDialect<CoreQuery.DialectOf<Base> | CoreQuery.DialectOf<Operand>>,
  CoreQuery.MergeAggregation<CoreQuery.KindOf<Base>, CoreQuery.KindOf<Operand>>,
  CoreQuery.DependenciesOf<Base> | CoreQuery.DependenciesOf<Operand>,
  Kind extends "jsonSet"
    ? ExpressionAst.JsonSetNode<Base, Segments, Operand> & { readonly createMissing: Flag }
    : ExpressionAst.JsonInsertNode<Base, Segments, Operand> & { readonly insertAfter: Flag }
>
