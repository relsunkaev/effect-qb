import type { WhereClause } from "./query/ast.js"
import { sameColumnNames } from "./casing.js"
import { BoundColumnTypeId } from "./column-state.js"
import type * as Ast from "./expression-ast.js"
import type { ConflictArbitersOf, IsUnion } from "./query/dsl-source-types.js"
import { expressionNode } from "./query/visitor.js"
import * as Scalar from "./scalar.js"
import * as Table from "./table-state.js"
import { compatibleForeignKeyTypes, type ReferenceStorage } from "./table-options.js"

type State<T extends Table.AnyTable> = T[typeof Table.TypeId]
type Fields<T extends Table.AnyTable> = State<T>["fields"]
type Nullable<T extends Table.AnyTable, K extends string> = Fields<T>[K]["metadata"]["nullable"]

// Test one candidate at a time. A prefix of a composite key is insufficient.
// SQL '=' cannot match NULL, but a nullable UNIQUE key can still tie in ORDER BY.
type Covered<T extends Table.AnyTable, Key, Columns, CheckNullTies> =
  Key extends { readonly customEquality: true } | { readonly predicate: unknown } ? never :
  Key extends Table.ConflictArbiter<infer Parts, "unconditional">
    ? [Parts] extends [never] ? never
      : string extends Parts[number] ? never
      : [Parts[number]] extends [Columns]
        ? true extends CheckNullTies
          ? Key extends { readonly nullsNotDistinct: true } ? true : Nullable<T, Parts[number]> extends false ? true : never
          : true
        : never
    : never

export type CoversKey<Keys, Columns, T extends Table.AnyTable = never, CheckNullTies extends boolean = false> =
  string extends Columns ? false : true extends Covered<T, Keys, Columns, CheckNullTies> ? true : false

export type HasImmediateKey<T extends Table.AnyTable, Columns extends string, CheckNullTies extends boolean = false> =
  T extends unknown ? CoversKey<ConflictArbitersOf<Table.AnyTable, T>, Columns, T, CheckNullTies> : never

export const hasImmediateKey = (
  table: Table.AnyTable, columns: Iterable<string>, checkNullTies = false
): boolean => {
  const names = new Set(columns)
  const { fields, conflictArbiters } = table[Table.TypeId]
  return conflictArbiters.some(key => key.scope === "unconditional" && !key.customEquality && key.columns.length > 0 &&
    key.columns.every(name => names.has(name) && (!checkNullTies || key.nullsNotDistinct || fields[name]?.metadata.nullable === false)))
}

type Identity = { readonly name: string; readonly baseName: string; readonly schemaName: string | undefined }
type Bound<T extends Identity, Key extends string = string> = {
  readonly [BoundColumnTypeId]: {
    readonly tableName: T["name"]
    readonly baseTableName: T["baseName"]
    readonly schemaName?: T["schemaName"]
    readonly columnName: Key
  }
}

type Pair = readonly [local: string, target: string]
type RemoteName<To, R> = To extends Table.AnyTable
  ? R extends Bound<State<To>, infer Key> ? Key : never
  : To extends Identity & { readonly keys: unknown } ? R extends Bound<To, infer Key> ? Key : never
  : To extends { readonly name: infer Name extends string }
    ? R extends { readonly [Ast.TypeId]: Ast.ColumnNode<Name, infer Key> & { readonly projected: unknown } } ? Key : never
    : never

type Storage<C> = C extends Scalar.Any ? ReferenceStorage<Scalar.DbTypeOf<C>> : never
type Equality<From extends Table.AnyTable, To, L, R, Target extends string = RemoteName<To, R>> =
  [L] extends [Bound<State<From>, infer Local>]
    ? [Target] extends [never] ? never
      : string extends Local | Target ? never
      : true extends IsUnion<Local> | IsUnion<Target> ? never
      : [Storage<L>] extends [Storage<R>] ? readonly [Local, Target] : never
    : never

// Conjunctions add equalities. Never pool keys from alternatives, OR, casts,
// null-safe comparisons or arbitrary expressions on the unique column.
type PredicatePair<From extends Table.AnyTable, To, L, R,
  P = Equality<From, To, L, R> | Equality<From, To, R, L>> =
  true extends IsUnion<L> | IsUnion<R> ? undefined : [P] extends [never] ? false : P

