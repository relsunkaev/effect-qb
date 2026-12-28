import type { ColumnModel, DdlExpressionLike, EnumModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"
import { enumKey, tableKey, normalizeDdlExpressionSql } from "effect-qb/postgres/metadata"
import { canonicalizePostgresTypeName, comparableTypeName } from "./postgres-type-utils.js"
import { indexKeysOf, isKnownConstraintOption, qualify } from "./postgres-schema-sql.js"
import { parseQualifiedNameLiteral } from "./postgres-catalog-refs.js"
import { renderPlan } from "./postgres-operation-sql.js"
import {
  cyclicForeignKeys,
  schemasOf,
  objectKey as modelIdentityKey,
  toColumnSnapshot,
  toOptionSnapshot,
  toTableSnapshot
} from "../postgres/catalog.js"
import { optionName, type CatalogModel } from "./postgres-catalog-graph.js"
import { restoreTable } from "./postgres-catalog-snapshot.js"
import { comparableDefault, tableExpressions, type TableExpressions } from "./postgres-default.js"
import { diffDomains } from "./postgres-domain.js"
import { diffExtensions } from "./postgres-extensions.js"
import { diffSequences } from "./postgres-sequences.js"
import { diffViews } from "./postgres-view.js"
import { scheduleChanges } from "./postgres-dependencies.js"
import { validateConstraint, type PendingChange, type SchemaPlan } from "./postgres-operation.js"

export type { SchemaChange, SchemaPlan, LockEstimate, ChangeRisk } from "./postgres-operation.js"

const objectId = ({ kind, schemaName, name }: TableModel | EnumModel) =>
  ({ kind, schema: schemaName ?? "public", name })

const quoteLiteral = (value: string): string =>
  `'${value.replaceAll("'", "''")}'`

// Declarations identify the enum or domain element; PostgreSQL identifies
// its array as a base type. Use the qualified SQL name for both.
const namedType = ({ typeKind, typeSchema }: ColumnModel) =>
  typeKind === "e" || typeKind === "d" || (typeSchema !== undefined && typeSchema !== "pg_catalog")

const columnType = (column: ColumnModel): string => {
  const { ddlType, typeSchema } = column
  if (namedType(column)) {
    const base = ddlType.replace(/(?:\[\])+$/, "")
    const name = parseQualifiedNameLiteral(base)
    if (name && !name.schemaName) return comparableTypeName(qualify(typeSchema, name.name) + ddlType.slice(base.length))
  }
  return comparableTypeName(ddlType)
}

const columnSignature = (column: ColumnModel, keys: TableExpressions): string =>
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

const isIndexExpression = (expression: DdlExpressionLike | undefined): boolean => {
  if (expression === undefined) return false
  try {
    normalizeDdlExpressionSql(expression)
    return true
  } catch {
    return false
  }
}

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

const indexShapeSignature = (
  option: Extract<TableOptionSpec, { readonly kind: "index" }>,
  keys: TableExpressions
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
      operatorClass: key.operatorClass ?? null,
      collation: key.collation ?? null
    }))
  })

const optionSignature = (option: TableOptionSpec, keys: TableExpressions) =>
  option.kind === "index" ? indexShapeSignature(option, keys) : constraintShapeSignature(option, keys)

const tableShapeSignature = (table: TableModel, overloads: ReadonlySet<string>): string => {
  const keys = tableExpressions(table, overloads)
  return JSON.stringify({
    schemaName: table.schemaName ?? "public",
    // A series of matching SQL types alone cannot distinguish unrelated tables.
    columns: table.columns.map((column) => [column.name, columnSignature(column, keys)]),
    options: table.options.map(option => optionSignature(option, keys)).sort()
  })
}

const isSafeColumnAddition = (column: ColumnModel): boolean =>
  column.nullable || column.hasDefault || column.generated || column.identity !== undefined

