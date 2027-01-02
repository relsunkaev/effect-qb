import type * as Ordering from "./ordering.js"
import type { ChangesRepresentation } from "../coercion/branch.js"
import type { AssignableExpression, AssignmentRequirements } from "../coercion/assignment.js"
import type * as Cte from "./cte-types.js"
import type { UnorderedPage } from "./page-lint.js"
import type { NestedAccess, ExpressionExtensions } from "./inspection-types.js"
import type * as Brand from "effect/Brand"
import type { StoredOf, WithoutSqlNull } from "../json/storage.js"
import type { ForeignColumn } from "./dsl-source-types.js"
import type { JsonRequirements, JsonDeleteAtPath, JsonEditRoot, JsonInsertAtPath, JsonSetAtPath, JsonStripNullsResult, JsonValueAtPath } from "../json/types.js"
import type { WithJsonPathAccess } from "../json/path-access.js"
import type { Pipeable } from "effect/Pipeable"
import type * as Expression from "../scalar.js"
import type * as RowSet from "../row-set.js"
import type * as Table from "../table.js"
import type * as ExpressionAst from "../expression-ast.js"
import type * as QueryAst from "./ast.js"
import type { JsonOutputOfInput } from "./dsl-json-types.js"
import type * as ProjectionAlias from "../projection-alias.js"
import type { JsonNode } from "../json/ast.js"
import type { IsJsonNullConversion, JsonConversionInput, JsonMergeDialect, JsonMergeNode, JsonMergeValue } from "../json/merge.js"
import type * as JsonPath from "../json/path.js"
import type { MysqlMutationConflicts, QueryCapability, QueryRequirement, SqlFeature, SupportedDialect, UnsupportedFeatures } from "./requirements.js"
import type { CaseBranchAssumeFalse, CaseBranchAssumeTrue, CaseBranchDecision } from "../case-analysis.js"
import type {
  AssumeFormulaTrue,
  EmptyFacts,
  FactsOfFormula,
  GuaranteedLiteralSetInFacts,
  GuaranteedNeqLiteralInFacts,
  GuaranteedJsonLiteralSetInFacts,
  GuaranteedNonNullKeysInFacts,
  GuaranteedNullKeysInFacts,
  GuaranteedSourceNamesInFacts,
  PredicateState
} from "../predicate/analysis.js"
import type { AssumeFactsFalse, AssumeFactsTrue, JoinFacts, PredicateContext, UnconstrainedPresence } from "../predicate/context.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import type { ColumnKey, ColumnKeyOfAst, PredicateKeyOfAst } from "../predicate/key.js"
import type { PredicateFormula, TrueFormula } from "../predicate/formula.js"
import type { QueryTypeId } from "./plan.js"
import type { ParameterMarker, Unbound } from "../parameter.js"
import type { Presence, PresenceGroup, Witness } from "../presence.js"

// Only the current SELECT's clauses participate in row-lock compatibility.
// At a scope boundary, carry the SQL requirements and discard local markers.
type GroupClause = { readonly having: unknown } | { readonly orderBy: unknown } | { readonly distinctOn: unknown }
type LocalRequirement =
  | Cte.Local
  | "allowAllRows" | "localConflict" | "localReturning" | "localPreserved"
  | { readonly where: "true" | "filtered" }
  | { readonly objectAggregateKey: unknown }
  | { readonly writeWhere: unknown }
  | { readonly writeSource: unknown; readonly writeOn: unknown }
  | { readonly page: "limit" | "offset"; readonly size: unknown }
  | { readonly valuesCount: number }
  | "localDistinct" | "localLock" | "localRowLock" | "localLockRestriction" | GroupClause | { readonly correlatedClause: unknown }
// EXCLUDED can be referenced by a correlated subquery in an update expression.
// Carry its origin through plan boundaries, up to the owning conflict clause.
export type PlanRequirement = "disconnectedJoin" | "multiRowScalar" | { readonly ambiguousPage: string } | { readonly unorderedPage: true } | QueryRequirement | Cte.Requirement | typeof Unbound | ParameterMarker | LocalRequirement | Unfiltered | "sqliteNegativePage" | { readonly excluded: unknown }
  | "localPage" | "distinctOnOrder" | "distinctOrder" | "mysqlDistinctOrder" | "emptySelect" | "computedPage" | "unqualifiedColumn"
  | { readonly inspectedReads: string; readonly inspectedWrites: string } | { readonly extension: string }

export type InsertSourceState = "ready" | "missing"

// A wider projection is structurally assignable to a narrower one. Preserve
// both branches of condition ? { id } : { id, extra } for arity and INSERT checks.
type SelectionKeys<Keys extends PropertyKey> = { readonly selectionKeys?: Keys }
type SourceInputs<Selection, Inputs> = SelectionKeys<keyof Selection> & { readonly inputs: Inputs }

/** Internal phantom state tracked on query plans. */
export interface QueryState<
  Outstanding extends string,
  AvailableNames extends string,
  Grouped extends string,
  Assumptions extends PredicateFormula,
  Capabilities extends PlanRequirement,
  Statement extends QueryAst.QueryStatement,
  Target,
  InsertState extends InsertSourceState,
  Facts extends PredicateContext,
  Keys extends PropertyKey = PropertyKey,
  CheckPhysicalNames extends boolean = boolean
> extends SelectionKeys<Keys> {
  readonly required: Outstanding
  readonly availableNames: AvailableNames
  readonly checkPhysicalNames?: CheckPhysicalNames
  readonly grouped: Grouped
  readonly assumptions: Assumptions
  readonly facts: Facts
  readonly capabilities: Capabilities
  // Keep branches with and without whole-table consent distinct in a union.
  readonly mutationFilter?: string extends Statement ? string
    : Statement extends "update" | "delete" | "truncate"
      ? "allowAllRows" extends Capabilities ? "allowed"
        : { readonly where: "filtered" } extends Capabilities ? "filtered" : "missing"
      : never
  readonly statement: Statement
  readonly target: Target
  readonly insertSource: InsertState
}

/**
 * Concrete query-plan value produced by the query DSL.
 *
 * `Selection` is the output shape being built, `Required` tracks referenced
 * sources that are not yet in scope, `Available` tracks sources already in
 * scope, and `Dialect` tracks the effective SQL dialect for the plan.
 */
export interface QueryPlan<
  Selection,
  Required = never,
  Available extends Record<string, RowSet.AnySource> = {},
  Dialect extends string = never,
  Grouped extends string = never,
  ScopedNames extends string = never,
  Outstanding extends string = never,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Capabilities extends PlanRequirement = "read",
  Statement extends QueryAst.QueryStatement = "select",
  Target = any,
  InsertState extends InsertSourceState = InsertSourceState,
  Facts extends PredicateContext = PredicateContext,
  CheckPhysicalNames extends boolean = boolean
> extends RowSet.RowSet<Selection, Required, Available, Dialect> {
  readonly [QueryTypeId]: QueryState<
    Outstanding,
    ScopedNames,
    Grouped,
    Assumptions,
    Capabilities,
    Statement,
    Target,
    InsertState,
    Facts,
    keyof Selection,
    CheckPhysicalNames
  >
  readonly [QueryAst.TypeId]: QueryAst.Ast<Selection, Grouped, Statement>
}

export namespace Plan {
  export type Any = QueryPlan<any, any, any, any, any, any, any, any, any, any>
}

/** Effective SQL dialect carried by an expression. */
export type DialectOf<Value extends Expression.Any> = Value[typeof Expression.TypeId]["dialect"]

type ConcreteDialect<D> = D extends "standard" ? never : D

type IsDialectUnion<Union, All = Union> = Union extends any
  ? [All] extends [Union] ? false : true
  : false

export type DialectConflictError<A extends string, B extends string> = string & {
  readonly _tag: "DialectConflict"
  readonly left: A
  readonly right: B
}

export type MergeDialect<A extends string, B extends string> =
  [ConcreteDialect<A>, ConcreteDialect<B>] extends [never, never] ? "standard"
    : [ConcreteDialect<A>, ConcreteDialect<B>] extends [never, infer C extends string] ? C
      : [ConcreteDialect<A>, ConcreteDialect<B>] extends [infer C extends string, never] ? C
        : ConcreteDialect<A> extends ConcreteDialect<B>
          ? ConcreteDialect<B> extends ConcreteDialect<A>
            ? A
            : DialectConflictError<A, B>
          : DialectConflictError<A, B>

/** Collapses the portable standard tag out of a dialect union. */
export type NormalizeDialect<Dialect extends string> =
  [Dialect] extends [never]
    ? never
    : [Exclude<Dialect, "standard">] extends [never]
      ? "standard"
      : IsDialectUnion<Exclude<Dialect, "standard">> extends true
        ? DialectConflictError<Exclude<Dialect, "standard">, Exclude<Dialect, "standard">>
        : Exclude<Dialect, "standard">

/** Source dependency union carried by an expression. */
export type DependenciesOf<Value extends Expression.Any> = Expression.DependenciesOf<Value>

/** Aggregation kind carried by an expression. */
export type KindOf<Value extends Expression.Any> = Value[typeof Expression.TypeId]["kind"]

// First infer the concrete node. Eagerly checking the entire recursive AST
// union during inference makes generic query composition much more expensive.
export type AstOf<Value extends Expression.Any> =
  Value extends { readonly [ExpressionAst.TypeId]: infer Ast }
    ? Ast extends ExpressionAst.Any ? Ast : never
    : never

/**
 * Primitive values that can be lifted directly into constant SQL expressions.
 *
 * This is the explicit surface today. Later coercion helpers can accept these
 * primitives and normalize them through `literal(...)`.
 */
export type LiteralValue = string | number | boolean | null | Date

/** Runtime expression type produced by `literal(...)` for a primitive value. */
type LiteralExpression<Value extends LiteralValue> = Expression.Scalar<
  Value,
  LiteralDbType<Value>,
  LiteralNullability<Value>,
  string,
  "scalar",
  never
>

/**
 * Values accepted by scalar query operators.
 *
 * Raw primitives are automatically lifted into constant SQL expressions at the
 * operator boundary.
 */
export type ExpressionInput = Expression.Any | LiteralValue

type NumericBaseDbType = Expression.DbType.Base<string, string> & {
  readonly family: "numeric" | "integer" | "real"
}

type NumericDbType =
  | NumericBaseDbType
  | (Expression.DbType.Domain<string, any, string> & {
      readonly base: NumericDbType
    })

/** Input accepted by numeric clauses such as `limit(...)` and `offset(...)`. */
export type NumericExpressionInput = Expression.Scalar<
  number,
  NumericDbType,
  Expression.Nullability,
  string,
  "scalar",
  Expression.BindingId
> | number

/** Context for mutation builders. Check expressions against the actual target in MutationValuesInput. */
export type MutationInputOf<Shape> = {
  readonly [K in keyof Shape]: Shape[K] | Expression.Any
}

type Simplify<T> = { readonly [K in keyof T]: T[K] } & {}

/** Input accepted by boolean plan clauses such as `where(...)` and joins. */
export type PredicateInput = Expression.BooleanExpression<"scalar"> | boolean | null

/** Input accepted by `having(...)`. */
export type HavingPredicateInput = Expression.BooleanExpression<"scalar" | "aggregate"> | boolean | null

/** Input accepted by SQL Boolean operators, before a clause restricts aggregation. */
export type BooleanExpressionInput = Expression.BooleanExpression | boolean | null

/** Input accepted by `GROUP BY`. */
export type GroupByInput = Expression.Scalar<
  any,
  Expression.DbType.Any,
  Expression.Nullability,
  string,
  "scalar",
  Expression.BindingId
>

/** Maps a literal runtime value to its SQL-level DB type descriptor. */
type LiteralDbType<Value extends LiteralValue> =
  Value extends string ? Expression.DbType.Base<string, "text"> :
    Value extends number ? Expression.DbType.Base<string, "numeric"> :
      Value extends boolean ? Expression.DbType.Base<string, "boolean"> :
        Value extends Date ? Expression.DbType.Base<string, "timestamp"> :
          Expression.DbType.Base<string, "null">

/** Maps a literal runtime value to its static nullability state. */
type LiteralNullability<Value extends LiteralValue> = Value extends null ? "always" : "never"

/** Converts a supported input into its canonical expression type. */
type AsExpression<Value extends ExpressionInput> = Value extends Expression.Any ? Value : LiteralExpression<Extract<Value, LiteralValue>>

/** Extracts dialect from an operator input after coercion. */
type DialectOfInput<Value extends ExpressionInput> = DialectOf<AsExpression<Value>>

/** Extracts dependencies from an operator input after coercion. */
type DependenciesOfInput<Value extends ExpressionInput> = DependenciesOf<AsExpression<Value>>

/** Extracts required bindings from an operator input after coercion. */
type RequiredFromInput<Value extends ExpressionInput> = DependenciesOfInput<Value>

/** String-valued expressions accepted by text operators. */
export type StringExpressionInput = Expression.Scalar<
  string | null,
  Expression.DbType.Any,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
> | string

/** Converts a string operator input into its canonical expression type. */
type AsStringExpression<Value extends StringExpressionInput> = Value extends Expression.Any ? Value : LiteralExpression<Extract<Value, string>>

/** Extracts dialect from a string operator input after coercion. */
type DialectOfStringInput<Value extends StringExpressionInput> = DialectOf<AsStringExpression<Value>>

/** Extracts dependencies from a string operator input after coercion. */
type DependenciesOfStringInput<Value extends StringExpressionInput> = DependenciesOf<AsStringExpression<Value>>

/** Extracts intrinsic nullability from a string operator input after coercion. */
type NullabilityOfStringInput<Value extends StringExpressionInput> = Expression.NullabilityOf<AsStringExpression<Value>>

/** Extracts required bindings from an expression dependency union. */
export type RequiredFromDependencies<Dependencies extends Expression.BindingId> = Dependencies

type LiteralGroupingKey<Value> =
  Value extends string ? `string:${EscapeGroupingText<Value>}` :
    Value extends number ? `number:${Value}` :
      Value extends boolean ? `boolean:${Value}` :
        Value extends null ? "null" :
          Value extends Date ? `date:${string}` :
            "unknown"

type ArgumentGroupingKeys<Args extends readonly Expression.Any[]> = Args extends readonly []
  ? ""
  : Args extends readonly [infer Head extends Expression.Any]
    ? GroupingKeyOfExpression<Head>
    : Args extends readonly [infer Head extends Expression.Any, ...infer Tail extends readonly Expression.Any[]]
      ? `${GroupingKeyOfExpression<Head>},${ArgumentGroupingKeys<Tail>}`
      : string

type EscapeGroupingBackslashes<Value extends string> = string extends Value
  ? string
  : Value extends `${infer Head}\\${infer Tail}`
    ? `${Head}\\\\${EscapeGroupingBackslashes<Tail>}`
    : Value

type EscapeGroupingCommas<Value extends string> = string extends Value
  ? string
  : Value extends `${infer Head},${infer Tail}`
    ? `${Head}\\,${EscapeGroupingCommas<Tail>}`
    : Value

type EscapeGroupingPipes<Value extends string> = string extends Value
  ? string
  : Value extends `${infer Head}|${infer Tail}`
    ? `${Head}\\|${EscapeGroupingPipes<Tail>}`
    : Value

type EscapeGroupingEquals<Value extends string> = string extends Value
  ? string
  : Value extends `${infer Head}=${infer Tail}`
    ? `${Head}\\=${EscapeGroupingEquals<Tail>}`
    : Value

type EscapeGroupingGreaterThan<Value extends string> = string extends Value
  ? string
  : Value extends `${infer Head}>${infer Tail}`
    ? `${Head}\\>${EscapeGroupingGreaterThan<Tail>}`
    : Value

type EscapeGroupingText<Value extends string> =
  EscapeGroupingGreaterThan<
    EscapeGroupingEquals<
      EscapeGroupingPipes<
        EscapeGroupingCommas<
          EscapeGroupingBackslashes<Value>
        >
      >
    >
  >

type JsonStringKeysGroupingKey<Keys extends readonly string[]> = Keys extends readonly []
  ? ""
  : Keys extends readonly [infer Head extends string]
    ? EscapeGroupingText<Head>
    : Keys extends readonly [infer Head extends string, ...infer Tail extends readonly string[]]
      ? `${EscapeGroupingText<Head>},${JsonStringKeysGroupingKey<Tail>}`
      : string

type JsonSegmentGroupingKey<Segment> =
  Segment extends JsonPath.KeySegment<infer Key extends string> ? `key:${EscapeGroupingText<Key>}` :
    Segment extends JsonPath.IndexSegment<infer Index extends number> ? `index:${Index}` :
      Segment extends JsonPath.WildcardSegment ? "wildcard" :
        Segment extends JsonPath.SliceSegment<infer Start extends number | undefined, infer End extends number | undefined>
          ? `slice:${Start extends number ? Start : ""}:${End extends number ? End : ""}`
          : Segment extends JsonPath.DescendSegment
            ? "descend"
            : Segment extends string
              ? `key:${EscapeGroupingText<Segment>}`
              : Segment extends number
                ? `index:${Segment}`
                : "unknown"

type JsonPathGroupingKey<Segments extends readonly any[]> = Segments extends readonly []
  ? ""
  : Segments extends readonly [infer Head]
    ? JsonSegmentGroupingKey<Head>
    : Segments extends readonly [infer Head, ...infer Tail extends readonly any[]]
      ? `${JsonSegmentGroupingKey<Head>},${JsonPathGroupingKey<Tail>}`
      : string

type GroupingFlag<Flag extends boolean> = boolean extends Flag ? "dynamic" : Flag

type JsonOpaquePathGroupingKey<Value> =
  Value extends JsonPath.Path<infer Segments extends readonly JsonPath.CanonicalSegment[]>
    ? `jsonpath:${JsonPathGroupingKey<Segments>}` :
  Value extends string ? `jsonpath:${EscapeGroupingText<Value>}` :
    Value extends Expression.Any ? `jsonpath:${GroupingKeyOfExpression<Value>}` :
      "jsonpath:unknown"

type JsonEntryGroupingKey<Entry> =
  Entry extends { readonly key: infer Key extends string; readonly value: infer Value extends Expression.Any }
    ? `${EscapeGroupingText<Key>}=>${GroupingKeyOfExpression<Value>}`
    : "entry:unknown"

type JsonEntriesGroupingKey<Entries extends readonly { readonly key: string; readonly value: Expression.Any }[]> = Entries extends readonly []
  ? ""
  : Entries extends readonly [infer Head]
    ? JsonEntryGroupingKey<Head>
    : Entries extends readonly [infer Head, ...infer Tail extends readonly { readonly key: string; readonly value: Expression.Any }[]]
      ? `${JsonEntryGroupingKey<Head>}|${JsonEntriesGroupingKey<Tail>}`
      : string

type BranchGroupingKeys<
  Branches extends readonly ExpressionAst.CaseBranchNode[]
> = Branches extends readonly []
  ? ""
  : Branches extends readonly [infer Head extends ExpressionAst.CaseBranchNode]
    ? `when:${GroupingKeyOfExpression<Head["when"]>}=>${GroupingKeyOfExpression<Head["then"]>}`
    : Branches extends readonly [
        infer Head extends ExpressionAst.CaseBranchNode,
        ...infer Tail extends readonly ExpressionAst.CaseBranchNode[]
      ]
      ? `when:${GroupingKeyOfExpression<Head["when"]>}=>${GroupingKeyOfExpression<Head["then"]>}|${BranchGroupingKeys<Tail>}`
      : string

