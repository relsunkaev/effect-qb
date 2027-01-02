import type * as Casing from "./casing.js"
import type * as Expression from "./scalar.js"
import type * as Query from "./query/plan.js"
import type * as JsonPath from "./json/path.js"
import type { JsonNode } from "./json/ast.js"
import type { ParameterMarker } from "./parameter.js"

/** Symbol used to attach internal expression-AST metadata to runtime values. */
export const TypeId: unique symbol = Symbol.for("effect-qb/ExpressionAst")

export type TypeId = typeof TypeId

/** Bound column reference captured by the internal expression AST. */
export interface ColumnNode<
  TableName extends string = string,
  ColumnName extends string = string,
  SchemaName extends string | undefined = string | undefined,
  BaseName extends string = string
> extends Casing.State {
  readonly kind: "column"
  /** Physical columns retain their table even when the SQL binding is an alias. */
  readonly baseTableName?: BaseName
  readonly schemaName?: SchemaName
  readonly tableName: TableName
  readonly columnName: ColumnName
}

/** Constant literal captured by the internal expression AST. */
export interface LiteralNode<Value = unknown> {
  readonly kind: "literal"
  readonly value: Value
  /** Construction can inspect a write even when its literal cannot be encoded. */
  readonly encodingFailure?: { readonly cause: unknown }
}

/** A bind slot with a value supplied at execution time. */
export interface ParameterNode<Name extends string = string> {
  readonly kind: "parameter"
  readonly value: ParameterMarker<Name>
}

/** Explicit type cast captured by the internal expression AST. */
export interface CastNode<
  Value extends Expression.Any = Expression.Any,
  Target extends Expression.DbType.Any = Expression.DbType.Any
> {
  readonly kind: "cast"
  readonly value: Value
  readonly target: Target
}

/** Explicit collation captured by the internal expression AST. */
export interface CollateNode<
  Value extends Expression.Any = Expression.Any,
  Collation extends readonly [string, ...string[]] = readonly [string, ...string[]]
> {
  readonly kind: "collate"
  readonly value: Value
  readonly collation: Collation
}

/** Aggregate modifiers are part of the call, before any enclosing OVER. */
export interface AggregateModifiers {
  readonly distinct?: true
  readonly filter?: Expression.Any
  readonly orderBy?: readonly (WindowOrderByNode & { readonly argument?: number })[]
}

// A scalar wrapper such as coalesce(sum(x), 0) has aggregate kind but
// cannot itself receive FILTER, DISTINCT or OVER.
const unaryAggregates = ["count", "max", "min", "sum", "avg"] as const
type AggregateCall = UnaryNode<typeof unaryAggregates[number]>
  | FunctionCallNode & { readonly aggregateCall: true }
  | CustomSqlNode & { readonly aggregateCall: true; readonly arguments: readonly Expression.Any[] }

export const isAggregateCall = (node: Any): node is AggregateCall =>
  "aggregateCall" in node
    ? !!node.aggregateCall && (node.kind !== "customSql" || "arguments" in node)
    : unaryAggregates.some(kind => kind === node.kind)

/** A FILTER may be windowed. DISTINCT, local ordering and WITHIN GROUP may not. */
export type Windowable<Value> =
  [Value] extends [{ readonly [TypeId]: AggregateCall }]
    ? Extract<Value, {
        readonly [TypeId]: { readonly withinGroup: string }
          | { readonly modifiers: { readonly distinct: true } | { readonly orderBy: readonly WindowOrderByNode[] } }
      }> extends never ? unknown : never
    : never

/** General SQL function call captured by the internal expression AST. */
export interface FunctionCallNode<
  Name extends string = string,
  Args extends readonly Expression.Any[] = readonly Expression.Any[]
> {
  readonly kind: "function"
  readonly name: Name
  readonly args: Args
  readonly readOnly?: boolean
  readonly aggregateCall?: true
  readonly collection?: "array" | "json" | "object" | undefined
  readonly checkObjectKey?: typeof import("./query/object-aggregate-key.js").nullableKey
  readonly withinGroup?: "asc" | "desc"
  readonly modifiers?: AggregateModifiers
}

