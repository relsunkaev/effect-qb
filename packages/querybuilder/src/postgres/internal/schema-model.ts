import { domainOf, isDomainDefinition, type DomainDefinition } from "../domain.js"
import { isSequenceDefinition, toSequenceModel, type SequenceModel } from "../sequence.js"
import { isViewDefinition, toViewModel, type ViewModel } from "./view-model.js"
import { postgresColumnType } from "../../internal/datatypes/postgres-type.js"
import { isArray } from "../../internal/datatypes/guards.js"
import * as Table from "../../internal/table.js"
import type { AnyColumnDefinition } from "../../internal/column-state.js"
import { quoteDoubleQuotedIdentifier as quote, type RenderState } from "../../internal/dialect.js"
import * as Casing from "../../internal/casing.js"
import * as Expression from "../../internal/scalar.js"
import { inspectExpression, typeExtensions } from "../../internal/query/inspect-expression.js"
import * as SchemaExpression from "../../internal/schema-expression.js"
import { renderDdlExpressionSql } from "./schema-ddl.js"
import { validateOptions, type ColumnList, type DdlExpressionLike, type IndexKeySpec, type TableOptionSpec } from "../../internal/table-options.js"
import { isEnumDefinition, type EnumDefinition } from "../schema-management.js"

export interface EnumModel {
  readonly kind: "enum"
  readonly schemaName?: string
  readonly name: string
  readonly values: readonly string[]
}

export interface DomainModel {
  readonly kind: "domain"
  readonly extensions?: readonly string[]
  readonly managed: boolean
  readonly schemaName?: string
  readonly name: string
  readonly baseType: string
  readonly nullable: boolean
  readonly defaultSql?: string
  readonly checks: readonly { readonly name: string; readonly sql: string; readonly validated?: boolean }[]
}

const elementType = (dbType: Expression.DbType.Any): Expression.DbType.Any =>
  isArray(dbType) ? elementType(dbType.element) : dbType

// Keep declared dependencies before serializing typed expressions to DDL.
// Raw SQL carries no trustworthy information about extension ownership.
const requiredExtensions = (
  fields: readonly AnyColumnDefinition[],
  expressions: readonly (DdlExpressionLike | undefined)[]
) => {
  const names = new Set<string>()
  const inspect = (value: DdlExpressionLike | undefined) => {
    if (isDdlExpressionLike(value) && Expression.TypeId in value) {
      for (const name of inspectExpression(value).extensions) names.add(name)
    }
  }
  for (const { metadata } of fields) {
    for (const name of typeExtensions(metadata.dbType)) names.add(name)
    inspect(metadata.defaultValue)
    inspect(metadata.generatedValue)
  }
  for (const expression of expressions) inspect(expression)
  return names.size ? { extensions: [...names].sort() } : {}
}

export const toDomainModel = (domain: DomainDefinition): DomainModel => {
  const { dbType, ddlType, defaultValue, enum: baseEnum } = domain.base.metadata
  return {
    kind: "domain",
    ...requiredExtensions([domain.base], domain.checks.map(check => check.predicate)),
    managed: domain.managed,
    name: domain.name,
    schemaName: domain.schemaName,
    baseType: baseEnum
      ? `${quote(baseEnum.schemaName ?? "public")}.${quote(baseEnum.name)}${isArray(dbType) ? "[]" : ""}`
      : postgresColumnType(dbType, ddlType),
    nullable: !domain.notNull,
    ...(defaultValue ? { defaultSql: renderDdlExpressionSql(defaultValue) } : {}),
    checks: domain.checks.map(({ name, predicate }) => ({ name, sql: renderDdlExpressionSql(predicate) }))
  }
}

export interface ColumnModel {
  readonly name: string
  readonly ddlType: string
  readonly dbTypeKind: string
  readonly typeKind?: string
  readonly typeSchema?: string
  readonly nullable: boolean
  readonly hasDefault: boolean
  readonly generated: boolean
  readonly defaultSql?: string
  readonly generatedSql?: string
  readonly identity?: {
    readonly generation: "always" | "byDefault"
  }
  readonly column?: AnyColumnDefinition
}

export interface TableModel {
  readonly kind: "table"
  readonly extensions?: readonly string[]
  readonly schemaName?: string
  readonly name: string
  readonly columns: readonly ColumnModel[]
  readonly options: readonly TableOptionSpec[]
  readonly table?: Table.AnyTable
}

