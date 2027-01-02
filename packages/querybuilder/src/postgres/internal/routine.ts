import * as Schema from "effect/Schema"
import type * as Ast from "../../internal/expression-ast.js"
import { postgresParameterType, typeIdentifier } from "../../internal/datatypes/postgres-type.js"
import { identifier, type Identifier } from "../../internal/fragment.js"
import * as Query from "../../internal/query/plan.js"
import { expressionNode } from "../../internal/query/visitor.js"
import type { AstBackedExpression, MergeAggregationUnion } from "../../internal/query/dsl-expression-types.js"
import { runtimeSchemaForDbType } from "../../internal/runtime/schema.js"
import * as Scalar from "../../internal/scalar.js"
import { type IdentifierInput, type RenderIdentifier, validateIdentifier } from "./schema-identifier.js"

export type PgType = Scalar.DbType.Base<"postgres" | "standard", string>

/** 'propagate' asserts a non-null result exactly when every input is non-null. */
export type ResultNullability = "propagate" | "never" | "maybe"

// Helper witnesses expose their installation in the qualified type name.
// An unqualified name follows search_path, which we cannot know here.
type ForeignType<Kind extends string, S extends string> =
  string extends S ? never
  : Kind extends `${RenderIdentifier<S>}.${string}` | `"${S}".${string}` ? never
  : Kind extends `"${string}".${string}` ? Kind
  : Kind extends `"${string}` ? never
  : Kind extends `${string}.${string}` ? Kind : never

type Mismatch<Db, Name, S extends string, Version> =
  Db extends { readonly extension: Name; readonly kind: infer K extends string }
    ? Db extends { readonly extensionVersion: infer V; readonly extensionSchema: infer Schema }
      ? [V, Schema] extends [Version, S] ? never : Db
      : ForeignType<K, S>
    : never

// A routine can depend on a different extension, e.g. a distance operator
// provided by a third party. Compare declarations only for the same owner.
export type CompatibleInstallation<Db, Name, S extends string, Version> =
  string extends Name ? unknown : [Mismatch<Db, Name, S, Version>] extends [never] ? unknown : never

const qualified = new RegExp(String.raw`^(${typeIdentifier})\.`)
export const checkInstallation = (db: PgType, extension: string, schema: string, version: string) => {
  if (!("extension" in db) || db.extension !== extension) return
  const prefix = qualified.exec(db.kind)?.[1]
  const owner = prefix?.startsWith('"') ? prefix.slice(1, -1).replaceAll('""', '"') : prefix
  if ((owner !== undefined && owner !== schema) || ("extensionVersion" in db && db.extensionVersion !== version)) {
    throw new TypeError("Mismatched PostgreSQL extension installation")
  }
}

export type Volatility = "immutable" | "stable" | "volatile"

export interface RoutineOptions<
  SqlSchema extends string, Extension extends string = string, Version extends string = string, V extends Volatility = Volatility
> {
  /** Only scalar and aggregate overloads can be used as scalar expressions. */
  readonly returnsSet?: false
  /** PostgreSQL's volatility category, used in DDL expression checks. */
  readonly volatility?: V
  /** Exact version label from an Extension.install declaration. */
  readonly extensionVersion?: Version
  /** Supported labels for this overload. Version labels have no implicit ordering. */
  readonly supportedVersions?: readonly [string, ...string[]]
  /** Installed PostgreSQL extension name, for query inspection. */
  readonly extension?: IdentifierInput<Extension>
  /** Schema in which PostgreSQL resolves the function or operator. */
  readonly schema?: IdentifierInput<SqlSchema>
  /** Assert that this operation cannot write. Omitted routines are opaque to read-only policy. */
  readonly readOnly?: boolean
}

