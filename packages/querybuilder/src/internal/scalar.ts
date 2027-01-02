import type { Pipeable } from "effect/Pipeable"
import type * as Schema from "effect/Schema"
import type { RuntimeOfDbType as RuntimeOfDbTypeLookup } from "./datatypes/lookup.js"
import type { portableDatatypeFamilies, portableDatatypeKinds, PortableDatatypeKind } from "./datatypes/matrix.js"
import type { DatatypeTraits, RuntimeTag } from "./datatypes/shape.js"

export type {
  BigIntString,
  DecimalString,
  InstantString,
  JsonPrimitive,
  JsonValue,
  LocalDateString,
  LocalDateTimeString,
  LocalTimeString,
  OffsetTimeString,
  YearString
} from "./runtime/value.js"

/** Symbol used to attach expression metadata to runtime values. */
export const TypeId: unique symbol = Symbol.for("effect-qb/Expression")

export type TypeId = typeof TypeId

/** Scope-local binding identifier used for dependency tracking. */
export type BindingId = string

declare const DependenciesTypeId: unique symbol
/**
 * Three-state nullability lattice.
 *
 * `"never"` means non-null, `"maybe"` means nullable, and `"always"` means the
 * expression is known to be `null`.
 */
export type Nullability = "never" | "maybe" | "always"

/**
 * High-level classification of an expression.
 *
 * - `scalar`: regular per-row expression
 * - `aggregate`: grouped expression such as `count(*)`
 * - `window`: windowed expression such as `row_number() over (...)`
 */
export type ScalarKind = "scalar" | "aggregate" | "window"

/** Database-type descriptors carried alongside decoded runtime types. */
export declare namespace DbType {
  /** Base SQL type descriptor. */
  export interface Base<Dialect extends string, Kind extends string> {
    readonly dialect: Dialect
    readonly kind: Kind
    readonly family?: string
    readonly runtime?: RuntimeTag
    readonly compareGroup?: string
    /** True only when SQL equality guarantees identical spelling. False for types such as citext. */
    readonly exactStringEquality?: boolean
    readonly castTargets?: readonly string[]
    readonly implicitTargets?: readonly string[]
    readonly traits?: DatatypeTraits
    readonly driverValueMapping?: DriverValueMapping
  }

  /** The standard properties of a built-in scalar type. */
  export interface Standard<Kind extends PortableDatatypeKind> extends Base<"standard", Kind> {
    readonly family: (typeof portableDatatypeKinds)[Kind]["family"]
    readonly runtime: (typeof portableDatatypeKinds)[Kind]["runtime"]
    readonly compareGroup: (typeof portableDatatypeFamilies)[this["family"]]["compareGroup"]
    readonly castTargets: (typeof portableDatatypeFamilies)[this["family"]]["castTargets"]
    readonly implicitTargets: readonly []
    readonly traits: (typeof portableDatatypeFamilies)[this["family"]]["traits"]
  }

  /** JSON-like database type. */
  export interface Json<
    Dialect extends string = string,
    SchemaName extends string = "json"
  > extends Base<Dialect, SchemaName>
  {
    readonly variant: SchemaName extends "jsonb" ? "jsonb" : "json"
  }

  /** Array database type. */
  export interface Array<
    Dialect extends string = string,
    Element extends Any = any,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly element: Element
  }

  /** Range database type. */
  export interface Range<
    Dialect extends string = string,
    Subtype extends Any = any,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly subtype: Subtype
  }

  /** Multirange database type. */
  export interface Multirange<
    Dialect extends string = string,
    Subtype extends Any = any,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly subtype: Subtype
  }

  /** Composite/record database type. */
  export interface Composite<
    Dialect extends string = string,
    Fields extends Record<string, Any> = Record<string, any>,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly fields: Fields
  }

  /** Named domain database type. */
  export interface Domain<
    Dialect extends string = string,
    BaseType extends Any = any,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly base: BaseType
  }

  /** Enumeration database type. */
  export interface Enum<
    Dialect extends string = string,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly variant: "enum"
  }

  /** Set database type. */
  export interface Set<
    Dialect extends string = string,
    Kind extends string = string
  > extends Base<Dialect, Kind> {
    readonly variant: "set"
  }

  /** Common constraint for every SQL descriptor, including nested descriptors. */
  export type Any = Base<string, string>
  }