/** Safely quoted identifier interpolation inside a custom SQL expression. */
export interface SqlIdentifierNode<
  Parts extends readonly [string, ...string[]] = readonly [string, ...string[]]
> {
  readonly kind: "sqlIdentifier"
  readonly parts: Parts
}

/** Typed custom SQL expression assembled from static text and safe values. */
export interface CustomSqlNode<
  Values extends readonly (Expression.Any | SqlIdentifierNode)[] =
    readonly (Expression.Any | SqlIdentifierNode)[]
> {
  readonly kind: "customSql"
  readonly aggregateCall?: boolean
  readonly modifiers?: AggregateModifiers
  readonly dialect?: string
  readonly extension?: string
  readonly readOnly?: boolean
  readonly strings: readonly string[]
  readonly values: Values
}

/** `excluded.column` reference used inside insert conflict handlers. */
export interface ExcludedNode<
  ColumnName extends string = string,
  TableName extends string = string,
  SchemaName extends string | undefined = string | undefined,
  BaseName extends string | undefined = string | undefined
> extends Casing.State {
  readonly kind: "excluded"
  readonly baseTableName?: BaseName
  readonly schemaName?: SchemaName
  readonly tableName: TableName
  readonly columnName: ColumnName
}

/** Unary expression kinds supported by the current query layer. */
export type UnaryKind =
  | "isNull"
  | "isNotNull"
  | "not"
  | "upper"
  | "lower"
  | "count"
  | "sum"
  | "avg"
  | "abs"
  | "round"
  | "negate"
  | "max"
  | "min"

/** Unary expression node. */
export interface UnaryNode<
  Kind extends UnaryKind = UnaryKind,
  Value extends Expression.Any = Expression.Any
> {
  readonly kind: Kind
  readonly value: Value
  readonly modifiers?: AggregateModifiers
}

/** Binary expression kinds supported by the current query layer. */
export type BinaryKind =
  | "eq"
  | "neq"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "like"
  | "ilike"
  | "regexMatch"
  | "regexIMatch"
  | "regexNotMatch"
  | "regexNotIMatch"
  | "isDistinctFrom"
  | "isNotDistinctFrom"
  | "contains"
  | "containedBy"
  | "overlaps"
  | "add"
  | "subtract"
  | "multiply"
  | "divide"
  | "modulo"

/** Binary expression node. */
export interface BinaryNode<
  Kind extends BinaryKind = BinaryKind,
  Left extends Expression.Any = Expression.Any,
  Right extends Expression.Any = Expression.Any
> {
  readonly kind: Kind
  readonly left: Left
  readonly right: Right
}

/** Variadic expression kinds supported by the current query layer. */
export type VariadicKind = "and" | "or" | "coalesce" | "concat" | "in" | "notIn" | "between"

/** Variadic expression node. */
export interface VariadicNode<
  Kind extends VariadicKind = VariadicKind,
  Values extends readonly Expression.Any[] = readonly Expression.Any[]
> {
  readonly kind: Kind
  readonly values: Values
}

/** One `when ... then ...` branch inside a searched `case`. */
export interface CaseBranchNode<
  Predicate extends Expression.Any = Expression.Any,
  Then extends Expression.Any = Expression.Any
> {
  readonly when: Predicate
  readonly then: Then
}

/** Searched `case when ... then ... else ... end` expression node. */
export interface CaseNode<
  Branches extends readonly CaseBranchNode[] = readonly CaseBranchNode[],
  Else extends Expression.Any = Expression.Any
> {
  readonly kind: "case"
  readonly results: typeof import("./predicate/runtime.js").caseResults
  readonly branches: Branches
  readonly else: Else
}

/** Subquery builders carry their own traversal so standalone projections
 * over scalar columns can omit statement traversal from their bundle. */
export interface Subquery<PlanValue extends Query.Plan.Any = Query.Plan.Any> {
  readonly plan: PlanValue
  readonly visitQuery: typeof import("./query/visitor.js").visitQuery
  readonly requirementsVisitor: typeof import("./query/inspect-expression.js").requirementsVisitor
}

/** `exists (<subquery>)` expression node. */
export interface ExistsNode<
  PlanValue extends Query.Plan.Any = Query.Plan.Any
