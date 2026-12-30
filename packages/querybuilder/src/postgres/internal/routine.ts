import * as Schema from "effect/Schema"
import type * as Ast from "../../internal/expression-ast.js"
import { postgresParameterType } from "../../internal/datatypes/postgres-type.js"
import { identifier, type Identifier } from "../../internal/fragment.js"
import * as Query from "../../internal/query/plan.js"
import { expressionNode } from "../../internal/query/visitor.js"
import type { AstBackedExpression, MergeAggregationUnion } from "../../internal/query/dsl-expression-types.js"
import { runtimeSchemaForDbType } from "../../internal/runtime/schema.js"
import * as Scalar from "../../internal/scalar.js"
import type { NonEmptyStringInput } from "../../internal/table-options.js"
import { validateIdentifier } from "./schema-identifier.js"

export type PgType = Scalar.DbType.Base<"postgres" | "standard", string>

/** 'propagate' asserts a non-null result exactly when every input is non-null. */
export type ResultNullability = "propagate" | "never" | "maybe"

export interface RoutineOptions<SqlSchema extends string> {
  /** Installed PostgreSQL extension name, for query inspection. */
  readonly extension?: string
  /** Schema in which PostgreSQL resolves the function or operator. */
  readonly schema?: SqlSchema
  /** Assert that this operation cannot write. Omitted routines are opaque to read-only policy. */
  readonly readOnly?: boolean
}

const equivalentKinds = {
  int: ["int4", "integer"],
  integer: ["int", "int4"],
  int4: ["int", "integer"],
  int8: ["bigint"],
  bigint: ["int8"],
  bool: ["boolean"],
  boolean: ["bool"],
  text: ["varchar", "char"],
  real: ["float4"],
  float4: ["real"],
  numeric: ["decimal"],
  decimal: ["numeric"],
  blob: ["bytea"],
  bytea: ["blob"],
  datetime: ["timestamp"],
  timestamp: ["datetime"]
} as const

type Compatible<Kind extends string> =
  | Kind
  | "null"
  | (Kind extends keyof typeof equivalentKinds ? typeof equivalentKinds[Kind][number] : never)

type Argument<Db extends PgType, Aggregate extends boolean> =
  | Scalar.Scalar<
      unknown, Scalar.DbType.Base<"postgres" | "standard", Compatible<Db["kind"]>>,
      Scalar.Nullability, "postgres" | "standard", Aggregate extends true ? "scalar" : Scalar.ScalarKind, string
    >
  | (unknown extends Scalar.RuntimeOfDbType<Db> ? never : Scalar.RuntimeOfDbType<Db>)
  | null

export type Inputs<Parameters extends readonly PgType[], Aggregate extends boolean> = {
  readonly [K in keyof Parameters]: Argument<Parameters[K], Aggregate>
}

type BoundLiteral<Value> = [Value] extends [never] ? never : AstBackedExpression<
  Value, PgType, [Value] extends [null] ? "always" : null extends Value ? "maybe" : "never",
  "postgres", "scalar", never, Ast.LiteralNode<Value>
>

// An argument can be a column or a fallback literal. Preserve both the column's
// dependencies and the nullability of the literal part of the union.
type Expressions<Values extends readonly unknown[]> = {
  readonly [K in keyof Values]: Extract<Values[K], Scalar.Any> | BoundLiteral<Exclude<Values[K], Scalar.Any>>
}

export type RoutineExpression<
  Values extends readonly unknown[],
  Result extends PgType,
  Mode extends ResultNullability,
  Aggregate extends boolean,
  ReadOnly extends boolean = boolean,
  Name extends string = string,
  SqlSchema extends string = string,
  Parameters extends readonly PgType[] = readonly PgType[]
> = AstBackedExpression<
  Scalar.RuntimeOfDbType<Result>,
  Result,
  Mode extends "propagate" ? Query.MergeNullabilityTuple<Expressions<Values>> : Mode,
  "postgres",
  Aggregate extends true ? "aggregate" : MergeAggregationUnion<Expressions<Values>[number]>,
  Query.TupleDependencies<Expressions<Values>>,
  Ast.CustomSqlNode<readonly (Expressions<Values>[number] | Identifier)[]> & {
    readonly dialect: "postgres"
    readonly routineName: Name
    readonly routineSchema: SqlSchema
    readonly readOnly: ReadOnly
    readonly resultNullability: Mode
    readonly aggregateCall: Aggregate
    readonly arguments: Expressions<Values>
    readonly parameterTypes: Parameters
    readonly extension?: string
  }
>

export interface Routine<
  Parameters extends readonly PgType[],
  Result extends PgType,
  Mode extends ResultNullability,
  Aggregate extends boolean,
  ReadOnly extends boolean = boolean,
  Name extends string = string,
  SqlSchema extends string = string
> {
  <const Values extends readonly unknown[]>(
    ...values: Values & Inputs<Parameters, Aggregate>
  ): RoutineExpression<Parameters extends readonly [] ? readonly [] : Values, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema, Parameters>
}

