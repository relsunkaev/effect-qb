import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import { toCompileError, type CompileError } from "../internal/compiler.js"
import type * as Ast from "../internal/expression-ast.js"
import type { ParameterMarker, Unbound } from "../internal/parameter.js"
import type { ReturningSelection, ReturningShape } from "../internal/query/dsl-selection-types.js"
import type {
  ActionConstraint, ConflictDialect, ConflictRequired, InsertColumnIssue, UpdateValuesNonEmptyConstraint, ValidateConflictColumnInput
} from "../internal/query/dsl-source-types.js"
import type * as Plan from "../internal/query/plan.js"
import { assertInsertColumn, readMutationRow } from "../internal/query/mutations.js"
import type { UnsupportedFeatures } from "../internal/query/requirements.js"
import { visitQuery } from "../internal/query/visitor.js"
import { decodeRows, type RowDecodeError } from "../internal/row-decoder.js"
import type * as Scalar from "../internal/scalar.js"
import * as Table from "../internal/table-state.js"
import { onConflict as conflictAction, returning as projection } from "../standard/internal/dsl.js"
import {
  parameterLimit, writeRows, type BulkInsertError, type BulkRows, type CheckedInsertOptions,
  type InsertManyOptions, type InsertRow, type TargetTable
} from "./bulk-insert.js"
import type { DuplicateKeyCheck } from "./internal/duplicate-keys.js"
import { duplicateKeyCheck } from "../internal/query/conflict-keys.js"
import type { PostgresDriverError } from "./errors/index.js"
import { withNormalizedTransaction } from "./transaction.js"

type Columns = string | readonly [string, ...string[]]
type Update<T extends TargetTable> = Plan.MutationInputOf<Table.UpdateOf<T>>
type InvalidFeature = UnsupportedFeatures<"postgres"> | typeof Unbound | ParameterMarker
type Valid<Issues> = [Issues] extends [never] ? unknown : never
type OutOfScope<T extends TargetTable, Sources> = T extends unknown ? Exclude<Sources, Plan.SourceNameOf<T>> : never
type InvalidTarget<T extends TargetTable, C extends Columns> = T extends unknown
  ? C extends ValidateConflictColumnInput<TargetTable, T, C, false> ? never : C : never

// Names alone cannot distinguish same-named tables in different schemas.
// Check direct references against the target and let subqueries bind their own
// columns. EXCLUDED still refers to the insert target across those boundaries.
type Child<P> = P extends readonly (infer Item)[]
  ? Item extends Ast.CaseBranchNode ? Item["when"] | Item["then"]
    : Item extends Ast.JsonBuildObjectEntryNode ? Item["value"] : Item
  : P
type ClauseExpressions<C> = C extends unknown ? C[Extract<keyof C, "correlatedClause" | "having" | "orderBy" | "distinctOn">] : never
type NestedReferences<T, S, Local> = 0 extends (1 & S) ? never
  : S extends Scalar.Any ? ReferenceIssue<T, S, Local>
  : S extends Record<string, unknown> ? NestedReferences<T, S[keyof S], Local> : never
type ReferenceIssue<T, E, Local = never> = 0 extends (1 & E) ? never
  : E extends Scalar.Any & { readonly [Ast.TypeId]: infer N }
    ? N extends Ast.ColumnNode ? N["tableName"] extends Local ? never : InsertColumnIssue<T, E, N>
      : N extends Ast.ExcludedNode ? InsertColumnIssue<T, E, N>
      : N extends Ast.LiteralNode ? never
      : ReferenceIssue<T, Child<N[keyof N]>, Local>
        | (N extends { readonly plan: infer P extends Plan.Plan.Any }
            ? Plan.BindingIssues<P>
              | NestedReferences<T, Plan.SelectionOfPlan<P> | ClauseExpressions<Plan.PlanRequirements<P>>, Local | Plan.ScopedNamesOfPlan<P>>
            : never)
    : never

type AssignmentIssue<T, U> = U extends Scalar.Any
  ? ReferenceIssue<T, U> | Exclude<Scalar.KindOf<U>, "scalar">
  : never