export interface SchemaModel {
  readonly dialect: "postgres"
  readonly enums: readonly EnumModel[]
  readonly domains?: readonly DomainModel[]
  readonly views?: readonly ViewModel[]
  readonly sequences?: readonly SequenceModel[]
  readonly tables: readonly TableModel[]
}

export const isTableDefinition = (value: unknown): value is Table.AnyTable =>
  value !== null &&
  (typeof value === "object" || typeof value === "function") &&
  Table.TypeId in value && !isViewDefinition(value)

const applyCasing = (
  casing: Casing.Options | undefined,
  category: Casing.Category,
  name: string
): string =>
  Casing.applyCategory(casing, category, name)

const mapColumnList = (
  columns: ColumnList,
  casing: Casing.Options | undefined
): ColumnList =>
  !Array.isArray(columns)
    ? columns
    : columns.length === 0
      ? columns
      : [
          mapCasedValue(columns[0], casing, "columns"),
          ...columns.slice(1).map((column) => mapCasedValue(column, casing, "columns"))
        ] as ColumnList

const expressionStateForTable = (
  state: Table.AnyTable[typeof Table.TypeId],
  tableName: string,
  columns: ReadonlyMap<string, string>,
  casing: Casing.Options | undefined
): Partial<RenderState> => ({
  casing,
  rowLocalColumns: true,
  sourceNames: new Map([
    [state.name, { tableName, columns, physical: state }],
    [state.baseName, { tableName, columns, physical: state }]
  ])
})

const mapDdlExpression = (
  expression: DdlExpressionLike,
  state: Partial<RenderState>
): SchemaExpression.SchemaExpression =>
  SchemaExpression.fromSql(renderDdlExpressionSql(expression, state))

function mapOptionName(
  name: string,
  casing: Casing.Options | undefined,
  category: "indexes" | "constraints"
): string
function mapOptionName(
  name: unknown,
  casing: Casing.Options | undefined,
  category: "indexes" | "constraints"
): unknown
function mapOptionName(
  name: unknown,
  casing: Casing.Options | undefined,
  category: "indexes" | "constraints"
): unknown {
  return typeof name === "string"
    ? applyCasing(casing, category, name)
    : name
}

function mapCasedValue(
  value: string,
  casing: Casing.Options | undefined,
  category: Casing.Category
): string
function mapCasedValue(
  value: unknown,
  casing: Casing.Options | undefined,
  category: Casing.Category
): unknown
function mapCasedValue(
  value: unknown,
  casing: Casing.Options | undefined,
  category: Casing.Category
): unknown {
  return typeof value === "string"
    ? applyCasing(casing, category, value)
    : value
}

const isDdlExpressionLike = (value: unknown): value is DdlExpressionLike =>
  typeof value === "object" &&
  value !== null &&
  (Expression.TypeId in value || SchemaExpression.TypeId in value)

function mapIndexKey(
  key: IndexKeySpec,
  casing: Casing.Options | undefined,
  expressionState: Partial<RenderState>
): IndexKeySpec
function mapIndexKey(
  key: unknown,
  casing: Casing.Options | undefined,
  expressionState: Partial<RenderState>
): unknown
function mapIndexKey(
  key: unknown,
  casing: Casing.Options | undefined,
  expressionState: Partial<RenderState>
): unknown {
  if (typeof key !== "object" || key === null || !("kind" in key)) {
    return key
  }
  const kind = (key as { readonly kind?: unknown }).kind
  if (kind === "column") {
    const column = (key as { readonly column?: unknown }).column
    return typeof column === "string"
      ? {
          ...key,
          column: applyCasing(casing, "columns", column)
        }
      : key
  }
  if (kind === "expression") {
    const expression = (key as { readonly expression?: unknown }).expression
    return isDdlExpressionLike(expression)
      ? {
          ...key,
          expression: mapDdlExpression(expression, expressionState)
        }
      : key
  }
  return key
}

