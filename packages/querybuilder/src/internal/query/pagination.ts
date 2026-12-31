import * as Schema from "effect/Schema"
import type { BoundColumnTypeId } from "../column-state.js"
import type { HasImmediateKey } from "../key-proof.js"
import type * as Scalar from "../scalar.js"
import * as Table from "../table-state.js"
import { analyze } from "./analysis.js"
import type { ClauseSource, IsUnion, TableBinding } from "./dsl-source-types.js"
import { orderedTable } from "./order-proof.js"
import * as Q from "./plan.js"
import type { SupportedDialect } from "./requirements.js"
import { expressionNode } from "./visitor.js"

type Order = readonly [value: Scalar.Any, direction: Q.OrderDirection]
type Orders<P extends Q.Plan.Any> = Extract<Q.PlanRequirements<P>, { readonly orderBy: unknown }> extends
  { readonly terms: infer Terms extends readonly Order[] } ? Terms : never

type Binding<T extends Table.AnyTable> = T[typeof Table.TypeId]
type Key<T extends Table.AnyTable, Value> = Value extends {
  readonly [BoundColumnTypeId]: {
    readonly tableName: Binding<T>["name"]
    readonly baseTableName: Binding<T>["baseName"]
    readonly schemaName?: Binding<T>["schemaName"]
    readonly columnName: infer K extends string
  }
} ? K : never

// Prove one fixed order at a time. Neither two alternative keys nor a
// repeated term may supply the remaining parts of a composite key.
type CoversKey<T extends Table.AnyTable, Terms, Seen extends string = never> =
  Terms extends readonly [infer Head extends Order, ...infer Rest]
    ? Key<T, Head[0]> extends infer K extends string
      ? [K] extends [never] ? false : string extends K ? false
        : true extends IsUnion<Head[0]> | IsUnion<K> ? false
        : K extends Seen ? false : CoversKey<T, Rest, Seen | K>
      : false
    : Terms extends readonly [] ? HasImmediateKey<T, Seen, true> : false

type Strict<T extends Table.AnyTable, P extends Q.Plan.Any> =
  P extends unknown ? Q.StatementOfPlan<P> extends "select"
    ? [Q.GroupedOfBranch<P>] extends [never]
      ? [keyof Q.AvailableOfPlan<P>] extends [Binding<T>["name"]]
        ? Q.AvailableOfPlan<P>[Binding<T>["name"]] extends {
            readonly _boundTable?: TableBinding<ClauseSource<T>>
          } ? [Orders<P>] extends [never] ? false : CoversKey<T, Orders<P>> : false
        : false
      : false
    : false : never

// A nullable PostgreSQL UNIQUE NULLS NOT DISTINCT key is safe only on
// PostgreSQL. A second, non-null key makes the same order portable again.
type NonNullKey<T extends Table.AnyTable, V> = V extends Scalar.Any
  ? Scalar.NullabilityOf<V> extends "never" ? Key<T, V> : never : never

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