type ReturningIssue<T, S> = 0 extends (1 & S) ? never : S extends Scalar.Any
  ? AssignmentIssue<T, S>
  : S extends Record<string, unknown> ? ReturningIssue<T, S[keyof S]> : never

type ConflictTarget<T extends TargetTable, C extends Columns> = {
  readonly target: C & Valid<InvalidTarget<T, C>>
}

type Conflict<T extends TargetTable, C extends Columns, U extends Update<T>> = ConflictTarget<T, C> & {
  readonly update?: U & ActionConstraint<"update", T, U> & UpdateValuesNonEmptyConstraint<U> & Valid<
    | OutOfScope<T, ConflictRequired<{ update: U }, C>>
    | Exclude<ConflictDialect<{ update: U }, C>, "postgres" | "standard">
    | Extract<Plan.MutationRequirements<U, T>, InvalidFeature>
    | (U extends unknown ? AssignmentIssue<T, U[keyof U]> : never)
  >
}

type Returning<T extends TargetTable, Input extends object, S extends Plan.SelectionShape = ReturningShape<Input>> = {
  readonly returning: ReturningSelection<Input> & Valid<
    | OutOfScope<T, Plan.ExtractRequired<S>>
    | Exclude<Plan.ExtractDialect<S>, "postgres" | "standard">
    | Extract<Plan.SelectionRequirements<S>, InvalidFeature | { readonly excluded: unknown }>
    | ReturningIssue<T, S>
  >
}

type Write = Effect.Effect<void, BulkInsertError | PostgresDriverError, SqlClient.SqlClient>
type Returned<T extends TargetTable, Input extends object, S extends Plan.SelectionShape = ReturningShape<Input>> = Effect.Effect<
  readonly Plan.OutputOfSelection<S, Plan.AddAvailable<{}, Plan.SourceNameOf<T>>>[],
  BulkInsertError | PostgresDriverError | RowDecodeError | CompileError, SqlClient.SqlClient
>

interface Options extends InsertManyOptions {
  readonly returning?: Plan.SelectionShape
}

interface ConflictOptions {
  readonly checkDuplicateKeys?: boolean
  readonly target: Columns
  readonly update?: Record<string, unknown>
}

// Once the public types have checked each row and action, build ordinary INSERT plans.
const onConflict = conflictAction as (target: Columns, options: Pick<ConflictOptions, "update">) => (plan: Plan.Plan.Any) => Plan.Plan.Any
const returning = projection as (selection: Plan.SelectionShape) => (plan: Plan.Plan.Any) => Plan.Plan.Any

const snapshotConflict = (table: TargetTable, { target, update, checkDuplicateKeys }: ConflictOptions) => {
  const columns = typeof target === "string" ? target : [...target] as [string, ...string[]]
  if (update === undefined) return { action: onConflict(columns, {}) }
  if (update === null || typeof update !== "object" || Array.isArray(update)) {
    throw new TypeError("update values must be a record")
  }
  return {
    action: onConflict(columns, { update: readMutationRow(update, Object.keys(table[Table.TypeId].fields)) }),
    duplicateIndex: checkDuplicateKeys ? duplicateKeyCheck(table, {
      kind: "columns", columns: typeof columns === "string" ? [columns] : columns
    }) : undefined
  }
}

const checkReferences = (table: TargetTable, plan: Plan.Plan.Any) => {
  visitQuery(plan, {
    expression(scope, _, node) {
      if (node.kind !== "excluded" && node.kind !== "column") return
      // A subquery may bind the same name to a different local table.
      if (node.kind === "column") {
        for (let local = scope; local.parent; local = local.parent) {
          if (local.aliases.has(node.tableName)) return
        }
      }
      assertInsertColumn(table, node)
    }
  })
}

const write = (
  table: TargetTable, rows: readonly Record<string, unknown>[], options: Options,
  conflict?: () => ReturnType<typeof snapshotConflict>
): Effect.Effect<
  readonly unknown[] | void, BulkInsertError | PostgresDriverError | RowDecodeError | CompileError, SqlClient.SqlClient