type Defaults = { nullability: "maybe"; readOnly: false; volatility: Volatility }
// Infer the whole options union from argument zero, leaving the declared
// shape in charge of excess property checks on literals.
export type RoutineArgs<Options, Flags> = [options: Options] & { readonly 0: Flags }
export type IfOptional<F, K extends keyof Defaults> = F extends Record<K, string | boolean> ? never : Defaults[K]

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

export type SignatureCheck<Db, Name, S extends string, Version, Versions extends readonly string[]> =
  (string extends Version ? unknown : CompatibleInstallation<Db, Name, S, Version>) &
  (string extends Version ? string extends Versions[number] ? unknown
      : { readonly extension: string; readonly schema: string; readonly extensionVersion: string }
    : [Version] extends [Versions[number]] ? { readonly extension: string; readonly schema: string } : never)

type Installation<Db> =
  (Db extends { readonly extension: infer Name extends string } ? { readonly extension?: Name } : {}) &
  (Db extends { readonly extensionVersion: infer Version extends string } ? { readonly extensionVersion?: Version } : {})

type Argument<Db extends PgType, Aggregate extends boolean> =
  | Scalar.Scalar<
      unknown, Scalar.DbType.Base<"postgres" | "standard", Compatible<Db["kind"]>> & Installation<Db>,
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
  Parameters extends readonly PgType[] = readonly PgType[],
  Extension extends string = string,
  Version extends string = string,
  V extends Volatility = Volatility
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
    readonly returnsSet: false
  } & (string extends Extension ? {} : { readonly extension: Extension })
    & (string extends Version ? {} : { readonly extensionVersion: Version })
    & (Volatility extends V ? {} : { readonly volatility: V })
>

export interface Routine<
  Parameters extends readonly PgType[],
  Result extends PgType,
  Mode extends ResultNullability,
  Aggregate extends boolean,
  ReadOnly extends boolean = boolean,
  Name extends string = string,
  SqlSchema extends string = string,
  Extension extends string = string,
  Version extends string = string,
  V extends Volatility = Volatility
> {
  // Constrain the inferred tuple once. Intersecting it with every overload's
  // parameter tuple would rebuild the entire expression graph at each call.
  <const Values extends Inputs<Parameters, Aggregate>>(...values: Values):
    RoutineExpression<Values, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema, Parameters, Extension, Version, V>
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
    if (kind !== "null") {
      const actual = state.dbType as PgType & Installation<{ extension: string; extensionVersion: string }>
      const expected = dbType as typeof actual
      for (const key of ["extension", "extensionVersion"] as const) {
        if (actual[key] !== undefined && expected[key] !== undefined && actual[key] !== expected[key]) {
          throw new TypeError("Mismatched PostgreSQL extension argument")
        }
      }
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
  SqlSchema extends string, Extension extends string, Version extends string, V extends Volatility
>(
  options: RoutineOptions<SqlSchema, Extension, Version, V> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly },
  routineName: Name,
  parameters: Parameters,
  result: Result,
  aggregate: Aggregate,
  format: (args: readonly Scalar.Any[], schema?: string) => Pick<Ast.CustomSqlNode, "strings" | "values">
): Routine<Parameters, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema, Extension, Version, V> => {
  const signature = parameters.map(db => ({ db, target: castTarget(db) }))
  castTarget(result)
  const { extension, schema, readOnly, nullability: mode = "maybe" } = options
  if (mode !== "maybe" && mode !== "never" && (aggregate || mode !== "propagate")) {
    throw new TypeError("Invalid PostgreSQL result nullability")
  }
  const { volatility, extensionVersion, supportedVersions, returnsSet } = options
  if (returnsSet !== undefined && returnsSet !== false) throw new TypeError("A scalar overload cannot return a set")
  if (volatility !== undefined && volatility !== "immutable" && volatility !== "stable" && volatility !== "volatile") {
    throw new TypeError("Invalid PostgreSQL volatility")
  }
  if (extensionVersion !== undefined) {
    if (extension === undefined || schema === undefined || typeof extensionVersion !== "string" || !extensionVersion || extensionVersion.includes("\0")) {
      throw new TypeError("Expected a versioned PostgreSQL extension installation")
    }
    for (const db of [...parameters, result]) checkInstallation(db, extension, schema, extensionVersion)
  }
  if (supportedVersions !== undefined && (extensionVersion === undefined || !supportedVersions.includes(extensionVersion))) {
    throw new TypeError("Unsupported PostgreSQL extension version")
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
      returnsSet: false,
      ...(extensionVersion === undefined ? {} : { extensionVersion }),
      ...(volatility === undefined ? {} : { volatility }),
      parameterTypes: parameters,
      routineSchema: schema ?? "",
      ...format(signature.map(({ db, target }, i) => typedArgument(args[i]!, db, target)), schema),
      ...(extension === undefined ? {} : { extension }),
      readOnly: readOnly === true,
      resultNullability: mode,
      arguments: args
    })
  }
  return invoke as Routine<Parameters, Result, Mode, Aggregate, ReadOnly, Name, SqlSchema, Extension, Version, V>
}