export type GroupingKeyOfAst<Ast extends ExpressionAst.Any> =
  Ast extends ExpressionAst.ColumnNode<infer TableName extends string, infer ColumnName extends string>
    ? `column:${ColumnKey<TableName, ColumnName>}`
    : Ast extends ExpressionAst.LiteralNode<infer Value>
      ? `literal:${LiteralGroupingKey<Value>}`
    : Ast extends ExpressionAst.ParameterNode<infer Name>
      ? `parameter:${Name}`
    : Ast extends ExpressionAst.ExcludedNode<infer ColumnName extends string>
      ? `excluded:${ColumnName}`
    : Ast extends ExpressionAst.CastNode<infer Value extends Expression.Any, infer Target extends Expression.DbType.Any>
      ? `cast(${GroupingKeyOfExpression<Value>} as ${Target["dialect"]}:${Target["kind"]})`
    : Ast extends ExpressionAst.CollateNode<infer Value extends Expression.Any, infer Collation extends readonly [string, ...string[]]>
      ? `collate(${GroupingKeyOfExpression<Value>},${JsonStringKeysGroupingKey<Collation>})`
    : Ast extends ExpressionAst.FunctionCallNode<infer Name extends string, infer Args extends readonly Expression.Any[]>
      ? `function(${EscapeGroupingText<Name>},${ArgumentGroupingKeys<Args>})`
    : Ast extends ExpressionAst.CustomSqlNode
      ? Ast extends {
          readonly routineSchema: infer Schema extends string
          readonly routineName: infer Name extends string
          readonly arguments: infer Args extends readonly Expression.Any[]
        }
        ? `routine(${EscapeGroupingText<Schema>},${EscapeGroupingText<Name>},${ArgumentGroupingKeys<Args>})`
        : `customSql(${DependenciesOf<Extract<Ast["values"][number], Expression.Any>>})`
    : Ast extends ExpressionAst.UnaryNode<infer Kind extends ExpressionAst.UnaryKind, infer Value extends Expression.Any>
      ? `${Kind}(${GroupingKeyOfExpression<Value>})`
    : Ast extends ExpressionAst.BinaryNode<infer Kind extends ExpressionAst.BinaryKind, infer Left extends Expression.Any, infer Right extends Expression.Any>
      ? `${Kind}(${GroupingKeyOfExpression<Left>},${GroupingKeyOfExpression<Right>})`
      : Ast extends ExpressionAst.VariadicNode<infer Kind extends ExpressionAst.VariadicKind, infer Values extends readonly Expression.Any[]>
        ? `${Kind}(${ArgumentGroupingKeys<Values>})`
        : Ast extends ExpressionAst.JsonSetNode
          ? `json(jsonSet,${GroupingKeyOfExpression<Ast["base"]>},${GroupingKeyOfExpression<Ast["newValue"]>},${JsonPathGroupingKey<Ast["segments"]>},${GroupingFlag<Ast["createMissing"]>})`
        : Ast extends ExpressionAst.JsonInsertNode
          ? `json(jsonInsert,${GroupingKeyOfExpression<Ast["base"]>},${GroupingKeyOfExpression<Ast["insert"]>},${JsonPathGroupingKey<Ast["segments"]>},${GroupingFlag<Ast["insertAfter"]>})`
        : Ast extends ExpressionAst.JsonDeleteNode
          ? `json(${Ast["kind"]},${GroupingKeyOfExpression<Ast["base"]>},${JsonPathGroupingKey<Ast["segments"]>})`
        : Ast extends ExpressionAst.JsonBinaryNode
          ? `json(${Ast["kind"]},${GroupingKeyOfExpression<Ast["left"]>},${GroupingKeyOfExpression<Ast["right"]>})`
        : Ast extends ExpressionAst.JsonUnaryNode<"jsonLength", infer Value> & { readonly native: true }
          ? `jsonLengthMysql(${GroupingKeyOfExpression<Value>})`
        : Ast extends JsonNode<infer Kind>
          ? Kind extends "jsonGet" | "jsonPath" | "jsonAccess" | "jsonTraverse" | "jsonGetText" | "jsonPathText" | "jsonAccessText" | "jsonTraverseText"
            ? `json(${Kind},${GroupingKeyOfExpression<Extract<Ast["value"] | Ast["base"] | Ast["left"], Expression.Any>>},${JsonPathGroupingKey<Extract<Ast["segments"] | Ast["path"], readonly any[]>>})`
          : Kind extends "jsonHasKey" | "jsonKeyExists" | "jsonHasAnyKeys" | "jsonHasAllKeys"
            ? `json(${Kind},${GroupingKeyOfExpression<Extract<Ast["value"] | Ast["base"] | Ast["left"], Expression.Any>>},${JsonStringKeysGroupingKey<Extract<Ast["keys"], readonly string[]> & readonly string[]>})`
          : Kind extends "jsonPathExists" | "jsonPathMatch"
            ? `json(${Kind},${GroupingKeyOfExpression<Extract<Ast["value"] | Ast["base"], Expression.Any>>},${JsonOpaquePathGroupingKey<Ast["query"] | Ast["path"]>})`
          : Kind extends "jsonBuildObject"
            ? `json(${Kind},${JsonEntriesGroupingKey<Extract<Ast["entries"], readonly { readonly key: string; readonly value: Expression.Any }[]>>})`
          : Kind extends "jsonBuildArray"
            ? `json(${Kind},${ArgumentGroupingKeys<Extract<Ast["values"], readonly Expression.Any[]>>})`
          : Kind extends "jsonToJson" | "jsonToJsonb" | "jsonTypeOf" | "jsonLength" | "jsonKeys" | "jsonStripNulls"
            ? `json(${Kind},${GroupingKeyOfExpression<Extract<Ast["value"], Expression.Any>>})`
          : never
        : Ast extends ExpressionAst.CaseNode<infer Branches extends readonly ExpressionAst.CaseBranchNode[], infer Else extends Expression.Any>
          ? `case(${BranchGroupingKeys<Branches>};else:${GroupingKeyOfExpression<Else>})`
          : Ast extends ExpressionAst.ExistsNode
            ? "exists(subquery)"
          : Ast extends ExpressionAst.InSubqueryNode<infer Left>
            ? `inSubquery(${GroupingKeyOfExpression<Left>},subquery)`
          : Ast extends ExpressionAst.QuantifiedComparisonNode<infer Kind, infer Operator, infer Left>
            ? `${Kind}(${Operator},${GroupingKeyOfExpression<Left>},subquery)`
          : never

/** Canonical grouping identity for an expression. */
export type GroupingKeyOfExpression<Value extends Expression.Any> =
  Value extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly modifiers: unknown } | { readonly withinGroup: string } }
    ? Ordering.AggregateKey<Node, GroupingKeyOfAst<AstOf<Value>>>
    : Expression.GroupKeyOf<Value> extends infer GroupKey extends string
      ? string extends GroupKey ? GroupingKeyOfAst<AstOf<Value>> : GroupKey
      : GroupingKeyOfAst<AstOf<Value>>

/**
 * Recursive selection tree accepted by `select(...)`.
 *
 * A selection can be either:
 * - a leaf SQL expression
 * - a nested object whose leaves are expressions
 */
export type SelectionShape =
  | Expression.Any
  | {
      readonly [key: string]: SelectionShape
    }

// Read a flat projection's leaves together. Never merge erased or nested
// fields because a broad sibling could hide a known column's dependencies.
export type FlatFields<Selection> = 0 extends (1 & Selection[keyof Selection]) ? never
  : [Selection[keyof Selection]] extends [Expression.Any] ? Selection[keyof Selection] : never

/** Walks a selection tree and unions the table names referenced by its leaves. */
export type ExtractRequired<Selection> = Selection extends Expression.Any
  ? RequiredFromDependencies<DependenciesOf<Selection>>
  : Selection extends Record<string, any>
    ? [FlatFields<Selection>] extends [never]
      ? { [K in keyof Selection]-?: ExtractRequired<Selection[K]> }[keyof Selection]
      : RequiredFromDependencies<DependenciesOf<FlatFields<Selection>>>
    : never

type ExtractDialectRaw<Selection> = Selection extends Expression.Any
  ? DialectOf<Selection>
  : Selection extends Record<string, any>
    ? [FlatFields<Selection>] extends [never]
      ? { [K in keyof Selection]: ExtractDialectRaw<Selection[K]> }[keyof Selection]
      : DialectOf<FlatFields<Selection>>
    : never

/** Walks a selection tree and extracts the effective dialects referenced by its leaves. */
export type ExtractDialect<Selection> = NormalizeDialect<Extract<ExtractDialectRaw<Selection>, string>>

// The projection determines the dialect. Inferring it backwards from a
// callback's return type would expand every possible dialect combination.
export type SelectDialect<Selection, Default extends string> =
  NoInfer<ExtractDialect<Selection> extends never ? Default : ExtractDialect<Selection>>

/**
 * Minimal table-like shape required by `from(...)` and joins.
 *
 * The query layer only needs the plan metadata and the static table name. It
 * deliberately avoids depending on the full table-definition surface.
 */
export interface TableLike<Name extends string = string, Dialect extends string = string>
  extends RowSet.RowSet<any, any, Record<string, RowSet.AnySource>, Dialect> {
  readonly [Table.TypeId]: {
    readonly name: Name
    readonly baseName: string
    readonly schemaName?: string | undefined
  }
}

// Reuse the same relation target for FROM, joins and source metadata.
export type AnyTableSource = TableLike<any, any>

/** Concrete schema table accepted by DDL builders. */
export type SchemaTableLike = Table.AnyTable & {
  readonly [Table.TypeId]: { readonly kind: "schema" }
}

/** Reserved source names refer to metadata. Every projected field is available through .columns. */
type SourceWithColumns<Columns, Metadata> =
  Omit<Columns, keyof Metadata | "columns"> & Metadata & { readonly columns: Columns }

// Each set arm has its own join scope and may contribute a stored JSON null
// or a SQL NULL. Their union of application rows cannot distinguish the two.
export type SetOrigins<P extends Plan.Any> = P extends unknown
  ? FactsOfPlan<P> extends { readonly setOrigins: infer Origins extends Plan.Any } ? Origins : P
  : never

// Correlation and JSON expressions need the original scope to distinguish
// SQL NULL from a stored JSON null. Other projections only need the output.
type ContainsJson<S> = 0 extends (1 & S) ? true
  : S extends Expression.Any ? Expression.DbTypeOf<S> extends Expression.DbType.Json<any, any> ? true : false
  : S extends object ? string extends keyof S ? true : ContainsJson<S[keyof S]> : false

type ProjectionOrigin<P extends Plan.Any> = [OutstandingOfPlan<P>] extends [never]
  ? true extends ContainsJson<SelectionOfPlan<P>> ? P : never : P

// Bind the whole plan before looking up the columns of individual set arms.
type SourceProjection<Input extends Plan.Any, Alias extends string, Output = ProjectionRow<Input>> =
  [Input] extends [infer P extends Plan.Any]
    ? FactsOfPlan<P> extends { readonly setOrigins: infer Arm extends Plan.Any }
      ? Arm extends unknown ? DerivedSelectionOf<
          import("./set-operation.js").SetSelection<SelectionOfPlan<Arm>, SelectionOfPlan<P>>, Alias, [],
          import("./set-operation.js").SetRow<ProjectionRow<Arm>, SelectionOfPlan<Arm>, SelectionOfPlan<P>>, never, ProjectionOrigin<Arm>
        > : never
      : DerivedSelectionOf<SelectionOfPlan<P>, Alias, [], Output, never, ProjectionOrigin<P>>
    : never

/**
 * Wrapper returned by `as(subquery, alias)` for derived-table composition.
 *
 * The derived source exposes the subquery output under the new alias and can
 * be passed to `from(...)` or join builders.
 */
export type DerivedSource<
  PlanValue extends Plan.Any,
  Alias extends string
> = SourceWithColumns<SourceProjection<PlanValue, Alias>, {
  readonly kind: "derived"
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: PlanDialectOf<PlanValue>
  readonly plan: CompletePlan<PlanValue>
  readonly required?: never
}>

/** Wrapper returned by `with(subquery, alias)` for common table expression composition. */
export type CteSource<
  PlanValue extends Plan.Any,
  Alias extends string,
  // Infer the plan once. Inferring it again through each projected column
  // recursively expands the result of every preceding CTE in a chain.
  Output = NoInfer<ProjectionRow<PlanValue>>
> = SourceWithColumns<SourceProjection<NoInfer<PlanValue>, Alias, Output>, {
  readonly kind: "cte"
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: PlanDialectOf<PlanValue>
  // with() and withRecursive() have already checked completeness at the call site.
  readonly plan: PlanValue
  readonly recursive?: boolean
  readonly required?: never
}>

/** Wrapper returned by `lateral(subquery, alias)` for correlated derived sources. */
export type LateralSource<
  PlanValue extends Plan.Any,
  Alias extends string
> = SourceWithColumns<SourceProjection<PlanValue, Alias>, {
  readonly kind: "lateral"
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: PlanDialectOf<PlanValue>
  readonly plan: PlanValue
  readonly required: RequiredOfPlan<PlanValue>
}>

export type ValuesRowsInput = readonly [object, ...object[]]

/** Anonymous `values(...)` input that must be aliased through `as(...)` before use as a source. */
export type ValuesInput<
  Rows extends ValuesRowsInput,
  Selection extends SelectionShape,
  Dialect extends string
> = Pipeable & {
  readonly kind: "values"
  readonly [QueryTypeId]?: SourceInputs<Selection, Rows>
  readonly dialect: Dialect
  readonly rows: readonly [Record<string, Expression.Any>, ...Record<string, Expression.Any>[]]
  readonly selection: Selection
}

/** Wrapper returned by `as(values(rows), alias)` for standalone row sources and insert sources. */
export type ValuesSource<
  Rows extends ValuesRowsInput,
  Selection extends SelectionShape,
  Alias extends string,
  Dialect extends string
> = SourceWithColumns<DerivedSelectionOf<Selection, Alias>, {
  readonly kind: "values"
  readonly [QueryTypeId]?: SourceInputs<Selection, Rows>
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: Dialect
  readonly rows: readonly [Record<string, Expression.Any>, ...Record<string, Expression.Any>[]]
}>

/** Broad structural shape for anonymous `values(...)` inputs before aliasing. */
export type AnyValuesInput = {
  readonly kind: "values"
  readonly dialect: string
  readonly rows: readonly Record<string, Expression.Any>[]
  readonly selection: Record<string, Expression.Any>
}

/** Broad structural shape for `values(...)` sources when used as composable inputs. */
export type AnyValuesSource = {
  readonly kind: "values"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly rows: readonly Record<string, Expression.Any>[]
  readonly columns: Record<string, Expression.Any>
}

/** Wrapper returned by `unnest(columns, alias)` for standalone array sources. */
export type UnnestSource<
  Selection extends SelectionShape,
  Alias extends string,
  Dialect extends string,
  Inputs = unknown
> = SourceWithColumns<DerivedSelectionOf<Selection, Alias>, {
  readonly kind: "unnest"
  readonly [QueryTypeId]?: SourceInputs<Selection, Inputs>
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: Dialect
  readonly values: Readonly<Record<string, readonly ExpressionInput[]>>
  readonly arrays: Readonly<Record<string, readonly Expression.Any[]>>
}>

/** Wrapper returned by `generateSeries(...)` and similar table functions. */
export type TableFunctionSource<
  Selection extends SelectionShape,
  Alias extends string,
  Dialect extends string,
  FunctionName extends string = string,
  Inputs = unknown
> = SourceWithColumns<DerivedSelectionOf<Selection, Alias>, {
  readonly kind: "tableFunction"
  readonly [QueryTypeId]?: Inputs
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: Dialect
  readonly functionName: FunctionName
  readonly args: readonly Expression.Any[]
}>

/** Broad structural shape for table-function sources when used as composable inputs. */
export type AnyTableFunctionSource = TableFunctionSource<Record<string, Expression.Any>, string, string, string>

/** Accepts either a physical table or a derived table source. */
type DerivedSourceShape = {
  readonly kind: "derived"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly plan: Plan.Any
  readonly columns: Record<string, unknown>
}

type CteSourceShape = {
  readonly kind: "cte"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly plan: Plan.Any
  readonly recursive?: boolean
  readonly required?: never
  readonly columns: Record<string, unknown>
}

type LateralSourceShape = {
  readonly kind: "lateral"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly plan: Plan.Any
  readonly required: string
  readonly columns: Record<string, unknown>
}

type ValuesSourceShape = {
  readonly kind: "values"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly rows: readonly Record<string, Expression.Any>[]
  readonly columns: Record<string, unknown>
}

type UnnestSourceShape = {
  readonly kind: "unnest"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly values: Readonly<Record<string, readonly ExpressionInput[]>>
  readonly arrays: Readonly<Record<string, readonly Expression.Any[]>>
  readonly columns: Record<string, unknown>
}

/** Broad structural shape for `unnest(...)` sources when used as composable inputs. */
export type AnyUnnestSource = {
  readonly kind: "unnest"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly values: Readonly<Record<string, readonly ExpressionInput[]>>
  readonly arrays: Readonly<Record<string, readonly Expression.Any[]>>
  readonly columns: Record<string, Expression.Any>
}

type TableFunctionSourceShape = {
  readonly kind: "tableFunction"
  readonly name: string
  readonly baseName: string
  readonly dialect: string
  readonly functionName: string
  readonly args: readonly Expression.Any[]
  readonly columns: Record<string, unknown>
}

type DerivedSourceAliasError = DerivedSourceRequiredError<Plan.Any>

export type SourceLike =
  | AnyTableSource
  | DerivedSourceShape
  | CteSourceShape
  | LateralSourceShape
  | ValuesSourceShape
  | UnnestSourceShape
  | TableFunctionSourceShape
  | DerivedSourceAliasError

/** Concrete table sources that can be targeted by mutation statements. */
export type MutationTargetLike = Table.AnyTable

export type MutationTargetTuple = readonly [MutationTargetLike, MutationTargetLike, ...MutationTargetLike[]]

export type MutationTargetInput = MutationTargetLike | MutationTargetTuple

type JsonMutationDbKindError<
  ColumnName extends string,
  ExpectedKind extends string,
  ReceivedKind extends string
> = {
  readonly __effect_qb_error__: "effect-qb: incompatible json mutation value"
  readonly __effect_qb_column__: ColumnName
  readonly __effect_qb_reason__: "json kinds do not match"
  readonly __effect_qb_expected_json_kind__: ExpectedKind
  readonly __effect_qb_received_json_kind__: ReceivedKind
  readonly __effect_qb_hint__: "Use the dialect Json helpers that match the target json kind"
}

type JsonMutationShapeError<
  ColumnName extends string,
  Expected,
  Received
> = {
  readonly __effect_qb_error__: "effect-qb: incompatible json mutation value"
  readonly __effect_qb_column__: ColumnName
  readonly __effect_qb_reason__: "json value is not assignable to the target column schema"
  readonly __effect_qb_json_issues__: JsonShapeIssues<Expected, Received>
  readonly __effect_qb_hint__: "Inspect __effect_qb_json_issues__ or the __effect_qb_json_issue__... sentinel keys to find the failing nested paths"
} & JsonIssueSentinels<Expected, Received>

type MutationValueShapeError<
  ColumnName extends string,
  Expected,
  Received
> = {
  readonly __effect_qb_error__: "effect-qb: incompatible mutation value"
  readonly __effect_qb_column__: ColumnName
  readonly __effect_qb_reason__: "value is not assignable to the target column schema"
  readonly __effect_qb_expected_type__: Expected
  readonly __effect_qb_received_type__: Received
}

type MutationUnknownColumnError<ColumnName extends string> = {
  readonly __effect_qb_error__: "effect-qb: unknown mutation column"
  readonly __effect_qb_column__: ColumnName
  readonly __effect_qb_hint__: "Use only columns that exist on the target table"
}

// An empty object still has methods such as toString. Inspect the optional
// modifier directly so an optional SQL field with the same name stays optional.
export type MutationRequiredKeys<Shape> = Extract<{
  [K in keyof Shape]-?: Partial<Pick<Shape, K>> extends Pick<Shape, K> ? never : K
}[keyof Shape], string>

type MutationExtraKeys<TargetShape, SourceShape> = Exclude<Extract<keyof SourceShape, string>, Extract<keyof TargetShape, string>>

type MutationMissingKeys<TargetShape, SourceShape> = Exclude<MutationRequiredKeys<TargetShape>, Extract<keyof SourceShape, string>>

type JsonPathDisplay<Path extends string> = Path extends "" ? "(root)" : Path