// false denotes an extra filter. undefined denotes a dynamic operand.
type Pairs<From extends Table.AnyTable, To, P> =
  true extends IsUnion<P> ? undefined :
  P extends { readonly [Ast.TypeId]: Ast.BinaryNode<"eq", infer L, infer R> }
    ? PredicatePair<From, To, L, R>
    : P extends { readonly [Ast.TypeId]: Ast.VariadicNode<"and", infer Terms> }
      ? number extends Terms["length"] ? undefined
        : { [I in keyof Terms]: Pairs<From, To, Terms[I]> }[number]
      : false

export type EqualityColumns<From extends Table.AnyTable, To, On> =
  Extract<Pairs<From, To, On>, Pair>[1]

export type MatchesKey<From extends Table.AnyTable, To extends Table.AnyTable, On> =
  From extends unknown ? To extends unknown ? On extends unknown
    ? HasImmediateKey<To, EqualityColumns<From, To, On>> : never : never : never

type RefColumn<To extends Table.AnyTable, K extends string> = {
  readonly [BoundColumnTypeId]: {
    readonly baseTableName: State<To>["baseName"]
    readonly schemaName?: State<To>["schemaName"]
    readonly columnName: K
  }
}

type InlineReference<From extends Table.AnyTable, To extends Table.AnyTable, P extends Pair> =
  Fields<From>[P[0]]["metadata"] extends { readonly nullable: false; readonly references: infer Ref }
    ? Ref extends { readonly target: () => infer Target }
      ? Ref extends { readonly deferrable: true } ? false
        : true extends Ref[keyof Ref & "deferrable"] ? boolean
        : Target extends RefColumn<To, P[1]> ? true : false
      : false
    : false

// Class declarations retain the selector tuple. Compare *pairs*, not just
// the two sets of fields: swapping the referenced columns may lose a match.
type ExactReference<To extends Table.AnyTable, P, Spec> = Spec extends {
  readonly kind: "foreignKey"
  readonly columns: infer Local extends readonly string[]
  readonly references: () => { readonly targetColumns?: infer Target extends readonly unknown[] }
} ? true extends Spec[keyof Spec & "deferrable"] ? false
    : false extends Spec[keyof Spec & "validated"] ? false
    : { [I in keyof Local]: I extends keyof Target
        ? Target[I] extends RefColumn<To, infer Key> ? readonly [Local[I], Key] : false : false
      }[number] extends infer Declared
      ? [P, Declared] extends [Declared, P] ? true : false
      : false
  : false

type CompositeMatch<From extends Table.AnyTable, To extends Table.AnyTable, P> =
  From extends { readonly [Table.options]: infer Options extends Table.DeclaredTableOptions }
    ? number extends Options["length"] ? boolean
      : true extends { [I in keyof Options]: [ExactReference<To, P, Options[I]["option"]>] extends [true] ? true : false }[number] ? true : boolean
    : boolean

// Piped tables erase FK pairs. Keep existence open until runtime, but
// reject totality for a known filter or nullable link.
type Total<From extends Table.AnyTable, To extends Table.AnyTable, Evidence, P extends Pair = Extract<Evidence, Pair>> =
  false extends Evidence ? false :
  undefined extends Evidence ? boolean :
  true extends Nullable<From, P[0]> ? false :
  true extends IsUnion<P> ? CompositeMatch<From, To, P> : InlineReference<From, To, P>

export type RequiredMatch<From extends Table.AnyTable, To extends Table.AnyTable, On> =
  From extends unknown ? To extends unknown ? On extends unknown
    ? Total<From, To, Pairs<From, To, On>>
    : never : never : never

export const boundColumnName = (table: Table.AnyTable, value: Scalar.Any): string | undefined => {
  const node = expressionNode(value)
  const state = table[Table.TypeId]
  if (node.kind !== "column" || !(BoundColumnTypeId in value) || state.name !== node.tableName ||
    state.baseName !== node.baseTableName || state.schemaName !== node.schemaName ||
    !Object.hasOwn(state.fields, node.columnName) || !sameColumnNames(node, state)) return
  return node.columnName
}

const matchesLiteral = (db: Scalar.DbType.Any, value: unknown) => {
  if (db.family === "text" || db.family === "uuid") return typeof value === "string"
  if (db.family === "boolean") return typeof value === "boolean"
  return typeof value === "number" && ["int", "smallint", "int2", "int4"].includes(db.kind)
}