> => Effect.gen(function*() {
  const limit = yield* Effect.try({
    try: () => parameterLimit(options),
    catch: (cause): BulkInsertError => ({ _tag: "BulkInsertError", reason: "invalid-parameter-limit", maxParameters: NaN, cause })
  })
  if (typeof limit !== "number") return yield* Effect.fail(limit)
  // A parameter-budget split renders the same action more than once. Read
  // accessors once per execution, including nested RETURNING selections.
  const { action, duplicateIndex, project, output } = yield* Effect.try({
    try: () => {
      const selection = options.returning
      const output: unknown[] | undefined = selection === undefined ? undefined : []
      const snapshot = rows.length ? conflict?.() : undefined
      const project = rows.length && selection !== undefined ? returning(selection) : undefined
      return { action: snapshot?.action, duplicateIndex: snapshot?.duplicateIndex, project, output }
    },
    catch: (cause): BulkInsertError => ({ _tag: "BulkInsertError", reason: "invalid-row", maxParameters: limit, cause })
  })
  if (rows.length === 0) return output
  return yield* withNormalizedTransaction(Effect.gen(function*() {
    let checkScope = project !== undefined || action !== undefined
    yield* writeRows(table, rows, limit, 0, {
      duplicateIndex,
      modify(insert) {
        const plan = action ? action(insert) : insert
        const result = project ? project(plan) : plan
        if (checkScope) {
          checkReferences(table, result)
          checkScope = false
        }
        return result
      },
      ...(output && {
        receive: (plan, query, result) => Effect.try({
          try: () => {
            for (const row of decodeRows(query, plan, result, { rowOffset: output.length })) output.push(row)
          },
          catch: (error) => typeof error === "object" && error !== null && "_tag" in error && error._tag === "RowDecodeError"
            ? error as RowDecodeError : toCompileError(error)
        })
      })
    })
    return output
  }))
})

/** Insert atomically. A RETURNING selection decodes the rows returned by PostgreSQL. */
export function insert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const S extends object,
  const Limit extends number = number, const Check extends boolean = false
>(
  table: T, rows: BulkRows<T, Input>, options: CheckedInsertOptions<T, Input[number], Limit, Check> & Returning<T, S>
): Returned<T, S>
export function insert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[],
  const Limit extends number = number, const Check extends boolean = false
>(
  table: T, rows: BulkRows<T, Input>, options?: CheckedInsertOptions<T, Input[number], Limit, Check> & { readonly returning?: never }
): Write
export function insert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options = {}) {
  return write(table, rows, options)
}

/** Atomically insert or update. Omit update for DO NOTHING. Match returned rows by key, never position. */
// A plain DO NOTHING needs neither the target's update shape nor a projection.
export function upsert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const C extends Columns,
  const Limit extends number = number, const Check extends boolean = false
>(
  table: T, rows: BulkRows<T, Input>,
  options: CheckedInsertOptions<T, Input[number], Limit, Check> & ConflictTarget<T, C> & {
    readonly update?: never
    readonly checkDuplicateKeys?: boolean
    readonly returning?: never
  }
): Write
export function upsert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const C extends Columns,
  const S extends object, const U extends Update<T> = never, const Limit extends number = 65535,
  const Check extends boolean = false, const Duplicates extends boolean = false
>(
  table: T, rows: BulkRows<T, Input>, options: CheckedInsertOptions<T, Input[number], Limit, Check> & Conflict<T, C, U> & Returning<T, S>
    & DuplicateKeyCheck<T, Input, C, U, S, Limit, Duplicates>
): Returned<T, S>
export function upsert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const C extends Columns,
  const U extends Update<T> = never, const Limit extends number = 65535,
  const Check extends boolean = false, const Duplicates extends boolean = false
>(
  table: T, rows: BulkRows<T, Input>,
  options: CheckedInsertOptions<T, Input[number], Limit, Check> & Conflict<T, C, U> & { readonly returning?: never }
    & DuplicateKeyCheck<T, Input, C, U, {}, Limit, Duplicates>
): Write
export function upsert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options & ConflictOptions) {
  return write(table, rows, options, () => snapshotConflict(table, options))
}