type JsonObjectKeyPath<Path extends string, Key extends string> = Path extends ""
  ? Key
  : `${Path}.${Key}`

type JsonArrayPath<Path extends string> = Path extends ""
  ? "[number]"
  : `${Path}[number]`

type JsonTupleIndexPath<
  Path extends string,
  Index extends string
> = Path extends ""
  ? `[${Index}]`
  : `${Path}[${Index}]`

type JsonIssueKeyPath<Path extends string> = Path extends ""
  ? "root"
  : Path

type JsonShapeIssue<
  Path extends string,
  Kind extends string,
  Expected,
  Received
> = {
  readonly path: JsonPathDisplay<Path>
  readonly issue: Kind
  readonly expected: Expected
  readonly received: Received
}

type JsonSharedKeys<Expected, Received> = Extract<Extract<keyof Expected, keyof Received>, string>

type JsonIssueSentinelKeys<Issues> = Issues extends {
  readonly path: infer Path extends string
  readonly issue: infer Kind extends string
}
  ? `__effect_qb_json_issue__${JsonIssueKeyPath<Path>}__${Kind}`
  : never

type JsonIssueSentinels<
  Expected,
  Received
> = {
  readonly [K in JsonIssueSentinelKeys<JsonShapeIssues<Expected, Received>>]: true
}

type JsonObjectShapeIssues<
  Expected extends object,
  Received extends object,
  Path extends string
> =
  | {
      readonly [K in MutationMissingKeys<Expected, Received>]:
        JsonShapeIssue<JsonObjectKeyPath<Path, K>, "missing_required_property", Expected[K], undefined>
    }[MutationMissingKeys<Expected, Received>]
  | {
      readonly [K in JsonSharedKeys<Expected, Received>]:
        JsonShapeIssues<Expected[K], Received[K], JsonObjectKeyPath<Path, K>>
    }[JsonSharedKeys<Expected, Received>]

type JsonTupleIndices<Value extends readonly unknown[]> = Extract<keyof Value, `${number}`>

type JsonTupleShapeIssues<
  Expected extends readonly unknown[],
  Received extends readonly unknown[],
  Path extends string
> =
  | {
      readonly [K in Exclude<JsonTupleIndices<Expected>, JsonTupleIndices<Received>>]:
        JsonShapeIssue<JsonTupleIndexPath<Path, K>, "missing_required_property", Expected[K], undefined>
    }[Exclude<JsonTupleIndices<Expected>, JsonTupleIndices<Received>>]
  | {
      readonly [K in Extract<JsonTupleIndices<Expected>, JsonTupleIndices<Received>>]:
        JsonShapeIssues<Expected[K], Received[K], JsonTupleIndexPath<Path, K>>
    }[Extract<JsonTupleIndices<Expected>, JsonTupleIndices<Received>>]

type JsonShapeIssues<
  Expected,
  Received,
  Path extends string = ""
> = [Received] extends [Expected]
  ? never
  : [Expected] extends [readonly (infer ExpectedElement)[]]
    ? [Received] extends [readonly (infer ReceivedElement)[]]
      ? number extends Expected["length"]
        ? JsonShapeIssues<ExpectedElement, ReceivedElement, JsonArrayPath<Path>>
        : number extends Received["length"]
          ? JsonShapeIssues<ExpectedElement, ReceivedElement, JsonArrayPath<Path>>
          : JsonTupleShapeIssues<Expected, Received, Path> extends infer Issues
            ? [Issues] extends [never]
              ? JsonShapeIssue<Path, "type_mismatch", Expected, Received>
              : Issues
            : never
      : JsonShapeIssue<Path, "type_mismatch", Expected, Received>
    : [Expected] extends [object]
      ? [Expected] extends [Function]
        ? JsonShapeIssue<Path, "type_mismatch", Expected, Received>
        : [Received] extends [object]
          ? [Received] extends [Function]
            ? JsonShapeIssue<Path, "type_mismatch", Expected, Received>
            : JsonObjectShapeIssues<Expected & object, Received & object, Path> extends infer Issues
              ? [Issues] extends [never]
                ? JsonShapeIssue<Path, "type_mismatch", Expected, Received>
                : Issues
              : never
          : JsonShapeIssue<Path, "type_mismatch", Expected, Received>
      : JsonShapeIssue<Path, "type_mismatch", Expected, Received>

type MutationValueCompatibilityIssue<
  Column,
  Value,
  ColumnName extends string,
  Input = Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode } & Expression.Any
    ? Expression.RuntimeOf<Value> : Value
> = Column extends Expression.Any
  ? [import("../field-input.js").FieldInputMismatch<Expression.DbTypeOf<Column>, Input>] extends [never]
    ? Input extends Expression.Any
      ? Expression.DbTypeOf<Column> extends Expression.DbType.Json<infer Dialect, infer Expected>
        ? Expression.DbTypeOf<Input> extends Expression.DbType.Json<Dialect, infer Received>
          ? [Expected, Received] extends [Received, Expected]
            ? [StoredOf<Input>] extends [StoredOf<Column>] ? never
              : JsonMutationShapeError<ColumnName, StoredOf<Column>, StoredOf<Input>>
            : JsonMutationDbKindError<ColumnName, Expected, Received>
          : [StoredOf<Input>] extends [StoredOf<Column>] ? never
            : JsonMutationShapeError<ColumnName, StoredOf<Column>, StoredOf<Input>>
        : AssignableExpression<Column, Input> extends true ? never
          : MutationValueShapeError<ColumnName, StoredOf<Column>, StoredOf<Input>>
      : [Input] extends [Expression.RuntimeOf<Column>] ? never
        : Expression.DbTypeOf<Column> extends Expression.DbType.Json<any, any>
          ? JsonMutationShapeError<ColumnName, Expression.RuntimeOf<Column>, Input>
          : MutationValueShapeError<ColumnName, Expression.RuntimeOf<Column>, Input>
    : MutationValueShapeError<ColumnName, Expression.DbTypeOf<Column>, Input>
  : unknown

type MutationExpectedValue<
  Column,
  Value,
  ColumnName extends string
> = [MutationValueCompatibilityIssue<Column, Value, ColumnName>] extends [never]
  ? unknown
  : MutationValueCompatibilityIssue<Column, Value, ColumnName>

type MutationShapeOf<
  Statement extends "insert" | "update",
  Target extends MutationTargetLike
> = Statement extends "insert" ? Table.InsertOf<Target> : Table.UpdateOf<Target>

type MutationValueShape<
  Shape,
  Target extends MutationTargetLike,
  Values extends object
> = {
  readonly [K in keyof Values]:
    K extends keyof Shape & string
      ? MutationExpectedValue<Target[typeof Table.TypeId]["fields"][K], Required<Values>[K], K>
      : MutationUnknownColumnError<Extract<K, string>>
}

// An inherited Object method is never an input for a required field.
// Keep optional names permissive until the caller supplies their own value.
type MutationKeyShape<Shape, Values> = {
  readonly [K in keyof Shape]: K extends keyof Object
    ? K extends keyof Values ? unknown : Partial<Pick<Shape, K>> extends Pick<Shape, K> ? unknown : never
    : unknown
}

export type MutationValuesInput<
  Statement extends "insert" | "update",
  Target extends MutationTargetLike,
  Values extends object,
  Shape = MutationShapeOf<Statement, Target>
> = MutationKeyShape<Shape, Values> & MutationValueShape<Shape, Target, Values>

/** Extracts a source name from either a table or a derived source. */
export type SourceNameOf<Source extends SourceLike> =
  Source extends AnyTableSource ? Source[typeof Table.TypeId]["name"] :
    Source extends { readonly kind: "derived"; readonly name: infer Alias extends string } ? Alias :
      Source extends { readonly kind: "cte"; readonly name: infer Alias extends string } ? Alias :
        Source extends { readonly kind: "lateral"; readonly name: infer Alias extends string } ? Alias :
          Source extends { readonly kind: "values"; readonly name: infer Alias extends string } ? Alias :
            Source extends { readonly kind: "unnest"; readonly name: infer Alias extends string } ? Alias :
              Source extends { readonly kind: "tableFunction"; readonly name: infer Alias extends string } ? Alias :
      never

type MutationTargetByName<
  Targets extends MutationTargetTuple,
  Name extends string
> = Extract<Targets[number], { readonly [Table.TypeId]: { readonly name: Name } }>

export type MutationTargetNamesOf<Target extends MutationTargetInput> =
  Target extends MutationTargetLike
    ? SourceNameOf<Target>
    : Target extends MutationTargetTuple
      ? SourceNameOf<Target[number]>
      : never

export type UpdateInputOfTarget<Target extends MutationTargetInput> =
  Target extends MutationTargetLike
    ? MutationInputOf<Table.UpdateOf<Target>>
    : Target extends MutationTargetTuple
      ? Simplify<{
          readonly [K in MutationTargetNamesOf<Target>]?: MutationInputOf<Table.UpdateOf<MutationTargetByName<Target, K>>>
        }>
      : never

type SourceDialectOfRaw<Source extends SourceLike> =
  Source extends AnyTableSource ? Source[typeof RowSet.TypeId]["dialect"] :
    Source extends { readonly kind: "derived"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
      Source extends { readonly kind: "cte"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
        Source extends { readonly kind: "lateral"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
          Source extends { readonly dialect: infer Dialect extends string } ? Dialect :
      never

/** Extracts the effective dialect from a source. */
export type SourceDialectOf<Source extends SourceLike> = NormalizeDialect<SourceDialectOfRaw<Source>>

/** Extracts the outer-scope requirements carried by a source. */
export type SourceRequiredOf<Source extends SourceLike> =
  Source extends AnyTableSource ? never :
  Source extends { readonly kind: "lateral"; readonly required: infer Required extends string } ? Required :
  Source extends { readonly kind: "tableFunction"; readonly [QueryTypeId]?: infer Inputs }
    ? DependenciesOf<Extract<Inputs, Expression.Any>>
    : never

/** Helper type used when a correlated source is used before its outer dependencies are in scope. */
export type SourceRequirementError<
  Source extends SourceLike
> = Source & {
  readonly __effect_qb_error__: "effect-qb: correlated source requires outer-scope tables to be in scope first"
  readonly __effect_qb_required_sources__: SourceRequiredOf<Source>
  readonly __effect_qb_hint__: "Join the outer tables first, then wrap the correlated plan in lateral(...)"
}

/** Helper type used when a raw plan is passed where `as(...)` is required. */
export type DerivedSourceRequiredError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: subqueries must be aliased before they can be used as a source"
  readonly __effect_qb_hint__: "Wrap the nested plan in as(subquery, alias) before passing it to from(...) or a join"
}

type JoinPath<Segments extends readonly string[]> = Segments extends readonly []
  ? ""
  : Segments extends readonly [infer Head extends string]
    ? Head
    : Segments extends readonly [infer Head extends string, ...infer Tail extends readonly string[]]
      ? `${Head}__${JoinPath<Tail>}`
      : string

type ProjectionAliasOf<
  Value extends Expression.Any,
  Path extends readonly string[]
> = Value extends {
  readonly [ProjectionAlias.TypeId]: ProjectionAlias.State<infer Alias extends string>
} ? Alias : JoinPath<Path>

type SelectionProjectionEntry<
  Alias extends string,
  Path extends readonly string[],
  ExpectedAlias extends string
> = {
  readonly alias: Alias
  readonly path: Path
  readonly expectedAlias: ExpectedAlias
}

export type SelectionProjectionEntries<
  Selection,
  Path extends readonly string[] = []
> = Selection extends Expression.Any
  ? SelectionProjectionEntry<ProjectionAliasOf<Selection, Path>, Path, JoinPath<Path>>
  : Selection extends Record<string, any>
    ? {
        readonly [K in Extract<keyof Selection, string | number>]:
          SelectionProjectionEntries<Selection[K], [...Path, `${K}`]>
      }[Extract<keyof Selection, string | number>]
    : never

type SameProjectionPath<
  Left extends readonly string[],
  Right extends readonly string[]
> = Left extends readonly []
  ? Right extends readonly [] ? true : false
  : Left extends readonly [infer LeftHead extends string, ...infer LeftTail extends readonly string[]]
    ? Right extends readonly [infer RightHead extends string, ...infer RightTail extends readonly string[]]
      ? [LeftHead] extends [RightHead]
        ? [RightHead] extends [LeftHead]
          ? SameProjectionPath<LeftTail, RightTail>
          : false
        : false
      : false
    : false

type SameProjectionAlias<
  Left extends string,
  Right extends string
> = [Left] extends [Right] ? [Right] extends [Left] ? true : false : false

type HasDifferentPathForAlias<
  Entries,
  Alias extends string,
  Path extends readonly string[]
> = Entries extends SelectionProjectionEntry<infer EntryAlias, infer EntryPath, any>
  ? SameProjectionAlias<EntryAlias, Alias> extends true
    ? SameProjectionPath<EntryPath, Path> extends true ? never : true
    : never
  : never

// Only paths sharing a SQL label can collide. Keep the original entries
// in each bucket so union aliases still require an exact match.
type ProjectionIndex<Entries> = {
  [Entry in Entries as Entry extends { readonly alias: infer Alias extends string } ? Alias : never]: Entry
}

type DuplicateProjectionAliases<
  Entries,
  Index = ProjectionIndex<Entries>
> = Entries extends SelectionProjectionEntry<infer Alias, infer Path, any>
  ? string extends Alias ? never
    : true extends HasDifferentPathForAlias<(Index & Record<string, unknown>)[Alias], Alias, Path> ? Alias : never
  : never

type ProjectionAliasMismatches<Entries> =
  Entries extends SelectionProjectionEntry<infer Alias, any, infer ExpectedAlias>
    ? string extends Alias ? never
      : string extends ExpectedAlias ? never
        : SameProjectionAlias<Alias, ExpectedAlias> extends true ? never : Alias
    : never

// Flat, unaliased selections use the object keys as their SQL labels.
type CheckedProjectionEntries<Selection> =
  unknown extends Selection ? never
  : [Selection] extends [Record<string, Expression.Any & { readonly [ProjectionAlias.TypeId]?: never }>] ? never
  : SelectionProjectionEntries<Selection>

export type SelectionProjectionDuplicateAliases<Selection> =
  DuplicateProjectionAliases<CheckedProjectionEntries<Selection>>

type DerivedProjectionAliasMismatches<Selection> =
  ProjectionAliasMismatches<CheckedProjectionEntries<Selection>>

type DerivedProjectionIssues<Selection> =
  | SelectionProjectionDuplicateAliases<Selection>
  | DerivedProjectionAliasMismatches<Selection>

export type SelectionProjectionAliasCollisionError<Selection> = Selection & {
  readonly __effect_qb_error__: "effect-qb: projection aliases must be unique"
  readonly __effect_qb_duplicate_projection_aliases__: SelectionProjectionDuplicateAliases<Selection>
}

export type SelectionProjectionAliasCollisionConstraint<Selection> =
  [SelectionProjectionDuplicateAliases<Selection>] extends [never]
    ? unknown
    : SelectionProjectionAliasCollisionError<Selection>

export type DerivedSourceProjectionCompatibilityError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: derived subqueries require unique path-based projection aliases"
  readonly __effect_qb_duplicate_projection_aliases__: SelectionProjectionDuplicateAliases<SelectionOfPlan<PlanValue>>
  readonly __effect_qb_alias_mismatches__: DerivedProjectionAliasMismatches<SelectionOfPlan<PlanValue>>
  readonly __effect_qb_hint__: "Use unique nested selection paths and do not override projection aliases inside derived subqueries"
}

export type DerivedProjectionCompatiblePlan<
  PlanValue extends Plan.Any,
  ValidPlan = PlanValue
> = [DerivedProjectionIssues<SelectionOfPlan<PlanValue>>] extends [never]
  ? ValidPlan
  : ValidPlan & DerivedSourceProjectionCompatibilityError<PlanValue>

export type DerivedSourceCompatiblePlan<
  PlanValue extends Plan.Any
> = DerivedProjectionCompatiblePlan<PlanValue, CompletePlan<PlanValue>>

type InlineSourceStatementError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: inline derived sources only accept select-like query plans"
  readonly __effect_qb_statement__: StatementOfPlan<PlanValue>
  readonly __effect_qb_hint__: "Use select(...) or a set operator for as(...) and lateral(...); use with(...) for data-modifying CTEs where supported"
}

export type DerivedTableCompatiblePlan<
  PlanValue extends Plan.Any
> = StatementOfPlan<PlanValue> extends SelectLikeStatement
  ? DerivedSourceCompatiblePlan<PlanValue>
  : InlineSourceStatementError<PlanValue>

// A LATERAL source can read outer columns, but an aggregate owned by the
// containing SELECT would be evaluated in that SELECT's own FROM clause.
type LateralAggregate<P extends Plan.Any> = P extends unknown
  ? [OutstandingOfPlan<P>] extends [never] ? false
    : SelectionHasAggregate<NestedOperands<P>, OutstandingOfPlan<P>, OutstandingOfPlan<P>>
  : never

export type LateralSourceCompatiblePlan<
  PlanValue extends Plan.Any
> = StatementOfPlan<PlanValue> extends SelectLikeStatement
  ? true extends LateralAggregate<PlanValue>
    ? PlanValue & { readonly __effect_qb_error__: "effect-qb: a LATERAL source cannot aggregate its containing SELECT" }
    : DerivedProjectionCompatiblePlan<PlanValue, AggregationCompatiblePlan<PlanValue>>
  : InlineSourceStatementError<PlanValue>

/** SQL null-extension lives in the scalar's nullability flag, independently of its base runtime. */
type DerivedRuntime<Value extends Expression.Any, Output> = [Output] extends [null]
  ? Expression.RuntimeOf<Value>
  : null extends Expression.RuntimeOf<Value> ? Output : Exclude<Output, null>

export interface DerivedLeafExpression<
  Value extends Expression.Any,
  Alias extends string,
  ColumnName extends string,
  Output,
  Dialect extends string,
  Runtime = DerivedRuntime<Value, Output>,
  Mode extends Expression.Nullability = [Output] extends [never] ? Expression.NullabilityOf<Value> : NullabilityOfOutput<Output>,
  EditRoot = JsonEditRoot<Value>
> extends Expression.Scalar<
  Runtime,
  Expression.DbTypeOf<Value>,
  Mode,
  [Dialect] extends [never] ? DialectOf<Value> : Dialect,
  "scalar",
  Alias
> {
  readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode<Alias, ColumnName> & {
    readonly projected: readonly [ColumnName, Expression.DbTypeOf<Value>, Runtime, Mode]
    // Edits target the stored document, even if selecting the whole column decodes it.
    readonly jsonEditRoot: EditRoot
  }
}

type ProjectedScope<P extends Plan.Any> = EffectiveAvailable<AvailableOfPlan<P>, AssumptionsOfPlan<P>, FactsOfPlan<P>>

/** Rebinds a nested selection tree to a derived-table alias. */
export type DerivedSelectionOf<
  Selection,
  Alias extends string,
  Path extends readonly string[] = [],
  Output = never,
  Dialect extends string = never,
  Origin extends Plan.Any = never
> = Selection extends Expression.Any
  ? WithJsonPathAccess<[Origin] extends [never] ? DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect>
      : [OutstandingOfPlan<Origin>] extends [never]
      ? [AstOf<Selection>, Expression.DbTypeOf<Selection>] extends [ScopedJsonRoot[typeof ExpressionAst.TypeId], Expression.DbType.Json<any, any>]
        ? 0 extends (1 & Origin) ? DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect>
        : DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect,
            NonNullOperandOutput<Selection, ProjectedScope<Origin>, AssumptionsOfPlan<Origin>, FactsOfPlan<Origin>>,
            EffectiveNullability<Selection, ProjectedScope<Origin>, AssumptionsOfPlan<Origin>, FactsOfPlan<Origin>>,
            NonNullOperandOutput<Selection, ProjectedScope<Origin>, AssumptionsOfPlan<Origin>, FactsOfPlan<Origin>, true>>
        : DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect>
      : DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect> &
          { readonly [ExpressionAst.TypeId]: LateralColumn<Origin, Selection> }>
  : Selection extends PresenceGroup
    ? DerivedSelectionOf<Omit<Selection, "$present">, Alias, Path, Output, Dialect, Origin>
    : Selection extends Record<string, any>
      ? {
          readonly [K in keyof Selection]: DerivedSelectionOf<
            Selection[K],
            Alias,
            [...Path, Extract<K, string>],
            K extends keyof Output ? Output[K] : never,
            Dialect,
            Origin
          >
        }
      : never