const pairUniqueBySignature = <Source, Db>(
  sourceItems: readonly Source[],
  dbItems: readonly Db[],
  sourceSignatureOf: (item: Source) => string,
  dbSignatureOf: (item: Db) => string
): readonly { readonly source: Source; readonly db: Db }[] => {
  const sourceBySignature = new Map<string, Source[]>()
  for (const item of sourceItems) {
    const signature = sourceSignatureOf(item)
    const list = sourceBySignature.get(signature) ?? []
    list.push(item)
    sourceBySignature.set(signature, list)
  }
  const dbBySignature = new Map<string, Db[]>()
  for (const item of dbItems) {
    const signature = dbSignatureOf(item)
    const list = dbBySignature.get(signature) ?? []
    list.push(item)
    dbBySignature.set(signature, list)
  }
  const pairs: Array<{ readonly source: Source; readonly db: Db }> = []
  for (const [signature, source] of sourceBySignature) {
    const db = dbBySignature.get(signature)
    if (source.length === 1 && db?.length === 1) {
      pairs.push({
        source: source[0]!,
        db: db[0]!
      })
    }
  }
  return pairs
}

const diffEnum = (
  sourceEnum: EnumModel,
  dbEnum: EnumModel
): readonly PendingChange[] => {
  const key = enumKey(sourceEnum.schemaName, sourceEnum.name)
  const sharedPrefix = dbEnum.values.every((value, index) => sourceEnum.values[index] === value)
  if (sharedPrefix && sourceEnum.values.length > dbEnum.values.length) {
    return sourceEnum.values
      .slice(dbEnum.values.length)
      .map((value, index): PendingChange => ({
        kind: "alterEnumAddValue",
        object: objectId(sourceEnum),
        member: value,
        before: { ...dbEnum, values: sourceEnum.values.slice(0, dbEnum.values.length + index) },
        after: { ...sourceEnum, values: sourceEnum.values.slice(0, dbEnum.values.length + index + 1) },
        key,
        summary: `add enum value ${quoteLiteral(value)} to ${key}`,
        safe: true,
        destructive: false
      }))
  }
  if (sharedPrefix && sourceEnum.values.length === dbEnum.values.length) {
    return []
  }
  return [{
    kind: "manual",
    object: objectId(sourceEnum),
    before: dbEnum,
    after: sourceEnum,
    key,
    summary: `manual enum migration required for ${key}`,
    safe: false,
    destructive: true
  }]
}

const enumShapeSignature = (enumType: EnumModel): string =>
  JSON.stringify({
    schemaName: enumType.schemaName ?? "public",
    values: enumType.values
  })

const filterIndexes = (
  table: TableModel
): readonly Extract<TableOptionSpec, { readonly kind: "index" }>[] =>
  table.options.filter((option): option is Extract<TableOptionSpec, { readonly kind: "index" }> => option.kind === "index")

/** Comparison and scheduling must see the same inputs, including resolved foreign keys.
 * Only tables can contain live declarations, codecs and callbacks. Their snapshot
 * conversion removes these values and copies nested data before we restore them.
 */
const detachCatalog = ({ tables, ...metadata }: CatalogModel): CatalogModel => ({
  ...structuredClone(metadata),
  tables: tables.map((table) => restoreTable(toTableSnapshot({
    ...table,
    // Keep unsupported legacy options out of the catalog.
    options: table.options.flatMap((option): TableOptionSpec[] => {
      if (option?.kind !== "index") return isKnownConstraintOption(option) ? [option] : []
      const keys = indexKeysOf(option).filter(key =>
        key.kind === "column" || isIndexExpression(key.expression))
      if (keys.length === 0) return []
      return [{
        ...option,
        keys: [keys[0]!, ...keys.slice(1)],
        include: Array.isArray(option.include) ? option.include.filter(c => typeof c === "string") : [],
        predicate: isIndexExpression(option.predicate) ? option.predicate : undefined
      }]
    })
  })))
})

