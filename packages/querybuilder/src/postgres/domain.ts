import { pipeArguments, type Pipeable } from "effect/Pipeable"

import * as Casing from "../internal/casing.js"
import {
  BoundColumnTypeId,
  type AnyBoundColumn,
  type AnyColumnDefinition,
  type ColumnDefinition,
  type ColumnStateOf,
  type DdlExpression,
  makeColumnDefinition
} from "../internal/column-state.js"
import { quoteDoubleQuotedIdentifier } from "../internal/dialect.js"
import { isDomain } from "../internal/datatypes/guards.js"
import { expression } from "../internal/fragment.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "../internal/json/path-access.js"
import type { StoredJson } from "../internal/json/storage.js"
import * as Expression from "../internal/scalar.js"
import { isSchemaExpression, type SchemaExpression } from "../internal/schema-expression-value.js"
import { containsCheckSubquery, type CheckSubqueryGuard } from "../internal/table.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { type as postgresType } from "./type.js"
import type { PgType } from "./internal/routine.js"
import { validateIdentifier } from "./internal/schema-identifier.js"

export const DomainTypeId: unique symbol = Symbol.for("effect-qb/SchemaManagement/Domain")
const Definition: unique symbol = Symbol.for("effect-qb/SchemaManagement/DomainDefinition")

export interface DomainOptions {
  /** Set false to reference a domain whose lifecycle is managed elsewhere. */
  readonly managed?: boolean
  /** Naming the predicate keeps its identity stable across migrations. */
  readonly name?: string
  /** By default SQL NULL is governed by each column's nullability. */
  readonly notNull?: boolean
  /** Additional trusted DDL expressions, including checks recovered by pull. */
  readonly checks?: Readonly<Record<string, SchemaExpression>>
}

type DbOf<C extends AnyColumnDefinition> = ColumnStateOf<C>["dbType"]
type Escape<T extends string> = T extends `${infer Start}"${infer Rest}` ? `${Start}""${Escape<Rest>}` : T
type DomainType<Name extends string, C extends AnyColumnDefinition, S extends string, NotNull extends boolean> =
  Expression.DbType.Domain<"postgres", DbOf<C>, `"${Escape<S>}"."${Escape<Name>}"`> &
  {
    readonly codec: C["schema"]
    readonly domainNotNull: DbOf<C> extends { readonly domainNotNull: true } ? true : NotNull
  } &
  (DbOf<C> extends { readonly variant: infer Variant extends "json" | "jsonb" }
    ? { readonly variant: Variant } : {}) &
  (DbOf<C> extends StoredJson<infer Encoded> ? StoredJson<Encoded> : {})

export type DomainColumn<Name extends string, C extends AnyColumnDefinition, S extends string, NotNull extends boolean = boolean> =
  WithJsonPathAccess<ColumnDefinition<
    ColumnStateOf<C>["select"], ColumnStateOf<C>["insert"], ColumnStateOf<C>["update"],
    DomainType<Name, C, S, NotNull>, ColumnStateOf<C>["nullable"], ColumnStateOf<C>["hasDefault"],
    false, false, false, undefined
  > & { readonly metadata: { readonly defaultValue?: never } } &
    (C["metadata"]["brand"] extends true ? { readonly metadata: { readonly brand: true } } : {})>

export interface DomainDefinition<
  Name extends string = string,
  Base extends AnyColumnDefinition = AnyColumnDefinition,
  S extends string = string,
  NotNull extends boolean = boolean
> extends Pipeable {
  readonly [DomainTypeId]: true
  readonly name: Name
  readonly schemaName: S
  readonly base: Base
  readonly schema: Base["schema"]
  readonly managed: boolean
  readonly notNull: NotNull
  readonly checks: readonly { readonly name: string; readonly predicate: DdlExpression }[]
  readonly qualifiedName: () => `${S}.${Name}`
  readonly type: () => DomainType<Name, Base, S, NotNull>
  readonly column: () => DomainColumn<Name, Base, S, NotNull>
}

export const isDomainDefinition = (value: unknown): value is DomainDefinition =>
  typeof value === "object" && value !== null && DomainTypeId in value

export const domainOf = (dbType: Expression.DbType.Any): DomainDefinition | undefined =>
  Definition in dbType && isDomainDefinition(dbType[Definition]) ? dbType[Definition] : undefined

type DomainValue<Base extends AnyColumnDefinition> = WithJsonPathAccess<Expression.Scalar<
  ColumnStateOf<Base>["select"], DbOf<Base>, Expression.NullabilityOf<Base>, DbOf<Base>["dialect"], "scalar", never
>>

type DomainCheck = Expression.BooleanExpression<"scalar"> &
  Expression.Scalar<unknown, Expression.DbType.Any, Expression.Nullability, "standard" | "postgres", "scalar", never>

export type DomainFactory<S extends string> = <
  const Name extends string,
  Base extends AnyColumnDefinition,
  Predicate extends DomainCheck = DomainCheck,
  NotNull extends boolean = false