/** Extracts the static SQL table name from a table-like value. */
export type TableNameOf<T extends TableLike> = T[typeof Table.TypeId]["name"]

/** Extracts the effective dialect from a table-like value. */
export type TableDialectOf<T extends TableLike> = T[typeof RowSet.TypeId]["dialect"]

/** Names of sources already available to a plan. */
export type AvailableNames<Available extends Record<string, RowSet.AnySource>> = keyof Available & string

export type TrueAssumptions = TrueFormula

type PlanShape = QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>

/** Extracts the public plan state carried under `RowSet.TypeId`. */
type QueryPlanParts<
  PlanValue extends PlanShape
> = PlanValue[typeof RowSet.TypeId]

/** Extracts the internal phantom query state carried under `QueryTypeId`. */
type QueryPlanState<
  PlanValue extends PlanShape
> = PlanValue[typeof QueryTypeId]

/** Extracts the selection carried by a query plan. */
export type SelectionOfPlan<
  PlanValue extends PlanShape
> = QueryPlanParts<PlanValue>["selection"]

/** Extracts the public required-source state carried by a query plan. */
export type RequiredOfPlan<
  PlanValue extends PlanShape
> = QueryPlanParts<PlanValue>["required"]

/** Extracts the available-source scope carried by a query plan. */
export type AvailableOfPlan<
  PlanValue extends PlanShape
> = QueryPlanParts<PlanValue>["available"]

/** Extracts the effective dialect carried by a query plan. */
export type PlanDialectOf<
  PlanValue extends PlanShape
> = NormalizeDialect<QueryPlanParts<PlanValue>["dialect"]>

/** After distributing a modifier over the plan, the branch already has its exact keys. */
export type GroupedOfBranch<P extends Plan.Any> = QueryPlanState<P>["grouped"]

/** A conditional GROUP BY covers an aggregate selection only when every branch groups the key. */
type GroupedBranches<P extends Plan.Any> = P extends unknown
  ? GroupedOfBranch<P> extends never
    ? SelectionHasAggregate<SelectionOfPlan<P>, ScopedNamesOfPlan<P>> extends true ? (key: never) => void : never
    : (key: GroupedOfBranch<P>) => void
  : never

export type GroupedOfPlan<P extends Plan.Any> = [GroupedOfBranch<P>] extends [never]
  ? never
  : GroupedBranches<P> extends (key: infer Common extends string) => void
    // No common key is different from no GROUP BY. No expression has an empty key.
    ? [Common] extends [never] ? "" : Common
    : never

/** Extracts the available-name phantom carried by a query plan. */
export type ScopedNamesOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["availableNames"]

/** Extracts the outstanding-required-source phantom carried by a query plan. */
export type OutstandingOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["required"]

export type AssumptionsOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["assumptions"]

export type CheckPhysicalNamesOfPlan<Input extends Plan.Any> = QueryPlanState<Input>["checkPhysicalNames"] & boolean

export type FactsOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["facts"]

export type CommonSetFacts<
  Left extends Plan.Any,
  Right extends Plan.Any
> = [FactsOfPlan<Left>] extends [FactsOfPlan<Right>]
  ? [FactsOfPlan<Right>] extends [FactsOfPlan<Left>] ? FactsOfPlan<Left> : EmptyFacts
  : EmptyFacts

export type PredicateStateOfPlan<
  PlanValue extends PlanShape
> = PredicateState<AssumptionsOfPlan<PlanValue>, FactsOfPlan<PlanValue>>

/** Share one phantom slot across plan composition, independently exposing behavior and SQL syntax. */
export type PlanRequirements<PlanValue extends Plan.Any> =
  | QueryPlanState<PlanValue>["capabilities"]
  | (PlanValue extends { readonly [Unbound]: true } ? typeof Unbound : never)

export type CapabilitiesOfPlan<PlanValue extends Plan.Any> = Extract<PlanRequirements<PlanValue>, QueryCapability>

// Check each conditional branch independently. DISTINCT on one branch and a
// lock on another are both valid when they cannot occur in the same SELECT.
type LockRequirements<P extends Plan.Any> = P extends unknown
  ? "localRowLock" | "localLockRestriction" extends PlanRequirements<P> ? "extendedRowLocking" : never
  : never

// Capture the local SELECT binding before dropping its scope. An outer
// conflict handler cannot supply EXCLUDED through a same-named local alias.
type ShadowedExcluded<P extends Plan.Any> = P extends unknown
  ? "excluded" extends keyof AvailableOfPlan<P>
    ? StatementOfPlan<P> extends "select"
      ? [Extract<PlanRequirements<P>, { readonly excluded: unknown }>] extends [never]
        ? never : { readonly excluded: "shadowed" }
      : never
    : never
  : never

type Unfiltered = { readonly unfilteredMutation: true }
export type UnfilteredMutation<P extends Plan.Any> = P extends unknown
  ? StatementOfPlan<P> extends "update" | "delete" | "truncate"
    ? P extends { readonly _resolvedRows: unknown } ? never
      : "allowAllRows" extends PlanRequirements<P> ? never
      : { readonly where: "filtered" } extends PlanRequirements<P> ? never : Unfiltered
    : never
  : never

export type NestedRequirements<P extends Plan.Any, Exists extends boolean = false, DirectCte extends boolean = false> =
  | Ordering.Issues<P>
  | (Exists extends true ? never : UnorderedPage<P, true>)
  | Exclude<PlanRequirements<P>, LocalRequirement> | LockRequirements<P> | ShadowedExcluded<P> | UnfilteredMutation<P> | NestedAccess<P>
  // Direct CTE dependencies share a single WITH list and are carried by Cte.Declared.
  | (DirectCte extends true ? never : Cte.Nested<P>)
  | ("postgres" extends QueryPlanParts<P>["dialect"] ? import("./object-aggregate-key.js").Outer<P, PlanRequirements<P>> : never)

export type RequirementsOf<P extends Plan.Any> = Extract<PlanRequirements<P>, SqlFeature> | LockRequirements<P>

/** Collect only expression operands, never literal payloads or data type metadata. */
type ArrayMember<Values> = Values extends readonly unknown[] ? Values[number] : never
type Fields<Value, Keys> = Value extends unknown ? Value[Extract<keyof Value, Keys>] : never

// Distribute before reading the keys. A unary/binary union can carry
// different operands on each branch. Modifiers are handled by the caller.
export type ExpressionChildren<Node> = Node extends unknown
  ? keyof Node extends "kind" | "value" | "left" | "right" | "modifiers"
    ? Node[keyof Node & ("value" | "left" | "right")]
    : Fields<Node, "value" | "left" | "right" | "base" | "newValue" | "insert" | "query" | "else" | "offset" | "defaultValue">
      | ArrayMember<Fields<Node, "values" | "args" | "partitionBy" | "arguments">>
      | Fields<ArrayMember<Fields<Node, "entries" | "orderBy" | "branches">>, "value" | "when" | "then">
  : never

type NodeRequirements<Node> =
  Node extends { readonly left: infer Left; readonly right: infer Right }
    ? ExpressionRequirements<Left | Right> | JsonRequirements<Node> | (Node extends { readonly kind: `regex${string}` } ? "regex" : never)
  : Node extends { readonly kind: "column"; readonly tableName: "" } ? "unqualifiedColumn"
  : Node extends { readonly kind: "parameter"; readonly value: infer Slot extends ParameterMarker } ? Slot
  : (Node extends { readonly kind: "comparisonAny" | "comparisonAll" } ? "quantifiedComparison"
      : Node extends { readonly kind: "window"; readonly function: "over" } ? Extract<Fields<Node, "_frameFeature">, SqlFeature>
      : Node extends { readonly kind: "customSql" }
        ? (Node extends { readonly readOnly: true } ? never : "opaque")
          | (Node extends { readonly extension: infer Ext extends string } ? { readonly extension: Ext } : never)
      : Node extends { readonly kind: "function" }
        ? (Node extends { readonly readOnly: false } ? never : Node extends { readonly name: "nextval" | "pg_catalog.nextval" } ? "write" : never)
          | (Node extends { readonly readOnly: false } ? never : Node extends { readonly name: "uuid_generate_v4" } ? { readonly extension: "uuid-ossp" } : never)
          | (Node extends { readonly withinGroup: string } ? "orderedSet" : never)
          | import("./object-aggregate-key.js").Requirement<Node>
          | (Node extends { readonly readOnly: false } ? "opaque" : never)
      : never)
    | (Node extends { readonly modifiers: infer M }
        ? (M extends { readonly filter: infer P } ? "aggregateFilter" | ExpressionRequirements<P> : never)
          | (M extends { readonly orderBy: infer Terms } ? "aggregateOrder" | ExpressionRequirements<Fields<ArrayMember<Terms>, "value">> : never)
        : never)
    | (Node extends { readonly plan: infer Nested extends Plan.Any }
        ? NestedRequirements<Nested, Node extends { readonly kind: "exists" } ? true : false> | Cte.Embedded<Nested>
          | (Node extends { readonly kind: "scalarSubquery" } ? "many" extends RowCount<Nested> ? "multiRowScalar" : never : never)
        : never)
    | JsonRequirements<Node>
    | import("../datatypes/capabilities.js").PostgresNodeRequirements<Node>
    | ExpressionRequirements<ExpressionChildren<Node>>

type LeafNode = { readonly kind: "column" | "literal"; readonly free?: never }
type Leaf = { readonly [ExpressionAst.TypeId]: LeafNode }
export type SimpleExpression<Dialect extends string = string> = {
  readonly [Expression.TypeId]: { readonly dialect: Dialect }
  readonly [ExpressionAst.TypeId]:
    | LeafNode
    | { readonly kind: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; readonly left: Leaf; readonly right: Leaf }
    | { readonly kind: ExpressionAst.UnaryKind; readonly value: Leaf; readonly modifiers?: ExpressionAst.AggregateModifiers }
}

// Most joins compare two columns. Only PostgreSQL descriptors may require
// installed extensions on otherwise simple leaves and their operands.
export type SimpleNonPgExpression = SimpleExpression<"standard" | "mysql" | "sqlite">

export type ExpressionRequirements<Value> = Value extends SimpleNonPgExpression
  ? Value extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly modifiers: unknown } }
    ? NodeRequirements<Node> : never
  : 0 extends (1 & Value) ? never
  : Value extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly kind: string } }
    ? ExpressionAst.Any["kind"] extends Node["kind"] ? never
      : Node extends ExpressionAst.ExcludedNode ? { readonly excluded: Value }
      : ExpressionExtensions<Value> | (Node extends ExpressionAst.JsonAccessNode
          ? keyof Node extends keyof ExpressionAst.JsonAccessNode
            ? JsonRequirements<Node> | ExpressionRequirements<Node["base"]> : NodeRequirements<Node>
          : NodeRequirements<Node>)
    : never

export type SelectionRequirements<Value> = 0 extends (1 & Value) ? never
  : Value extends Expression.Any ? ExpressionRequirements<Value>
  : Value extends Record<string, unknown>
    ? [FlatFields<Value>] extends [never]
      ? SelectionRequirements<Value[keyof Value]> : ExpressionRequirements<FlatFields<Value>>
    : never

export type SelectionLockRestriction<Value> = 0 extends (1 & Value) ? never
  : Value extends Expression.Any ? KindOf<Value> extends "aggregate" | "window" ? "localLockRestriction" : never
  : Value extends Record<string, unknown> ? SelectionLockRestriction<Value[keyof Value]> : never

export type MutationRequirements<Values, Target = never> =
  | (Values extends unknown ? ExpressionRequirements<Values[keyof Values]> : never)
  | AssignmentRequirements<Target, Values>

type ConflictPredicates<Input> = Input extends { readonly where?: infer Predicate }
  ? Extract<Predicate, PredicateInput> : never

export type ConflictRequirements<Target, Options, TableTarget = never> =
  | "insertConflict"
  | (Target extends { readonly constraint: string } ? "conflictConstraint" : never)
  | ([ConflictPredicates<Target | Options>] extends [never] ? never : "conflictWhere")
  // Only the action sees EXCLUDED. The index predicate belongs to the target.
  | ExpressionRequirements<ConflictPredicates<Target>>
  | Exclude<MutationRequirements<Fields<Options, "update">, TableTarget> | ExpressionRequirements<ConflictPredicates<Options>>,
      { readonly excluded: unknown }>

export type SourceRequirements<Source> =
  Source extends AnyTableSource ? never :
  // The seed contributes its own requirements through UNION ALL. A self
  // reference reads the working table without evaluating the seed again.
  Source extends { readonly __effect_qb_recursive__: true; readonly name: infer Name extends string }
    ? Cte.Reference<Name, Name, "direct"> :
  Source extends { readonly kind: "derived" | "cte" | "lateral"; readonly plan: infer Nested extends Plan.Any }
    ? NestedRequirements<Nested, false, Source extends { readonly kind: "cte" } ? true : false> | Cte.From<Source, Nested>
      | (Source extends { readonly kind: "derived" | "lateral" }
          ? Extract<PlanRequirements<Nested>, "localLockRestriction"> | SelectionLockRestriction<SelectionOfPlan<Nested>> : never)
      | (Source extends { readonly kind: "lateral" } ? "lateral"
          : Source extends { readonly kind: "cte" }
            ? Cte.Declared<Source, Nested> | (StatementOfPlan<Nested> extends "select" | "set" ? never : "modifyingCte")
            : never)
  : Source extends { readonly kind: "tableFunction"; readonly functionName: "generate_series"; readonly [QueryTypeId]?: infer Inputs }
    ? "generateSeries" | ExpressionRequirements<Inputs> | { readonly correlatedClause: Inputs }
  : Source extends { readonly kind: "values"; readonly [QueryTypeId]?: { readonly inputs: infer Rows } }
    ? MutationRequirements<ArrayMember<Rows>> | { readonly valuesCount: Rows extends readonly unknown[] ? Rows["length"] : number }
  : Source extends { readonly kind: "unnest"; readonly [QueryTypeId]?: { readonly inputs: infer Inputs } }
    ? ExpressionRequirements<ArrayMember<Inputs[keyof Inputs]>>
  : never

/** Extracts capabilities contributed by a source wrapper. */
export type SourceCapabilitiesOf<Source extends SourceLike> = Extract<SourceRequirements<Source>, QueryCapability>

/** Extracts the statement kind carried by a query plan. */
export type StatementOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["statement"]

/** Extracts the mutation target phantom carried by a query plan. */
export type MutationTargetOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["target"]

/** Extracts whether an insert plan still needs a source attached. */
export type InsertSourceStateOfPlan<
  PlanValue extends PlanShape
> = QueryPlanState<PlanValue>["insertSource"]

type PresenceWitnessKeysOfSelection<Selection> = Selection extends Expression.Any
  ? AstOf<Selection> extends ExpressionAst.ColumnNode<infer TableName, infer ColumnName>
    ? Expression.NullabilityOf<Selection> extends "never"
      ? ColumnKey<TableName, ColumnName>
      : never
    : never
  : Selection extends Record<string, any>
    ? {
        readonly [K in keyof Selection]: PresenceWitnessKeysOfSelection<Selection[K]>
      }[keyof Selection]
    : never

// Read the unbound flags once. Constructing each bound column would also
// instantiate brands and JSON navigation for fields the query never reads.
type NonNullFieldNames<Fields extends Record<string, Expression.Any>> = {
  [K in keyof Fields]-?: Expression.NullabilityOf<Fields[K]> extends "never" ? K : never
}[keyof Fields] & string

export type PresenceWitnessKeysOfSource<Source extends SourceLike> =
  Source extends AnyTableSource
    ? Source[typeof Table.TypeId] extends {
        readonly kind: "schema" | "alias"
        readonly fields: infer Fields extends Record<string, Expression.Any>
      }
      ? ColumnKey<TableNameOf<Source>, NonNullFieldNames<Fields>>
      : PresenceWitnessKeysOfSelection<Source[typeof RowSet.TypeId]["selection"]>
    : Source extends { readonly columns: infer Columns }
      ? PresenceWitnessKeysOfSelection<Columns>
      : never

export type LateralWitnessKeys<Selection, Outer extends Plan.Any> =
  Selection extends Expression.Any
    ? (AstOf<Selection> extends LateralColumn<infer P, infer Item>
      ? CorrelatedOutput<P, Item, [AvailableOfPlan<Outer>, AssumptionsOfPlan<Outer>, FactsOfPlan<Outer>], "nullability">
      : Expression.NullabilityOf<Selection>) extends "never"
      ? ColumnKeyOfAst<AstOf<Selection>> : never
    : Selection extends object ? LateralWitnessKeys<Selection[keyof Selection], Outer> : never

/**
 * Adds a single source entry to the set of available sources.
 *
 * This is used by `from(...)` and the join builders.
 */
export type AddAvailable<
  Available extends Record<string, RowSet.AnySource>,
  Name extends string,
  Mode extends RowSet.SourceMode = "required",
  PresentFormula extends PredicateFormula = TrueFormula,
  PresenceWitness extends string = never,
  Binding = unknown
> = Available & { [K in Name]: RowSet.Source<Name, Mode, PresentFormula, PresenceWitness, Binding> }

export type AddAvailableMany<
  Available extends Record<string, RowSet.AnySource>,
  Names extends string,
  Mode extends RowSet.SourceMode = "required",
  PresentFormula extends PredicateFormula = TrueFormula,
  PresenceWitness extends string = never
> = Available & {
  readonly [K in Names]: RowSet.Source<K, Mode, PresentFormula, PresenceWitness>
}

/** Join mode projected into the plan's source-scope mode lattice. */
export type JoinSourceMode<Kind extends QueryAst.JoinKind> = Kind extends "left" | "full"
  ? "optional"
  : "required"

type DemoteAllAvailable<
  Available extends Record<string, RowSet.AnySource>
> = {
  readonly [K in keyof Available]: Available[K] extends RowSet.Source<
    infer Name extends string,
    any,
    infer PresentFormula extends PredicateFormula,
    infer PresenceWitness extends string,
    infer Binding
  >
    ? RowSet.Source<Name, "optional", PresentFormula, PresenceWitness, Binding>
    : never
}

export type ExistingAvailableAfterJoin<
  Available extends Record<string, RowSet.AnySource>,
  Kind extends QueryAst.JoinKind
> = Kind extends "right" | "full"
  ? DemoteAllAvailable<Available>
  : Available

export type AvailableAfterJoin<
  Available extends Record<string, RowSet.AnySource>,
  JoinedName extends string,
  Kind extends QueryAst.JoinKind,
  PresentFormula extends PredicateFormula = TrueFormula,
  PresenceWitness extends string = never,
  Binding = unknown
> = AddAvailable<
  ExistingAvailableAfterJoin<Available, Kind>,
  JoinedName,
  JoinSourceMode<Kind>,
  PresentFormula,
  PresenceWitness,
  Binding
>

/**
 * Computes the next `required` set after introducing an additional expression.
 *
 * Any sources already present in `available` are considered satisfied.
 */
export type AddExpressionRequired<
  Required,
  Available extends Record<string, RowSet.AnySource>,
  Value extends ExpressionInput
> = Exclude<Required | RequiredFromInput<Value>, AvailableNames<Available>>

/**
 * Computes the next `required` set after a join is applied.
 *
 * The joined table becomes available immediately, so references to it are
 * removed from the outstanding requirement set.
 */
export type AddJoinRequired<
  Required,
  Available extends Record<string, RowSet.AnySource>,
  JoinedName extends string,
  Predicate extends Expression.Any,
  SourceRequired extends string = never
