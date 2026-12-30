import { isDomain } from "./internal/datatypes/guards.js"
import { postgresSortable, type PostgresSortable } from "./internal/datatypes/capabilities.js"
import * as Ast from "./internal/expression-ast.js"
import type { OrderedInput } from "./internal/function-constraints.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "./internal/json/path-access.js"
import type { AstBackedExpression } from "./internal/query/dsl-expression-types.js"
import * as Query from "./internal/query/plan.js"
import { expressionNode } from "./internal/query/visitor.js"
import * as Scalar from "./internal/scalar.js"

type Input = Scalar.AggregateInput<"scalar">
type Predicate = Scalar.BooleanExpression<"scalar">
type Call =
  | Ast.UnaryNode<"count" | "max" | "min" | "sum" | "avg", Input>
  | Ast.FunctionCallNode<string, readonly Input[]> & { readonly aggregateCall: true }
  | Ast.CustomSqlNode & {
      readonly aggregateCall: true
      readonly arguments: readonly Input[]
      readonly parameterTypes: readonly Scalar.DbType.Any[]
    }

type Aggregate = Scalar.Scalar<unknown, Scalar.DbType.Any, Scalar.Nullability, string, "aggregate", string> & {
  readonly [Ast.TypeId]: Call
}

type Node<A extends Aggregate> = A[typeof Ast.TypeId]
type Args<N> = N extends { readonly value: infer V } ? readonly [V]
  : N extends { readonly args: infer Values } | { readonly arguments: infer Values } ? Values : never
type Current<N> = N extends { readonly modifiers: infer M extends Ast.AggregateModifiers } ? M : {}
type Terms<M> = M extends { readonly orderBy: infer O extends readonly Ast.WindowOrderByNode[] } ? O : readonly []
type Add<M, Change> = Change extends { readonly orderBy: readonly Ast.WindowOrderByNode[] }
  ? Omit<M, "orderBy"> & { readonly orderBy: readonly [...Terms<M>, ...Change["orderBy"]] }
  : M & Change
type Decorated<N, Change> = N extends Call
  ? Omit<N, "modifiers"> & { readonly modifiers: Add<Current<N>, Change> } : never

/** Keep the original call, its result codec and the dependencies of each added clause. */
export interface ModifiedAggregate<A extends Aggregate, Change extends Ast.AggregateModifiers, Extra extends Scalar.Any = never>
  extends AstBackedExpression<
    Scalar.RuntimeOf<A>, Scalar.DbTypeOf<A>, Scalar.NullabilityOf<A>,
    Query.MergeDialect<Query.DialectOf<A>, Query.DialectOf<Extra>>,
    "aggregate", Scalar.DependenciesOf<A> | Scalar.DependenciesOf<Extra>, Decorated<Node<A>, Change>
  > {}

type Compatible<A extends Aggregate, V extends Scalar.Any> =
  "mysql" extends Query.DialectOf<A> | Scalar.DbTypeOf<A>["dialect"] | Query.DialectOf<V> ? never
  : Query.MergeDialect<Query.DialectOf<A>, Query.DialectOf<V>> extends { readonly _tag: "DialectConflict" } ? never
  : unknown

type Ordinary<A extends Aggregate> = Node<A> extends { readonly withinGroup: string } ? never
  : Args<Node<A>> extends readonly [] ? never : unknown
type Column = { readonly [Ast.TypeId]: Ast.ColumnNode }
// Keep this in sync with postgresJsonSql. Sorting an encoded argument would
// silently change its order (e.g. text "10" sorts before "2").
type JsonEncoded<Db> = Db extends { readonly base: infer Base } ? JsonEncoded<Base>
  : Db extends { readonly runtime: "bigintString" | "decimalString" | "offsetTime" | "year" | "bytes" } ? true : false
type OrderableArgs<N extends Call> = N extends { readonly name: `json${string}_agg`; readonly args: readonly [...infer Keys, infer Value extends Input] }
  ? Keys[number] | (true extends JsonEncoded<Scalar.DbTypeOf<Value>> ? never : Value)
  : Args<N>[number]
type OrderedArgument<A extends Aggregate> = Extract<OrderableArgs<Node<A>>, Column>
// Registered routines cast literals and compatible aliases to their signature.
type ComparisonType<N extends Call> = N extends { readonly parameterTypes: readonly (infer Db)[] }
  ? Db : Scalar.DbTypeOf<Args<N>[number]>

// Portable JSON can be deduplicated by MySQL and SQLite. Defer that
// restriction to the selected engine, unlike PostgreSQL-only descriptors.
type Sortable<Db> = Db extends Scalar.DbType.Json<"standard", "json"> ? true : PostgresSortable<Db>

const sortable = (db: Scalar.DbType.Any): boolean =>
  db.dialect === "standard" && db.kind === "json" || postgresSortable(db)

type DistinctInput<A extends Aggregate> =
  Current<Node<A>> extends { readonly distinct: true } ? never
  : false extends Sortable<ComparisonType<Node<A>>> ? never
  : Terms<Current<Node<A>>>[number]["value"] extends OrderedArgument<A> ? Ordinary<A> : never

type Ordered<A extends Aggregate, V extends Input> = Compatible<A, V> & Ordinary<A> &
  (Current<Node<A>> extends { readonly distinct: true } ? V extends OrderedArgument<A> ? unknown : never : unknown)

const base = (db: Scalar.DbType.Any): Scalar.DbType.Any => isDomain(db) ? base(db.base) : db