export interface DriverValueMapping {
  readonly fromDriver?: (value: unknown, dbType: DbType.Any) => unknown
  readonly toDriver?: (value: unknown, dbType: DbType.Any) => unknown
  readonly selectSql?: (sql: string, dbType: DbType.Any) => string
  readonly jsonSelectSql?: (sql: string, dbType: DbType.Any) => string
}

export type DriverValueMappings = Readonly<Partial<Record<string, DriverValueMapping>>>

export type DriverValueMappingsFor<
  Kind extends string,
  Family extends string
> = Readonly<Partial<Record<Kind | Family | RuntimeTag, DriverValueMapping>>>

/** Canonical static metadata stored on an expression. */
export interface State<
  Runtime,
  Db extends DbType.Any,
  Nullable extends Nullability,
  Dialect extends string,
  Kind extends ScalarKind,
  Deps extends BindingId = never
> {
  readonly runtime: Runtime
  readonly dbType: Db
  readonly runtimeSchema?: Schema.Top
  readonly driverValueMapping?: DriverValueMapping
  readonly nullability: Nullable
  readonly dialect: Dialect
  readonly kind: Kind
  readonly dependencies: Record<string, true>
}

/**
 * A typed scalar SQL expression.
 *
 * `Runtime` is the decoded TypeScript type while `Db` captures the SQL-level
 * type identity. Both are needed: multiple SQL types may decode to the same
 * runtime type but still have different comparison/cast semantics.
 */
export interface Scalar<
  Runtime,
  Db extends DbType.Any,
  Nullable extends Nullability = "never",
  Dialect extends string = Db["dialect"],
  Kind extends ScalarKind = "scalar",
  Deps extends BindingId = never,
  GroupKey extends string = string
> extends Pipeable {
  readonly [TypeId]: State<Runtime, Db, Nullable, Dialect, Kind, Deps>
  readonly [DependenciesTypeId]?: Deps
}

type BooleanDbType = (DbType.Any & { readonly family: "boolean" | "null" }) | BooleanDomain

interface BooleanDomain extends DbType.Domain<string, BooleanDbType> {}

/** SQL Boolean expressions, including NULL and domains over Boolean. */
export type BooleanExpression<Kind extends ScalarKind = ScalarKind> =
  Scalar<unknown, BooleanDbType, Nullability, string, Kind, BindingId>

/** Convenience alias for any expression-like value. */
export type Any = Scalar<any, DbType.Any, Nullability, string, ScalarKind, BindingId, string>
/** An aggregate argument may already be grouped when the outer call is windowed. */
export type AggregateInput<Kind extends "scalar" | "aggregate" = "scalar" | "aggregate"> =
  Scalar<unknown, DbType.Any, Nullability, string, Kind, BindingId>
/** Extracts an expression's decoded runtime type. */
export type RuntimeOf<Value extends Any> = Value[typeof TypeId]["runtime"]
/** Extracts an expression's database-type descriptor. */
export type DbTypeOf<Value extends Any> = Value[typeof TypeId]["dbType"]
/** Extracts an expression's nullability state. */
export type NullabilityOf<Value extends Any> = Value[typeof TypeId]["nullability"]
/** Extracts an expression's kind. */
export type KindOf<Value extends Any> = Value[typeof TypeId]["kind"]
/** Read a known column pair directly, without distributing over its operand union. */
export type ColumnDependencies<Value extends Any> = Value[typeof DependenciesTypeId] & string
/** Extracts an expression's source dependency union. */
export type DependenciesOf<Value extends Any> =
  Value extends unknown ? Value[typeof DependenciesTypeId] & string : never
/** Extracts an expression's grouping identity. */
export type GroupKeyOf<Value extends Any> = Value extends Scalar<any, any, any, any, any, any, infer GroupKey> ? GroupKey : never

/** Maps a database type descriptor back to its decoded runtime type. */
export type RuntimeOfDbType<Db extends DbType.Any> = RuntimeOfDbTypeLookup<Db>
