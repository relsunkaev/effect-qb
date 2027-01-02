import * as Schema from "effect/Schema"
import type { BoundColumnTypeId } from "../column-state.js"
import type { CoversKey, HasImmediateKey } from "../key-proof.js"
import type * as Scalar from "../scalar.js"
import * as Table from "../table.js"
import { analyze } from "./analysis.js"
import type { ClauseSource, ConflictArbitersOf, IsUnion, TableBinding } from "./dsl-source-types.js"
import type { Page } from "./page-lint.js"
import { orderedTable } from "./order-proof.js"
import * as Q from "./plan.js"
import type { SupportedDialect } from "./requirements.js"
import { expressionNode } from "./visitor.js"

type Order = readonly [value: Scalar.Any, direction: Q.OrderDirection]
type Orders<P extends Q.Plan.Any> = Extract<Q.PlanRequirements<P>, { readonly orderBy: unknown }> extends
  { readonly terms: infer Terms extends readonly Order[] } ? Terms : never

type Binding<T extends Table.AnyTable> = T[typeof Table.TypeId]
type Identity = Pick<Binding<Table.AnyTable>, "name" | "baseName" | "schemaName">
type Key<B extends Identity, Value> = Value extends {
  readonly [BoundColumnTypeId]: {
    readonly tableName: B["name"]
    readonly baseTableName: B["baseName"]
    readonly schemaName?: B["schemaName"]
    readonly columnName: infer K extends string
  }
} ? K : never

// Keep each possible order separate. A repeated or ambiguous column cannot
// supply the remaining parts of a composite key.
type OrderKeys<B extends Identity, Terms, Seen extends string = never, Required extends string = never> =
  Terms extends readonly [infer Head extends Order, ...infer Rest]
    ? Key<B, Head[0]> extends infer K extends string
      ? [K] extends [never] ? false : string extends K ? false
        : true extends IsUnion<Head[0]> | IsUnion<K> ? false
        : K extends Seen ? false : OrderKeys<B, Rest, Seen | K,
            Scalar.NullabilityOf<Head[0]> extends "never" ? Required | K : Required>
      : false
    : Terms extends readonly [] ? { all: Seen; required: Required } : false

type Witnessed<T extends Table.AnyTable, Order> =
  Order extends { all: infer Names extends string } ? HasImmediateKey<T, Names, true> : false

type Strict<T extends Table.AnyTable, P extends Q.Plan.Any> =
  P extends unknown ? Q.StatementOfPlan<P> extends "select"
    ? [Q.GroupedOfBranch<P>] extends [never]
      ? [keyof Q.AvailableOfPlan<P>] extends [Binding<T>["name"]]
        ? Q.AvailableOfPlan<P>[Binding<T>["name"]] extends {
            readonly _boundTable?: TableBinding<ClauseSource<T>>
          } ? [Orders<P>] extends [never] ? false : Witnessed<T, OrderKeys<Binding<T>, Orders<P>>> : false
        : false
      : false
    : false : never

// Compute failures so a valid member of a union cannot mask one with ties.
// FROM already stores the table keys. Resolve lazy options only for pages.
type Arbiters<K> = K extends Table.AnyTable ? ConflictArbitersOf<Table.AnyTable, K> : K
type Ties<Keys, Order> =
  Order extends { all: infer All; required: infer Required }
    ? CoversKey<Keys, Required> extends true ? never
      : CoversKey<Extract<Keys, { readonly nullsNotDistinct: true }>, All> extends true
        ? Exclude<SupportedDialect, "postgres"> : SupportedDialect
    : SupportedDialect

type SourceTies<B, P extends Q.Plan.Any> =
  [B] extends [never] ? SupportedDialect :
  B extends Identity & { readonly uniqueKeys: infer Keys }
    ? Ties<Arbiters<Keys>, OrderKeys<B, Orders<P>>> : SupportedDialect

type PageFailures<P extends Q.Plan.Any, Names = keyof Q.AvailableOfPlan<P>> =
  Q.StatementOfPlan<P> extends "select"
    ? [Names] extends [never] ? never
      : true extends IsUnion<Names> ? SupportedDialect
      : [Q.GroupedOfBranch<P>] extends [never]
        ? [Extract<Q.PlanRequirements<P>, { readonly orderBy: unknown }>] extends [never] ? SupportedDialect
          : SourceTies<NonNullable<Q.AvailableOfPlan<P>[keyof Q.AvailableOfPlan<P>]["_boundTable"]>, P>
        : SupportedDialect
    : SupportedDialect

// Only carry failed dialects across scope boundaries. Prepared statements
// no longer have the local table and ordering available.
type Ambiguous<Dialect> = Dialect extends unknown ? { readonly ambiguousPage: Dialect } : never
export type PageIssue<P extends Q.Plan.Any> = [Page<Q.PlanRequirements<P>>] extends [0] ? never
  : Ambiguous<PageFailures<P>>