const alterColumn = (
  table: TableModel,
  db: ColumnModel,
  source: ColumnModel,
  generationChanged: boolean
): PendingChange[] => {
  const key = `${tableKey(table.schemaName, table.name)}.${source.name}`
  const target = { key, object: objectId(table), member: source.name }
  const original = toColumnSnapshot(db)
  const desired = toColumnSnapshot(source)
  const operations: PendingChange[] = []
  let current = original
  const from = columnType(db)
  const to = columnType(source)
  const limit = (type: string) => /^varchar\((\d+)\)$/.exec(type)?.[1]
  const widening = limit(from) !== undefined && (to === "varchar" || Number(limit(to)) > Number(limit(from))) &&
    [db, source].every(c => (!c.typeKind || c.typeKind === "b") && (!c.typeSchema || c.typeSchema === "pg_catalog"))
  if ((from !== to && !widening) ||
    db.generated !== source.generated || generationChanged ||
    db.identity?.generation !== source.identity?.generation ||
    (db.hasDefault !== source.hasDefault && db.defaultSql === source.defaultSql)) {
    return [{
      ...target,
      kind: "manual",
      before: original,
      after: desired,
      summary: `manual column migration required for ${key}`,
      safe: false,
      destructive: true
    }]
  }

  if (widening) {
    const after = { ...current, ddlType: desired.ddlType, dbTypeKind: desired.dbTypeKind }
    operations.push({
      ...target,
      kind: "alterColumnType",
      before: current, after,
      summary: `widen column ${key} from ${from} to ${to}`,
      safe: true,
      destructive: false
    })
    current = after
  }
  if (comparableDefault(db.defaultSql, db.ddlType) !== comparableDefault(source.defaultSql, source.ddlType)) {
    const drop = source.defaultSql === undefined
    const after = { ...current, defaultSql: source.defaultSql, hasDefault: source.hasDefault }
    operations.push({
      ...target,
      kind: drop ? "dropDefault" : "setDefault",
      before: current, after,
      summary: `${drop ? "drop" : "set"} default for ${key}`,
      safe: true,
      destructive: false
    })
    current = after
  }
  if (db.nullable !== source.nullable) {
    operations.push({
      ...target,
      kind: source.nullable ? "dropNotNull" : "setNotNull",
      before: current, after: desired,
      summary: `${source.nullable ? "drop" : "set"} not null for ${key}`,
      safe: source.nullable,
      destructive: false
    })
  }
  return operations
}

const tableChanges = (tables: readonly TableModel[], direction: "create" | "drop"): PendingChange[] => {
  const changes: PendingChange[] = []
  const cycles = cyclicForeignKeys(tables)
  const creating = direction === "create"
  for (const table of tables) {
    const key = tableKey(table.schemaName, table.name)
    const object = objectId(table)
    const inline = table.options.filter(option => {
      if (option.kind === "index") return false
      // PostgreSQL only preserves NOT VALID on ALTER TABLE ADD CONSTRAINT.
      if (!("validated" in option && option.validated === false)) {
        if (option.kind !== "foreignKey") return true
        const reference = option.references()
        // A self-reference to a standalone unique index needs the index first.
        // A redundant unique index may also be the one bound to an FK on drop.
        const self = modelIdentityKey(table.schemaName, table.name) === modelIdentityKey(reference.schemaName, reference.tableName)
        const needsIndex = self && table.options.some(candidate => {
          if (candidate.kind !== "index" || !candidate.unique || candidate.predicate) return false
          const keys = indexKeysOf(candidate)
          return keys.length === reference.columns.length &&
            keys.every(key => key.kind === "column" && reference.columns.includes(key.column))
        })
        if (!cycles.has(option) && !needsIndex) return true
      }
      const name = optionName(table, option)
      const owner = { object, member: name, key: `${key}.${name}`, safe: creating, destructive: !creating }
      changes.push(creating ? {
        ...owner, kind: "addConstraint",
        summary: `add constraint ${owner.key}`,
        after: toOptionSnapshot(option)
      } : {
        ...owner, kind: "dropConstraint", before: toOptionSnapshot(option),
        summary: `drop constraint ${owner.key}`
      })
      return false
    })
    const definition = { ...table, options: inline }
    const target = { object, key, safe: creating, destructive: !creating }
    changes.push(creating ? {
      ...target, kind: "createTable",
      summary: `create table ${key}`,
      after: toTableSnapshot(definition)
    } : {
      ...target, kind: "dropTable", before: toTableSnapshot(definition),
      summary: `drop table ${key}`
    })
    for (const option of filterIndexes(table)) {
      const name = optionName(table, option)
      const index = { ...target, member: name, key: `${key}.${name}` }
      changes.push(creating ? {
        ...index, kind: "createIndex",
        summary: `create index ${index.key}`,
        after: toOptionSnapshot(option)
      } : {
        ...index, kind: "dropIndex", before: toOptionSnapshot(option),
        summary: `drop index ${index.key}`
      })
    }
  }
  return changes
}

