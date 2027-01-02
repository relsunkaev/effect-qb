import type * as Effect from "effect/Effect"
import type { Pipeable } from "effect/Pipeable"
import type * as Stream from "effect/Stream"
import type { ExactInput, Statement } from "../../statement.js"
import type { BoundQuery, CompiledStatement } from "../compiler.js"
import type { DeterministicPage } from "../query/pagination.js"
import type * as Query from "../query/plan.js"
import type { FlatRow } from "../row-decoder.js"
import type { ExecutionResult, PreparedQuery } from "../executor.js"
import type { Builtin, RefinedError, Result, Transport } from "./outcome.js"
import type { QueryPolicyError, Settings } from "./options.js"

export const Config: unique symbol = Symbol.for("effect-qb/Executor/Config")

interface Contract {
  readonly dialect: string
  readonly error: unknown
  readonly readError: unknown
  readonly context: unknown
  readonly readOnly: boolean
  readonly explain: unknown
  readonly transport: Transport
}

export interface Configurable extends Pipeable {
  readonly [Config]: {
    readonly types?: Contract
    readonly configure: (update: (settings: Settings) => Settings) => Configurable
  }
}

type Plan = Query.Plan.Any

type Accepts<C extends Contract, P extends Plan> = Access<C, P> &
  (C extends { readonly reject: infer Denied } ? [Extract<Query.PlanRequirements<P>, keyof Denied>] extends [never] ? unknown : never : unknown) &
  (C extends { readonly deterministicPagination: true } ? DeterministicPage<P, C["dialect"]> : unknown) & (
  C extends { readonly mutationFilter: true }
    ? [Query.UnfilteredMutation<P> | Extract<Query.PlanRequirements<P>, { readonly unfilteredMutation: true }>] extends [never]
      ? unknown : never
    : unknown
)

type Access<C extends Contract, P extends Plan> = C["readOnly"] extends true
  ? Exclude<Query.CapabilitiesOfPlan<P>, "read"> extends never ? unknown : never
  : C extends { readonly transaction: "active" }
    ? Extract<Query.CapabilitiesOfPlan<P>, "transaction" | "opaque"> extends never
      ? C["dialect"] extends "mysql"
        // MySQL DDL and TRUNCATE may commit outside the callback's control.
        ? Extract<Query.CapabilitiesOfPlan<P>, "ddl"> | Extract<Query.StatementOfPlan<P>, "truncate"> extends never
          ? unknown : never
        : unknown
      : never
    : C extends { readonly transaction: "outside" }
      ? "locking" extends Query.CapabilitiesOfPlan<P> ? never : unknown
      : unknown

type Compatible<C extends Contract, P extends Plan> =
  Query.DialectCompatiblePlan<P, C["dialect"]> & Accepts<C, P>

type Readable<P extends Plan> =
  Exclude<Query.CapabilitiesOfPlan<P>, "read" | "locking" | "opaque"> extends never ? unknown : never

export type ErrorFor<P extends Plan, ReadError, Error> =
  [Readable<P>] extends [never] ? Error : ReadError

type Failure<C extends Contract, P extends Plan, Input = void, Error = ErrorFor<P, C["readError"], C["error"]>> =
  C extends { readonly preciseErrors: true } ? RefinedError<P, Input, Error> |
    (C["transport"] extends { readonly externalError: infer E } ? E : never) : Error

type Output<C extends Contract, P extends Plan> = Result<C["dialect"], C["transport"], P>

type Bound<C extends Contract, P extends Plan> = [C["explain"]] extends [never] ? never
  : BoundQuery<P, C["dialect"]> & Accepts<C, P>

type Streamable<P extends Plan, Prepared> =
  [Readable<P>] extends [never] ? Omit<Prepared, "stream"> : Prepared

/** A reusable SQL shape, bound independently when each effect or stream runs. */
export interface PreparedStatement<
  Input, Row, Error, Context, Rows extends readonly Row[] = readonly Row[], Output = ExecutionResult<Row>
> {
  execute<const S extends Input>(input: ExactInput<Input, S>): Effect.Effect<Rows, Error, Context>
  executeResult<const S extends Input>(input: ExactInput<Input, S>): Effect.Effect<Output, Error, Context>
  stream<const S extends Input>(input: ExactInput<Input, S>): Stream.Stream<Row, Error, Context>
}

type Prepared<C extends Contract, P extends Plan, Input = void> = Streamable<P,
  [Input] extends [void]
    ? PreparedQuery<Query.ResultRow<P>, Failure<C, P>, C["context"], Query.ResultRows<P>, Output<C, P>>
    : PreparedStatement<Input, Query.ResultRow<P>, Failure<C, P, Input>, C["context"], Query.ResultRows<P>, Output<C, P>>
>