export type DeterministicPage<P extends Q.Plan.Any, Dialect extends string> =
  [Extract<Q.PlanRequirements<P> | (P extends unknown ? PageIssue<P> : never),
    { readonly ambiguousPage: Dialect }>] extends [never] ? unknown : never

// A nullable PostgreSQL UNIQUE NULLS NOT DISTINCT key is safe only on
// PostgreSQL. A second, non-null key makes the same order portable again.
type NonNullKey<T extends Table.AnyTable, V> = V extends Scalar.Any
  ? Scalar.NullabilityOf<V> extends "never" ? Key<Binding<T>, V> : never : never

type CursorDialect<T extends Table.AnyTable, P extends Q.Plan.Any> =
  HasImmediateKey<T, NonNullKey<T, Orders<P>[number][0]>, true> extends true ? SupportedDialect : "postgres"

declare const ordered: unique symbol
/** The original plan, checked at this exact stage of query composition. */
export type OrderedPlan<P extends Q.Plan.Any = Q.Plan.Any, Dialect extends SupportedDialect = SupportedDialect> =
  P & { readonly [ordered]: Dialect }

type CheckedDialects<P> = P extends OrderedPlan<Q.Plan.Any, infer Dialect> ? Dialect : never

export interface OrderCheck<T extends Table.AnyTable> {
  <P extends Q.Plan.Any>(plan: P & NoInfer<[Strict<T, P>] extends [true] ? unknown : never>): OrderedPlan<P, CursorDialect<T, P>>
}

/**
 * Require a single-table order covering an immediate primary or unique
 * key without NULL ties. This adds no clauses. Apply it after composing the query.
 */
export const requireDeterministicOrder = <T extends Table.AnyTable>(table: T): OrderCheck<T> =>
  <P extends Q.Plan.Any>(plan: P): OrderedPlan<P, CursorDialect<T, P>> => {
    if (!orderedTable(Q.getAst(plan), { witness: table })) {
      throw new TypeError("Expected distinct ORDER BY columns covering an immediate key without NULL ties")
    }
    return plan as OrderedPlan<P, CursorDialect<T, P>>
  }

type ValueOf<Value extends Scalar.Any> = Scalar.RuntimeOf<Value> |
  (Scalar.NullabilityOf<Value> extends "never" ? never : null)

type Values<Terms extends readonly Order[]> = {
  readonly [I in keyof Terms]: ValueOf<Terms[I][0]>
}

/** One decoded value for each ordered column, including every tie-breaker. */
export type CursorValues<P extends Q.Plan.Any> = Values<Orders<P>>

type Placement<Dialect, Direction> =
  Dialect extends "postgres" ? Direction extends "asc" ? "last" : "first"
    : Direction extends "asc" ? "first" : "last"

type Cursor<Terms extends readonly Order[], Dialect> = {
  readonly [I in keyof Terms]: {
    readonly column: Terms[I][0] extends { readonly [BoundColumnTypeId]: { readonly columnName: infer K } } ? K : never
    readonly direction: Terms[I][1]
    readonly nulls: Scalar.NullabilityOf<Terms[I][0]> extends "never" ? undefined : Placement<Dialect, Terms[I][1]>
    readonly value: ValueOf<Terms[I][0]>
  }
}

export type PageCursor<P extends Q.Plan.Any, Dialect extends SupportedDialect> = Cursor<Orders<P>, Dialect>

/**
 * Validate decoded values against the proved order. Each entry records the
 * engine's native NULL placement. Seeking and limiting remain independent.
 */
export const pageCursor = <P extends OrderedPlan, const Dialect extends SupportedDialect>(
  plan: P, dialect: Dialect & NoInfer<Q.DialectsOf<P> & CheckedDialects<P>>, values: NoInfer<CursorValues<P>>
): PageCursor<P, Dialect> => {
  const ast = Q.getAst(plan)
  const table = orderedTable(ast, { dialect })
  if (!table || !analyze(plan).dialects.includes(dialect)) throw new TypeError("Invalid cursor order or dialect")
  if (!Array.isArray(values) || values.length !== ast.orderBy.length) throw new TypeError("Expected one cursor value per ORDER BY term")
  return Object.freeze(ast.orderBy.map((term, index) => {
    const node = expressionNode(term.value)
    if (node.kind !== "column") throw new TypeError("Expected a cursor column")
    const column = node.columnName
    const { schema, metadata } = table[Table.TypeId].fields[column]!
    const value = values[index]
    if (!Object.hasOwn(values, index) || (value === null ? !metadata.nullable : !Schema.is(schema)(value))) {
      throw new TypeError(`Invalid cursor value for '${column}'`)
    }
    const direction = term.direction
    const first = (dialect === "postgres") === (direction === "desc")
    return Object.freeze({ column, direction, nulls: !metadata.nullable ? undefined : first ? "first" : "last", value })
  })) as PageCursor<P, Dialect>
}