> = Exclude<
  Required | SourceRequired | Expression.DependenciesOf<Predicate>,
  (keyof Available & string) | JoinedName
>

/** Merges two aggregation kinds through a derived expression. */
export type MergeAggregation<
  Left extends Expression.ScalarKind,
  Right extends Expression.ScalarKind
> = Left extends "window"
  ? "window"
  : Right extends "window"
    ? "window"
    : Left extends "aggregate"
      ? "aggregate"
      : Right extends "aggregate"
        ? "aggregate"
        : "scalar"

/** Merges two nullability states for null-propagating scalar operators. */
type MergeNullability<
  Left extends Expression.Nullability,
  Right extends Expression.Nullability
> = Left extends "always"
  ? "always"
  : Right extends "always"
    ? "always"
    : Left extends "maybe"
      ? "maybe"
      : Right extends "maybe"
        ? "maybe"
        : "never"

/** Folds nullability across a tuple for null-propagating scalar operators. */
export type MergeNullabilityTuple<
  Values extends readonly Expression.Any[],
  Current extends Expression.Nullability = "never"
> = Values extends readonly [infer Head extends Expression.Any, ...infer Tail extends readonly Expression.Any[]]
  ? MergeNullabilityTuple<Tail, MergeNullability<Current, Expression.NullabilityOf<Head>>>
  : Current

type CombinedNullability<States extends Expression.Nullability> =
  [States] extends ["never"] ? "never" :
    [States] extends ["always"] ? "always" :
      "maybe"

/** AND and OR can produce a Boolean even when one operand is NULL. */
export type BooleanNullability<
  Values extends readonly Expression.Any[],
  States extends Expression.Nullability = Expression.NullabilityOf<Values[number]>
> = CombinedNullability<States | (number extends Values["length"] ? "never" : never)>

/** Dialect union across a tuple of expressions. */
export type TupleDialect<
  Values extends readonly Expression.Any[]
> = Values[number] extends never ? never : NormalizeDialect<DialectOf<Values[number]>>

/** Converts a union into an intersection. */
type UnionToIntersection<Union> = (
  Union extends any ? (value: Union) => void : never
) extends (value: infer Intersection) => void ? Intersection : never

/** Dependency union across a tuple of scalar expressions. */
export type TupleDependencies<
  Values extends readonly Expression.Any[]
> = Values[number] extends never ? never : DependenciesOf<Values[number]>

/** Builds the canonical dependency union from a string union of table names. */
export type DependencyRecord<Keys extends string> = Keys

// A single expression that can produce different grouping keys guarantees
// neither key. The empty marker still records that the query groups rows.
type CertainKey<Value extends Expression.Any, All = Value> =
  Value extends unknown ? [All] extends [Value] ? GroupingKeyOfExpression<Value> : "" : never

/** Grouped expression identities guaranteed by a tuple of scalar expressions. */
export type GroupedKeysFromValues<
  Values extends readonly Expression.Any[]
> = Values[number] extends never ? never : {
  [K in keyof Values]: CertainKey<Values[K]>
}[number]

// OVER makes the outer call a window function. Aggregates in its inputs
// still group the SELECT, even through a scalar wrapper over the window.
type CallNode<Call> = AstOf<Extract<Call, Expression.Any>>
type CallFilter<Node> = Fields<Fields<Node, "modifiers">, "filter">
type AggregateOperands<Node> =
  | ExpressionChildren<Node> | CallFilter<Node>
  | Fields<ArrayMember<Fields<Fields<Node, "modifiers">, "orderBy">>, "value">

// A call belongs to the nearest SELECT supplying an input (including FILTER
// and ORDER BY). Outer is narrowed to the escaping names on each subquery.
type OwnsCall<Dependencies extends string, Local extends string, Outer extends string> =
  [Dependencies] extends [never] ? string extends Outer ? true : false
  : [Dependencies & Local] extends [never] ? false
  : [Dependencies] extends [Outer] ? true : false

type NestedOperands<P extends Plan.Any> =
  SelectionOfPlan<P> | ClauseValue<PlanRequirements<P>> | Fields<PlanRequirements<P>, "correlatedClause">

// EXCLUDED is supplied by the write, never by a nested SELECT's FROM list.
type ExcludedSource<R> = [Extract<R, { readonly excluded: unknown }>] extends [never] ? never : "excluded"
type OuterSources<P extends Plan.Any> = OutstandingOfPlan<P> | ExcludedSource<PlanRequirements<P>>

type ContainsAggregate<Value, Local extends string, Outer extends string = string> =
  0 extends (1 & Value) ? false
  : Value extends Leaf ? false
  : Value extends Expression.Any
    ? ExpressionAst.Any["kind"] extends AstOf<Value>["kind"] ? false
    : ContainsAggregateNode<AstOf<Value>, DependenciesOf<Value>, Local, Outer>
    : false

// JSON builders may expose a single child expression with several possible
// AST nodes. Inspect each one without conflating a call and a scalar sibling.
type ContainsAggregateNode<Node, Dependencies extends string, Local extends string, Outer extends string> =
  Node extends { readonly kind: "count" | "sum" | "min" | "max" | "avg" } | { readonly aggregateCall: true }
    ? OwnsCall<Dependencies | ExcludedSource<NodeRequirements<Node>>, Local, Outer> extends true ? true
      : ContainsAggregate<AggregateOperands<Node>, Local, Outer>
  : Node extends { readonly plan: infer Inner extends Plan.Any }
    ? ContainsAggregate<ExpressionChildren<Node>, Local, Outer>
      | ([OuterSources<Inner> & Local] extends [never] ? false
        : SelectionHasAggregate<NestedOperands<Inner>, Local, Outer & OuterSources<Inner>>)
  : Node extends ExpressionAst.WindowNode<"over", infer Call, infer Partition, infer Order>
    ? ContainsAggregate<AggregateOperands<CallNode<Call>> | Partition[number] | Order[number]["value"], Local, Outer>
    : ContainsAggregate<ExpressionChildren<Node>, Local, Outer>

// Predicates, grouping keys and writes also reject aggregates hidden in subqueries.
export type NoGroupingAggregate<Value, Local extends string> = [Value] extends [SimpleExpression] ? unknown
  : true extends SelectionHasAggregate<Value, Local> ? never : unknown

/** Whether a selection contains any aggregate expressions. */
export type SelectionHasAggregate<Selection, Local extends string, Outer extends string = string> = Selection extends Expression.Any
  ? true extends ContainsAggregate<Selection, Local, Outer> ? true : false
  : Selection extends Record<string, any>
    ? Extract<{
        [K in keyof Selection]: SelectionHasAggregate<Selection[K], Local, Outer>
      }[keyof Selection], true> extends never ? false : true
    : false

/** Whether a selection is valid for a specific grouped-column set. */
type IsGroupedSelectionValid<
  Selection,
  Grouped extends string,
  Local extends string
> = Selection extends Expression.Any
  ? KindOf<Selection> extends "aggregate" | "window"
    ? false extends GroupedOperand<Selection, Grouped, Local> ? false : true
    : RequiredFromDependencies<DependenciesOf<Selection> & Local> extends never
      ? true
      : [GroupingKeyOfExpression<Selection>] extends [never]
        ? false extends GroupedOperand<Selection, Grouped, Local> ? false : true
      : [GroupingKeyOfExpression<Selection>] extends [Grouped] ? true
      : Selection extends { readonly [ExpressionAst.TypeId]: ExpressionAst.Subquery }
        ? false extends GroupedOperand<Selection, Grouped, Local> ? false : true
      : Selection extends Presence<infer W> ? IsGroupedSelectionValid<W, Grouped, Local>
      : false extends GroupedOperand<Selection, Grouped, Local> ? false : true
  : Selection extends Record<string, any>
    ? Extract<{
        [K in keyof Selection]: IsGroupedSelectionValid<Exclude<Selection[K], undefined>, Grouped, Local> extends true ? never : true
      }[keyof Selection], true> extends never ? true : false
    : false

/** Whether a selection is aggregation-safe for the current grouping state. */
type IsAggregationCompatibleSelection<
  Selection,
  Grouped extends string,
  Local extends string
> = SelectionHasAggregate<Selection, Local> extends true
  ? IsGroupedSelectionValid<Selection, Grouped, Local>
  : [Grouped] extends [never]
    ? true
    : IsGroupedSelectionValid<Selection, Grouped, Local>

// A union describes alternatives for one argument. Normalize it before folding
// across different arguments (one guaranteed NULL vs one possibly NULL).
type OperandNullability<
  Values extends readonly Expression.Any[],
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = {
  [K in keyof Values]: CombinedNullability<EffectiveNullability<Values[K], Available, Assumptions, Facts>>
}[number]

type FoldEffectiveNullability<
  Values extends readonly Expression.Any[],
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  States = OperandNullability<Values, Available, Assumptions, Facts>
> = "always" extends States ? "always" : "maybe" extends States ? "maybe" : "never"

type CoalesceEffectiveNullability<
  Values extends readonly Expression.Any[],
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  States = OperandNullability<Values, Available, Assumptions, Facts>
> = "never" extends States ? "never" : "maybe" extends States ? "maybe" : "always"

type NullabilityOfOutput<Output> =
  null extends Output
    ? Exclude<Output, null> extends never ? "always" : "maybe"
    : "never"

type PreciseFactSet<Value extends string> = string extends Value ? never : Value

type KnownGuaranteedNullKeys<
  Facts extends PredicateContext
> = PreciseFactSet<GuaranteedNullKeysInFacts<Facts>>

type KnownGuaranteedNonNullKeys<
  Facts extends PredicateContext
> = PreciseFactSet<GuaranteedNonNullKeysInFacts<Facts>>

type KnownGuaranteedSourceNames<
  Facts extends PredicateContext
> = PreciseFactSet<GuaranteedSourceNamesInFacts<Facts>>

type ExplicitlyRequiredSourceNames<
  Available extends Record<string, RowSet.AnySource>
> = Extract<{
  readonly [K in keyof Available]: Available[K]["mode"] extends "required" ? K : never
}[keyof Available], string>

type PresentFormulaOfSource<Source extends RowSet.AnySource> =
  NonNullable<Source["_presentFormula"]>

type PresenceWitnessesOfSource<Source extends RowSet.AnySource> =
  NonNullable<Source["_presenceWitnesses"]>[number]

// Each ON clause implies a set of required sources. Walk those edges in
// reverse when a missing source rules out the rows that depend on it.
type ImpliedNames<Source extends RowSet.AnySource> =
  PreciseFactSet<JoinFacts<EmptyFacts, PresentFormulaOfSource<Source>>["sourceNames"]>

type JoinDependencies<Available extends Record<string, RowSet.AnySource>> = {
  [K in AvailableNames<Available>]: ImpliedNames<Available[K]>
}

type JoinDependents<Available extends Record<string, RowSet.AnySource>> = {
  [K in AvailableNames<Available> as ImpliedNames<Available[K]>]: K
}

// Intersect the pending names with a finite key set rather than testing
// every edge at each step. Index signatures and template keys still need
// the original assignability test to avoid narrowing an unknown alias.
type HasOpenName<N extends PropertyKey> = N extends unknown
  ? {} extends Record<N, never> ? true : false
  : never

type Reachable<
  Edges extends Record<string, string>,
  Pending extends string,
  Seen extends string = never,
  Names extends keyof Edges = keyof Edges
> = [Pending] extends [never] ? Seen
  : Reachable<Edges, Exclude<Edges[true extends HasOpenName<Names> ? Extract<Names, Pending> : Names & Pending], Pending | Seen>, Pending | Seen, Names>

type AbsentIfOptional<Source extends RowSet.AnySource, Name> = Source["mode"] extends "required" ? never : Name

// Reading the effective mode can resolve the entire join graph. Only do it
// when the filter contradicts the join or rules out a non-null witness.
type DirectlyAbsentSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Extract<{
  readonly [K in AvailableNames<Available>]:
    JoinFacts<FactsOfFormula<Assumptions>, PresentFormulaOfSource<Available[K]>>["contradiction"] extends true
      ? AbsentIfOptional<Available[K], K>
      : [KnownGuaranteedNullKeys<Facts>] extends [never] ? never
      : Extract<PresenceWitnessesOfSource<Available[K]>, KnownGuaranteedNullKeys<Facts>> extends never
        ? never : AbsentIfOptional<Available[K], K>
}[AvailableNames<Available>], string>

// Most queries never rule out a source. Build the reverse index only
// when the filter can prove at least one source is absent.
type ExpandAbsentSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Absent extends string
> = [Absent] extends [never] ? never : Reachable<JoinDependents<Available>, Absent>

type AbsentSourceNamesInScope<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = ExpandAbsentSourceNames<Available,
  [KnownGuaranteedNullKeys<Facts>] extends [never]
    ? UnconstrainedPresence<FactsOfFormula<Assumptions>, Available[keyof Available]["_presentFormula"]> extends true
      ? never
      : DirectlyAbsentSourceNames<Available, Assumptions, Facts>
    : DirectlyAbsentSourceNames<Available, Assumptions, Facts>
>

type RequiredSourceNamesInScope<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Exclude<
  Reachable<
    JoinDependencies<Available>,
    ExplicitlyRequiredSourceNames<Available> | KnownGuaranteedSourceNames<Facts>
  >,
  AbsentSourceNamesInScope<Available, Assumptions, Facts>
>

// Reading a join's condition must not resolve the entire dependency graph.
// Compute the mode only when a consumer actually needs the source's presence.
interface EffectiveSource<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  K extends keyof Available
> extends RowSet.AnySource {
  readonly name: Available[K]["name"]
  readonly _presentFormula?: PresentFormulaOfSource<Available[K]>
  readonly _presenceWitnesses?: readonly PresenceWitnessesOfSource<Available[K]>[]
  readonly mode: K extends RequiredSourceNamesInScope<Available, Assumptions, Facts> ? "required" : Available[K]["mode"]
  readonly baseName?: Available[K]["baseName"] & string
}

export type EffectiveAvailable<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = {
  readonly [K in keyof Available]: EffectiveSource<Available, Assumptions, Facts, K>
}

type HasAbsentSource<
  Dependencies extends Expression.BindingId,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Extract<Dependencies, AbsentSourceNamesInScope<Available, Assumptions, Facts>> extends never ? false : true

type EffectiveNullabilityFromBase<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Expression.NullabilityOf<Value> extends "always" ? "always"
  : PredicateKeyOfAst<AstOf<Value>> extends infer Key extends string
    ? IsUnion<Key> extends true
      ? EffectiveNullabilityFromSources<Value, Available, Assumptions, Facts>
      : string extends Key
        ? EffectiveNullabilityFromSources<Value, Available, Assumptions, Facts>
        : Key extends KnownGuaranteedNullKeys<Facts>
          ? "always"
          : Key extends KnownGuaranteedNonNullKeys<Facts>
            ? "never"
            : EffectiveNullabilityFromSources<Value, Available, Assumptions, Facts>
    : EffectiveNullabilityFromSources<Value, Available, Assumptions, Facts>

// A dependency on an absent source does not make an arbitrary expression
// NULL. Direct columns are narrowed in BaseEffectiveNullability below.
type EffectiveNullabilityFromSources<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = HasAbsentSource<DependenciesOf<Value>, Available, Assumptions, Facts> extends true ? "maybe"
  : HasOptionalSource<DependenciesOf<Value>, Available> extends true ? "maybe"
    : Value extends { readonly [ExpressionAst.TypeId]: LateralColumn<infer P, infer Item> }
    ? CorrelatedOutput<P, Item, LateralScope<Value, P, [Available, Assumptions, Facts]>, "nullability">
    : Expression.NullabilityOf<Value>

type BaseEffectiveNullability<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = AstOf<Value> extends ExpressionAst.ColumnNode<infer TableName, infer ColumnName>
  ? TableName extends AbsentSourceNamesInScope<Available, Assumptions, Facts> ? "always"
    : ColumnKey<TableName, ColumnName> extends KnownGuaranteedNullKeys<Facts> ? "always"
    : ColumnKey<TableName, ColumnName> extends KnownGuaranteedNonNullKeys<Facts> ? "never"
    : Expression.NullabilityOf<Value> extends "always" ? "always"
    : EffectiveNullabilityFromSources<Value, Available, Assumptions, Facts>
  : EffectiveNullabilityFromBase<Value, Available, Assumptions, Facts>

// A SQL operand can be selected decoded or stored. Only SQL NULL is
// removed by COALESCE, even if the selected JSON value is itself null.
type OutputMode = boolean | "nullability" | { operand: boolean }
type BranchOutput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends OutputMode
> = Encoded extends "nullability" ? EffectiveNullability<Value, Available, Assumptions, Facts>
  : Encoded extends { operand: infer E extends boolean } ? NonNullOperandOutput<Value, Available, Assumptions, Facts, E>
  : Encoded extends true ? JsonFieldOutput<Value, Available, Assumptions, Facts>
  : ExpressionOutput<Value, Available, Assumptions, Facts>

// A guarded row and a window input share the query's WHERE facts. The guard
// itself applies only to the current row, even inside nested CASE expressions.
type WindowScope = readonly [Record<string, RowSet.AnySource>, PredicateFormula, PredicateContext]
type WindowScopeOf<Available, Assumptions, Facts> =
  Facts extends { readonly windowScope: infer Scope extends WindowScope } ? Scope : readonly [Available, Assumptions, Facts]
type WindowInput<Value extends Expression.Any, Scope extends WindowScope, Encoded extends OutputMode = false> =
  BranchOutput<Value, Scope[0], Scope[1], Scope[2], Encoded>
// lag/lead defaults use the decoded input, even in a JSON projection.
type WithWindowDefault<Window extends Expression.Any, Output, Encoded extends boolean = false, Decoded = Output> =
  AstOf<Window> extends { readonly _default?: infer Default }
    ? [Exclude<Default, undefined>] extends [Decoded] ? Output
      : Output | (Encoded extends true ? JsonOutputOfInput<Window> : Exclude<Default, undefined>)
    : Output
type WindowNullability<Value extends Expression.Any, Scope extends WindowScope> =
  EffectiveNullability<Value, Scope[0], Scope[1], Scope[2]>

type CaseOutputOf<
  Branches extends readonly ExpressionAst.CaseBranchNode[],
  Else extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends OutputMode = false
> = Branches extends readonly [
  infer Head extends ExpressionAst.CaseBranchNode,
  ...infer Tail extends readonly ExpressionAst.CaseBranchNode[]
]
  ? Head extends ExpressionAst.CaseBranchNode<infer Predicate extends Expression.Any, infer Then extends Expression.Any>
    ? CaseBranchDecision<Assumptions, Predicate> extends infer Decision
      ? Decision extends "skip" ? CaseOutputOf<Tail, Else, Available, Assumptions, Facts, Encoded>
        : FormulaOfPredicate<Predicate> extends infer BranchFormula extends PredicateFormula
          ? BranchOutput<
              Then,
              EffectiveAvailable<
                Available,
                CaseBranchAssumeTrue<Assumptions, Predicate>,
                AssumeFactsTrue<Facts, BranchFormula>
              >,
              CaseBranchAssumeTrue<Assumptions, Predicate>,
              AssumeFactsTrue<Facts, BranchFormula> & { readonly windowScope: WindowScopeOf<Available, Assumptions, Facts> },
              Encoded
            >
            // A WHEN predicate can fall through on UNKNOWN as well as FALSE.
            | (Decision extends "take" ? never
                : EffectiveNullability<Predicate, Available, Assumptions, Facts> extends "never"
                  ? CaseOutputOf<Tail, Else, Available, CaseBranchAssumeFalse<Assumptions, Predicate>,
                      AssumeFactsFalse<Facts, BranchFormula> & { readonly windowScope: WindowScopeOf<Available, Assumptions, Facts> }, Encoded>
                  : CaseOutputOf<Tail, Else, Available, Assumptions, Facts, Encoded>)
          : never
      : never
    : never
  : BranchOutput<Else, EffectiveAvailable<Available, Assumptions, Facts>, Assumptions, Facts, Encoded>

