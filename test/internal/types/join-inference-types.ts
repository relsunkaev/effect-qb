import { Column, Query, Table } from "effect-qb"
import type * as Ast from "#internal/expression-ast.js"
import type { EmptyFacts } from "#internal/predicate/analysis.js"
import type { UnknownAtom } from "#internal/predicate/atom.js"
import type { AtomFormula, FalseFormula, TrueFormula } from "#internal/predicate/formula.js"
import type { FormulaOfPredicate } from "#internal/predicate/normalize.js"
import type * as Scalar from "#internal/scalar.js"
import type { ColumnKey, PredicateKeyOfAst } from "#internal/predicate/key.js"
import type { EffectiveAvailable, ExpressionRequirements, ExtractDialect, ExtractRequired } from "#internal/query/plan-types.js"
import type { ClauseSource, ClauseTableTypeId } from "#internal/query/dsl-source-types.js"
import type { RowSet, Source } from "#internal/row-set.js"
import type * as SchemaTable from "#internal/table.js"

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

type Predicate<Node> = FormulaOfPredicate<Scalar.Any & { readonly [Ast.TypeId]: Node }>
type Predicates = [
  Assert<Same<Predicate<any>, AtomFormula<UnknownAtom<"literal:non-boolean">>>>,
  Assert<Same<Predicate<never>, AtomFormula<UnknownAtom<"literal:non-boolean">>>>,
  Assert<Same<Predicate<Ast.LiteralNode<true> | Ast.LiteralNode<false>>, TrueFormula | FalseFormula>>
]

type Keys = [
  Assert<Same<ColumnKey<any, "id">, ColumnKey<string, "id">>>,
  Assert<Same<ColumnKey<"table", any>, ColumnKey<"table", string>>>,
  Assert<Same<PredicateKeyOfAst<never>, ColumnKey<string, string>>>,
  Assert<Same<PredicateKeyOfAst<any>, ColumnKey<string, string>>>,
  Assert<Same<PredicateKeyOfAst<Ast.ColumnNode<"a.b", "c\\d">>, "a\\.b.c\\\\d">>,
  Assert<Same<PredicateKeyOfAst<Ast.ColumnNode<"a" | "b", "x" | "y">>, "a.x" | "a.y" | "b.x" | "b.y">>,
  Assert<Same<ExpressionRequirements<{ readonly [Ast.TypeId]: Ast.Any }>, never>>
]

// Erasing table metadata must not erase a known row selection.
type Fields = { readonly id: string }
type Erased = RowSet<Fields, never, {}, "standard"> & { readonly [SchemaTable.TypeId]: any }
type Bound = Extract<ClauseSource<Erased>, { readonly [ClauseTableTypeId]: unknown }>
type KeepSelection = Assert<Same<Bound[typeof SchemaTable.TypeId]["columns"], Fields>>

type Scope = EffectiveAvailable<{
  a: Source<"a", "required", TrueFormula>
  b: Source<"b", "optional", TrueFormula>
}, TrueFormula, EmptyFacts>
type ModeOf<S> = S extends Source<infer N, infer Mode, infer F, infer W, infer B> ? Mode : never
type Modes = [
  Assert<Same<Scope["a"]["mode"], "required">>,
  Assert<Same<Scope["b"]["mode"], "optional">>,
  Assert<Same<ModeOf<Scope["a"]>, "required">>,
  Assert<Same<ModeOf<Scope["b"]>, "optional">>
]

const a = Table.make("a", { id: Column.int() })
const b = Table.make("b", { id: Column.int() })
declare const conditional: boolean
const join = conditional ? Query.leftJoin(b, Query.eq(a.id, b.id)) : Query.leftJoin(b, true)
const selected = Query.select({ x: a.id, y: b.id }).pipe(Query.from(a), join)
const matched = selected.pipe(Query.where(Query.isNotNull(b.id)))
type Rows = [
  Assert<Same<Query.ResultRow<typeof selected>, { readonly x: number; readonly y: number | null }>>,
  Assert<Same<Query.ResultRow<typeof matched>, { readonly x: number; readonly y: number }>>
]

const accounts = Table.alias(Table.make("users", { id: Column.int().pipe(Column.brand.as("Account")) }), "u")
const users = Table.alias(Table.make("users", { id: Column.int() }), "u")
const masked = users.id.pipe(Column.brand.as("Account"))
const query = Query.select({ id: accounts.id }).pipe(Query.from(accounts))
// @ts-expect-error a brand applied after binding cannot replace the original column contract
query.pipe(Query.where(Query.isNotNull(masked)))
// @ts-expect-error the same check applies when filtering for missing values
query.pipe(Query.where(Query.isNull(masked)))

// A single expression can carry alternative nodes after widening.
const different = Table.make("a", { id: Column.real() })
type Alternative = typeof different.id | typeof b.id
const mixed: { [K in keyof Alternative]: Alternative[K] } = conditional ? different.id : b.id
const joined = Query.select({ id: a.id }).pipe(Query.from(a), Query.crossJoin(b))
// @ts-expect-error one branch refers to an incompatible definition of a.id
joined.pipe(Query.where(Query.isNotNull(mixed)))

type Known = Scalar.Scalar<number, Scalar.DbType.Any, "never", "postgres", "scalar", "known">
type ProjectionChecks = [
  Assert<Same<ExtractRequired<{ known: Known; other: any }>, any>>,
  Assert<Same<ExtractRequired<{ known: Known; other: unknown }>, "known">>,
  Assert<Same<ExtractDialect<{ known: Known; other: unknown }>, "postgres">>,
  Assert<Same<ExtractRequired<{ nested: { known?: Known } }>, "known">>
]