> extends Subquery<PlanValue> {
  readonly kind: "exists"
}

/** Scalar subquery expression node. */
export interface ScalarSubqueryNode<
  PlanValue extends Query.Plan.Any = Query.Plan.Any
> extends Subquery<PlanValue> {
  readonly rowBounds: typeof import("./query/row-count.js").rowBounds
  readonly kind: "scalarSubquery"
}

/** `value in (<subquery>)` expression node. */
export interface InSubqueryNode<
  Left extends Expression.Any = Expression.Any,
  PlanValue extends Query.Plan.Any = Query.Plan.Any
> extends Subquery<PlanValue> {
  readonly rowBounds: typeof import("./query/row-count.js").rowBounds
  readonly kind: "inSubquery"
  readonly left: Left
}

/** `value <op> any|all (<subquery>)` expression node. */
export interface QuantifiedComparisonNode<
  Kind extends "comparisonAny" | "comparisonAll" = "comparisonAny" | "comparisonAll",
  Operator extends "eq" | "neq" | "lt" | "lte" | "gt" | "gte" = "eq" | "neq" | "lt" | "lte" | "gt" | "gte",
  Left extends Expression.Any = Expression.Any,
  PlanValue extends Query.Plan.Any = Query.Plan.Any
> extends Subquery<PlanValue> {
  readonly rowBounds: typeof import("./query/row-count.js").rowBounds
  readonly kind: Kind
  readonly operator: Operator
  readonly left: Left
}

/** Ordering term inside a window specification. */
export interface WindowOrderByNode<
  Value extends Expression.Any = Expression.Any
> {
  readonly value: Value
  readonly direction: "asc" | "desc"
}

/** Window function kinds supported by the query layer. */
export type WindowKind =
  | "rowNumber"
  | "rank"
  | "denseRank"
  | "over"
  | "lag"
  | "lead"
  | "firstValue"
  | "lastValue"

export type WindowFrameBoundary =
  | "unboundedPreceding"
  | "currentRow"
  | "unboundedFollowing"
  | {
      readonly preceding: number
      readonly following?: never
    }
  | {
      readonly following: number
      readonly preceding?: never
    }

export type WindowFrameUnit = "rows" | "range" | "groups"

export interface WindowFrameNode<
  Unit extends WindowFrameUnit = WindowFrameUnit
> {
  readonly unit: Unit
  readonly start: Exclude<WindowFrameBoundary, "unboundedFollowing">
  readonly end?: Exclude<WindowFrameBoundary, "unboundedPreceding">
}

/** Window function expression node. */
export interface WindowNode<
  Kind extends WindowKind = WindowKind,
  Value extends Expression.Any | undefined = Expression.Any | undefined,
  PartitionBy extends readonly Expression.Any[] = readonly Expression.Any[],
  OrderBy extends readonly WindowOrderByNode[] = readonly WindowOrderByNode[]
> {
  readonly kind: "window"
  readonly function: Kind
  readonly value?: Value
  readonly offset?: Expression.Any
  readonly defaultValue?: Expression.Any
  readonly partitionBy: PartitionBy
  readonly orderBy: OrderBy
  readonly frame?: WindowFrameNode
}

export type JsonSegmentTuple = readonly any[]

export type JsonAccessKind =
  | "jsonGet"
  | "jsonPath"
  | "jsonAccess"
  | "jsonTraverse"
  | "jsonGetText"
  | "jsonPathText"
  | "jsonAccessText"
  | "jsonTraverseText"

export interface JsonAccessNode<
  Kind extends JsonAccessKind = JsonAccessKind,
  Base extends Expression.Any = Expression.Any,
  Segments extends JsonSegmentTuple = JsonSegmentTuple
> {
  readonly kind: Kind
  readonly base: Base
  readonly segments: Segments
}

export type JsonKeyPredicateKind =
  | "jsonHasKey"
  | "jsonKeyExists"
  | "jsonHasAnyKeys"
  | "jsonHasAllKeys"

export interface JsonKeyPredicateNode<
  Kind extends JsonKeyPredicateKind = JsonKeyPredicateKind,
  Base extends Expression.Any = Expression.Any,
  Keys extends readonly string[] = readonly string[]