type JsonMergeOperandNullability<
  Dialect extends JsonMergeDialect,
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = AstOf<Value> extends ExpressionAst.LiteralNode<any> ? "never"
  : IsJsonNullConversion<Dialect, Value> extends true ? "never"
    : [JsonConversionInput<Value>] extends [never] ? EffectiveNullability<Value, Available, Assumptions, Facts>
    : EffectiveNullability<JsonConversionInput<Value>, Available, Assumptions, Facts>

// A portable JSON conversion can yield SQL NULL or a JSON null, depending on the engine.
type JsonConversionNullability<Target extends string, Input> =
  Target extends "mysql" | "sqlite" ? "never"
  : [Target, Input] extends ["standard", "always"] ? "maybe"
  : Input extends Expression.Nullability ? Input : never

// JSON_TYPE sees a JSON null after a MySQL or SQLite conversion. PostgreSQL
// propagates SQL NULL, except when converting a literal encoded as JSON.
type ConvertedJsonTypeName<
  Value extends Expression.Any, Base extends Expression.Any, Mode,
  Dialect extends string = Expression.DbTypeOf<Value>["dialect"],
  Label = Dialect extends "mysql" ? "NULL" : "null"
> = Mode extends "never" ? Expression.RuntimeOf<Value>
  : (Mode extends "always" ? never : Expression.RuntimeOf<Value>)
    | (AstOf<JsonConversionInput<Base>> extends ExpressionAst.LiteralNode ? Label
      : Dialect extends "mysql" | "sqlite" ? Label
      : Expression.DbTypeOf<Base>["dialect"] extends "postgres" ? null
      : Label | null)

/** Effective nullability of an expression after source-scope nullability is applied. */
type EffectiveNullabilityOfAst<
  Value extends Expression.Any,
  Ast extends ExpressionAst.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Facts extends PredicateContext = EmptyFacts
> = Ast extends ExpressionAst.ColumnNode<any, any>
  ? BaseEffectiveNullability<Value, Available, Assumptions, Facts>
  : Ast extends { readonly kind: "inSubquery" | "comparisonAny" | "comparisonAll"; readonly plan: infer P extends Plan.Any; readonly left: infer L extends Expression.Any }
  ? [RowCount<P>] extends [0] ? "never"
    : EffectiveNullability<L, Available, Assumptions, Facts> extends "never"
      ? null extends SubqueryValue<P, [Available, Assumptions, Facts]> ? "maybe" : "never"
      : "maybe"
  : Ast extends { readonly kind: "literal" | "parameter" | "scalarSubquery" }
  ? Expression.NullabilityOf<Value>
  : Ast extends { readonly kind: "jsonBuildObject" | "jsonBuildArray" | "exists" | "isDistinctFrom" | "isNotDistinctFrom" | "isNull" | "isNotNull" | "count" }
  ? "never"
  : Ast extends {
      readonly kind: "customSql"
      readonly resultNullability: infer Mode
      readonly arguments: infer Inputs extends readonly Expression.Any[]
    }
  ? Mode extends "propagate" ? FoldEffectiveNullability<Inputs, Available, Assumptions, Facts> : Expression.NullabilityOf<Value>
  : Ast extends { readonly kind: ExpressionAst.JsonKeyPredicateKind | "jsonPathExists"; readonly base: infer Base extends Expression.Any }
  ? Ast extends { readonly query: string } ? EffectiveNullability<Base, Available, Assumptions, Facts>
    : Ast extends { readonly query: infer Query extends Expression.Any }
      ? MergeNullability<EffectiveNullability<Base, Available, Assumptions, Facts>, EffectiveNullability<Query, Available, Assumptions, Facts>>
      : EffectiveNullability<Base, Available, Assumptions, Facts>
  : Ast extends { readonly kind: "cast" | "collate" | "upper" | "lower" | "not" | "abs" | "negate" | "round"; readonly value: infer Input extends Expression.Any }
  ? Expression.Any extends Input ? BaseEffectiveNullability<Value, Available, Assumptions, Facts>
    : EffectiveNullability<Input, Available, Assumptions, Facts>
  : Ast extends ExpressionAst.WindowNode<infer Function, infer Input, any, any>
  ? Function extends "lag" | "lead"
    ? Input extends Expression.Any
      ? Ast extends { readonly _offsetMode: "current" } ? EffectiveNullability<Input, Available, Assumptions, Facts>
        : Ast extends { readonly _offsetMode: "default" }
          ? WindowNullability<Input, WindowScopeOf<Available, Assumptions, Facts>> extends "never" ? "never" : "maybe"
          : "maybe"
      : "maybe"
    : Function extends "firstValue" | "lastValue"
    ? Input extends Expression.Any
      ? Expression.NullabilityOf<Value> extends "never"
        ? WindowNullability<Input, WindowScopeOf<Available, Assumptions, Facts>> extends "never" ? "never" : "maybe"
        : Expression.NullabilityOf<Value>
      : Expression.NullabilityOf<Value>
    : Expression.NullabilityOf<Value>
  : Ast extends ExpressionAst.UnaryNode
  ? Expression.NullabilityOf<Value>
  : Ast extends ExpressionAst.BinaryNode<infer Kind, infer Left, infer Right>
  ? Kind extends "divide" | "modulo"
    ? BaseEffectiveNullability<Value, Available, Assumptions, Facts>
    : MergeNullability<EffectiveNullability<Left, Available, Assumptions, Facts>, EffectiveNullability<Right, Available, Assumptions, Facts>>
  : Ast extends JsonMergeNode<infer Dialect, infer Left, infer Right>
  ? MergeNullability<
      JsonMergeOperandNullability<Dialect, Left, Available, Assumptions, Facts>,
      JsonMergeOperandNullability<Dialect, Right, Available, Assumptions, Facts>
    >
  : Ast extends ExpressionAst.VariadicNode<infer Kind, infer Values>
  ? Kind extends "coalesce" ? CoalesceEffectiveNullability<Values, Available, Assumptions, Facts>
    : Kind extends "concat" ? FoldEffectiveNullability<Values, Available, Assumptions, Facts>
    : Kind extends "and" | "or" ? BooleanNullability<Values, OperandNullability<Values, Available, Assumptions, Facts>>
    : EffectiveNullability<Values[0], Available, Assumptions, Facts> extends "always" ? "always"
    : BooleanNullability<Values, OperandNullability<Values, Available, Assumptions, Facts>>
  : Ast extends ExpressionAst.CaseNode<infer Branches, infer Else>
  ? CaseOutputOf<Branches, Else, Available, Assumptions, Facts, "nullability"> extends infer Modes
    ? [Modes] extends ["never"] ? "never" : [Modes] extends ["always"] ? "always" : "maybe"
    : never
  : Ast extends ExpressionAst.JsonWrapNode<ExpressionAst.JsonWrapNode["kind"], infer Input>
  ? AstOf<Input> extends ExpressionAst.LiteralNode ? "never"
    : JsonConversionNullability<Expression.DbTypeOf<Value>["dialect"], EffectiveNullability<Input, Available, Assumptions, Facts>>
  : Ast extends ExpressionAst.JsonUnaryNode<"jsonTypeOf" | "jsonStripNulls", infer Base>
  ? AstOf<Base> extends ExpressionAst.LiteralNode<null> ? "always"
    : AstOf<Base> extends ExpressionAst.JsonWrapNode
    ? JsonConversionNullability<Expression.DbTypeOf<Value>["dialect"], EffectiveNullability<Base, Available, Assumptions, Facts>>
    : EffectiveNullability<Base, Available, Assumptions, Facts>
  : Ast extends { readonly base: infer Base extends Expression.Any }
    | { readonly kind: "jsonLength" | "jsonKeys"; readonly value: infer Base extends Expression.Any }
  ? MergeNullability<EffectiveNullability<Base, Available, Assumptions, Facts>,
      Ast extends { readonly newValue: infer Next extends Expression.Any } | { readonly insert: infer Next extends Expression.Any }
        ? Expression.DbTypeOf<Value>["dialect"] extends "postgres"
          ? JsonMergeOperandNullability<"postgres", Next, Available, Assumptions, Facts>
          : BaseEffectiveNullability<Value, Available, Assumptions, Facts>
        : Ast extends ExpressionAst.JsonDeleteNode
          ? Expression.DbTypeOf<Value>["dialect"] extends "postgres" ? "never" : BaseEffectiveNullability<Value, Available, Assumptions, Facts>
        : Ast extends ExpressionAst.JsonAccessNode<JsonRead, ScopedJsonRoot, readonly [JsonPath.KeySegment<infer Key>]>
          ? AstOf<Base> extends { readonly kind: "jsonBuildObject"; readonly entries: { readonly _inputs?: infer Inputs } }
            ? Key extends keyof NonNullable<Inputs> ? "never" : Expression.NullabilityOf<Value>
            : Expression.NullabilityOf<Value>
        : BaseEffectiveNullability<Value, Available, Assumptions, Facts>>
  : BaseEffectiveNullability<Value, Available, Assumptions, Facts>

export type EffectiveNullability<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Facts extends PredicateContext = EmptyFacts
> = [AstOf<Value>] extends [never]
  ? BaseEffectiveNullability<Value, Available, Assumptions, Facts>
  : EffectiveNullabilityOfAst<Value, AstOf<Value>, Available, Assumptions, Facts>

type LiteralKeyValue<Value extends string> =
  Value extends `string:${infer Literal}` ? Literal :
    Value extends `number:${infer Literal extends number}` ? Literal :
      Value extends "boolean:true" ? true :
        Value extends "boolean:false" ? false :
          never

type LiteralSetRuntime<Values> =
  Values extends readonly (infer Value)[] ? LiteralSetRuntime<Value> :
    Values extends string ? LiteralKeyValue<Values> :
      never

type NarrowRuntimeToAllowed<
  Runtime,
  Allowed
> = Runtime extends Brand.Brand<any>
  ? Runtime & Allowed
  : Runtime extends Allowed ? Runtime : Allowed extends Runtime ? Allowed : never

type RefineRuntimeByAllowedLiterals<
  Runtime,
  Values
> = [Values] extends [never]
  ? Runtime
  : string extends Values
    ? Runtime
    : NarrowRuntimeToAllowed<Runtime, LiteralSetRuntime<Values>>

type RefineRuntimeByExcludedLiterals<
  Runtime,
  Values
> = [Values] extends [never]
  ? Runtime
  : string extends Values
    ? Runtime
    : Exclude<Runtime, LiteralSetRuntime<Values>>

type JsonKeyParts<Key extends string> = string extends Key
  ? never
  : Key extends `${infer ColumnKey}#json:${infer Path}`
    ? readonly [ColumnKey, Path]
    : never

type LiteralSetForPredicateKey<
  Facts extends PredicateContext,
  Key extends string
> = [JsonKeyParts<Key>] extends [never]
  ? GuaranteedLiteralSetInFacts<Facts, Key>
  : JsonKeyParts<Key> extends readonly [infer ColumnKey extends string, infer Path extends string]
    ? GuaranteedJsonLiteralSetInFacts<Facts, ColumnKey, Path>
    : never

type RefineRuntimeForPredicateKey<
  Runtime,
  Facts extends PredicateContext,
  Key extends string
> = IsUnion<Key> extends true
  ? Runtime
  : string extends Key
    ? Runtime
    : RefineRuntimeByExcludedLiterals<
        RefineRuntimeByAllowedLiterals<Runtime, LiteralSetForPredicateKey<Facts, Key>>,
        GuaranteedNeqLiteralInFacts<Facts, Key>
      >

type JsonLiteralSetsForColumn<
  Facts extends PredicateContext,
  ColumnKey extends string
> = [Facts["jsonLiteralSets"]] extends [{ readonly [C in ColumnKey]: infer Paths }]
  ? Paths
  : {}

type JsonPathHead<
  Path extends string,
  Current extends string = ""
> = Path extends `\\.${infer Rest}`
  ? JsonPathHead<Rest, `${Current}.`>
  : Path extends `\\\\${infer Rest}`
    ? JsonPathHead<Rest, `${Current}\\`>
    : Path extends `.${infer Tail}`
      ? readonly [Current, Tail]
      : Path extends `${infer Character}${infer Rest}`
        ? JsonPathHead<Rest, `${Current}${Character}`>
        : readonly [Current, ""]

type RefineJsonRuntimeAtPath<
  Runtime,
  Path extends string,
  Values
> = Runtime extends unknown
  ? JsonPathHead<Path> extends readonly [infer Head extends string, infer Tail extends string]
    ? Tail extends ""
      ? Runtime extends object
        ? Head extends keyof Runtime
          ? RefineRuntimeByAllowedLiterals<NonNullable<Runtime[Head]>, Values> extends infer Refined
            ? [Refined] extends [never]
              ? never
              : Omit<Runtime, Head> & { readonly [K in Head]: Refined }
            : never
          : never
        : RefineRuntimeByAllowedLiterals<NonNullable<Runtime>, Values>
      : Runtime extends object
        ? Head extends keyof Runtime
          ? RefineJsonRuntimeAtPath<NonNullable<Runtime[Head]>, Tail, Values> extends infer Refined
            ? [Refined] extends [never]
              ? never
              : Omit<Runtime, Head> & { readonly [K in Head]: Refined }
            : never
          : never
        : never
    : never
  : never

type RefineJsonRuntimeWithConstraints<
  Runtime,
  Constraints
> = [keyof Constraints & string] extends [never]
  ? Runtime
  : {
      readonly [Path in keyof Constraints & string]:
        [RefineJsonRuntimeAtPath<Runtime, Path, Constraints[Path]>] extends [never] ? Path : never
    }[keyof Constraints & string] extends never
    ? UnionToIntersection<{
        readonly [Path in keyof Constraints & string]: RefineJsonRuntimeAtPath<Runtime, Path, Constraints[Path]>
      }[keyof Constraints & string]>
    : never

// Equality on SQL text can narrow a string discriminator. A renamed key
// or an encoded number does not identify a literal in the decoded value.
type JsonLeaf<Shape, Path extends string> = Shape extends object
  ? JsonPathHead<Path> extends readonly [infer Head extends keyof Shape, infer Tail extends string]
    ? Tail extends "" ? NonNullable<Shape[Head]> : JsonLeaf<Shape[Head], Tail>
    : never
  : never

type DecodedJsonConstraints<Runtime, Stored, Constraints> = {
  readonly [Path in keyof Constraints & string as
    [JsonLeaf<Runtime, Path>] extends [never] ? never
      : [JsonLeaf<Runtime, Path>] extends [string]
        ? [JsonLeaf<Stored, Path>] extends [JsonLeaf<Runtime, Path>]
          ? [JsonLeaf<Runtime, Path>] extends [JsonLeaf<Stored, Path>] ? Path : never
          : never
        : never]: Constraints[Path]
}

type RefineJsonRuntimeForColumn<
  Runtime,
  ColumnKey extends string,
  Facts extends PredicateContext,
  Value extends Expression.Any,
  Constraints = JsonLiteralSetsForColumn<Facts, ColumnKey>,
  Decoded = DecodedJsonConstraints<Runtime, StoredOf<Value>, Constraints>
> = Runtime extends object
  ? RefineJsonRuntimeWithConstraints<Runtime, Decoded>
  : Runtime

type AssumptionRefinedRuntime<
  Ast extends ExpressionAst.Any,
  Value extends Expression.Any,
  Facts extends PredicateContext,
  Runtime = Expression.RuntimeOf<Value>
> = [keyof Facts["literalSets"] | keyof Facts["jsonLiteralSets"] | keyof Facts["neqLiterals"]] extends [never]
  ? Runtime
  : [PredicateKeyOfAst<Ast>] extends [never]
  ? Runtime
  : PredicateKeyOfAst<Ast> extends infer PredicateKey extends string
    ? [ColumnKeyOfAst<Ast>] extends [never]
      ? RefineRuntimeForPredicateKey<Runtime, Facts, PredicateKey>
      : ColumnKeyOfAst<Ast> extends infer ColumnKey extends string
        ? RefineRuntimeForPredicateKey<RefineJsonRuntimeForColumn<Runtime, ColumnKey, Facts, Value>, Facts, PredicateKey>
        : Runtime
    : Runtime

type ExpressionOutputWithNullability<
  Value extends Expression.Any,
  Nullability,
  Runtime
> = Nullability extends "never"
  ? Expression.NullabilityOf<Value> extends "never" ? Runtime : WithoutSqlNull<Value, Exclude<Runtime, undefined>>
  : Nullability extends "always" ? null : Runtime | null

type InputNullabilityOfJsonConversion<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = [JsonConversionInput<Value>] extends [never] ? "never"
  : EffectiveNullability<JsonConversionInput<Value>, Available, Assumptions, Facts>

type CollectionCall = Expression.Any & {
  readonly [ExpressionAst.TypeId]: { readonly kind: "function"; readonly aggregateCall: true }
}

// A builder or collection can embed columns whose join is not known until FROM.
// Resolve the root in that scope before navigating its stored properties.
type JsonRead = "jsonGet" | "jsonPath" | "jsonAccess"
type JsonEdit = ExpressionAst.JsonDeleteKind | "jsonSet" | "jsonInsert"
type JsonContainer = "jsonBuildObject" | "jsonBuildArray" | "jsonStripNulls" | ExpressionAst.JsonBinaryKind | JsonRead | JsonEdit
type ValueWindow = "firstValue" | "lastValue" | "lag" | "lead"
type LateralColumn<P extends Plan.Any = Plan.Any, Item extends Expression.Any = Expression.Any> = {
  readonly _lateral: readonly [P, Item]
}
type ScopedJsonRoot = Expression.Any & {
  readonly [ExpressionAst.TypeId]: { readonly kind: JsonContainer | "case" | "coalesce" | "window" | "scalarSubquery" }
    | { readonly aggregateCall: true }
    | LateralColumn
    | { readonly kind: ExpressionAst.JsonWrapNode["kind"]; readonly value: ScopedJsonRoot }
}

// As in hideBindings, an alias reused by the inner SELECT must not inherit
// facts about the original binding from WHERE or an outer join's ON clause.
type AtomKeys<A> = A extends { readonly key: infer K } ? K
  : A extends { readonly keys: readonly (infer K)[] } ? K
  : A extends { readonly left: infer L; readonly right: infer R } ? L | R : never
type HideBindings<F, Hidden extends string> =
  PredicateFormula extends F ? F : F extends { readonly atom: infer A }
    ? [Extract<AtomKeys<A>, Hidden>] extends [never] ? F
      : { readonly kind: "atom"; readonly atom: { readonly kind: "unknown"; readonly tag: "shadow" } }
    : { [K in keyof F]: HideBindings<F[K], Hidden> }
// A write can change any assigned field in any input branch. Generated
// expressions may depend on those fields, even through other generated fields.
type AssignedKeys<V> = V extends unknown ? keyof V : never
export type InsertedValues<T extends Table.AnyTable, V> = T & import("./preserved-write.js").Write<T, V>
export type UpdatedColumns<T extends Table.AnyTable, V> = import("./preserved-write.js").Write<T, V> & {
  readonly targetName: SourceNameOf<T>
  readonly updated: ColumnKey<SourceNameOf<T>, Extract<
    AssignedKeys<V> | Exclude<keyof T[typeof Table.TypeId]["fields"], keyof Table.InsertOf<T>>, string
  >>
}

export type ResultPredicate<Statement, Target, Predicate> =
  Statement extends "update"
    ? Target extends { readonly updated: infer Key extends string }
      ? HideBindings<FormulaOfPredicate<Predicate>, Key | `${Key}#json:${string}`>
      : TrueFormula
    : FormulaOfPredicate<Predicate>

type VisibleSource<S, Hidden extends string> = S extends RowSet.Source<infer N, infer M, infer F, infer W, infer B>
  ? RowSet.Source<N, M, HideBindings<F, Hidden>, W, B> : never

