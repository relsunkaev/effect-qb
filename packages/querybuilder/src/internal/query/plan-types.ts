import type { StoredOf, WithoutSqlNull } from "../json/storage.js"
import type { ForeignColumn } from "./dsl-source-types.js"
import type { JsonValueAtPath } from "../json/types.js"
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
import type { AssumeFactsFalse, AssumeFactsTrue, PredicateContext } from "../predicate/context.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import type { ColumnKey, ColumnKeyOfAst, ColumnKeyOfExpression, PredicateKeyOfAst } from "../predicate/key.js"
import type { PredicateFormula, TrueFormula } from "../predicate/formula.js"
import type { QueryTypeId } from "./plan.js"
import type { Unbound } from "../parameter.js"
import type { Presence, PresenceGroup, Witness } from "../presence.js"

// Only the current SELECT's clauses participate in row-lock compatibility.
// At a scope boundary, carry the SQL requirements and discard local markers.
type GroupClause = { readonly having: unknown } | { readonly orderBy: unknown } | { readonly distinctOn: unknown }
type LocalRequirement = "localRowLock" | "localLockRestriction" | GroupClause | { readonly correlatedWhere: unknown }
// EXCLUDED can be referenced by a correlated subquery in an update expression.
// Carry its origin through plan boundaries, up to the owning conflict clause.
export type PlanRequirement = QueryRequirement | typeof Unbound | LocalRequirement | { readonly excluded: unknown }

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
  Keys extends PropertyKey = PropertyKey