interface Operations<C extends Contract> extends Configurable {
  readonly [Config]: { readonly configure: Configurable[typeof Config]["configure"]; readonly types?: C }
  readonly dialect: C["dialect"]
  readonly streaming: C["transport"]["streaming"]
  execute<P extends Plan>(query: Bound<C, P>): Effect.Effect<Query.ResultRows<P>, Failure<C, P>, C["context"]>
  execute<P extends Plan>(plan: Compatible<C, P>): Effect.Effect<Query.ResultRows<P>, Failure<C, P>, C["context"]>
  executeResult<P extends Plan>(query: Bound<C, P>): Effect.Effect<Output<C, P>, Failure<C, P>, C["context"]>
  executeResult<P extends Plan>(plan: Compatible<C, P>): Effect.Effect<Output<C, P>, Failure<C, P>, C["context"]>
  prepare<Input, P extends Plan>(
    statement: [C["explain"]] extends [never] ? never
      : (Statement<Input, P> | CompiledStatement<Input, P, C["dialect"]>) & { readonly plan: Compatible<C, P> }
  ): Prepared<C, P, Input>
  prepare<P extends Plan>(query: Bound<C, P>): Prepared<C, P>
  prepare<P extends Plan>(plan: Compatible<C, P>): Prepared<C, P>
  stream<P extends Plan>(query: Bound<C, P> & Readable<P>): Stream.Stream<Query.ResultRow<P>, Failure<C, P>, C["context"]>
  stream<P extends Plan>(plan: Compatible<C, P> & Readable<P>): Stream.Stream<Query.ResultRow<P>, Failure<C, P>, C["context"]>
}

interface Explain<C extends Contract> {
  explain<P extends Plan>(
    plan: Bound<C, P> & Readable<P>,
    ...options: C["explain"] extends undefined ? [] : [options?: C["explain"]]
  ): Effect.Effect<ReadonlyArray<FlatRow>, Failure<C, P>, C["context"]>
  explain<P extends Plan>(
    plan: Compatible<C, P> & Readable<P>,
    ...options: C["explain"] extends undefined ? [] : [options?: C["explain"]]
  ): Effect.Effect<ReadonlyArray<FlatRow>, Failure<C, P>, C["context"]>
}

type Api<C extends Contract> = Operations<C> & ([C["explain"]] extends [never] ? {} : Explain<C>)

/** Executors keep their driver context and narrow failures for read-only plans. */
export type Executor<
  Dialect extends string = string,
  Error = never,
  Context = never,
  ReadError = Error,
  ExplainOptions = never,
  T extends Transport = Transport
> = Api<{
  readonly dialect: Dialect
  readonly error: Error
  readonly readError: ReadError
  readonly context: Context
  readonly readOnly: false
  readonly explain: ExplainOptions
  readonly transport: T
}>

type Restricted<C extends Contract, ReadOnly extends boolean, R = C["context"]> = {
  readonly dialect: C["dialect"]
  readonly error: C["error"] | QueryPolicyError
  readonly readError: C["readError"] | QueryPolicyError
  readonly context: R
  readonly readOnly: ReadOnly extends true ? true : C["readOnly"]
  readonly explain: C["explain"]
  readonly transport: C["transport"]
} & Pick<C, Extract<"reject" | "mutationFilter" | "deterministicPagination" | "preciseErrors", keyof C>>

type ContractOf<E extends Configurable> = NonNullable<E[typeof Config]["types"]>

export type Guarded<E extends Configurable, ReadOnly extends boolean = false, Filter extends boolean = false, Page extends boolean = false, Denied extends string = never> =
  Api<Restricted<ContractOf<E>, ReadOnly> & Pick<ContractOf<E>, Extract<"transaction", keyof ContractOf<E>>> &
    (Filter extends true ? { readonly mutationFilter: true } : {}) &
    (Page extends true ? { readonly deterministicPagination: true } : {}) &
    ([Denied] extends [never] ? {} : { readonly reject: Record<Denied, true> })>

export type WithoutLocks<E extends Configurable> =
  Api<Restricted<ContractOf<E>, false> & { readonly transaction: "outside" }>

// Scoped handles always use the built-in adapter. A nonstandard connection
// may not implement the native cursor used by the PostgreSQL adapter.
type TransactionTransport<D extends string> = Builtin<
  D extends "postgres" ? "transaction-cursor" | "driver"
  : D extends "mysql" ? "incremental" | "driver"
  : "buffered"
>

export type TransactionOperations<E extends Configurable, R, ReadOnly extends boolean> =
  Omit<Operations<Omit<Restricted<ContractOf<E>, ReadOnly, R>, "transport"> & {
    readonly transaction: "active"
    readonly transport: TransactionTransport<ContractOf<E>["dialect"]>
  }>, keyof Configurable>

/** Opt into path- and input-sensitive diagnostics without changing execution. */
export type Precise<E extends Configurable> = Api<ContractOf<E> &
  (Transport extends ContractOf<E>["transport"] ? {} : { readonly preciseErrors: true })>

export const preciseErrors = <E extends Configurable>(executor: E): NoInfer<Precise<E>> =>
  executor as unknown as Precise<E>