const mapOption = (
  option: TableOptionSpec,
  casing: Casing.Options | undefined,
  expressionState: Partial<RenderState>
): TableOptionSpec => {
  switch (option.kind) {
    case "index":
      return {
        ...option,
        columns: option.columns === undefined ? undefined : mapColumnList(option.columns, casing),
        name: option.name === undefined ? undefined : mapOptionName(option.name, casing, "indexes"),
        include: option.include === undefined
          ? undefined
          : Array.isArray(option.include)
            ? option.include.map((column) => mapCasedValue(column, casing, "columns")) as unknown as readonly string[]
            : option.include,
        predicate: option.predicate === undefined
          ? undefined
          : isDdlExpressionLike(option.predicate)
            ? mapDdlExpression(option.predicate, expressionState)
            : option.predicate,
        keys: option.keys === undefined
          ? undefined
          : Array.isArray(option.keys)
            ? option.keys.length === 0
              ? option.keys
              : [
                  mapIndexKey(option.keys[0], casing, expressionState),
                  ...option.keys.slice(1).map((key) => mapIndexKey(key, casing, expressionState))
                ] as unknown as readonly [IndexKeySpec, ...IndexKeySpec[]]
            : option.keys
      }
    case "primaryKey":
      return {
        ...option,
        columns: mapColumnList(option.columns, casing),
        name: option.name === undefined ? undefined : mapOptionName(option.name, casing, "constraints")
      }
    case "unique":
      return {
        ...option,
        columns: mapColumnList(option.columns, casing),
        name: option.name === undefined ? undefined : mapOptionName(option.name, casing, "constraints")
      }
    case "foreignKey":
      return {
        ...option,
        columns: mapColumnList(option.columns, casing),
        name: option.name === undefined ? undefined : mapOptionName(option.name, casing, "constraints"),
        references: () => {
          const reference = typeof option.references === "function"
            ? option.references()
            : option.references
          if (typeof reference !== "object" || reference === null) {
            return reference
          }
          const referenceCasing = reference.casing
          return {
            ...reference,
            tableName: mapCasedValue(reference.tableName, referenceCasing, "tables"),
            schemaName: reference.schemaName === undefined
              ? undefined
              : mapCasedValue(reference.schemaName, referenceCasing, "schemas"),
            columns: mapColumnList(reference.columns, referenceCasing),
            knownColumns: reference.knownColumns === undefined
              ? undefined
              : Array.isArray(reference.knownColumns)
                ? reference.knownColumns.map((column) =>
                  mapCasedValue(column, referenceCasing, "columns")) as unknown as readonly string[]
                : reference.knownColumns
          }
        }
      }
    case "check":
      return {
        ...option,
        name: mapOptionName(option.name, casing, "constraints"),
        predicate: isDdlExpressionLike(option.predicate)
          ? SchemaExpression.fromSql(renderDdlExpressionSql(option.predicate, expressionState))
          : option.predicate
      }
    default:
      return option
  }
}

export const toTableModel = (table: Table.AnyTable): TableModel => {
  const state = table[Table.TypeId]
  const casing = state.casing
  const tableName = applyCasing(casing, "tables", state.baseName)
  const schemaName = state.schemaName === undefined
    ? undefined
    : applyCasing(casing, "schemas", state.schemaName)
  const fields = state.fields as Record<string, AnyColumnDefinition>
  const options = table[Table.OptionsSymbol] as unknown
  const normalizedOptions = (Array.isArray(options) ? options : [options]) as readonly TableOptionSpec[]
  validateOptions(state.name, fields, normalizedOptions)
  const columnNames = new Map(
    Object.keys(fields).map((name) => [name, applyCasing(casing, "columns", name)] as const)
  )
  const expressionState = expressionStateForTable(state, tableName, columnNames, casing)
  const columns = Object.entries(fields).map(([name, column]) => {
    const metadata = column.metadata
    const enumDefinition = metadata.enum
    const domain = domainOf(metadata.dbType)
    return {
      name: columnNames.get(name) ?? name,
      ddlType: postgresColumnType(metadata.dbType, metadata.ddlType),
      dbTypeKind: domain?.name ?? enumDefinition?.name ?? column.metadata.dbType.kind,
      typeKind: domain ? "d" : enumDefinition === undefined ? undefined : "e",
      typeSchema: domain?.schemaName ?? enumDefinition?.schemaName,
      nullable: column.metadata.nullable,
      hasDefault: domain ? metadata.defaultValue !== undefined : column.metadata.hasDefault,
      generated: column.metadata.generated,
      defaultSql: column.metadata.defaultValue === undefined
        ? undefined
        : renderDdlExpressionSql(column.metadata.defaultValue, expressionState),
      generatedSql: column.metadata.generatedValue === undefined
        ? undefined
        : renderDdlExpressionSql(column.metadata.generatedValue, expressionState),
      identity: column.metadata.identity,
      column
    }
  }) satisfies ReadonlyArray<ColumnModel>
  return {
    kind: "table",
    ...requiredExtensions(Object.values(fields), normalizedOptions.flatMap(option => {
      if (option?.kind === "check") return [option.predicate]
      if (option?.kind !== "index") return []
      const keys: readonly IndexKeySpec[] = Array.isArray(option.keys) ? option.keys : []
      return [option.predicate, ...keys.map(key => key?.kind === "expression" ? key.expression : undefined)]
    })),
    schemaName,
    name: tableName,
    columns,
    options: normalizedOptions.map((option) =>
      typeof option === "object" && option !== null && "kind" in option
        ? mapOption(option, casing, expressionState)
        : option as TableOptionSpec
    ),
    table
  }
}