// Both scalar subqueries and LATERAL columns resolve their outer references
// where the projection is used. Closed plans already carry their final row.
type CorrelatedOutput<
  P extends Plan.Any, Item extends Expression.Any, Outer extends WindowScope, Mode extends OutputMode,
  Local extends Record<string, RowSet.AnySource> = AvailableOfPlan<P>,
  Hidden extends string = ColumnKey<keyof Local & keyof Outer[0] & string, string>,
  Visible extends Record<string, RowSet.AnySource> = [Hidden] extends [never] ? Outer[0]
    : { [K in Exclude<keyof Outer[0], keyof Local>]: VisibleSource<Outer[0][K], Hidden> },
  Combined extends PredicateFormula = AssumeFormulaTrue<
    [Hidden] extends [never] ? Outer[1] : HideBindings<Outer[1], Hidden>, AssumptionsOfPlan<P>>,
  Facts extends PredicateContext = FactsOfFormula<Combined>,
  Scope extends WindowScope = [
    EffectiveAvailable<Visible & Local, Combined, Facts>,
    Combined, Facts & { readonly outer: Outer; readonly local: keyof Local }
  ]
> = WindowInput<Item, Scope, Mode>

type SelectedValue<Row> = Row extends unknown ? Row[keyof Row] : never
type SubqueryValue<P extends Plan.Any, Outer extends WindowScope> =
  [OutstandingOfPlan<P>] extends [never] ? SelectedValue<ProjectionRow<P>>
    : CorrelatedOutput<P, ScalarOutputOfPlan<P>, Outer, false>

export type ScalarMode<P extends Plan.Any> = [RowCount<P>] extends [0] ? "always"
  : 0 extends RowCount<P> ? "maybe" : NullabilityOfOutput<SelectedValue<ProjectionRow<P>>>

type ScalarOutput<Value extends Expression.Any, P extends Plan.Any, Outer extends WindowScope, Encoded extends boolean> =
  [OutstandingOfPlan<P>] extends [never]
    ? Encoded extends true ? JsonOutputOfInput<Value> : Expression.RuntimeOf<Value>
    : [RowCount<P>] extends [0] ? null
    : CorrelatedOutput<P, ScalarOutputOfPlan<P>, Outer, Encoded> | (0 extends RowCount<P> ? null : never)

// Inner WHERE and CASE facts apply to earlier LATERAL columns only while
// their outer bindings are still in scope, even through nested subqueries.
type LateralScope<Value extends Expression.Any, P extends Plan.Any, Scope extends WindowScope, Context extends WindowScope = Scope> =
  WindowScopeOf<Scope[0], Scope[1], Scope[2]>[2] extends {
    readonly outer: infer Outer extends WindowScope
    readonly local: infer Local
  } ? [DependenciesOf<Value> & Local] extends [never]
    ? LateralScope<Value, P, Outer, [OutstandingOfPlan<P> & Local] extends [never] ? Context : Outer>
    : Context
  : Context

// A PostgreSQL aggregate with only outer inputs runs before the subquery's WHERE.
type AggregateScope<Value extends Expression.Any, Scope extends WindowScope> =
  Scope[2] extends { readonly windowed: Value } ? Scope
  : Scope[2] extends { readonly outer: infer Outer extends WindowScope; readonly local: infer Local }
    ? [DependenciesOf<Value>] extends [never] ? Scope
      : [DependenciesOf<Value> & Local] extends [never] ? AggregateScope<Value, Outer> : Scope
    : Scope

type OverInput<Value extends Expression.Any, Scope extends WindowScope, Encoded extends boolean = false> =
  BranchOutput<Value, Scope[0], Scope[1], Scope[2] & { readonly windowed: Value }, Encoded>

// Mixed branches need not share a codec. A projected JSON column still knows
// its stored shape, including JSON null but excluding SQL NULL.
type ProjectedJsonValue<Value extends Expression.Any, Fallback> =
  AstOf<Value> extends { readonly jsonEditRoot: infer Root }
    ? Expression.DbTypeOf<Value> extends Expression.DbType.Json<any, any> ? Root : Fallback
    : Fallback

// PostgreSQL resolves the common SQL type before evaluating the predicate.
// The chosen branch can still refine NULL, but its original codec may no
// longer describe the returned column (for example int8 combined with float8).
type CaseResultOutput<
  Value extends Expression.Any,
  Branches extends readonly ExpressionAst.CaseBranchNode[],
  Else extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Mode extends OutputMode = false
> = ChangesRepresentation<Branches[number]["then"] | Else, Expression.DbTypeOf<Value>> extends true
  ? Mode extends { operand: boolean } ? Expression.RuntimeOfDbType<Expression.DbTypeOf<Value>>
    : ExpressionOutputWithNullability<Value, EffectiveNullability<Value, Available, Assumptions, Facts>,
        Expression.RuntimeOfDbType<Expression.DbTypeOf<Value>>>
  : CaseOutputOf<Branches, Else, Available, Assumptions, Facts, Mode>

type CoalescedOperand<
  Value extends Expression.Any,
  Inputs extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends boolean = false
> = ChangesRepresentation<Inputs, Expression.DbTypeOf<Value>> extends true
  ? Expression.RuntimeOfDbType<Expression.DbTypeOf<Value>>
  : NonNullOperandOutput<Inputs, Available, Assumptions, Facts, Encoded>

/** A missing joined field becomes JSON null within a constructed value. */
type JsonFieldOutput<
  Value,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Value extends Expression.Any
  ? AstOf<Value> extends { readonly kind: JsonContainer | ExpressionAst.JsonWrapNode["kind"] | "jsonTypeOf" }
      | { readonly aggregateCall: true; readonly name: "json_agg" | "jsonb_agg" | "json_object_agg" | "jsonb_object_agg" }
    ? ExpressionOutput<Value, Available, Assumptions, Facts>
    : AstOf<Value> extends ExpressionAst.ScalarSubqueryNode<infer P>
    ? ScalarOutput<Value, P, [Available, Assumptions, Facts], true>
    : AstOf<Value> extends LateralColumn<infer P, infer Item>
    ? ExpressionOutputWithNullability<Value, BaseEffectiveNullability<Value, Available, Assumptions, Facts>,
        CorrelatedOutput<P, Item, LateralScope<Value, P, [Available, Assumptions, Facts]>, { operand: true }>>
    : AstOf<Value> extends ExpressionAst.CaseNode<infer Branches, infer Else>
    ? CaseResultOutput<Value, Branches, Else, Available, Assumptions, Facts, true>
    : AstOf<Value> extends { readonly aggregateCall: true; readonly name: "array_agg"; readonly args: readonly [infer Item extends Expression.Any] }
    ? readonly WindowInput<Item, AggregateScope<Value, WindowScopeOf<Available, Assumptions, Facts>>, true>[] | null
    : AstOf<Value> extends ExpressionAst.WindowNode<"over", infer Item extends CollectionCall>
    ? OverInput<Item, WindowScopeOf<Available, Assumptions, Facts>, true>
    : AstOf<Value> extends ExpressionAst.WindowNode<ValueWindow, infer Item extends Expression.Any>
    ? ExpressionOutputWithNullability<Value, EffectiveNullability<Value, Available, Assumptions, Facts>,
        WithWindowDefault<Value, WindowInput<Item, WindowScopeOf<Available, Assumptions, Facts>, true>, true,
          WindowInput<Item, WindowScopeOf<Available, Assumptions, Facts>>>>
    : AstOf<Value> extends ExpressionAst.VariadicNode<"coalesce", infer Args>
    ? ExpressionOutputWithNullability<Value, CoalesceEffectiveNullability<Args, Available, Assumptions, Facts>,
        CoalescedOperand<Value, Args[number], Available, Assumptions, Facts, true>>
    : ExpressionOutputWithNullability<
        Value,
        EffectiveNullability<Value, Available, Assumptions, Facts>,
        ProjectedJsonValue<Value, JsonOutputOfInput<Value>>
      >
  : JsonOutputOfInput<Value>

type JsonBuilderOutput<
  Inputs,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = {
  readonly [K in keyof Inputs]: JsonFieldOutput<Inputs[K], Available, Assumptions, Facts>
}

// Distribute before reading each operand's AST. A joined column can become a
// stored JSON null in a builder even if its original column was NOT NULL.
type NonNullOperandOutput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends boolean = false
> = Value extends Expression.Any
  ? AstOf<Value> extends ExpressionAst.JsonAccessNode<JsonRead, ScopedJsonRoot>
    // A missing path produces SQL NULL. Only a terminal JSON null survives COALESCE.
    ? AstOf<Value> extends infer Ast
      ? Ast extends ExpressionAst.JsonAccessNode<JsonRead, infer Base extends ScopedJsonRoot, infer Segments>
        ? JsonFieldOutput<Base, Available, Assumptions, Facts> extends infer Root
          ? JsonValueAtPath<Root, JsonPath.Path<Segments>, "json.get", never>
          : never
        : never
      : never
    : AstOf<Value> extends ExpressionAst.JsonAccessNode<JsonRead> ? JsonEditRoot<Value>
    : AstOf<Value> extends ExpressionAst.CaseNode<infer Branches, infer Else>
    ? CaseResultOutput<Value, Branches, Else, Available, Assumptions, Facts, { operand: Encoded }>
    : AstOf<Value> extends LateralColumn<infer P, infer Item>
    ? CorrelatedOutput<P, Item, LateralScope<Value, P, [Available, Assumptions, Facts]>, { operand: Encoded }>
    : AstOf<Value> extends ExpressionAst.ScalarSubqueryNode<infer P>
    ? SetOrigins<P> extends infer Arm extends Plan.Any ? Arm extends unknown
      ? ChangesRepresentation<ScalarOutputOfPlan<Arm>, Expression.DbTypeOf<Value>> extends true
        ? Expression.RuntimeOfDbType<Expression.DbTypeOf<Value>>
        : CorrelatedOutput<Arm, ScalarOutputOfPlan<Arm>, [Available, Assumptions, Facts], { operand: Encoded }>
      : never : never
    : AstOf<Value> extends ExpressionAst.WindowNode<ValueWindow, infer Item extends Expression.Any>
    ? WithWindowDefault<Value, WindowInput<Item, WindowScopeOf<Available, Assumptions, Facts>, { operand: Encoded }>, Encoded>
    : AstOf<Value> extends ExpressionAst.VariadicNode<"coalesce", infer Args>
    ? CoalescedOperand<Value, Args[number], Available, Assumptions, Facts, Encoded>
    : Encoded extends true
    ? ProjectedJsonValue<Value, WithoutSqlNull<Value, JsonFieldOutput<Value, Available, Assumptions, Facts>>>
    : WithoutSqlNull<Value, ExpressionOutput<Value, Available, Assumptions, Facts>>
  : never

type MergeInput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Value extends ScopedJsonRoot ? NonNullOperandOutput<Value, Available, Assumptions, Facts, true> : Value

// Replay edits on the encoded shape after joining. A replacement can itself
// be a JSON builder whose inputs come from the nullable side of a join.
type EditedJson<
  Ast, Root, Path extends JsonPath.Path<any>,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Ast extends ExpressionAst.JsonSetNode<infer Base, any, infer Next> | ExpressionAst.JsonInsertNode<infer Base, any, infer Next>
  // PostgreSQL propagates a SQL NULL replacement to the whole result.
  // Only JSON null can appear inside a successfully edited document.
  ? (Expression.DbTypeOf<Base>["dialect"] extends "postgres"
      ? NonNullOperandOutput<Next, Available, Assumptions, Facts, true>
      : JsonFieldOutput<Next, Available, Assumptions, Facts>) extends infer Input
    ? Ast extends ExpressionAst.JsonSetNode
      ? JsonSetAtPath<Root, Path, Input> | (false extends Ast["createMissing"] ? Root : never)
      : Ast extends ExpressionAst.JsonInsertNode ? JsonInsertAtPath<Root, Path, Input, Ast["insertAfter"]> : never
    : never
  : JsonDeleteAtPath<Root, Path>

// Defer predicate refinement until the expression is known. Keeping this
// separate avoids re-evaluating it across unrelated expression branches.
type RefinedOutput<
  Value extends Expression.Any, Ast extends ExpressionAst.Any, Facts extends PredicateContext,
  Nullability, Runtime = Expression.RuntimeOf<Value>
> = AssumptionRefinedRuntime<Ast, Value, Facts, Runtime> extends infer Output
  ? ExpressionOutputWithNullability<Value, Nullability, Output>
  : never

/** Result runtime type of an expression after effective nullability is resolved. */
export type ExpressionOutput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Facts extends PredicateContext = EmptyFacts
> = [AstOf<Value>] extends [never]
  ? ExpressionOutputWithNullability<
      Value,
      BaseEffectiveNullability<Value, Available, Assumptions, Facts>,
      Expression.RuntimeOf<Value>
    >
  : AstOf<Value> extends infer Ast extends ExpressionAst.Any
    // The common column case needs neither recursive expression nor path inference.
    ? Ast extends ExpressionAst.ColumnNode
      ? RefinedOutput<Value, Ast, Facts, BaseEffectiveNullability<Value, Available, Assumptions, Facts>,
          Ast extends LateralColumn<infer P, infer Item>
            ? CorrelatedOutput<P, Item, LateralScope<Value, P, [Available, Assumptions, Facts]>, { operand: false }>
            : Expression.RuntimeOf<Value>>
    : Ast extends ExpressionAst.ScalarSubqueryNode<infer P>
      ? ScalarOutput<Value, P, [Available, Assumptions, Facts], false>
    : Ast extends ExpressionAst.CaseNode<infer Branches extends readonly ExpressionAst.CaseBranchNode[], infer Else extends Expression.Any>
      ? CaseResultOutput<Value, Branches, Else, Available, Assumptions, Facts>
      : Ast extends { readonly kind: "jsonBuildObject"; readonly entries: { readonly _inputs?: infer Inputs } }
        | { readonly kind: "jsonBuildArray"; readonly values: { readonly _inputs?: infer Inputs } }
        ? JsonBuilderOutput<NonNullable<Inputs>, Available, Assumptions, Facts>
      : Ast extends ExpressionAst.JsonWrapNode<ExpressionAst.JsonWrapNode["kind"], infer Item extends ScopedJsonRoot>
        ? JsonFieldOutput<Item, Available, Assumptions, Facts>
      : Ast extends ExpressionAst.JsonUnaryNode<"jsonTypeOf", infer Base extends Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.JsonWrapNode }>
        ? ConvertedJsonTypeName<Value, Base, InputNullabilityOfJsonConversion<Base, Available, Assumptions, Facts>>
      : Ast extends { readonly kind: "jsonTypeOf"; readonly value: infer Base extends ScopedJsonRoot }
        ? ExpressionOutputWithNullability<Value, EffectiveNullability<Base, Available, Assumptions, Facts>,
            Expression.RuntimeOf<Value> | (null extends WindowInput<Base, [Available, Assumptions, Facts], { operand: true }>
              ? Expression.DbTypeOf<Value>["dialect"] extends "mysql" ? "NULL" : "null" : never)>
      : Ast extends ExpressionAst.JsonAccessNode<
          JsonRead, infer Base extends ScopedJsonRoot,
          infer Segments extends readonly [JsonPath.CanonicalSegment, ...JsonPath.CanonicalSegment[]]
        >
        // Resolve the joined shape once before evaluating a recursive path.
        ? JsonFieldOutput<Base, Available, Assumptions, Facts> extends infer Root
          ? JsonValueAtPath<Root, JsonPath.Path<Segments>>
          : never
      : Ast extends { readonly kind: "jsonStripNulls"; readonly value: infer Base extends ScopedJsonRoot }
        ? JsonFieldOutput<Base, Available, Assumptions, Facts> extends infer Root ? JsonStripNullsResult<Root> : never
      : Ast extends {
          readonly kind: JsonEdit
          readonly base: infer Base extends Expression.Any
          readonly segments: infer Segments extends readonly [JsonPath.CanonicalSegment, ...JsonPath.CanonicalSegment[]]
        }
        ? JsonFieldOutput<Base, Available, Assumptions, Facts> extends infer Root
          ? ExpressionOutputWithNullability<Value, EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts>,
              EditedJson<Ast, Exclude<Root, null>, JsonPath.Path<Segments>, Available, Assumptions, Facts>>
          : never
      : Ast extends { readonly aggregateCall: true; readonly name: "array_agg"; readonly args: readonly [infer Item extends Expression.Any] }
        ? readonly WindowInput<Item, AggregateScope<Value, WindowScopeOf<Available, Assumptions, Facts>>>[] | null
      : Ast extends { readonly aggregateCall: true; readonly name: "json_agg" | "jsonb_agg"; readonly args: readonly [infer Item extends Expression.Any] }
        ? readonly WindowInput<Item, AggregateScope<Value, WindowScopeOf<Available, Assumptions, Facts>>, true>[] | null
      : Ast extends { readonly aggregateCall: true; readonly name: "json_object_agg" | "jsonb_object_agg"; readonly args: readonly [unknown, infer Item extends Expression.Any] }
        ? Readonly<Record<string, WindowInput<Item, AggregateScope<Value, WindowScopeOf<Available, Assumptions, Facts>>, true>>> | null
      : Ast extends ExpressionAst.WindowNode<"lag" | "lead", infer Current extends Expression.Any> & { readonly _offsetMode: "current" }
        ? ExpressionOutput<Current, Available, Assumptions, Facts>
      : Ast extends ExpressionAst.WindowNode<"over", infer Item extends CollectionCall>
        ? OverInput<Item, WindowScopeOf<Available, Assumptions, Facts>>
      : Ast extends ExpressionAst.WindowNode<ValueWindow, infer Item extends ScopedJsonRoot>
        ? ExpressionOutputWithNullability<Value, EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts>,
            WithWindowDefault<Value, WindowInput<Item, WindowScopeOf<Available, Assumptions, Facts>>>>
      : Ast extends ExpressionAst.VariadicNode<"coalesce", infer Args extends readonly Expression.Any[]>
        ? ExpressionOutputWithNullability<Value, CoalesceEffectiveNullability<Args, Available, Assumptions, Facts>,
            CoalescedOperand<Value, Args[number], Available, Assumptions, Facts>>
      : Ast extends JsonMergeNode<infer Dialect, infer Left, infer Right>
        ? EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts> extends infer Nullability
          ? Nullability extends "always" ? null
            : [MergeInput<Left, Available, Assumptions, Facts>, MergeInput<Right, Available, Assumptions, Facts>] extends [infer L, infer R]
              ? JsonMergeValue<
                  Dialect, L, R,
                  InputNullabilityOfJsonConversion<Left, Available, Assumptions, Facts>,
                  InputNullabilityOfJsonConversion<Right, Available, Assumptions, Facts>
                > | (Nullability extends "never" ? never : null)
              : never
          : never
        : RefinedOutput<Value, Ast, Facts, EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts>>
    : never

// Within a present group we have the same evidence as WHERE witness IS NOT NULL.
// Do not propagate this evidence to siblings or into an enclosing SQL query.
type PresentGroupOutput<
  Selection extends PresenceGroup,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Present extends PredicateFormula = CaseBranchAssumeTrue<Assumptions, Selection["$present"]>,
  PresentFacts extends PredicateContext = AssumeFactsTrue<Facts, FormulaOfPredicate<Selection["$present"]>>
> = OutputOfSelection<
  Omit<Selection, "$present">, EffectiveAvailable<Available, Present, PresentFacts>, Present,
  PresentFacts & { readonly windowScope: WindowScopeOf<Available, Assumptions, Facts> }
>

type GroupOutput<
  Selection extends PresenceGroup,
  W extends Witness,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = EffectiveNullability<W, Available, Assumptions, Facts> extends infer Mode
  ? Mode extends "always" ? null
    : PresentGroupOutput<Selection, Available, Assumptions, Facts> | (Mode extends "never" ? never : null)
  : never

/** Result runtime type of a nested selection after source-scope nullability is resolved. */
export type OutputOfSelection<
  Selection,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Facts extends PredicateContext = EmptyFacts,
  Server extends boolean = false
> = Selection extends Expression.Any
  ? ExpressionOutput<Selection, Available, Assumptions, Facts>
  : Selection extends Record<string, any>
    ? Selection extends PresenceGroup<infer W>
      ? Server extends false
        ? GroupOutput<Selection, W, Available, Assumptions, Facts>
        : OutputOfSelection<Omit<Selection, "$present">, Available, Assumptions, Facts, true>
      : { readonly [K in keyof Selection]: OutputOfSelection<Selection[K], Available, Assumptions, Facts, Server> }
    : never