> {
  readonly kind: Kind
  readonly base: Base
  readonly keys: Keys
}

export type JsonBinaryKind = "jsonConcat" | "jsonMerge"

export interface JsonBinaryNode<
  Kind extends JsonBinaryKind = JsonBinaryKind,
  Left extends Expression.Any = Expression.Any,
  Right extends Expression.Any = Expression.Any
> {
  readonly kind: Kind
  readonly left: Left
  readonly right: Right
}

export type JsonDeleteKind = "jsonDelete" | "jsonDeletePath" | "jsonRemove"

export interface JsonDeleteNode<
  Kind extends JsonDeleteKind = JsonDeleteKind,
  Base extends Expression.Any = Expression.Any,
  Segments extends JsonSegmentTuple = JsonSegmentTuple
> {
  readonly kind: Kind
  readonly base: Base
  readonly segments: Segments
}

export interface JsonSetNode<
  Base extends Expression.Any = Expression.Any,
  Segments extends JsonSegmentTuple = JsonSegmentTuple,
  NewValue extends Expression.Any = Expression.Any
> {
  readonly kind: "jsonSet"
  readonly base: Base
  readonly segments: Segments
  readonly newValue: NewValue
  readonly createMissing: boolean
}

export interface JsonInsertNode<
  Base extends Expression.Any = Expression.Any,
  Segments extends JsonSegmentTuple = JsonSegmentTuple,
  Insert extends Expression.Any = Expression.Any
> {
  readonly kind: "jsonInsert"
  readonly base: Base
  readonly segments: Segments
  readonly insert: Insert
  readonly insertAfter: boolean
}

export type JsonQueryPredicateKind = "jsonPathExists" | "jsonPathMatch"

export interface JsonQueryPredicateNode<
  Kind extends JsonQueryPredicateKind = JsonQueryPredicateKind,
  Base extends Expression.Any = Expression.Any,
  QueryValue extends Expression.Any | JsonPath.Path<any> | string = Expression.Any | JsonPath.Path<any> | string
> {
  readonly kind: Kind
  readonly base: Base
  readonly query: QueryValue
}

export interface JsonBuildObjectEntryNode<
  Key extends string = string,
  Value extends Expression.Any = Expression.Any
> {
  readonly key: Key
  readonly value: Value
}

export interface JsonBuildObjectNode<
  Entries extends readonly JsonBuildObjectEntryNode[] = readonly JsonBuildObjectEntryNode[]
> {
  readonly kind: "jsonBuildObject"
  readonly entries: Entries
}

export interface JsonBuildArrayNode<
  Values extends readonly Expression.Any[] = readonly Expression.Any[]
> {
  readonly kind: "jsonBuildArray"
  readonly values: Values
}

export interface JsonWrapNode<
  Kind extends "jsonToJson" | "jsonToJsonb" = "jsonToJson" | "jsonToJsonb",
  Value extends Expression.Any = Expression.Any
> {
  readonly kind: Kind
  readonly value: Value
}

export interface JsonUnaryNode<
  Kind extends "jsonTypeOf" | "jsonLength" | "jsonKeys" | "jsonStripNulls" = "jsonTypeOf" | "jsonLength" | "jsonKeys" | "jsonStripNulls",
  Value extends Expression.Any = Expression.Any
> {
  readonly kind: Kind
  readonly value: Value
}

/** Union of all internal expression nodes. */
export type Any =
  | ColumnNode
  | LiteralNode
  | ParameterNode
  | CastNode
  | CollateNode
  | FunctionCallNode
  | CustomSqlNode
  | ExcludedNode
  | UnaryNode
  | BinaryNode
  | VariadicNode
  | CaseNode
  | ExistsNode
  | ScalarSubqueryNode
  | InSubqueryNode
  | QuantifiedComparisonNode
  | WindowNode
  | JsonNode
  | JsonAccessNode
  | JsonKeyPredicateNode
  | JsonBinaryNode
  | JsonDeleteNode
  | JsonSetNode
  | JsonInsertNode
  | JsonQueryPredicateNode
  | JsonBuildObjectNode
  | JsonBuildArrayNode
  | JsonWrapNode
  | JsonUnaryNode
