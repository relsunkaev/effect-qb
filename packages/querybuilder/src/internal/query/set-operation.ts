import { branchDescriptor, type BranchConstraint, type Representation } from "../coercion/branch.js"
import type { Presence } from "../presence.js"
import { flattenSelection } from "../projections.js"
import * as Expression from "../scalar.js"
import type { BranchDbType } from "./dsl-expression-types.js"
import type * as Query from "./plan.js"
import * as Ast from "./ast.js"

// Object.keys uses strings, including for numeric property declarations.
type Keys<S> = `${Extract<keyof S, string | number>}`
type Key<S, K> = K extends keyof S ? K
  : K extends number ? keyof S & `${K}`
  : K extends `${infer N extends number}` ? keyof S & N : never
type PresenceBit<Value> = Value extends Presence ? true : false

// Compare paths, including hidden presence bits. Distribute over both
// operands: a conditional selection must be safe whichever arm is chosen.
export type SetIssue<L, R, Dialect extends string> =
  0 extends (1 & L) | (1 & R) ? never
  : L extends Expression.Any ? R extends Expression.Any
    ? PresenceBit<L> extends PresenceBit<R>
      ? unknown extends BranchConstraint<L | R, Dialect> ? never : "type"
      : "presence"
    : "path"
  : R extends Expression.Any ? "path"
  : L extends object ? R extends object
    ? string extends Keys<L> | Keys<R> ? never
      : [Keys<L>, Keys<R>] extends [Keys<R>, Keys<L>]
        ? { [K in Keys<L> & Keys<R>]-?: SetIssue<L[Key<L, K>], R[Key<R, K>], Dialect> }[Keys<L> & Keys<R>]
        : "path"
    : "path"
  : "path"

// A compound SELECT has a single SQL descriptor per output position.
// Application rows remain the union of whole arms in SetProjectionFacts.
type SetColumn<L extends Expression.Any, R extends Expression.Any, Db extends Expression.DbType.Any = BranchDbType<L | R>> =
  [Expression.DbTypeOf<L>] extends [Db] ? L
    : Expression.Scalar<Expression.RuntimeOf<L | R>, Db, Expression.NullabilityOf<L | R>, Query.DialectOf<L | R>>

export type SetSelection<L, R> =
  L extends Expression.Any ? R extends Expression.Any ? SetColumn<L, R> : L
  : { readonly [K in keyof L]: [Key<R, K>] extends [never] ? L[K] : SetSelection<L[K], R[Key<R, K>]> }

// A real change of wire representation invalidates the old codec. Preserve
// literal and branded values for same-representation promotions such as int4
// to float8. Distributing over rows keeps unrelated fields correlated.
export type SetRow<Row, Source, Result> = [Source] extends [Result] ? Row :
  Source extends Expression.Any ? Result extends Expression.Any
    ? Representation<Expression.DbTypeOf<Source>> extends Representation<Expression.DbTypeOf<Result>> ? Row
      : Row extends null ? null : Expression.RuntimeOfDbType<Expression.DbTypeOf<Result>>
    : Row
  : Row extends object ? {
      [K in keyof Row]: K extends keyof Source ? SetRow<Row[K], Source[K], Result[Key<Result, K>]> : Row[K]
    } : Row

type Count = 0 | 1 | "many"
type DistinctCount<N> = N extends "many" ? 1 | "many" : N

// "many" means two or more. An empty EXCEPT operand can still cause
// duplicate removal; EXCEPT ALL instead subtracts at most its row count.
export type SetCount<L extends Count, R extends Count, Kind extends Ast.SetOperatorKind, All extends boolean> =
  Kind extends "union"
    ? L extends 0 ? All extends true ? R : DistinctCount<R>
      : R extends 0 ? All extends true ? L : DistinctCount<L>
      : All extends true ? "many" : 1 | "many"
    : Kind extends "intersect"
      ? L extends 0 ? 0 : R extends 0 ? 0 : L extends 1 ? 0 | 1 : R extends 1 ? 0 | 1 : Count
      : L extends 0 ? 0 : R extends 0 ? All extends true ? L : DistinctCount<L>
        : L extends 1 ? 0 | 1 : R extends 1 ? All extends true ? 1 | "many" : Count : Count

// PostgreSQL resolves set operators pairwise. When either operand is
// another set, its visible type can differ from that of its first SELECT.
const columns = (plan: Query.Plan.Any) => {
  const ast = plan[Ast.TypeId]
  const fields = flattenSelection(ast.select)
  // The last operation already computed these types. Rebuilding the
  // codecs of all preceding operands here would repeatedly walk the chain.
  const types = ast.setOperations?.at(-1)?.types
  if (!types) return fields
  return fields.map((field, i) => {
    const state = field.expression[Expression.TypeId]
    const dbType = types[i]!
    if (dbType === state.dbType) return field
    return { ...field, expression: { ...field.expression, [Expression.TypeId]: { ...state, dbType } } }
  })
}

const mismatchedPaths = (): never => {
  throw new TypeError("Set operation operands must select matching paths")
}

export const setLayout = (left: Query.Plan.Any, right: Query.Plan.Any, dialect: string) => {
  const expected = columns(left)
  const actual = columns(right)
  if (expected.length !== actual.length) return mismatchedPaths()
  const positions = new Map(actual.map(({ path }, i) => [JSON.stringify(path), i]))
  const order: number[] = []
  const types = expected.map(({ path, presence, expression }) => {
    const i = positions.get(JSON.stringify(path))
    if (i === undefined || actual[i]!.presence !== presence) return mismatchedPaths()
    order.push(i)
    return branchDescriptor([expression, actual[i]!.expression], dialect) ?? expression[Expression.TypeId].dbType
  })
  return { types, order: order.some((i, position) => i !== position) ? order : undefined }
}
