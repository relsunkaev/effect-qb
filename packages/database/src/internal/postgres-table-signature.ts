import type { ColumnModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"
import { canonicalizePostgresTypeName, comparableTypeName } from "./postgres-type-utils.js"
import { indexKeysOf, isKnownConstraintOption, qualify, tryRenderDdlExpressionSql } from "./postgres-schema-sql.js"
import { parseQualifiedIdentifier } from "./postgres-identifier.js"
import { parseQualifiedNameLiteral } from "./postgres-catalog-refs.js"
import type { CatalogModel } from "./postgres-catalog-graph.js"
import { comparableDefault, tableExpressions, type TableExpressions } from "./postgres-default.js"

// Declarations identify the enum or domain element; PostgreSQL identifies
// its array as a base type. Use the qualified SQL name for both.
const namedType = ({ typeKind, typeSchema }: ColumnModel) =>
  typeKind === "e" || typeKind === "d" || (typeSchema !== undefined && typeSchema !== "pg_catalog")

export const columnType = (column: ColumnModel): string => {
  const { ddlType, typeSchema } = column
  if (namedType(column)) {
    // format_type can omit a visible extension's schema. Qualify just the
    // identifier, preserving type modifiers and array suffixes such as vector(3)[].
    const base = ddlType.replace(/(?:\s*\([^()]+\))?(?:\[\])*$/, "")
    const name = parseQualifiedNameLiteral(base)
    if (name && !name.schemaName) return comparableTypeName(qualify(typeSchema, name.name) + ddlType.slice(base.length))
  }
  return comparableTypeName(ddlType)
}

export const columnSignature = (column: ColumnModel, keys: TableExpressions): string =>
  JSON.stringify({
    ddlType: columnType(column),
    dbTypeKind: namedType(column) ? undefined : canonicalizePostgresTypeName(column.dbTypeKind),
    nullable: column.nullable,
    hasDefault: column.hasDefault,
    generated: column.generated,
    defaultSql: comparableDefault(column.defaultSql, column.ddlType) ?? null,
    generatedSql: keys.generated(column) ?? null,
    identity: column.identity ?? null
  })

const normalizeReferentialAction = (action: string | null | undefined): string | null =>
  action === undefined || action === null || action === "noAction" ? null : action

const constraintShapeSignature = (
  option: Exclude<TableOptionSpec, { readonly kind: "index" }>,
  keys: TableExpressions
): string => {
  switch (option.kind) {
    case "primaryKey":
      return JSON.stringify({
        kind: option.kind,
        columns: option.columns,
        deferrable: option.deferrable ?? false,
        initiallyDeferred: option.initiallyDeferred ?? false
      })
    case "unique":
      return JSON.stringify({
        kind: option.kind,
        columns: option.columns,
        nullsNotDistinct: option.nullsNotDistinct ?? false,
        deferrable: option.deferrable ?? false,
        initiallyDeferred: option.initiallyDeferred ?? false
      })
    case "foreignKey": {
      const reference = option.references()
      return JSON.stringify({
        kind: option.kind,
        columns: option.columns,
        referencedSchemaName: reference.schemaName ?? "public",
        referencedTableName: reference.tableName,
        referencedColumns: reference.columns,
        onUpdate: normalizeReferentialAction(option.onUpdate),
        onDelete: normalizeReferentialAction(option.onDelete),
        deferrable: option.deferrable ?? false,
        initiallyDeferred: option.initiallyDeferred ?? false
      })
    }
    case "check":
      return JSON.stringify({
        kind: option.kind,
        predicate: keys.expression(option.predicate),
        noInherit: option.noInherit ?? false
      })
  }
}

type VisibleClasses = CatalogModel["visibleOperatorClasses"]

const indexShapeSignature = (
  option: Extract<TableOptionSpec, { readonly kind: "index" }>,
  keys: TableExpressions,
  visible: VisibleClasses
): string =>
  JSON.stringify({
    kind: option.kind,
    unique: option.unique ?? false,
    method: option.method ?? "btree",
    include: option.include ?? [],
    predicate: option.predicate && keys.expression(option.predicate),
    keys: indexKeysOf(option).map(key => ({
      kind: key.kind,
      ...(key.kind === "column" ? { column: key.column } : { expression: keys.expression(key.expression) }),
      order: key.order ?? "asc",
      nulls: key.nulls ?? (key.order === "desc" ? "first" : "last"),
      operatorClass: resolveClass(visible, option.method ?? "btree", key.operatorClass),
      collation: key.collation ?? null
    }))
  })

const resolveClass = (visible: VisibleClasses, method: string, name?: string) => {
  if (!name) return null
  const parts = parseQualifiedIdentifier(name)
  if (!parts || parts.length !== 1) return parts ?? name
  const found = visible?.find(entry => entry.method === method && entry.name === parts[0])
  return found ? [found.schemaName, parts[0]] : parts
}

export const optionSignature = (option: TableOptionSpec, keys: TableExpressions, visible?: VisibleClasses) =>
  option.kind === "index" ? indexShapeSignature(option, keys, visible) : constraintShapeSignature(option, keys)

export const tableShapeSignature = (table: TableModel, overloads: ReadonlySet<string>, visible?: VisibleClasses): string => {
  const keys = tableExpressions(table, overloads)
  return JSON.stringify({
    schemaName: table.schemaName ?? "public",
    // A series of matching SQL types alone cannot distinguish unrelated tables.
    columns: table.columns.map((column) => [column.name, columnSignature(column, keys)]),
    options: table.options.map(option => optionSignature(option, keys, visible)).sort()
  })
}

// Keep unsupported legacy options out of the catalog.
export const comparableOptions = (table: TableModel) =>
  table.options.flatMap((option): TableOptionSpec[] => {
    if (option?.kind !== "index") return isKnownConstraintOption(option) ? [option] : []
    const keys = indexKeysOf(option).filter(key =>
      key.kind === "column" || tryRenderDdlExpressionSql(key.expression) !== null)
    if (keys.length === 0) return []
    return [{
      ...option,
      keys: [keys[0]!, ...keys.slice(1)],
      include: Array.isArray(option.include) ? option.include.filter(c => typeof c === "string") : [],
      predicate: tryRenderDdlExpressionSql(option.predicate) !== null ? option.predicate : undefined
    }]
  })