export const toEnumModel = <
  Name extends string,
  Values extends readonly [string, ...string[]],
  SchemaName extends string | undefined
>(
  definition: EnumDefinition<Name, Values, SchemaName>
): EnumModel => ({
  kind: "enum",
  schemaName: definition.schemaName,
  name: definition.name,
  values: [...definition.values]
})

export const fromDiscoveredValues = (values: ReadonlyArray<unknown>): SchemaModel => {
  const tables: TableModel[] = []
  const sequences: SequenceModel[] = []
  const views: ViewModel[] = []
  const domains = new Map<string, DomainModel>()
  const enums = new Map<string, EnumModel>()
  const addEnum = (model: EnumModel) => {
    const key = modelIdentityKey(model.schemaName, model.name)
    const existing = enums.get(key)
    if (existing && JSON.stringify(existing.values) !== JSON.stringify(model.values)) {
      throw new Error(`Conflicting enum definitions discovered for '${enumKey(model.schemaName, model.name)}'`)
    }
    enums.set(key, model)
  }
  const addDomain = (domain: DomainDefinition) => {
    const model = toDomainModel(domain)
    const key = modelIdentityKey(model.schemaName, model.name)
    const existing = domains.get(key)
    if (existing !== undefined) {
      if (JSON.stringify(existing) !== JSON.stringify(model)) {
        throw new Error(`Conflicting domain definitions discovered for '${domain.qualifiedName()}'`)
      }
      return
    }
    domains.set(key, model)
    const parent = domainOf(elementType(domain.base.metadata.dbType))
    if (parent) addDomain(parent)
    const baseEnum = domain.base.metadata.enum
    if (baseEnum) addEnum({ kind: "enum", ...baseEnum })
  }
  for (const value of values) {
    if (isSequenceDefinition(value)) {
      sequences.push(toSequenceModel(value))
    } else if (isViewDefinition(value)) {
      views.push(toViewModel(value))
    } else if (isDomainDefinition(value)) {
      addDomain(value)
    } else if (isEnumDefinition(value)) {
      addEnum(toEnumModel(value))
    } else if (isTableDefinition(value)) {
      tables.push(toTableModel(value))
      for (const column of Object.values(value[Table.TypeId].fields)) {
        const domain = domainOf(elementType(column.metadata.dbType))
        if (domain) addDomain(domain)
        if (column.metadata.enum) addEnum({ kind: "enum", ...column.metadata.enum })
      }
    }
  }
  // Check relation names after casing, and include transitively discovered
  // types. A table or view also creates a PostgreSQL row type of that name.
  const names = new Set<string>()
  for (const item of [...tables, ...views, ...sequences, ...domains.values(), ...enums.values()]) {
    const key = modelIdentityKey(item.schemaName, item.name)
    if (names.has(key)) {
      throw new Error(`Duplicate discovered ${item.kind} identity '${tableKey(item.schemaName, item.name)}'`)
    }
    names.add(key)
  }
  return {
    dialect: "postgres",
    enums: [...enums.values()],
    ...(domains.size ? { domains: [...domains.values()] } : {}),
    ...(views.length ? { views } : {}),
    ...(sequences.length ? { sequences } : {}),
    tables
  }
}

export const tableKey = (schemaName: string | undefined, name: string): string =>
  `${schemaName ?? "public"}.${name}`

export const enumKey = (schemaName: string | undefined, name: string): string =>
  `${schemaName ?? "public"}.${name}`

const modelIdentityKey = (schemaName: string | undefined, name: string): string =>
  JSON.stringify([schemaName ?? "public", name])