const diffExistingTable = (
  sourceTable: TableModel,
  dbTable: TableModel,
  overloads: ReadonlySet<string>
): readonly PendingChange[] => {
  const desired = tableExpressions(sourceTable, overloads)
  const observed = tableExpressions(dbTable, overloads)
  const changes: PendingChange[] = []
  const key = tableKey(sourceTable.schemaName, sourceTable.name)

  const dbColumns = new Map(dbTable.columns.map((column) => [column.name, column]))
  const sourceColumns = new Map(sourceTable.columns.map((column) => [column.name, column]))
  const matchedDbColumns = new Set<string>()
  const matchedSourceColumns = new Set<string>()

  for (const { source, db } of pairUniqueBySignature(
    sourceTable.columns.filter((column) => !dbColumns.has(column.name)),
    dbTable.columns.filter((column) => !sourceColumns.has(column.name)),
    column => columnSignature(column, desired),
    column => columnSignature(column, observed)
  )) {
    matchedDbColumns.add(db.name)
    matchedSourceColumns.add(source.name)
    if (db.name !== source.name) {
      changes.push({
        kind: "renameColumn",
        object: objectId(sourceTable),
        member: db.name,
        before: toColumnSnapshot(db),
        after: toColumnSnapshot(source),
        key: `${key}.${db.name}`,
        summary: `rename column ${key}.${db.name} to ${source.name}`,
        safe: true,
        destructive: false
      })
    }
  }

  for (const column of dbTable.columns) {
    if (matchedDbColumns.has(column.name)) {
      continue
    }
    if (!sourceColumns.has(column.name)) {
      changes.push({
        kind: "dropColumn",
        object: objectId(sourceTable),
        member: column.name,
        before: toColumnSnapshot(column),
        key: `${key}.${column.name}`,
        summary: `drop column ${key}.${column.name}`,
        safe: false,
        destructive: true
      })
      continue
    }
    const sourceColumn = sourceColumns.get(column.name)!
    if (columnSignature(sourceColumn, desired) !== columnSignature(column, observed)) {
      const generationChanged = observed.generated(column) !== desired.generated(sourceColumn)
      changes.push(...alterColumn(sourceTable, column, sourceColumn, generationChanged))
    }
  }

  for (const column of sourceTable.columns) {
    if (matchedSourceColumns.has(column.name)) {
      continue
    }
    const dbColumn = dbColumns.get(column.name)
    if (dbColumn === undefined) {
      changes.push({
        kind: "addColumn",
        object: objectId(sourceTable),
        member: column.name,
        after: toColumnSnapshot(column),
        key: `${key}.${column.name}`,
        summary: `add column ${key}.${column.name}`,
        safe: isSafeColumnAddition(column),
        destructive: false
      })
    }
  }

  return [...changes, ...diffOptions(sourceTable, namedOptions(sourceTable, desired), namedOptions(dbTable, observed))]
}

// Index and constraint names occupy distinct namespaces. A check constraint
// and an unrelated index can share a name even on the same table.
const namedOptions = (table: TableModel, keys: TableExpressions) => new Map(table.options.map(option => {
  const name = optionName(table, option)
  const id = option.kind === "index" ? `index:${name}` : `constraint:${name}`
  return [id, { id, name, option, signature: optionSignature(option, keys) }] as const
}))