type ResolvedSelectionOutput<
  Selection,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Facts extends { readonly setResultRow: infer Row }
  ? Row
  : OutputOfSelection<Selection, EffectiveAvailable<Available, Assumptions, Facts>, Assumptions, Facts>

/** Resolved row type produced by a concrete query plan. */
export type ResultRow<PlanValue extends Plan.Any> =
  PlanValue extends unknown
    ? SelectionOfPlan<PlanValue> extends infer Selection
      ? AvailableOfPlan<PlanValue> extends infer Available extends Record<string, RowSet.AnySource>
        ? AssumptionsOfPlan<PlanValue> extends infer Assumptions extends PredicateFormula
          ? FactsOfPlan<PlanValue> extends infer Facts extends PredicateContext
            ? ResolvedSelectionOutput<Selection, Available, Assumptions, Facts>
            : never
          : never
        : never
      : never
    : never

/**
 * Derived tables and CTEs read individual SQL columns before application
 * grouping. Keep this branch off the hot path for executing a bound statement.
 */
export type ProjectionRow<P extends Plan.Any> = P extends unknown
  ? FactsOfPlan<P> extends { readonly setProjectionRow: infer Row } ? Row
    : OutputOfSelection<
        SelectionOfPlan<P>,
        EffectiveAvailable<AvailableOfPlan<P>, AssumptionsOfPlan<P>, FactsOfPlan<P>>,
        AssumptionsOfPlan<P>, FactsOfPlan<P>, true
      >
  : never

/** Resolved row collection type produced by a concrete query plan. */
export type ResultRows<PlanValue extends Plan.Any> =
  import("./row-count.js").RowsFor<RowCount<PlanValue>, ResultRow<PlanValue>>
export type RowCount<P extends Plan.Any> = import("./row-count.js").Count<P>

/** Conservative runtime row shape produced by remapping projection aliases. */
export type RuntimeResultRow<PlanValue extends Plan.Any> =
  PlanValue extends unknown
    ? FactsOfPlan<PlanValue> extends { readonly setRuntimeRow: infer Row }
      ? Row
      : SelectionOfPlan<PlanValue> extends infer Selection
        ? AvailableOfPlan<PlanValue> extends infer Available extends Record<string, RowSet.AnySource>
          ? OutputOfSelection<Selection, Available, TrueAssumptions, EmptyFacts>
          : never
        : never
    : never

/** Conservative runtime row collection type. */
export type RuntimeResultRows<PlanValue extends Plan.Any> = ReadonlyArray<RuntimeResultRow<PlanValue>>

/** Narrows a query plan to aggregate-compatible selections. */
type HasKnownOutstanding<Required> = [Required] extends [never]
  ? false
  : string extends Required
    ? false
    : true

type SourceCompletenessError<
  PlanValue extends Plan.Any,
  MissingSources extends string
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: query references sources that are not yet in scope"
  readonly __effect_qb_missing_sources__: MissingSources
  readonly __effect_qb_hint__: "Add from(...) or a join for each referenced source before render or execute"
}

type AggregationCompatibilityError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: invalid grouped selection"
  readonly __effect_qb_hint__: "Scalar selections must be covered by groupBy(...) when aggregates are present"
}

type DialectCompatibilityError<
  PlanValue extends Plan.Any,
  EngineDialect extends string
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: plan dialect is not compatible with the target renderer or executor"
  readonly __effect_qb_plan_dialect__: PlanDialectOf<PlanValue>
  readonly __effect_qb_target_dialect__: EngineDialect
  readonly __effect_qb_hint__: "Use the matching dialect module or renderer/executor"
}

type InsertSourceCompletenessError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: insert plan is missing inline values or a source"
  readonly __effect_qb_missing_required_columns__: MissingInsertKeys<PlanValue>
  readonly __effect_qb_hint__: "Pass values directly to insert(...), or pipe the insert plan into from(...)"
}

// Check the source state against its own target before merging conditional plans.
// A union of tables can have no shared keys even when both require values.
type RequiredInsertKeys<Target> = Target extends MutationTargetLike ? MutationRequiredKeys<Table.InsertOf<Target>> : never
type MissingInsertKeys<P extends Plan.Any> = MissingInsertKeysOfState<QueryPlanState<P>>
type MissingInsertKeysOfState<State> = State extends {
  readonly statement: "insert"
  readonly insertSource: infer Source
  readonly target: infer Target
}
  ? "missing" extends Source ? RequiredInsertKeys<Target> : never
  : never

// Validate each possible selection against the keys in that same branch.
// HAVING and ORDER BY can be added before GROUP BY. Inspect their operands
// only at a complete query boundary and within the SELECT that owns them.
type ClauseValue<Clause> = Fields<Clause, "having" | "orderBy" | "distinctOn">

// A local input in a nested aggregate keeps the call in that inner query.
// Its correlated inputs still need to be grouped in the outer query.
type GroupedCall<Value extends Expression.Any, Grouped extends string, Local extends string, Outer extends string, Node = AstOf<Value>> =
  OwnsCall<DependenciesOf<Value>, Local, Outer> extends true
    // Direct arguments share the call's level, including literal-only aggregates.
    ? true extends ContainsAggregate<AggregateOperands<Node>, Local> ? false : true
    : GroupedOperand<AggregateOperands<Node>, Grouped, Local, Outer>

// A subquery can leave a wrapper without a stable grouping key. Its other
// operands still need to be grouped.
type CoveredKey<Key, Grouped> = [Key] extends [never] ? false : [Key] extends [Grouped] ? true : false

// Follow dependencies through scalar wrappers, stopping at real aggregate
// nodes. A nested query can still read an ungrouped column of its parent.
type GroupedOperand<Value, Grouped extends string, Local extends string, Outer extends string = string> =
  0 extends (1 & Value) ? true
  : Value extends Expression.Any
    ? [KindOf<Value>] extends [never] ? true
    : Value extends { readonly [ExpressionAst.TypeId]: { readonly kind: "count" | "sum" | "min" | "max" | "avg"; readonly value: infer Input extends Expression.Any } }
      ? "window" extends KindOf<Input> ? false : GroupedCall<Value, Grouped, Local, Outer>
    : Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.WindowNode<infer Fn, infer Call, infer Partition, infer Order> }
      ? true extends ContainsAggregate<string extends Outer ? CallFilter<CallNode<Call>> : never, Local> ? false
        : GroupedOperand<Partition[number] | Order[number]["value"], Grouped, Local, Outer>
          | GroupedOperand<Fn extends "over" ? AggregateOperands<CallNode<Call>> : Call, Grouped, Local, Outer>
    : [KindOf<Value>, DependenciesOf<Value> & Local & Outer] extends ["scalar", never] ? true
    : AstOf<Value> extends infer Node extends ExpressionAst.Any
      ? ExpressionAst.Any["kind"] extends Node["kind"] ? true
        : Node extends { readonly aggregateCall: true } ? GroupedCall<Value, Grouped, Local, Outer, Node>
        : Node extends { readonly plan: infer Inner extends Plan.Any }
          ? GroupedOperand<ExpressionChildren<Node>, Grouped, Local, Outer>
            | GroupedOperand<NestedOperands<Inner>, Grouped, Local, Outer & OutstandingOfPlan<Inner>>
        : CoveredKey<GroupingKeyOfExpression<Value>, Grouped> extends true ? true
        : Node extends ExpressionAst.ColumnNode ? [GroupingKeyOfAst<Node>] extends [Grouped] ? true : false
        : GroupedOperand<ExpressionChildren<Node>, Grouped, Local, Outer>
      : true
  : Value extends Record<string, unknown> ? GroupedOperand<Value[keyof Value], Grouped, Local, Outer> : true

type GroupedClausesValid<Selection, Grouped extends string, Clauses, Local extends string> =
  [Clauses] extends [never] ? IsAggregationCompatibleSelection<Selection, Grouped, Local>
  : [Grouped | Fields<Clauses, "having">] extends [never]
    ? true extends SelectionHasAggregate<Selection | ClauseValue<Clauses>, Local>
      ? GroupedQueryValid<Selection, Grouped, Clauses, Local> : true
    : GroupedQueryValid<Selection, Grouped, Clauses, Local>

type GroupedQueryValid<Selection, Grouped extends string, Clauses, Local extends string> =
  IsGroupedSelectionValid<Selection, Grouped, Local> extends true
    ? false extends GroupedOperand<ClauseValue<Clauses>, Grouped, Local> ? false : true
    : false

type BranchAggregationValid<P extends Plan.Any> = P extends unknown
  ? true extends ContainsAggregate<Fields<PlanRequirements<P>, "correlatedClause">, ScopedNamesOfPlan<P>> ? false
    : true extends ("postgres" extends QueryPlanParts<P>["dialect"] ?
        import("./object-aggregate-key.js").Invalid<P, PlanRequirements<P>> : never) ? "nullableObjectKey"
    : GroupedClausesValid<SelectionOfPlan<P>, Ordering.Grouped<P>, Extract<PlanRequirements<P>, GroupClause>, ScopedNamesOfPlan<P>>
  : never

/** Narrows a query plan to aggregate-compatible selections. */
export type AggregationCompatiblePlan<
  PlanValue extends Plan.Any
> = BranchAggregationValid<PlanValue> extends true
  ? PlanValue
  : "nullableObjectKey" extends BranchAggregationValid<PlanValue>
    ? PlanValue & {
      readonly __effect_qb_error__: "effect-qb: a JSON object aggregate key can be NULL after joins"
      readonly __effect_qb_hint__: "Exclude NULL keys with WHERE or an aggregate FILTER"
    }
    : AggregationCompatibilityError<PlanValue>

// Check the same clauses locally and when a scalar subquery borrows its
// bindings from the surrounding query.
export type ClauseInputs<P extends Plan.Any> =
  Fields<PlanRequirements<P>, "correlatedClause" | "having" | "orderBy" | "distinctOn">

// A selection or predicate can precede the clause binding its table. Recheck
// these at the query boundary once every join and its schema are known.
export type BindingIssues<P extends Plan.Any> = P extends unknown
  ? ForeignColumn<
      SelectionOfPlan<P> | ClauseInputs<P>,
      AvailableOfPlan<P>[keyof AvailableOfPlan<P>]["_boundTable"]
    >
  : never

type CompleteSources<P extends Plan.Any> = HasKnownOutstanding<RequiredOfPlan<P>> extends true
  ? SourceCompletenessError<P, Extract<RequiredOfPlan<P>, string>>
  : [BindingIssues<P>] extends [never] ? AggregationCompatiblePlan<P> : never

/** Narrows a query plan to aggregate-compatible, source-complete plans. */
export type CompletePlan<PlanValue extends Plan.Any> =
  [MissingInsertKeys<PlanValue>] extends [never]
    ? CompleteSources<PlanValue>
    : InsertSourceCompletenessError<PlanValue>

/** Whether a plan dialect is compatible with a target engine dialect. */
type IsDialectCompatible<
  PlanDialect extends string,
  EngineDialect extends string
> = [PlanDialect] extends [never]
  ? true
  : Exclude<PlanDialect, EngineDialect | "standard"> extends never
    ? true
    : false

type MissingFeatures<PlanValue extends Plan.Any, Dialect extends string> =
  | Extract<Ordering.Issues<PlanValue> | PlanRequirements<PlanValue>, Ordering.Forbidden<Dialect>>
  | Cte.Issues<PlanValue, Dialect>
  | Extract<RequirementsOf<PlanValue>, UnsupportedFeatures<Dialect>>
  | (Dialect extends "sqlite" ? never : Extract<PlanRequirements<PlanValue>, "sqliteNegativePage">)
  // A nested SELECT can still acquire EXCLUDED from a surrounding conflict action.
  // Only reject an unresolved reference at the renderer or executor boundary.
  | ExcludedSource<PlanRequirements<PlanValue>>
  // Check each possible plan separately. A legal union can include both ordered
  // single-table writes and unordered joined writes.
  | (Dialect extends "mysql" ? PlanValue extends unknown ? MysqlMutationConflicts<PlanRequirements<PlanValue>> : never : never)

/** Engines supporting every possible branch of a query. */
export type DialectsOf<PlanValue extends Plan.Any> = {
  [Dialect in SupportedDialect]: IsDialectCompatible<PlanDialectOf<PlanValue>, Dialect> extends true
    ? [MissingFeatures<PlanValue, Dialect>] extends [never] ? Dialect : never
    : never
}[SupportedDialect]

/** Narrows a complete plan to those compatible with a target engine dialect. */
export type DialectCompatiblePlan<
  PlanValue extends Plan.Any,
  EngineDialect extends string
> = IsDialectCompatible<PlanDialectOf<PlanValue>, EngineDialect> extends true
  ? [Extract<PlanRequirements<PlanValue>, typeof Unbound | ParameterMarker>] extends [never]
    ? [MissingFeatures<PlanValue, EngineDialect>] extends [never]
      ? CompletePlan<PlanValue>
      : PlanValue & {
          readonly __effect_qb_error__: "effect-qb: unsupported SQL feature for this dialect"
          readonly __effect_qb_unsupported__: MissingFeatures<PlanValue, EngineDialect>
          readonly __effect_qb_dialect__: EngineDialect
        }
    : PlanValue & {
        readonly __effect_qb_error__: "effect-qb: statement parameters are unbound"
        readonly __effect_qb_hint__: "Compile or prepare the statement and provide its input values"
      }
  : DialectCompatibilityError<PlanValue, EngineDialect>

// A portable operator can combine standard SQL with one concrete engine.
// Normalizing both sides turns conflicting engines into a dialect error.
type SetOperand<PlanValue extends Plan.Any, EngineDialect extends string, OtherDialect extends string = never> =
  IsDialectCompatible<
    NormalizeDialect<PlanDialectOf<PlanValue> | OtherDialect>,
    EngineDialect extends "standard" ? SupportedDialect : EngineDialect
  > extends true
    ? CompletePlan<PlanValue>
    : DialectCompatibilityError<PlanValue, EngineDialect>

type SelectLikeStatement = "select" | "set"

type NestedPlanStatementError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: subquery expressions only accept select-like query plans"
  readonly __effect_qb_statement__: StatementOfPlan<PlanValue>
  readonly __effect_qb_hint__: "Use select(...) or a set operator as the nested subquery expression"
}

/** Nested-plan compatibility used by subquery expressions such as `exists(...)`. */
export type DialectCompatibleNestedPlan<
  PlanValue extends Plan.Any,
  EngineDialect extends string
> = IsDialectCompatible<PlanDialectOf<PlanValue>, EngineDialect extends "standard" ? SupportedDialect : EngineDialect> extends true
  ? StatementOfPlan<PlanValue> extends SelectLikeStatement
    ? AggregationCompatiblePlan<PlanValue>
    : NestedPlanStatementError<PlanValue>
  : DialectCompatibilityError<PlanValue, EngineDialect>

type SetOperandStatement = SelectLikeStatement

type IsUnion<Value, All = Value> = Value extends any ? ([All] extends [Value] ? false : true) : never

type SingleSelectedExpressionError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: scalar and quantified subqueries must project exactly one top-level expression"
  readonly __effect_qb_hint__: "Project exactly one scalar expression like select({ value: expr }) before using this subquery as a scalar operand"
}

type SingleSelectedExpression<
  PlanValue extends Plan.Any,
  Selection = SelectionOfPlan<PlanValue>
> = Selection extends Record<string, infer Value>
  ? Partial<Selection> extends Selection
    ? SingleSelectedExpressionError<PlanValue>
    : IsUnion<Extract<keyof Selection, string | number>> extends true
      ? SingleSelectedExpressionError<PlanValue>
      : Value extends Expression.Any
        ? Value
        : SingleSelectedExpressionError<PlanValue>
  : SingleSelectedExpressionError<PlanValue>

export type ScalarOutputOfPlan<
  PlanValue extends Plan.Any
> = SingleSelectedExpression<PlanValue> extends infer Value
  ? [Value] extends [Expression.Any] ? Value : never
  : never

type SetOperandStatementError<
  PlanValue extends Plan.Any
> = PlanValue & {
  readonly __effect_qb_error__: "effect-qb: set operators only accept select-like query plans"
  readonly __effect_qb_statement__: StatementOfPlan<PlanValue>
  readonly __effect_qb_hint__: "Use select(...) or another set operator as each operand"
}

type SetOperandShapeError<
  Left extends Plan.Any,
  Right extends Plan.Any
> = Right & {
  readonly __effect_qb_error__: "effect-qb: set operator operands must have matching result rows"
  readonly __effect_qb_expected_selection__: SelectionOfPlan<Left>
  readonly __effect_qb_actual_selection__: SelectionOfPlan<Right>
  readonly __effect_qb_hint__: "Project the same nested paths and compatible SQL types from each operand"
}

/** Set-operator compatibility used by `union(...)`, `intersect(...)`, and `except(...)`. */
export type SetCompatiblePlan<
  PlanValue extends Plan.Any,
  EngineDialect extends string
> = StatementOfPlan<PlanValue> extends SetOperandStatement
  ? SetOperand<PlanValue, EngineDialect>
  : SetOperandStatementError<PlanValue>

/** Right-hand operand compatibility for set operators. */
export type SetCompatibleRightPlan<
  Left extends Plan.Any,
  Right extends Plan.Any,
  EngineDialect extends string
> = StatementOfPlan<Right> extends SetOperandStatement
  ? [import("./set-operation.js").SetIssue<SelectionOfPlan<Left>, SelectionOfPlan<Right>,
      EngineDialect extends "standard" ? NormalizeDialect<PlanDialectOf<Left> | PlanDialectOf<Right>> : EngineDialect
    >] extends [never]
    ? SetOperand<Right, EngineDialect, PlanDialectOf<Left>>
    : SetOperandShapeError<Left, Right>
  : SetOperandStatementError<Right>

/** True when any of an expression's dependencies are optional in the current scope. */
type HasOptionalSource<
  Dependencies extends Expression.BindingId,
  Available extends Record<string, RowSet.AnySource>
> = true extends (
  Dependencies extends keyof Available ? Available[Dependencies]["mode"] extends "optional" ? true : false : false
) ? true : false

/** Sort direction accepted by `orderBy(...)`. */
export type OrderDirection = QueryAst.OrderDirection

export type {
  MergeCapabilities,
  MergeCapabilityTuple,
  QueryCapability,
  QueryRequirement
} from "./requirements.js"

export type {
  ComparableDbType,
  RuntimeOfDbType,
  TextCompatibleDbType,
  CastableDbType
} from "../coercion/analysis.js"

export type {
  CanonicalSegment as JsonPathSegment,
  DescendSegment as JsonPathDescendSegment,
  ExactSegment as JsonExactPathSegment,
  IndexSegment as JsonPathIndexSegment,
  IsExactPath as IsExactJsonPath,
  IsExactSegment as IsExactJsonPathSegment,
  KeySegment as JsonPathKeySegment,
  Path as JsonPath,
  SegmentsOf as JsonPathSegments,
  SliceSegment as JsonPathSliceSegment,
  WildcardSegment as JsonPathWildcardSegment
} from "../json/path.js"

export type {
  JsonPathUsageError
} from "../json/errors.js"

export type {
  JsonDeleteAtPath,
  JsonInsertAtPath,
  JsonKeysResult,
  JsonLengthResult,
  JsonLiteralInput,
  JsonPrimitive,
  JsonSetAtPath,
  JsonTextResult,
  JsonTypeName,
  JsonValue,
  JsonValueAtPath,
  NormalizeJsonLiteral
} from "../json/types.js"

export type {
  CoercionKind,
  CoercionKindOf
} from "../coercion/kind.js"

export type {
  CanCastDbType,
  CanCompareDbTypes,
  CanContainDbTypes
} from "../coercion/rules.js"

export type {
  ConflictClause,
  LockClause,
  QueryStatement,
  SetOperatorKind as SetOperator
} from "./ast.js"