interface Signature<Name extends string, Parameters extends readonly PgType[], Result extends PgType, SqlSchema extends string, Extension extends string, Version extends string, V extends Volatility>
  extends RoutineOptions<SqlSchema, Extension, Version, V> {
  readonly name: IdentifierInput<Name>
  readonly parameters: Parameters
  readonly returns: Result
}

const call = <
  Name extends string, Parameters extends readonly PgType[], Result extends PgType,
  Mode extends ResultNullability, Aggregate extends boolean, ReadOnly extends boolean, SqlSchema extends string, Extension extends string, Version extends string, V extends Volatility
>(options: Signature<Name, Parameters, Result, SqlSchema, Extension, Version, V> & { readonly nullability?: Mode; readonly readOnly?: ReadOnly }, aggregate: Aggregate) => {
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
export function define<
  const Name extends string, const Parameters extends readonly PgType[], Result extends PgType,
  Mode extends ResultNullability = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = "",
  const Extension extends string = string, const Version extends string = string, V extends Volatility = Volatility,
  const Versions extends readonly string[] = readonly string[], const Flags = {}
>(...args: RoutineArgs<Signature<Name, Parameters, Result, SqlSchema, Extension, Version, V> &
  { readonly nullability?: Mode; readonly readOnly?: ReadOnly; readonly supportedVersions?: Versions } &
  NoInfer<SignatureCheck<Parameters[number] | Result, Extension, SqlSchema, Version, Versions>>, Flags>):
  Routine<Parameters, Result, Mode | IfOptional<Flags, "nullability">, false,
    ReadOnly | IfOptional<Flags, "readOnly">, Name, SqlSchema, Extension, Version,
    V | IfOptional<Flags, "volatility">>
export function define(options: Parameters<typeof call>[0]) { return call(options, false) }

/** Describe an aggregate. An empty parameter list renders a star argument. */
export function defineAggregate<
  const Name extends string, const Parameters extends readonly PgType[], Result extends PgType,
  Mode extends "maybe" | "never" = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = "",
  const Extension extends string = string, const Version extends string = string, V extends Volatility = Volatility,
  const Versions extends readonly string[] = readonly string[], const Flags = {}
>(...args: RoutineArgs<Signature<Name, Parameters, Result, SqlSchema, Extension, Version, V> &
  { readonly nullability?: Mode; readonly readOnly?: ReadOnly; readonly supportedVersions?: Versions } &
  NoInfer<SignatureCheck<Parameters[number] | Result, Extension, SqlSchema, Version, Versions>>, Flags>):
  Routine<Parameters, Result, Mode | IfOptional<Flags, "nullability">, true,
    ReadOnly | IfOptional<Flags, "readOnly">, Name, SqlSchema, Extension, Version,
    V | IfOptional<Flags, "volatility">>
export function defineAggregate(options: Parameters<typeof call>[0]) { return call(options, true) }