>(
  name: NonEmptyStringInput<Name>,
  base: Base & (DbOf<Base>["dialect"] extends "standard" | "postgres" ? unknown : never) &
    (ColumnStateOf<Base>["primaryKey" | "unique" | "generated"] extends false ? unknown : never) &
    (ColumnStateOf<Base>["references"] extends undefined ? unknown : never) &
    (Base["metadata"] extends { readonly identity: unknown } | { readonly index: unknown } ? never : unknown) &
    (Base extends AnyBoundColumn ? never : unknown),
  check?: (value: DomainValue<NoInfer<Base>>) => Predicate & CheckSubqueryGuard<Predicate>,
  options?: DomainOptions & { readonly notNull?: ColumnStateOf<NoInfer<Base>>["nullable"] extends true ? false : NotNull }
) => DomainDefinition<Name, Base, S, NotNull>

const DomainProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  },
  qualifiedName(this: DomainDefinition) {
    return `${this.schemaName}.${this.name}`
  },
  type(this: DomainDefinition) {
    const kind = `${quoteDoubleQuotedIdentifier(this.schemaName)}.${quoteDoubleQuotedIdentifier(this.name)}`
    const base = this.base.metadata.dbType
    return {
      ...postgresType.domain(kind, base as PgType),
      codec: this.schema,
      driverValueMapping: this.base.metadata.driverValueMapping ?? base.driverValueMapping,
      domainNotNull: this.notNull || ("domainNotNull" in base && base.domainNotNull === true),
      ...("variant" in base && (base.variant === "json" || base.variant === "jsonb") ? { variant: base.variant } : {}),
      [Definition]: this
    }
  },
  column(this: DomainDefinition) {
    const { checks, defaultValue, enum: baseEnum, ...metadata } = this.base.metadata
    const dbType = this.type()
    return makeColumnDefinition(this.schema, { ...metadata, dbType, ddlType: dbType.kind })
  }
}

const validatePredicate = (predicate: DdlExpression, booleanRequired: boolean): void => {
  if (isSchemaExpression(predicate)) return
  const state = predicate[Expression.TypeId]
  if (state.kind !== "scalar" || (state.dialect !== "postgres" && state.dialect !== "standard") ||
    Object.keys(state.dependencies).length > 0 || containsCheckSubquery(predicate)) {
    throw new Error("PostgreSQL domain expressions cannot reference tables, subqueries, aggregates or windows")
  }
  let type = state.dbType
  while (isDomain(type)) type = type.base
  if (booleanRequired && type.family !== "boolean" && type.family !== "null") {
    throw new Error("A domain check must return a SQL Boolean")
  }
}

export const domainForSchema = <S extends string>(schemaName: S, casing?: Casing.Options): DomainFactory<S> =>
  (logicalName, base, check, options = {}) => {
    const name = Casing.applyCategory(casing, "types", logicalName)
    const metadata = base.metadata
    validateIdentifier(name)
    validateIdentifier(schemaName)
    if (BoundColumnTypeId in base || metadata.generated || metadata.primaryKey || metadata.identity ||
      metadata.unique || metadata.references || metadata.index ||
      (metadata.dbType.dialect !== "standard" && metadata.dbType.dialect !== "postgres")) {
      throw new Error("A domain requires an unbound PostgreSQL-compatible base column without table constraints")
    }
    if (options.notNull && metadata.nullable) throw new Error("A NOT NULL domain cannot have a nullable base")
    if (metadata.defaultValue) validatePredicate(metadata.defaultValue, false)
    const value = withJsonPathAccess(Object.assign(expression({
      dbType: metadata.dbType,
      schema: base.schema,
      nullability: metadata.nullable ? "maybe" : "never"
    })`VALUE`, { schema: base.schema }))
    const checks = new Map<string, DdlExpression>()
    const add = (constraintName: string, predicate: DdlExpression) => {
      validateIdentifier(constraintName)
      if (checks.has(constraintName)) throw new Error(`Duplicate domain check name '${constraintName}'`)
      validatePredicate(predicate, true)
      checks.set(constraintName, predicate)
    }
    if (check) add(options.name ?? `${name}_check`, check(value as unknown as Parameters<typeof check>[0]))
    for (const entry of metadata.checks ?? []) {
      add(typeof entry.name === "function" ? entry.name(name) : entry.name, entry.predicate(value as unknown as AnyBoundColumn))
    }
    for (const [key, predicate] of Object.entries(options.checks ?? {})) add(key, predicate)
    return Object.assign(Object.create(DomainProto), {
      [DomainTypeId]: true, name, schemaName, base, schema: base.schema,
      managed: options.managed ?? true,
      notNull: options.notNull ?? false,
      checks: [...checks].map(([name, predicate]) => ({ name, predicate }))
    })
  }

/** Defines a PostgreSQL domain in the public schema. */
export const domain = domainForSchema("public")