export const keyLookup = (table: Table.AnyTable, where: readonly WhereClause[]): boolean => {
  const columns = new Set<string>()
  const equality = (column: Scalar.Any, value: Scalar.Any) => {
    const name = boundColumnName(table, column)
    if (name === undefined) return
    const db = column[Scalar.TypeId].dbType
    const node = expressionNode(value)
    if (node.kind === "literal" && matchesLiteral(db, node.value) ||
      node.kind === "parameter" && compatibleForeignKeyTypes(db, value[Scalar.TypeId].dbType)) columns.add(name)
  }
  const inspect = (predicate: Scalar.Any) => {
    const node = expressionNode(predicate)
    if (node.kind === "and") node.values.forEach(inspect)
    if (node.kind !== "eq") return
    equality(node.left, node.right)
    equality(node.right, node.left)
  }
  for (const filter of where) inspect(filter.predicate)
  return hasImmediateKey(table, columns)
}

type Input = Table.AnyTable | { readonly name: string }

const collect = (from: Table.AnyTable, to: Input, on: Scalar.Any, pairs: Pair[]): boolean => {
  const node = expressionNode(on)
  if (node.kind === "and") {
    let all = true
    for (const term of node.values) if (!collect(from, to, term, pairs)) all = false
    return all
  }
  if (node.kind !== "eq") return false
  const left = boundColumnName(from, node.left)
  const local = left ?? boundColumnName(from, node.right)
  if (local === undefined) return false
  const remote = left === undefined ? node.left : node.right
  const column = expressionNode(remote)
  const target = Table.TypeId in to ? boundColumnName(to, remote)
    : column.kind === "column" && column.tableName === to.name && !(BoundColumnTypeId in remote) ? column.columnName : undefined
  if (target === undefined || !compatibleForeignKeyTypes(
    node.left[Scalar.TypeId].dbType, node.right[Scalar.TypeId].dbType
  )) return false
  if (!pairs.some(pair => pair[0] === local && pair[1] === target)) pairs.push([local, target])
  return true
}

const requiredMatch = (from: Table.AnyTable, to: Table.AnyTable, pairs: Pair[]): boolean => {
  if (pairs.some(([name]) => from[Table.TypeId].fields[name]!.metadata.nullable)) return false
  const { baseName, schemaName } = to[Table.TypeId]
  if (pairs.length === 1) {
    const [local, target] = pairs[0]!
    const ref = from[Table.TypeId].fields[local]!.metadata.references
    if (!ref || ref.deferrable) return false
    const column = ref.target()[BoundColumnTypeId]
    if (column.baseTableName !== baseName || column.schemaName !== schemaName || column.columnName !== target) return false
    if (!sameColumnNames(column, to[Table.TypeId])) throw new Error("The referenced key uses different physical names")
    return true
  }
  return from[Table.OptionsSymbol].some(option => {
    if (option.kind !== "foreignKey" || option.deferrable || option.validated === false ||
      option.columns.length !== pairs.length || !option.columns.every(name => pairs.some(pair => pair[0] === name))) return false
    const ref = option.references()
    if (ref.tableName !== baseName || ref.schemaName !== schemaName ||
      !option.columns.every((name, i) => pairs.some(([local, target]) => local === name && target === ref.columns[i]))) {
      return false
    }
    if (!pairs.every(([, columnName]) => sameColumnNames({
      baseTableName: ref.tableName, schemaName, columnName, casing: ref.casing
    }, to[Table.TypeId]))) throw new Error("The referenced key uses different physical names")
    return true
  })
}

/** A uniqueness-only check must not resolve lazy foreign keys. */
export const keyMatch = (from: Table.AnyTable, to: Table.AnyTable, on: Scalar.Any): "required" | "optional" | undefined => {
  const pairs: Pair[] = []
  const unfiltered = collect(from, to, on, pairs)
  if (!hasImmediateKey(to, pairs.map(pair => pair[1]))) return
  return unfiltered && requiredMatch(from, to, pairs) ? "required" : "optional"
}

export const equalityColumns = (from: Table.AnyTable, to: Input, predicates: readonly Scalar.Any[]): Set<string> => {
  const pairs: Pair[] = []
  for (const term of predicates) collect(from, to, term, pairs)
  return new Set(pairs.map(pair => pair[1]))
}

export const matchesKey = (from: Table.AnyTable, to: Table.AnyTable, predicates: readonly Scalar.Any[]): boolean =>
  hasImmediateKey(to, equalityColumns(from, to, predicates))