const diffOptions = (
  table: TableModel,
  desired: ReturnType<typeof namedOptions>,
  observed: ReturnType<typeof namedOptions>
): PendingChange[] => {
  const changes: PendingChange[] = []
  const owner = (name: string) => ({
    object: objectId(table), member: name, key: `${tableKey(table.schemaName, table.name)}.${name}`
  })
  const shape = (item: { readonly signature: string }) => item.signature
  // NOT VALID allows deferred validation. It never weakens a check which
  // PostgreSQL already validated. Validation is separate from shape changes.
  const compareValidation = (before: TableOptionSpec, after: TableOptionSpec, name: string) => {
    if ((before.kind === "check" || before.kind === "foreignKey") && before.validated === false &&
        (after.kind === "check" || after.kind === "foreignKey") && after.validated !== false) {
      changes.push(validateConstraint(objectId(table), name, toOptionSnapshot(before)))
    }
  }

  // A uniquely matched shape can be renamed without dropping its data or
  // validity guarantees. Match only options that have no same-name target.
  for (const { source: next, db: old } of pairUniqueBySignature(
    [...desired.values()].filter(item => !observed.has(item.id)),
    [...observed.values()].filter(item => !desired.has(item.id)),
    shape, shape
  )) {
    const target = { ...owner(old.name), safe: true, destructive: false }
    if (next.option.kind === "index" && old.option.kind === "index") {
      changes.push({
        ...target, kind: "renameIndex",
        before: toOptionSnapshot(old.option), after: { ...toOptionSnapshot(next.option), name: next.name },
        summary: `rename index ${target.key} to ${next.name}`
      })
    } else if (next.option.kind !== "index" && old.option.kind !== "index") {
      changes.push({
        ...target, kind: "renameConstraint",
        before: toOptionSnapshot(old.option), after: { ...toOptionSnapshot(old.option), name: next.name },
        summary: `rename constraint ${target.key} to ${next.name}`
      })
      compareValidation(old.option, next.option, next.name)
    }
    desired.delete(next.id)
    observed.delete(old.id)
  }

  for (const { id, name, option, signature } of observed.values()) {
    const replacement = desired.get(id)
    if (replacement?.signature === signature) {
      compareValidation(option, replacement.option, name)
      continue
    }
    const target = { ...owner(name), safe: false, destructive: true }
    const type = option.kind === "index" ? "index" : "constraint"
    const summary = replacement ? `replace ${type} ${target.key} (drop)` : `drop ${type} ${target.key}`
    changes.push(option.kind === "index" ? {
      ...target, summary, kind: "dropIndex", before: toOptionSnapshot(option)
    } : {
      ...target, summary, kind: "dropConstraint", before: toOptionSnapshot(option)
    })
  }

  for (const { id, name, option, signature } of desired.values()) {
    const previous = observed.get(id)
    if (previous?.signature === signature) continue
    const target = { ...owner(name), safe: !previous, destructive: !!previous }
    changes.push(option.kind === "index" ? {
      ...target, kind: "createIndex", after: toOptionSnapshot(option),
      summary: previous ? `replace index ${target.key} (create)` : `create index ${target.key}`
    } : {
      ...target, kind: "addConstraint", after: toOptionSnapshot(option),
      summary: previous ? `replace constraint ${target.key} (add)` : `add constraint ${target.key}`
    })
  }
  return changes
}