const decorate = (call: Aggregate, change: Ast.AggregateModifiers, extra?: Input): unknown => {
  const state = call?.[Scalar.TypeId]
  const node = call?.[Ast.TypeId]
  if (state?.kind !== "aggregate" || !node || !Ast.isAggregateCall(node)) {
    throw new TypeError("Expected an aggregate call")
  }
  const args = node.kind === "function" ? node.args : node.kind === "customSql" ? node.arguments : [node.value]
  if (args.some(value => value[Scalar.TypeId].kind !== "scalar")) throw new TypeError("Expected scalar aggregate arguments")
  const current = node.modifiers
  if (current?.distinct && change.distinct || current?.filter && change.filter) {
    throw new TypeError("Duplicate aggregate modifier")
  }
  const dialect = Query.concreteDialect(state.dialect, extra?.[Scalar.TypeId].dialect)
  if (extra && (dialect === "mysql" || state.dbType.dialect === "mysql" ||
    Query.concreteDialect(extra[Scalar.TypeId].dialect, state.dialect) !== dialect)) {
    throw new TypeError("Incompatible dialect for aggregate modifier")
  }
  if (!change.filter && (!args.length || node.kind === "function" && node.withinGroup)) {
    throw new TypeError("Star and ordered-set aggregates only accept FILTER")
  }
  const modifiers = { ...current, ...change }
  if (change.orderBy && current?.orderBy) modifiers.orderBy = [...current.orderBy, ...change.orderBy]
  if (modifiers.distinct) {
    if (node.kind === "customSql"
      ? node.parameterTypes.some(type => !sortable(type))
      : args.some(a => !sortable(a[Scalar.TypeId].dbType))) {
      throw new TypeError("DISTINCT requires comparable and sortable arguments")
    }
    // PostgreSQL requires the ORDER BY expression to match an argument. Match
    // only columns so positional parameters are never duplicated.
    if (modifiers.orderBy) modifiers.orderBy = modifiers.orderBy.map(term => {
      const key = expressionNode(term.value)
      const argument = args.findIndex(arg => {
        const node = expressionNode(arg)
        return key.kind === "column" && node.kind === "column" && key.schemaName === node.schemaName &&
          key.tableName === node.tableName && key.columnName === node.columnName
      })
      if (argument < 0) throw new TypeError("DISTINCT requires ordering by an aggregate argument column")
      return { ...term, argument }
    })
  }
  return withJsonPathAccess(Query.makeExpression({
    ...state, dialect, dependencies: extra ? Query.mergeManyDependencies([call, extra]) : state.dependencies
  }, { ...node, modifiers }))
}

/** Deduplicate the argument tuple before aggregation. */
export const distinct = <A extends Aggregate>(
  call: A & DistinctInput<NoInfer<A>>
): WithJsonPathAccess<ModifiedAggregate<A, { readonly distinct: true }>> =>
  decorate(call, { distinct: true }) as WithJsonPathAccess<ModifiedAggregate<A, { readonly distinct: true }>>

export interface Filter<P extends Predicate> {
  <A extends Aggregate>(call: A & Compatible<NoInfer<A>, P> &
    (Current<Node<NoInfer<A>>> extends { readonly filter: Predicate } ? never : unknown)):
    WithJsonPathAccess<ModifiedAggregate<A, { readonly filter: P }, P>>
}

/** Restrict the rows seen by this aggregate on PostgreSQL or SQLite. */
export const filter = <P extends Predicate>(predicate: P): Filter<P> => {
  const state = predicate?.[Scalar.TypeId]
  if (state?.kind !== "scalar" || !["boolean", "null"].includes(base(state.dbType).family ?? "")) {
    throw new TypeError("FILTER requires a scalar Boolean expression")
  }
  return ((call: Aggregate) => decorate(call, { filter: predicate }, predicate)) as Filter<P>
}

export interface Ordering<V extends Input, Direction extends Query.OrderDirection = Query.OrderDirection> {
  <A extends Aggregate>(call: A & Ordered<NoInfer<A>, V>):
    WithJsonPathAccess<ModifiedAggregate<A, { readonly orderBy: readonly [{ readonly value: V; readonly direction: Direction }] }, V>>
}

type SortKey<V extends Input> = V & OrderedInput<NoInfer<V>, Query.DialectOf<V>, "orderBy">

/** Append a sort key inside an aggregate on PostgreSQL or SQLite 3.44+. */
export function orderBy<V extends Input>(value: SortKey<V>, direction?: undefined): Ordering<V, "asc">
export function orderBy<V extends Input, D extends Query.OrderDirection | undefined = Query.OrderDirection | undefined>(
  value: SortKey<V>, direction: D
): Ordering<V, D extends Query.OrderDirection ? D : "asc">
export function orderBy<V extends Input>(value: SortKey<V>, direction?: Query.OrderDirection): Ordering<V>
export function orderBy<V extends Input>(value: SortKey<V>, direction: Query.OrderDirection = "asc"): Ordering<V> {
  const state = value?.[Scalar.TypeId]
  if (state?.kind !== "scalar" || !base(state.dbType).traits?.ordered ||
      (state.dbType.dialect === "postgres" && !postgresSortable(state.dbType)) ||
      (direction !== "asc" && direction !== "desc")) {
    throw new TypeError("Expected an ordered scalar and an asc or desc direction")
  }
  return ((call: Aggregate) => decorate(call, { orderBy: [{ value, direction }] }, value)) as Ordering<V>
}