const argument = (value: unknown, dbType: PgType, aggregate: boolean): Scalar.Any => {
  if (value !== null && typeof value === "object" && Scalar.TypeId in value) {
    const expression = value as Scalar.Any
    const state = expression[Scalar.TypeId]
    if (state.dialect !== "standard" && state.dialect !== "postgres") {
      throw new TypeError("Expected a PostgreSQL-compatible argument")
    }
    if (aggregate && state.kind !== "scalar") {
      throw new TypeError("An aggregate argument cannot contain an aggregate or window expression")
    }
    const kind = state.dbType.kind
    const compatible: readonly string[] = Object.hasOwn(equivalentKinds, dbType.kind)
      ? equivalentKinds[dbType.kind as keyof typeof equivalentKinds] : []
    if (kind !== dbType.kind && kind !== "null" && !compatible.includes(kind)) {
      throw new TypeError(`Expected a PostgreSQL ${dbType.kind} argument, received ${kind}`)
    }
    return expression
  }

  const runtimeSchema = runtimeSchemaForDbType(dbType)
  if (value !== null && (!runtimeSchema || !Schema.is(runtimeSchema)(value))) {
    throw new TypeError(`Expected a PostgreSQL ${dbType.kind} value`)
  }
  const state = {
    runtime: value,
    dbType,
    runtimeSchema,
    driverValueMapping: dbType.driverValueMapping,
    dialect: "postgres",
    nullability: value === null ? "always" : "never"
  } as const
  return Query.makeExpression(state, { kind: "literal", value })
}

// Cast untyped literals (including Query.literal) and compatible aliases to
// the declared SQL overload. Keep original arguments for nullability facts.
const typedArgument = (value: Scalar.Any, db: PgType, target: PgType): Scalar.Any => {
  const state = value[Scalar.TypeId]
  if (expressionNode(value).kind !== "literal" && state.dbType.kind === db.kind) return value
  return Query.makeExpression({ ...state, dbType: db }, { kind: "cast", value, target })
}

const castTarget = (db: PgType): PgType => {
  if (db.dialect !== "standard" && db.dialect !== "postgres") throw new TypeError("Expected a PostgreSQL type")
  return { dialect: "postgres", kind: postgresParameterType(db) }
}

export const routine = <
  Parameters extends readonly PgType[], Result extends PgType,
  Mode extends ResultNullability, Aggregate extends boolean, ReadOnly extends boolean, Name extends string,
  SqlSchema extends string
>(
  options: RoutineOptions<SqlSchema> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly },
  routineName: Name,
  parameters: Parameters,
  result: Result,
  aggregate: Aggregate,
  format: (args: readonly Scalar.Any[], schema?: string) => Pick<Ast.CustomSqlNode, "strings" | "values">
): Routine<Parameters, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema> => {
  const signature = parameters.map(db => ({ db, target: castTarget(db) }))
  castTarget(result)
  const { extension, schema, readOnly, nullability: mode = "maybe" } = options
  if (mode !== "maybe" && mode !== "never" && (aggregate || mode !== "propagate")) {
    throw new TypeError("Invalid PostgreSQL result nullability")
  }
  if (extension !== undefined) validateIdentifier(extension)
  if (schema !== undefined) validateIdentifier(schema)
  const runtimeSchema = runtimeSchemaForDbType(result)

  const invoke = (...values: readonly unknown[]): Scalar.Any => {
    if (values.length !== signature.length) throw new TypeError(`Expected ${signature.length} arguments`)
    const args = signature.map(({ db }, i) => argument(values[i], db, aggregate))
    return Query.makeExpression({
      runtime: undefined as Scalar.RuntimeOfDbType<Result>,
      dbType: result,
      runtimeSchema,
      driverValueMapping: result.driverValueMapping,
      dialect: "postgres",
      kind: aggregate ? "aggregate" : Query.mergeAggregationManyRuntime(args),
      dependencies: Query.mergeManyDependencies(args),
      nullability: mode === "propagate" ? Query.mergeNullabilityManyRuntime(args) : mode
    }, {
      kind: "customSql",
      dialect: "postgres",
      routineName,
      aggregateCall: aggregate,
      parameterTypes: parameters,
      routineSchema: schema ?? "",
      ...format(signature.map(({ db, target }, i) => typedArgument(args[i]!, db, target)), schema),
      ...(extension === undefined ? {} : { extension }),
      readOnly: readOnly === true,
      resultNullability: mode,
      arguments: args
    })
  }
  return invoke as Routine<Parameters, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema>
}

interface Signature<Name extends string, Parameters extends readonly PgType[], Result extends PgType, SqlSchema extends string>
  extends RoutineOptions<SqlSchema> {
  readonly name: NonEmptyStringInput<Name>
  readonly parameters: Parameters
  readonly returns: Result
}

const call = <
  Name extends string, Parameters extends readonly PgType[], Result extends PgType,
  Mode extends ResultNullability, Aggregate extends boolean, ReadOnly extends boolean, SqlSchema extends string
>(options: Signature<Name, Parameters, Result, SqlSchema> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly }, aggregate: Aggregate) => {
  const name = options.name
  validateIdentifier(name)
  const fn = options.schema === undefined ? identifier(name) : identifier(options.schema, name)
  const strings = options.parameters.length === 0
    ? ["", aggregate ? "(*)" : "()"]
    : ["", "(", ...options.parameters.slice(1).map(() => ", "), ")"]
  return routine(options, name, options.parameters, options.returns, aggregate, (args) => ({
    strings, values: [fn, ...args]
  }))
}

/** Describe an installed function. The default result permits SQL NULL. */
export const define = <
  const Name extends string, const Parameters extends readonly PgType[], Result extends PgType,
  Mode extends ResultNullability = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = ""
>(options: Signature<Name, Parameters, Result, SqlSchema> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly }) =>
  call(options, false)

/** Describe an aggregate. An empty parameter list renders a star argument. */
export const defineAggregate = <
  const Name extends string, const Parameters extends readonly PgType[], Result extends PgType,
  Mode extends "maybe" | "never" = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = ""
>(options: Signature<Name, Parameters, Result, SqlSchema> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly }) =>
  call(options, true)