export const comparePostgresSchemas = (
  desired: CatalogModel,
  observed: CatalogModel
) => {
  const changes: PendingChange[] = []

  const source = detachCatalog(desired)
  const database = detachCatalog(observed)
  const dbSchemas = new Set(schemasOf(database))
  const managed = {
    ...source,
    sequences: source.sequences?.filter(item => item.managed),
    domains: source.domains?.filter(item => item.managed)
  }
  for (const schemaName of schemasOf(managed)) {
    if (!dbSchemas.has(schemaName)) {
      changes.push({
        kind: "createSchema",
        object: { kind: "schema", schema: schemaName, name: schemaName },
        after: { name: schemaName },
        key: schemaName,
        summary: `create schema ${schemaName}`,
        safe: true,
        destructive: false
      })
    }
  }

  const dbEnums = new Map(database.enums.map((enumType) => [modelIdentityKey(enumType.schemaName, enumType.name), enumType]))
  const sourceEnums = new Map(source.enums.map((enumType) => [modelIdentityKey(enumType.schemaName, enumType.name), enumType]))
  const matchedDbEnumKeys = new Set<string>()
  const matchedSourceEnumKeys = new Set<string>()

  for (const enumType of source.enums) {
    const identityKey = modelIdentityKey(enumType.schemaName, enumType.name)
    const dbEnum = dbEnums.get(identityKey)
    if (dbEnum !== undefined) {
      matchedDbEnumKeys.add(identityKey)
      matchedSourceEnumKeys.add(identityKey)
      changes.push(...diffEnum(enumType, dbEnum))
    }
  }

  for (const { source: sourceEnum, db: dbEnum } of pairUniqueBySignature(
    source.enums.filter((enumType) => !dbEnums.has(modelIdentityKey(enumType.schemaName, enumType.name))),
    database.enums.filter((enumType) => !sourceEnums.has(modelIdentityKey(enumType.schemaName, enumType.name))),
    enumShapeSignature,
    enumShapeSignature
  )) {
    const sourceKey = enumKey(sourceEnum.schemaName, sourceEnum.name)
    const dbKey = enumKey(dbEnum.schemaName, dbEnum.name)
    matchedSourceEnumKeys.add(modelIdentityKey(sourceEnum.schemaName, sourceEnum.name))
    matchedDbEnumKeys.add(modelIdentityKey(dbEnum.schemaName, dbEnum.name))
    if (sourceKey !== dbKey) {
      changes.push({
        kind: "renameEnum",
        object: objectId(sourceEnum),
        before: dbEnum,
        after: sourceEnum,
        key: dbKey,
        summary: `rename enum ${dbKey} to ${sourceKey}`,
        safe: true,
        destructive: false
      })
    }
  }

  for (const enumType of source.enums) {
    const key = enumKey(enumType.schemaName, enumType.name)
    const identityKey = modelIdentityKey(enumType.schemaName, enumType.name)
    if (matchedSourceEnumKeys.has(identityKey) || dbEnums.has(identityKey)) {
      continue
    }
    changes.push({
      kind: "createEnum",
      object: objectId(enumType),
      after: enumType,
      key,
      summary: `create enum ${key}`,
      safe: true,
      destructive: false
    })
  }

  for (const enumType of database.enums) {
    const key = enumKey(enumType.schemaName, enumType.name)
    const identityKey = modelIdentityKey(enumType.schemaName, enumType.name)
    if (!matchedDbEnumKeys.has(identityKey) && !sourceEnums.has(identityKey)) {
      changes.push({
        kind: "dropEnum",
        object: objectId(enumType),
        before: enumType,
        key,
        summary: `drop enum ${key}`,
        safe: false,
        destructive: true
      })
    }
  }

  changes.push(...diffExtensions(source, database), ...diffDomains(source, database),
    ...diffSequences(source, database), ...diffViews(source, database))

  const overloads = new Set([...(database.textFunctionOverloads ?? []), ...(source.textFunctionOverloads ?? [])])
  const shape = (table: TableModel) => tableShapeSignature(table, overloads)
  const dbTables = new Map(database.tables.map((table) => [modelIdentityKey(table.schemaName, table.name), table]))
  const sourceTables = new Map(source.tables.map((table) => [modelIdentityKey(table.schemaName, table.name), table]))
  const matchedDbTableKeys = new Set<string>()
  const matchedSourceTableKeys = new Set<string>()

  for (const table of source.tables) {
    const identityKey = modelIdentityKey(table.schemaName, table.name)
    const dbTable = dbTables.get(identityKey)
    if (dbTable !== undefined) {
      matchedDbTableKeys.add(identityKey)
      matchedSourceTableKeys.add(identityKey)
      changes.push(...diffExistingTable(table, dbTable, overloads))
    }
  }

  for (const { source: sourceTable, db: dbTable } of pairUniqueBySignature(
    source.tables.filter((table) => !dbTables.has(modelIdentityKey(table.schemaName, table.name))),
    database.tables.filter((table) => !sourceTables.has(modelIdentityKey(table.schemaName, table.name))),
    shape, shape
  )) {
    const sourceKey = tableKey(sourceTable.schemaName, sourceTable.name)
    const dbKey = tableKey(dbTable.schemaName, dbTable.name)
    matchedDbTableKeys.add(modelIdentityKey(dbTable.schemaName, dbTable.name))
    matchedSourceTableKeys.add(modelIdentityKey(sourceTable.schemaName, sourceTable.name))
    changes.push({
      kind: "renameTable",
      object: objectId(sourceTable),
      before: toTableSnapshot(dbTable),
      after: toTableSnapshot(sourceTable),
      key: dbKey,
      summary: `rename table ${dbKey} to ${sourceKey}`,
      safe: true,
      destructive: false
    })
    changes.push(...diffExistingTable(sourceTable, dbTable, overloads))
  }

  const added = source.tables.filter(table => !matchedSourceTableKeys.has(modelIdentityKey(table.schemaName, table.name)))
  const removed = database.tables.filter(table => !matchedDbTableKeys.has(modelIdentityKey(table.schemaName, table.name)))
  changes.push(...tableChanges(added, "create"), ...tableChanges(removed, "drop"))
  return { changes, source, database }
}

export const planPostgresSchemaDiff = (desired: CatalogModel, observed: CatalogModel): SchemaPlan => {
  const { changes, source, database } = comparePostgresSchemas(desired, observed)
  return renderPlan(scheduleChanges(changes, source, database))
}