> extends SelectionKeys<Keys> {
  readonly required: Outstanding
  readonly availableNames: AvailableNames
  readonly grouped: Grouped
  readonly assumptions: Assumptions
  readonly facts: Facts
  readonly capabilities: Capabilities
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
  Facts extends PredicateContext = PredicateContext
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
    keyof Selection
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

export type AstOf<Value extends Expression.Any> = Value extends { readonly [ExpressionAst.TypeId]: infer Ast extends ExpressionAst.Any } ? Ast : never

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

/** Values accepted by mutation payload fields. */
export type MutationValueInput<Value> =
  | Value
  | Expression.Scalar<Value, Expression.DbType.Any, Expression.Nullability, string, Expression.ScalarKind, Expression.BindingId>

/** Maps a payload shape to values or expressions of the same runtime type. */
export type MutationInputOf<Shape> = {
  readonly [K in keyof Shape]: MutationValueInput<Shape[K]>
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
          : never

/** Canonical grouping identity for an expression. */
export type GroupingKeyOfExpression<Value extends Expression.Any> =
  Expression.GroupKeyOf<Value> extends infer GroupKey extends string
    ? string extends GroupKey
      ? GroupingKeyOfAst<AstOf<Value>>
      : GroupKey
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

/** Walks a selection tree and unions the table names referenced by its leaves. */
export type ExtractRequired<Selection> = Selection extends Expression.Any
  ? RequiredFromDependencies<DependenciesOf<Selection>>
  : Selection extends Record<string, any>
    ? {
        [K in keyof Selection]-?: ExtractRequired<Selection[K]>
      }[keyof Selection]
    : never

type ExtractDialectRaw<Selection> = Selection extends Expression.Any
  ? DialectOf<Selection>
  : Selection extends Record<string, any>
    ? {
        [K in keyof Selection]: ExtractDialectRaw<Selection[K]>
      }[keyof Selection]
    : never

/** Walks a selection tree and extracts the effective dialects referenced by its leaves. */
export type ExtractDialect<Selection> = NormalizeDialect<Extract<ExtractDialectRaw<Selection>, string>>

/**
 * Minimal table-like shape required by `from(...)` and joins.
 *
 * The query layer only needs the plan metadata and the static table name. It
 * deliberately avoids depending on the full table-definition surface.
 */
export type TableLike<Name extends string = string, Dialect extends string = string> = RowSet.RowSet<any, any, Record<string, RowSet.AnySource>, Dialect> & {
  readonly [Table.TypeId]: {
    readonly name: Name
    readonly baseName: string
    readonly schemaName?: string | undefined
  }
}

/** Concrete schema table accepted by DDL builders. */
export type SchemaTableLike = Table.AnyTable & {
  readonly [Table.TypeId]: { readonly kind: "schema" }
}

/** Reserved source names refer to metadata. Every projected field is available through .columns. */
type SourceWithColumns<Columns, Metadata> =
  Omit<Columns, keyof Metadata | "columns"> & Metadata & { readonly columns: Columns }

type SourceProjection<PlanValue extends Plan.Any, Alias extends string> =
  DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], ProjectionRow<PlanValue>>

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
> = SourceWithColumns<DerivedSelectionOf<SelectionOfPlan<PlanValue>, Alias, [], Output>, {
  readonly kind: "cte"
  readonly name: Alias
  readonly baseName: Alias
  readonly dialect: PlanDialectOf<PlanValue>
  readonly plan: CompletePlan<PlanValue>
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

type ValuesRowInput = Record<string, ExpressionInput>

/** Anonymous `values(...)` input that must be aliased through `as(...)` before use as a source. */
export type ValuesInput<
  Rows extends readonly [ValuesRowInput, ...ValuesRowInput[]],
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
  Rows extends readonly [ValuesRowInput, ...ValuesRowInput[]],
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
  | TableLike<any, any>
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

type MutationRequiredKeys<Shape> = Extract<{
  [K in keyof Shape]-?: {} extends Pick<Shape, K> ? never : K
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

type MutationAcceptedInput<Column> =
  Column extends Expression.Scalar<infer Runtime, any, any, any, any, any>
    ? MutationValueInput<Runtime>
    : never

type MutationValueCompatibilityIssue<
  Column,
  Value,
  ColumnName extends string
> = Column extends Expression.Scalar<any, infer ColumnDb extends Expression.DbType.Any, any, any, any, any>
  ? ColumnDb extends Expression.DbType.Json<infer ColumnDialect extends string, infer ExpectedKind>
    ? Value extends Expression.Scalar<any, infer ValueDb extends Expression.DbType.Any, any, any, any, any>
      ? ValueDb extends Expression.DbType.Json<ColumnDialect, infer ReceivedKind>
        ? [ExpectedKind] extends [ReceivedKind]
          ? [ReceivedKind] extends [ExpectedKind]
            ? [StoredOf<Value>] extends [StoredOf<Column>]
              ? never
              : JsonMutationShapeError<ColumnName, StoredOf<Column>, StoredOf<Value>>
            : JsonMutationDbKindError<ColumnName, ExpectedKind, ReceivedKind>
          : JsonMutationDbKindError<ColumnName, ExpectedKind, ReceivedKind>
        : [StoredOf<Value>] extends [StoredOf<Column>]
          ? never
          : JsonMutationShapeError<ColumnName, StoredOf<Column>, StoredOf<Value>>
      : Column extends Expression.Scalar<infer ExpectedRuntime, any, any, any, any, any>
        ? [Value] extends [ExpectedRuntime]
          ? never
          : JsonMutationShapeError<ColumnName, ExpectedRuntime, Value>
        : never
    : Value extends Expression.Scalar<infer ReceivedRuntime, any, any, any, any, any>
      ? Column extends Expression.Scalar<infer ExpectedRuntime, any, any, any, any, any>
        ? [ReceivedRuntime] extends [ExpectedRuntime]
          ? never
          : MutationValueShapeError<ColumnName, ExpectedRuntime, ReceivedRuntime>
        : never
      : Column extends Expression.Scalar<infer ExpectedRuntime, any, any, any, any, any>
        ? [Value] extends [ExpectedRuntime]
          ? never
          : MutationValueShapeError<ColumnName, ExpectedRuntime, Value>
        : never
  : unknown

type MutationExpectedValue<
  Column,
  Value,
  ColumnName extends string
> = [MutationValueCompatibilityIssue<Column, Value, ColumnName>] extends [never]
  ? Value extends Expression.Any ? Value : MutationAcceptedInput<Column>
  : MutationValueCompatibilityIssue<Column, Value, ColumnName>

type MutationShapeOf<
  Statement extends "insert" | "update",
  Target extends MutationTargetLike
> = Statement extends "insert" ? Table.InsertOf<Target> : Table.UpdateOf<Target>

type MutationColumnAt<
  Target extends MutationTargetLike,
  Key extends string
> = Target extends {
  readonly [Table.TypeId]: {
    readonly fields: Record<Key, infer Column>
  }
}
  ? Column
  : never

type MutationValueShape<
  Shape,
  Target extends MutationTargetLike,
  Values extends Record<string, unknown>
> = {
  readonly [K in keyof Values]:
    K extends Extract<keyof Shape, string>
      ? MutationExpectedValue<MutationColumnAt<Target, K>, Required<Values>[K], K>
      : MutationUnknownColumnError<Extract<K, string>>
}

type MutationKeyShape<Shape> = {
  readonly [K in keyof Shape]: unknown
}

export type MutationValuesInput<
  Statement extends "insert" | "update",
  Target extends MutationTargetLike,
  Values extends Record<string, unknown>,
  Shape = MutationShapeOf<Statement, Target>
> = Simplify<
  Values &
  MutationKeyShape<Shape> &
  MutationValueShape<Shape, Target, Values>
>

/** Extracts a source name from either a table or a derived source. */
export type SourceNameOf<Source extends SourceLike> =
  Source extends TableLike<any, any> ? Source[typeof Table.TypeId]["name"] :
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
  Source extends TableLike<any, any> ? Source[typeof RowSet.TypeId]["dialect"] :
    Source extends { readonly kind: "derived"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
      Source extends { readonly kind: "cte"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
        Source extends { readonly kind: "lateral"; readonly plan: infer PlanValue extends Plan.Any } ? PlanDialectOf<PlanValue> :
          Source extends { readonly dialect: infer Dialect extends string } ? Dialect :
      never

/** Extracts the effective dialect from a source. */
export type SourceDialectOf<Source extends SourceLike> = NormalizeDialect<SourceDialectOfRaw<Source>>

/** Extracts the base table name from a source. */
export type SourceBaseNameOf<Source extends SourceLike> =
  Source extends TableLike<any, any> ? Source[typeof Table.TypeId]["baseName"] :
    Source extends { readonly kind: "derived"; readonly baseName: infer BaseName extends string } ? BaseName :
      Source extends { readonly kind: "cte"; readonly baseName: infer BaseName extends string } ? BaseName :
        Source extends { readonly kind: "lateral"; readonly baseName: infer BaseName extends string } ? BaseName :
          Source extends { readonly baseName: infer BaseName extends string } ? BaseName :
      never

/** Extracts the outer-scope requirements carried by a source. */
export type SourceRequiredOf<Source extends SourceLike> =
  Source extends TableLike<any, any> ? never :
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

type SelectionProjectionEntries<
  Selection,
  Path extends readonly string[] = []
> = Selection extends Expression.Any
  ? SelectionProjectionEntry<ProjectionAliasOf<Selection, Path>, Path, JoinPath<Path>>
  : Selection extends Record<string, any>
    ? {
        readonly [K in Extract<keyof Selection, string>]:
          SelectionProjectionEntries<Selection[K], [...Path, K]>
      }[Extract<keyof Selection, string>]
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

type DuplicateProjectionAliases<
  Entries,
  AllEntries = Entries
> = Entries extends SelectionProjectionEntry<infer Alias, infer Path, any>
  ? string extends Alias ? never
    : true extends HasDifferentPathForAlias<AllEntries, Alias, Path> ? Alias : never
  : never

type ProjectionAliasMismatches<Entries> =
  Entries extends SelectionProjectionEntry<infer Alias, any, infer ExpectedAlias>
    ? string extends Alias ? never
      : string extends ExpectedAlias ? never
        : SameProjectionAlias<Alias, ExpectedAlias> extends true ? never : Alias
    : never

type DerivedProjectionDuplicateAliases<Selection> =
  DuplicateProjectionAliases<SelectionProjectionEntries<Selection>>

type DerivedProjectionAliasMismatches<Selection> =
  ProjectionAliasMismatches<SelectionProjectionEntries<Selection>>

type IsAny<Value> = 0 extends (1 & Value) ? true : false

type IsBroadSelection<Selection> =
  IsAny<Selection> extends true ? true :
    unknown extends Selection ? true : false

type DerivedProjectionIssues<Selection> =
  IsBroadSelection<Selection> extends true
    ? never
    : | DerivedProjectionDuplicateAliases<Selection>
      | DerivedProjectionAliasMismatches<Selection>

export type SelectionProjectionDuplicateAliases<Selection> =
  IsBroadSelection<Selection> extends true
    ? never
    : DuplicateProjectionAliases<SelectionProjectionEntries<Selection>>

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
  readonly __effect_qb_duplicate_projection_aliases__: DerivedProjectionDuplicateAliases<SelectionOfPlan<PlanValue>>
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

export type LateralSourceCompatiblePlan<
  PlanValue extends Plan.Any
> = StatementOfPlan<PlanValue> extends SelectLikeStatement
  ? DerivedProjectionCompatiblePlan<PlanValue>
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
  Dialect extends string
> extends Expression.Scalar<
  DerivedRuntime<Value, Output>,
  Expression.DbTypeOf<Value>,
  [Output] extends [never] ? Expression.NullabilityOf<Value> : NullabilityOfOutput<Output>,
  [Dialect] extends [never] ? DialectOf<Value> : Dialect,
  "scalar",
  Alias
> {
  readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode<Alias, ColumnName>
}

/** Rebinds a nested selection tree to a derived-table alias. */
export type DerivedSelectionOf<
  Selection,
  Alias extends string,
  Path extends readonly string[] = [],
  Output = never,
  Dialect extends string = never
> = Selection extends Expression.Any
  ? WithJsonPathAccess<DerivedLeafExpression<Selection, Alias, JoinPath<Path>, Output, Dialect>>
  : Selection extends PresenceGroup
    ? DerivedSelectionOf<Omit<Selection, "$present">, Alias, Path, Output, Dialect>
    : Selection extends Record<string, any>
      ? {
          readonly [K in keyof Selection]: DerivedSelectionOf<
            Selection[K],
            Alias,
            [...Path, Extract<K, string>],
            K extends keyof Output ? Output[K] : never,
            Dialect
          >
        }
      : never

/** Extracts the static SQL table name from a table-like value. */
export type TableNameOf<T extends TableLike> = T[typeof Table.TypeId]["name"]

/** Extracts the effective dialect from a table-like value. */
export type TableDialectOf<T extends TableLike> = T[typeof RowSet.TypeId]["dialect"]

/** Names of sources already available to a plan. */
export type AvailableNames<Available extends Record<string, RowSet.AnySource>> = keyof Available & string

/** Availability mode of a named source within the current plan scope. */
type SourceModeOf<
  Available extends Record<string, RowSet.AnySource>,
  Name extends string
> = Name extends keyof Available ? Available[Name]["mode"] : never

export type TrueAssumptions = TrueFormula

/** Extracts the public plan state carried under `RowSet.TypeId`. */
type QueryPlanParts<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = PlanValue[typeof RowSet.TypeId]

/** Extracts the internal phantom query state carried under `QueryTypeId`. */
type QueryPlanState<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = PlanValue[typeof QueryTypeId]

/** Extracts the selection carried by a query plan. */
export type SelectionOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanParts<PlanValue>["selection"]

/** Extracts the public required-source state carried by a query plan. */
export type RequiredOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanParts<PlanValue>["required"]

/** Extracts the available-source scope carried by a query plan. */
export type AvailableOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanParts<PlanValue>["available"]

/** Extracts the effective dialect carried by a query plan. */
export type PlanDialectOf<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = NormalizeDialect<QueryPlanParts<PlanValue>["dialect"]>

/** After distributing a modifier over the plan, the branch already has its exact keys. */
export type GroupedOfBranch<P extends Plan.Any> = QueryPlanState<P>["grouped"]

/** A conditional GROUP BY covers an aggregate selection only when every branch groups the key. */
type GroupedBranches<P extends Plan.Any> = P extends unknown
  ? GroupedOfBranch<P> extends never
    ? SelectionHasAggregate<SelectionOfPlan<P>> extends true ? (key: never) => void : never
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
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["availableNames"]

/** Extracts the outstanding-required-source phantom carried by a query plan. */
export type OutstandingOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["required"]

export type AssumptionsOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["assumptions"]

export type FactsOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["facts"]

export type CommonSetFacts<
  Left extends Plan.Any,
  Right extends Plan.Any
> = [FactsOfPlan<Left>] extends [FactsOfPlan<Right>]
  ? [FactsOfPlan<Right>] extends [FactsOfPlan<Left>] ? FactsOfPlan<Left> : EmptyFacts
  : EmptyFacts

export type PredicateStateOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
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

export type NestedRequirements<P extends Plan.Any> =
  Exclude<PlanRequirements<P>, LocalRequirement> | LockRequirements<P>

export type RequirementsOf<P extends Plan.Any> = Extract<PlanRequirements<P>, SqlFeature> | LockRequirements<P>

/** Collect only expression operands, never literal payloads or data type metadata. */
type ArrayMember<Values> = Values extends readonly unknown[] ? Values[number] : never
type Fields<Value, Keys> = Value extends unknown ? Value[Extract<keyof Value, Keys>] : never
export type ExpressionChildren<Node> =
  | Fields<Node, "value" | "left" | "right" | "base" | "newValue" | "insert" | "query" | "else" | "offset" | "defaultValue">
  | ArrayMember<Fields<Node, "values" | "args" | "partitionBy" | "arguments">>
  | Fields<ArrayMember<Fields<Node, "entries" | "orderBy" | "branches">>, "value" | "when" | "then">

type NodeRequirements<Node> =
  Node extends { readonly left: infer Left; readonly right: infer Right }
    ? ExpressionRequirements<Left | Right> | (Node extends { readonly kind: `regex${string}` } ? "regex" : never)
  : (Node extends { readonly kind: "comparisonAny" | "comparisonAll" } ? "quantifiedComparison"
      : Node extends { readonly kind: "customSql" }
        ? Node extends { readonly readOnly: true } ? never : "opaque"
      : Node extends { readonly kind: "function" }
        ? (Node extends { readonly name: "nextval" } ? "write" : never)
          | (Node extends { readonly withinGroup: string } ? "orderedSet" : never)
          | (Node extends { readonly readOnly: false } ? "opaque" : never)
      : never)
    | (Node extends { readonly modifiers: infer M }
        ? (M extends { readonly filter: infer P } ? "aggregateFilter" | ExpressionRequirements<P> : never)
          | (M extends { readonly orderBy: infer Terms } ? "aggregateOrder" | ExpressionRequirements<Fields<ArrayMember<Terms>, "value">> : never)
        : never)
    | (Node extends { readonly plan: infer Nested extends Plan.Any } ? NestedRequirements<Nested> : never)
    | ExpressionRequirements<ExpressionChildren<Node>>

type LeafNode = { readonly kind: "column" | "literal" | "parameter" }
type Leaf = { readonly [ExpressionAst.TypeId]: LeafNode }
type SimpleExpression = {
  readonly [ExpressionAst.TypeId]:
    | LeafNode
    | { readonly kind: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; readonly left: Leaf; readonly right: Leaf }
    | { readonly kind: ExpressionAst.UnaryKind; readonly value: Leaf; readonly modifiers?: ExpressionAst.AggregateModifiers }
}

// Most join predicates compare two columns. Avoid recursively inspecting their full metadata.
export type ExpressionRequirements<Value> = Value extends SimpleExpression
  ? Value extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly modifiers: unknown } }
    ? NodeRequirements<Node> : never
  : 0 extends (1 & Value) ? never
  : Value extends { readonly [ExpressionAst.TypeId]: infer Node extends { readonly kind: string } }
    ? ExpressionAst.Any["kind"] extends Node["kind"] ? never
      : Node extends ExpressionAst.ExcludedNode ? { readonly excluded: Value }
      : NodeRequirements<Node>
    : never

export type SelectionRequirements<Value> = 0 extends (1 & Value) ? never
  : Value extends Expression.Any ? ExpressionRequirements<Value>
  : Value extends Record<string, unknown> ? SelectionRequirements<Value[keyof Value]> : never

export type SelectionLockRestriction<Value> = 0 extends (1 & Value) ? never
  : Value extends Expression.Any ? KindOf<Value> extends "aggregate" | "window" ? "localLockRestriction" : never
  : Value extends Record<string, unknown> ? SelectionLockRestriction<Value[keyof Value]> : never

export type MutationRequirements<Values> = Values extends unknown ? ExpressionRequirements<Values[keyof Values]> : never

type ConflictPredicates<Input> = Input extends { readonly where?: infer Predicate }
  ? Extract<Predicate, PredicateInput> : never

export type ConflictRequirements<Target, Options> =
  | "insertConflict"
  | (Target extends { readonly constraint: string } ? "conflictConstraint" : never)
  | ([ConflictPredicates<Target | Options>] extends [never]
      ? never : "conflictWhere" | ExpressionRequirements<ConflictPredicates<Target | Options>>)
  | Exclude<MutationRequirements<Fields<Options, "update">>, { readonly excluded: unknown }>

export type SourceRequirements<Source> =
  Source extends TableLike<any, any> ? never :
  Source extends { readonly kind: "derived" | "cte" | "lateral"; readonly plan: infer Nested extends Plan.Any }
    ? NestedRequirements<Nested>
      | (Source extends { readonly kind: "derived" | "lateral" }
          ? Extract<PlanRequirements<Nested>, "localLockRestriction"> | SelectionLockRestriction<SelectionOfPlan<Nested>> : never)
      | (Source extends { readonly kind: "lateral" } ? "lateral"
          : Source extends { readonly kind: "cte" }
            ? StatementOfPlan<Nested> extends "select" | "set" ? never : "modifyingCte"
            : never)
  : Source extends { readonly kind: "tableFunction"; readonly functionName: "generate_series"; readonly [QueryTypeId]?: infer Inputs }
    ? "generateSeries" | ExpressionRequirements<Inputs>
  : Source extends { readonly kind: "values"; readonly [QueryTypeId]?: { readonly inputs: infer Rows } }
    ? MutationRequirements<ArrayMember<Rows>>
  : Source extends { readonly kind: "unnest"; readonly [QueryTypeId]?: { readonly inputs: infer Inputs } }
    ? ExpressionRequirements<ArrayMember<Inputs>>
  : never

/** Extracts capabilities contributed by a source wrapper. */
export type SourceCapabilitiesOf<Source extends SourceLike> = Extract<SourceRequirements<Source>, QueryCapability>

/** Extracts the statement kind carried by a query plan. */
export type StatementOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["statement"]

/** Extracts the mutation target phantom carried by a query plan. */
export type MutationTargetOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["target"]

/** Extracts whether an insert plan still needs a source attached. */
export type InsertSourceStateOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanState<PlanValue>["insertSource"]

export type StateOfPlan<
  PlanValue extends QueryPlan<any, any, any, any, any, any, any, any, any, any, any, any>
> = QueryPlanParts<PlanValue>

type PresenceWitnessKeysOfSelection<Selection> = Selection extends Expression.Any
  ? AstOf<Selection> extends ExpressionAst.ColumnNode<any, any>
    ? Expression.NullabilityOf<Selection> extends "never"
      ? ColumnKeyOfExpression<Selection>
      : never
    : never
  : Selection extends Record<string, any>
    ? {
        readonly [K in keyof Selection]: PresenceWitnessKeysOfSelection<Selection[K]>
      }[keyof Selection]
    : never

export type PresenceWitnessKeysOfSource<Source extends SourceLike> =
  Source extends TableLike<any, any>
    ? PresenceWitnessKeysOfSelection<Source[typeof RowSet.TypeId]["selection"]>
    : Source extends { readonly columns: infer Columns }
      ? PresenceWitnessKeysOfSelection<Columns>
      : never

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
> = Available & Record<Name, RowSet.Source<Name, Mode, PresentFormula, PresenceWitness, Binding>>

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
  AvailableNames<Available> | JoinedName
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
type WindowArguments<Call> = Call extends Expression.Any
  ? ExpressionChildren<AstOf<Call>> | Fields<Fields<AstOf<Call>, "modifiers">, "filter">
  : never

type ContainsAggregate<Value> = Value extends Expression.Any
  ? KindOf<Value> extends "aggregate" ? true
    : KindOf<Value> extends "window"
      ? AstOf<Value> extends ExpressionAst.WindowNode<"over", infer Call>
        ? ContainsAggregate<WindowArguments<Call>>
        : ContainsAggregate<ExpressionChildren<AstOf<Value>>>
      : false
  : false

/** Whether a selection contains any aggregate expressions. */
type SelectionHasAggregate<Selection> = Selection extends Expression.Any
  ? true extends ContainsAggregate<Selection> ? true : false
  : Selection extends Record<string, any>
    ? Extract<{
        [K in keyof Selection]: SelectionHasAggregate<Selection[K]>
      }[keyof Selection], true> extends never ? false : true
    : false

/** Whether a selection is valid for a specific grouped-column set. */
type IsGroupedSelectionValid<
  Selection,
  Grouped extends string
> = Selection extends Expression.Any
  ? KindOf<Selection> extends "aggregate" | "window"
    ? false extends GroupedOperand<Selection, Grouped> ? false : true
    : RequiredFromDependencies<DependenciesOf<Selection>> extends never
      ? true
      : [GroupingKeyOfExpression<Selection>] extends [Grouped] ? true
      : Selection extends Presence<infer W> ? IsGroupedSelectionValid<W, Grouped> : false
  : Selection extends Record<string, any>
    ? Extract<{
        [K in keyof Selection]: IsGroupedSelectionValid<Exclude<Selection[K], undefined>, Grouped> extends true ? never : true
      }[keyof Selection], true> extends never ? true : false
    : false

/** Whether a selection is aggregation-safe for the current grouping state. */
type IsAggregationCompatibleSelection<
  Selection,
  Grouped extends string
> = SelectionHasAggregate<Selection> extends true
  ? IsGroupedSelectionValid<Selection, Grouped>
  : [Grouped] extends [never]
    ? true
    : IsGroupedSelectionValid<Selection, Grouped>

type MergeNullabilityStates<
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
  readonly [K in keyof Available]:
    Available[K] extends RowSet.Source<any, infer Mode extends RowSet.SourceMode>
      ? Mode extends "required" ? K : never
      : never
}[keyof Available], string>

type PresentFormulaOfSource<Source extends RowSet.AnySource> =
  Source extends RowSet.Source<any, any, infer PresentFormula extends PredicateFormula, any>
    ? PresentFormula
    : TrueFormula

type PresenceWitnessesOfSource<Source extends RowSet.AnySource> =
  Source extends RowSet.Source<any, any, any, infer PresenceWitness extends string>
    ? PresenceWitness
    : never

type ImpliedSourceNamesFromRequired<
  Available extends Record<string, RowSet.AnySource>,
  Required extends string
> = Extract<{
  readonly [K in AvailableNames<Available>]:
    K extends Required
      ? PreciseFactSet<GuaranteedSourceNamesInFacts<FactsOfFormula<PresentFormulaOfSource<Available[K]>>>>
      : never
}[AvailableNames<Available>], string>

type ExpandRequiredSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Required extends string
> = ExpandRequiredSourceNamesStep<
  Available,
  Required,
  Required | ImpliedSourceNamesFromRequired<Available, Required>
>

type ExpandRequiredSourceNamesStep<
  Available extends Record<string, RowSet.AnySource>,
  Current extends string,
  Next extends string
> = [Exclude<Next, Current>] extends [never]
  ? Current
  : ExpandRequiredSourceNames<Available, Next>

type DirectlyAbsentSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Extract<{
  readonly [K in AvailableNames<Available>]:
    Available[K]["mode"] extends "required"
      ? never
      : PresenceWitnessesOfSource<Available[K]> extends infer Witnesses extends string
        ? Extract<Witnesses, KnownGuaranteedNullKeys<Facts>> extends never
          // Analyze the shared assumptions once, then apply each source's ON condition.
          ? AssumeFactsTrue<FactsOfFormula<Assumptions>, PresentFormulaOfSource<Available[K]>>["contradiction"] extends true
            ? K
            : never
          : K
        : never
}[AvailableNames<Available>], string>

type ImpliedAbsentSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Absent extends string
> = Extract<{
  readonly [K in AvailableNames<Available>]:
    Extract<PreciseFactSet<GuaranteedSourceNamesInFacts<FactsOfFormula<PresentFormulaOfSource<Available[K]>>>>, Absent> extends never
      ? never
      : K
}[AvailableNames<Available>], string>

type ExpandAbsentSourceNames<
  Available extends Record<string, RowSet.AnySource>,
  Current extends string
> = [Current] extends [never] ? never : ExpandAbsentSourceNamesStep<
  Available,
  Current,
  Current | ImpliedAbsentSourceNames<Available, Current>
>

type ExpandAbsentSourceNamesStep<
  Available extends Record<string, RowSet.AnySource>,
  Current extends string,
  Next extends string
> = [Exclude<Next, Current>] extends [never]
  ? Current
  : ExpandAbsentSourceNames<Available, Next>

type AbsentSourceNamesInScope<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = ExpandAbsentSourceNames<Available, DirectlyAbsentSourceNames<Available, Assumptions, Facts>>

type RequiredSourceNamesInScope<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Exclude<
  ExpandRequiredSourceNames<
    Available,
    ExplicitlyRequiredSourceNames<Available> | KnownGuaranteedSourceNames<Facts>
  >,
  AbsentSourceNamesInScope<Available, Assumptions, Facts>
>

type EffectiveAvailable<
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = {
  readonly [K in keyof Available]:
    Available[K] extends RowSet.Source<
      infer Name extends string,
      infer Mode extends RowSet.SourceMode,
      infer PresentFormula extends PredicateFormula,
      infer PresenceWitness extends string
    >
      ? RowSet.Source<
          Name,
          K extends RequiredSourceNamesInScope<Available, Assumptions, Facts> ? "required" : Mode,
          PresentFormula,
          PresenceWitness
        > & {
          readonly baseName?: Available[K]["baseName"]
        }
      : never
}

type HasAbsentSource<
  Dependencies extends Expression.BindingId,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Extract<Dependencies, AbsentSourceNamesInScope<Available, Assumptions, Facts>> extends never ? false : true

type OptionalSourceNamesInScope<
  Available extends Record<string, RowSet.AnySource>
> = Extract<{
  [K in AvailableNames<Available>]: SourceModeOf<Available, K> extends "optional" ? K : never
}[AvailableNames<Available>], string>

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
    : Expression.NullabilityOf<Value>

type BaseEffectiveNullability<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = AstOf<Value> extends ExpressionAst.ColumnNode<infer TableName extends string, infer ColumnName extends string>
  ? TableName extends AbsentSourceNamesInScope<Available, Assumptions, Facts>
    ? "always"
    : `${TableName}.${ColumnName}` extends KnownGuaranteedNullKeys<Facts>
    ? "always"
    : `${TableName}.${ColumnName}` extends KnownGuaranteedNonNullKeys<Facts>
      ? "never"
      : EffectiveNullabilityFromBase<Value, Available, Assumptions, Facts>
  : EffectiveNullabilityFromBase<Value, Available, Assumptions, Facts>

type BranchOutput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends boolean
> = Encoded extends true ? JsonFieldOutput<Value, Available, Assumptions, Facts>
  : ExpressionOutput<Value, Available, Assumptions, Facts>

type CaseOutputOf<
  Branches extends readonly ExpressionAst.CaseBranchNode[],
  Else extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext,
  Encoded extends boolean = false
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
              AssumeFactsTrue<Facts, BranchFormula>,
              Encoded
            >
            // A WHEN predicate can fall through on UNKNOWN as well as FALSE.
            | (Decision extends "take" ? never
                : EffectiveNullability<Predicate, Available, Assumptions, Facts> extends "never"
                  ? CaseOutputOf<Tail, Else, Available, CaseBranchAssumeFalse<Assumptions, Predicate>, AssumeFactsFalse<Facts, BranchFormula>, Encoded>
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
    : EffectiveNullability<Value, Available, Assumptions, Facts>

/** Effective nullability of an expression after source-scope nullability is applied. */
type EffectiveNullabilityOfAst<
  Value extends Expression.Any,
  Ast extends ExpressionAst.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula = TrueAssumptions,
  Facts extends PredicateContext = EmptyFacts
> = Ast extends ExpressionAst.ColumnNode<any, any>
  ? BaseEffectiveNullability<Value, Available, Assumptions, Facts>
  : Ast extends { readonly kind: "literal" | "parameter" | "scalarSubquery" | "inSubquery" | "comparisonAny" | "comparisonAll" }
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
  ? Function extends "firstValue" | "lastValue"
    ? Input extends Expression.Any
      ? Expression.NullabilityOf<Value> extends "never"
        ? EffectiveNullability<Input, Available, Assumptions, Facts> extends "never" ? "never" : "maybe"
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
  ? NullabilityOfOutput<CaseOutputOf<Branches, Else, Available, Assumptions, Facts>>
  : Ast extends { readonly base: infer Base extends Expression.Any }
    | { readonly kind: "jsonTypeOf" | "jsonLength" | "jsonKeys" | "jsonStripNulls"; readonly value: infer Base extends Expression.Any }
  ? EffectiveNullability<Base, Available, Assumptions, Facts> extends "always" ? "always"
    : BaseEffectiveNullability<Value, Available, Assumptions, Facts>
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
> = Runtime extends unknown
  ? Extract<Runtime, Allowed> extends infer Extracted
    ? [Extracted] extends [never]
      ? Allowed extends Runtime ? Allowed : never
      : Extracted
    : never
  : never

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
type JsonContainer = "jsonBuildObject" | "jsonBuildArray" | ExpressionAst.JsonBinaryKind | JsonRead
type ScopedJsonRoot = Expression.Any & {
  readonly [ExpressionAst.TypeId]: { readonly kind: JsonContainer | "case" | "coalesce" | "window" }
    | { readonly aggregateCall: true }
}

/** A missing joined field becomes JSON null within a constructed value. */
type JsonFieldOutput<
  Value,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Value extends Expression.Any
  ? AstOf<Value> extends { readonly kind: JsonContainer }
      | { readonly aggregateCall: true; readonly name: "json_agg" | "jsonb_agg" | "json_object_agg" | "jsonb_object_agg" }
    ? ExpressionOutput<Value, Available, Assumptions, Facts>
    : AstOf<Value> extends ExpressionAst.CaseNode<infer Branches, infer Else>
    ? CaseOutputOf<Branches, Else, Available, Assumptions, Facts, true>
    : AstOf<Value> extends { readonly aggregateCall: true; readonly name: "array_agg"; readonly args: readonly [infer Item extends Expression.Any] }
    ? readonly JsonFieldOutput<Item, Available, Assumptions, Facts>[] | null
    : AstOf<Value> extends ExpressionAst.WindowNode<"over", infer Item extends CollectionCall>
    ? JsonFieldOutput<Item, Available, Assumptions, Facts>
    : AstOf<Value> extends ExpressionAst.WindowNode<"firstValue" | "lastValue", infer Item extends Expression.Any>
    ? ExpressionOutputWithNullability<Value, EffectiveNullability<Value, Available, Assumptions, Facts>,
        JsonFieldOutput<Item, Available, Assumptions, Facts>>
    : AstOf<Value> extends ExpressionAst.VariadicNode<"coalesce", infer Args>
    ? ExpressionOutputWithNullability<Value, CoalesceEffectiveNullability<Args, Available, Assumptions, Facts>,
        NonNullOperandOutput<Args[number], Available, Assumptions, Facts, true>>
    : ExpressionOutputWithNullability<
        Value,
        EffectiveNullability<Value, Available, Assumptions, Facts>,
        JsonOutputOfInput<Value>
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
    ? ExpressionOutput<Value, Available, Assumptions, Facts>
    : AstOf<Value> extends ExpressionAst.VariadicNode<"coalesce", infer Args>
    ? NonNullOperandOutput<Args[number], Available, Assumptions, Facts, Encoded>
    : WithoutSqlNull<Value, BranchOutput<Value, Available, Assumptions, Facts, Encoded>>
  : never

type MergeInput<
  Value extends Expression.Any,
  Available extends Record<string, RowSet.AnySource>,
  Assumptions extends PredicateFormula,
  Facts extends PredicateContext
> = Value extends ScopedJsonRoot ? NonNullOperandOutput<Value, Available, Assumptions, Facts, true> : Value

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
      ? ExpressionOutputWithNullability<Value, BaseEffectiveNullability<Value, Available, Assumptions, Facts>,
          AssumptionRefinedRuntime<Ast, Value, Facts>>
    : Ast extends ExpressionAst.CaseNode<infer Branches extends readonly ExpressionAst.CaseBranchNode[], infer Else extends Expression.Any>
      ? CaseOutputOf<Branches, Else, Available, Assumptions, Facts>
      : Ast extends { readonly kind: "jsonBuildObject"; readonly entries: { readonly _inputs?: infer Inputs } }
        | { readonly kind: "jsonBuildArray"; readonly values: { readonly _inputs?: infer Inputs } }
        ? JsonBuilderOutput<NonNullable<Inputs>, Available, Assumptions, Facts>
      : Ast extends ExpressionAst.JsonAccessNode<
          JsonRead, infer Base extends ScopedJsonRoot,
          infer Segments extends readonly [JsonPath.CanonicalSegment, ...JsonPath.CanonicalSegment[]]
        >
        // Resolve the joined shape once before evaluating a recursive path.
        ? JsonFieldOutput<Base, Available, Assumptions, Facts> extends infer Root
          ? JsonValueAtPath<Root, JsonPath.Path<Segments>>
          : never
      : Ast extends { readonly aggregateCall: true; readonly name: "array_agg"; readonly args: readonly [infer Item extends Expression.Any] }
        ? readonly ExpressionOutput<Item, Available, Assumptions, Facts>[] | null
      : Ast extends { readonly aggregateCall: true; readonly name: "json_agg" | "jsonb_agg"; readonly args: readonly [infer Item extends Expression.Any] }
        ? readonly JsonFieldOutput<Item, Available, Assumptions, Facts>[] | null
      : Ast extends { readonly aggregateCall: true; readonly name: "json_object_agg" | "jsonb_object_agg"; readonly args: readonly [unknown, infer Item extends Expression.Any] }
        ? Readonly<Record<string, JsonFieldOutput<Item, Available, Assumptions, Facts>>> | null
      : Ast extends ExpressionAst.WindowNode<"over", infer Item extends CollectionCall>
        ? ExpressionOutput<Item, Available, Assumptions, Facts>
      : Ast extends ExpressionAst.WindowNode<"firstValue" | "lastValue", infer Item extends ScopedJsonRoot>
        ? ExpressionOutputWithNullability<Value, EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts>,
            ExpressionOutput<Item, Available, Assumptions, Facts>>
      : Ast extends ExpressionAst.VariadicNode<"coalesce", infer Args extends readonly Expression.Any[]>
        ? ExpressionOutputWithNullability<Value, CoalesceEffectiveNullability<Args, Available, Assumptions, Facts>,
            NonNullOperandOutput<Args[number], Available, Assumptions, Facts>>
      : Ast extends JsonMergeNode<infer Dialect, infer Left, infer Right>
        ? EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts> extends infer Nullability
          ? Nullability extends "always" ? null
            : JsonMergeValue<
                Dialect,
                MergeInput<Left, Available, Assumptions, Facts>,
                MergeInput<Right, Available, Assumptions, Facts>,
                InputNullabilityOfJsonConversion<Left, Available, Assumptions, Facts>,
                InputNullabilityOfJsonConversion<Right, Available, Assumptions, Facts>
              > | (Nullability extends "never" ? never : null)
          : never
        : ExpressionOutputWithNullability<
            Value,
            EffectiveNullabilityOfAst<Value, Ast, Available, Assumptions, Facts>,
            AssumptionRefinedRuntime<Ast, Value, Facts>
          >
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
  Omit<Selection, "$present">, EffectiveAvailable<Available, Present, PresentFacts>, Present, PresentFacts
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
export type ResultRows<PlanValue extends Plan.Any> = ReadonlyArray<ResultRow<PlanValue>>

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

// Follow dependencies through scalar wrappers, stopping at real aggregate
// nodes. A nested query can still read an ungrouped column of its parent.
type GroupedOperand<Value, Grouped extends string, Local extends string = string> =
  0 extends (1 & Value) ? true
  : Value extends Expression.Any
    ? Value extends { readonly [ExpressionAst.TypeId]: { readonly kind: "count" | "sum" | "min" | "max" | "avg"; readonly value: infer Input extends Expression.Any } }
      ? KindOf<Input> extends "scalar" ? true : false
      : Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.WindowNode<infer Fn, infer Call, infer Partition, infer Order> }
      ? IsGroupedSelectionValid<Partition[number] | Order[number]["value"], Grouped>
        | GroupedOperand<Fn extends "over" ? WindowArguments<Call> : Call, Grouped, Local>
      : [DependenciesOf<Value> & Local] extends [never] ? true
      : AstOf<Value> extends infer Node extends ExpressionAst.Any
        ? ExpressionAst.Any["kind"] extends Node["kind"] ? true
          : Node extends { readonly aggregateCall: true } ? true
          : Node extends { readonly plan: infer Inner extends Plan.Any }
            ? GroupedOperand<ExpressionChildren<Node>, Grouped, Local>
              | GroupedOperand<
                  SelectionOfPlan<Inner> | ClauseValue<PlanRequirements<Inner>> | Fields<PlanRequirements<Inner>, "correlatedWhere">,
                  Grouped, Local & OutstandingOfPlan<Inner>
                >
          : [GroupingKeyOfExpression<Value>] extends [Grouped] ? true
          : Node extends ExpressionAst.ColumnNode ? false
          : GroupedOperand<ExpressionChildren<Node>, Grouped, Local>
        : true
    : Value extends Record<string, unknown> ? GroupedOperand<Value[keyof Value], Grouped, Local> : true

type GroupedClausesValid<Selection, Grouped extends string, Clauses, Local extends string> =
  [Clauses] extends [never] ? IsAggregationCompatibleSelection<Selection, Grouped>
  : [Grouped | Fields<Clauses, "having">] extends [never]
    ? true extends SelectionHasAggregate<Selection | ClauseValue<Clauses>>
      ? GroupedQueryValid<Selection, Grouped, Clauses, Local> : true
    : GroupedQueryValid<Selection, Grouped, Clauses, Local>

type GroupedQueryValid<Selection, Grouped extends string, Clauses, Local extends string> =
  IsGroupedSelectionValid<Selection, Grouped> extends true
    ? false extends GroupedOperand<ClauseValue<Clauses>, Grouped, Local> ? false : true
    : false

type BranchAggregationValid<P extends Plan.Any> = P extends unknown
  ? GroupedClausesValid<SelectionOfPlan<P>, GroupedOfBranch<P>, Extract<PlanRequirements<P>, GroupClause>, ScopedNamesOfPlan<P>>
  : never

/** Narrows a query plan to aggregate-compatible selections. */
export type AggregationCompatiblePlan<
  PlanValue extends Plan.Any
> = BranchAggregationValid<PlanValue> extends true
  ? PlanValue
  : AggregationCompatibilityError<PlanValue>

// A selection or predicate can precede the clause binding its table. Recheck
// these at the query boundary once every join and its schema are known.
export type BindingIssues<P extends Plan.Any> = P extends unknown
  ? ForeignColumn<
      SelectionOfPlan<P> | Fields<PlanRequirements<P>, "correlatedWhere" | "having" | "orderBy" | "distinctOn">,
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
  | Extract<RequirementsOf<PlanValue>, UnsupportedFeatures<Dialect>>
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
  ? typeof Unbound extends PlanRequirements<PlanValue>
    ? PlanValue & {
        readonly __effect_qb_error__: "effect-qb: statement parameters are unbound"
        readonly __effect_qb_hint__: "Compile or prepare the statement and provide its input values"
      }
    : [MissingFeatures<PlanValue, EngineDialect>] extends [never]
    ? CompletePlan<PlanValue>
    : PlanValue & {
        readonly __effect_qb_error__: "effect-qb: unsupported SQL feature for this dialect"
        readonly __effect_qb_unsupported__: MissingFeatures<PlanValue, EngineDialect>
        readonly __effect_qb_dialect__: EngineDialect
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
  ? {} extends Selection
    ? SingleSelectedExpressionError<PlanValue>
    : IsUnion<Extract<keyof Selection, string | number>> extends true
      ? SingleSelectedExpressionError<PlanValue>
      : Value extends Expression.Any
        ? Value
        : SingleSelectedExpressionError<PlanValue>
  : SingleSelectedExpressionError<PlanValue>

export type ScalarSubqueryPlan<
  PlanValue extends Plan.Any,
  EngineDialect extends string
> = DialectCompatibleNestedPlan<PlanValue, EngineDialect> extends infer Compatible
  ? Compatible extends Plan.Any
    ? SingleSelectedExpression<Compatible> extends Expression.Any ? Compatible : SingleSelectedExpression<Compatible>
    : Compatible
  : never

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
  readonly __effect_qb_hint__: "Project the same nested object shape and compatible nullability from each operand"
}

type IsSameSelection<
  Left extends Plan.Any,
  Right extends Plan.Any
> = [SelectionOfPlan<Left>] extends [SelectionOfPlan<Right>]
  ? [SelectionOfPlan<Right>] extends [SelectionOfPlan<Left>] ? true : false
  : false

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
  ? IsSameSelection<Left, Right> extends true
    ? SetOperand<Right, EngineDialect, PlanDialectOf<Left>>
    : SetOperandShapeError<Left, Right>
  : SetOperandStatementError<Right>

/** True when any of an expression's dependencies are optional in the current scope. */
type HasOptionalSource<
  Dependencies extends Expression.BindingId,
  Available extends Record<string, RowSet.AnySource>
> = Extract<Dependencies, OptionalSourceNamesInScope<Available>> extends never ? false : true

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
