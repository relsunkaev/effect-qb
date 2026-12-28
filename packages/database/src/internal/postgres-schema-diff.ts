import type { ColumnModel, EnumModel, SchemaModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"
import { enumKey, tableKey, normalizeDdlExpressionSql } from "effect-qb/postgres/metadata"
import { canonicalizePostgresTypeName } from "./postgres-type-utils.js"
import {
  indexKeysOf,
  isKnownConstraintOption,
  quote,
  qualify,
  renderAlterColumn,
  renderAddColumn,
  renderAddConstraint,
  renderCreateEnum,
  renderCreateTable,
  renderDropColumn,
  renderDropConstraint,
  renderDropEnum,
  renderDropIndex,
  renderDropTable,
  renderIndexDefinition,
  renderRenameColumn,
  renderRenameConstraint,
  renderRenameIndex,
  renderRenameEnum,
  renderRenameTable
} from "./postgres-schema-sql.js"
import {
  cyclicForeignKeys,
  schemasOf,
  objectKey as modelIdentityKey,
  toColumnSnapshot,
  toOptionSnapshot,
  toTableSnapshot
} from "../postgres/catalog.js"
import { optionName } from "./postgres-catalog-graph.js"
import { comparableDefault } from "./postgres-default.js"
import { diffDomains } from "./postgres-domain.js"
import { diffSequences } from "./postgres-sequences.js"
import { diffViews } from "./postgres-view.js"
import { scheduleChanges } from "./postgres-dependencies.js"
import type { PendingChange, SchemaPlan } from "./postgres-operation.js"

export type { SchemaChange, SchemaPlan, LockEstimate, ChangeRisk } from "./postgres-operation.js"

const objectId = ({ kind, schemaName, name }: TableModel | EnumModel) =>
  ({ kind, schema: schemaName ?? "public", name })

const quoteLiteral = (value: string): string =>
  `'${value.replaceAll("'", "''")}'`

const columnSignature = (column: ColumnModel): string =>
  JSON.stringify({
    ddlType: canonicalizePostgresTypeName(column.ddlType),
    dbTypeKind: canonicalizePostgresTypeName(column.dbTypeKind),
    nullable: column.nullable,
    hasDefault: column.hasDefault,
    generated: column.generated,
    defaultSql: comparableDefault(column.defaultSql, column.ddlType) ?? null,
    generatedSql: comparableDefault(column.generatedSql, column.ddlType) ?? null,
    identity: column.identity ?? null
  })

const normalizedPredicateSql = (predicate: unknown): string | null => {
  if (predicate === undefined) {
    return null
  }
  try {
    return normalizeDdlExpressionSql(predicate as never)
  } catch {
    return null
  }
}

const normalizedIndexExpressionSql = (expression: unknown): string | null => {
  try {
    return normalizeDdlExpressionSql(expression as never)
  } catch {
    return null
  }
}

const normalizeReferentialAction = (action: string | null | undefined): string | null =>
  action === undefined || action === null || action === "noAction" ? null : action

const constraintShapeSignature = (
  option: Exclude<TableOptionSpec, { readonly kind: "index" }>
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
        predicate: normalizeDdlExpressionSql(option.predicate),
        noInherit: option.noInherit ?? false
      })
  }
}

const indexShapeSignature = (
  option: Extract<TableOptionSpec, { readonly kind: "index" }>
): string =>
  JSON.stringify({
    kind: option.kind,
    unique: option.unique ?? false,
    method: option.method ?? "btree",
    include: option.include ?? [],
    predicate: normalizedPredicateSql(option.predicate),
    keys: indexKeysOf(option)
      .map((key) => {
        if (key.kind === "column") {
          return {
            kind: key.kind,
            column: key.column,
            order: key.order ?? "asc",
            nulls: key.nulls ?? (key.order === "desc" ? "first" : "last"),
            operatorClass: key.operatorClass ?? null,
            collation: key.collation ?? null
          }
        }
        const expression = normalizedIndexExpressionSql(key.expression)
        if (expression === null) {
          return null
        }
        return {
          kind: key.kind,
          expression,
          order: key.order ?? "asc",
          nulls: key.nulls ?? (key.order === "desc" ? "first" : "last"),
          operatorClass: key.operatorClass ?? null,
          collation: key.collation ?? null
        }
      })
      .filter((key): key is NonNullable<typeof key> => key !== null)
  })

const tableShapeSignature = (table: TableModel): string =>
  JSON.stringify({
    schemaName: table.schemaName ?? "public",
    columns: table.columns.map((column) => columnSignature(column)),
    options: table.options.map((option) =>
      option.kind === "index"
        ? indexShapeSignature(option)
        : constraintShapeSignature(option))
      .sort()
  })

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
        sql: `alter type ${qualify(sourceEnum.schemaName, sourceEnum.name)} add value if not exists ${quoteLiteral(value)}`,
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

const filterConstraints = (
  table: TableModel
): readonly Exclude<TableOptionSpec, { readonly kind: "index" }>[] =>
  table.options.filter((option): option is Exclude<TableOptionSpec, { readonly kind: "index" }> => option.kind !== "index")

const filterIndexes = (
  table: TableModel
): readonly Extract<TableOptionSpec, { readonly kind: "index" }>[] =>
  table.options.filter((option): option is Extract<TableOptionSpec, { readonly kind: "index" }> => option.kind === "index")

/** Legacy table metadata may contain unsupported options. Do not promote them into the catalog. */
const normalizeOptions = (model: SchemaModel): SchemaModel => ({
  ...model,
  tables: model.tables.map((table) => ({
    ...table,
    options: table.options.flatMap((option): TableOptionSpec[] => {
      if (option?.kind !== "index") return isKnownConstraintOption(option) ? [option] : []
      const keys = indexKeysOf(option).filter(key =>
        key.kind === "column" || normalizedIndexExpressionSql(key.expression) !== null)
      if (keys.length === 0) return []
      return [{
        ...option,
        keys: [keys[0]!, ...keys.slice(1)],
        include: Array.isArray(option.include) ? option.include.filter(c => typeof c === "string") : [],
        predicate: normalizedPredicateSql(option.predicate) === null ? undefined : option.predicate
      }]
    })
  }))
})

const alterColumn = (
  table: TableModel,
  db: ColumnModel,
  source: ColumnModel
): PendingChange[] => {
  const key = `${tableKey(table.schemaName, table.name)}.${source.name}`
  const target = { key, object: objectId(table), member: source.name }
  const original = toColumnSnapshot(db)
  const desired = toColumnSnapshot(source)
  const operations: PendingChange[] = []
  let current = original
  const from = canonicalizePostgresTypeName(db.ddlType)
  const to = canonicalizePostgresTypeName(source.ddlType)
  const limit = (type: string) => /^varchar\((\d+)\)$/.exec(type)?.[1]
  const widening = limit(from) !== undefined && (to === "varchar" || Number(limit(to)) > Number(limit(from)))
  if ((from !== to && !widening) ||
    db.generated !== source.generated || comparableDefault(db.generatedSql, db.ddlType) !== comparableDefault(source.generatedSql, source.ddlType) ||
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
      sql: renderAlterColumn(table, after, "type"),
      rollbackSql: renderAlterColumn(table, current, "type"),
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
      sql: renderAlterColumn(table, after, "default"),
      rollbackSql: renderAlterColumn(table, current, "default"),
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
      sql: renderAlterColumn(table, source, "nullable"),
      rollbackSql: renderAlterColumn(table, current, "nullable"),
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
      if (option.kind !== "foreignKey") return true
      const reference = option.references()
      // A self-reference to a standalone unique index needs the index first.
      // When dropping, a redundant unique index may be the one actually bound
      // to an FK, even if a matching primary key also exists.
      const self = modelIdentityKey(table.schemaName, table.name) === modelIdentityKey(reference.schemaName, reference.tableName)
      const needsIndex = self && table.options.some(candidate => {
        if (candidate.kind !== "index" || !candidate.unique || candidate.predicate) return false
        const keys = indexKeysOf(candidate)
        return keys.length === reference.columns.length &&
          keys.every(key => key.kind === "column" && reference.columns.includes(key.column))
      })
      if (!cycles.has(option) && !needsIndex) return true
      const name = optionName(table, option)
      const owner = { object, member: name, key: `${key}.${name}`, safe: creating, destructive: !creating }
      changes.push(creating ? {
        ...owner, kind: "addConstraint",
        summary: `add constraint ${owner.key}`,
        sql: renderAddConstraint(table, option),
        after: toOptionSnapshot(option),
        rollbackSql: renderDropConstraint(table, option)
      } : {
        ...owner, kind: "dropConstraint", before: toOptionSnapshot(option),
        summary: `drop constraint ${owner.key}`,
        sql: renderDropConstraint(table, option),
        rollbackSql: renderAddConstraint(table, option)
      })
      return false
    })
    const definition = { ...table, options: inline }
    const target = { object, key, safe: creating, destructive: !creating }
    changes.push(creating ? {
      ...target, kind: "createTable",
      summary: `create table ${key}`,
      sql: renderCreateTable(definition),
      after: toTableSnapshot(definition),
      rollbackSql: renderDropTable(table)
    } : {
      ...target, kind: "dropTable", before: toTableSnapshot(definition),
      summary: `drop table ${key}`,
      sql: renderDropTable(table)
    })
    for (const option of filterIndexes(table)) {
      const name = optionName(table, option)
      const index = { ...target, member: name, key: `${key}.${name}` }
      changes.push(creating ? {
        ...index, kind: "createIndex",
        summary: `create index ${index.key}`,
        sql: renderIndexDefinition(table, option),
        after: toOptionSnapshot(option),
        rollbackSql: renderDropIndex(table, option)
      } : {
        ...index, kind: "dropIndex", before: toOptionSnapshot(option),
        summary: `drop index ${index.key}`,
        sql: renderDropIndex(table, option),
        rollbackSql: renderIndexDefinition(table, option)
      })
    }
  }
  return changes
}

const diffExistingTable = (
  sourceTable: TableModel,
  dbTable: TableModel
): readonly PendingChange[] => {
  const changes: PendingChange[] = []
  const key = tableKey(sourceTable.schemaName, sourceTable.name)

  const dbColumns = new Map(dbTable.columns.map((column) => [column.name, column]))
  const sourceColumns = new Map(sourceTable.columns.map((column) => [column.name, column]))
  const matchedDbColumns = new Set<string>()
  const matchedSourceColumns = new Set<string>()

  for (const { source, db } of pairUniqueBySignature(
    sourceTable.columns.filter((column) => !dbColumns.has(column.name)),
    dbTable.columns.filter((column) => !sourceColumns.has(column.name)),
    columnSignature,
    columnSignature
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
        sql: renderRenameColumn(sourceTable, db.name, source.name),
        rollbackSql: renderRenameColumn(sourceTable, source.name, db.name),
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
        sql: renderDropColumn(sourceTable, column),
        safe: false,
        destructive: true
      })
      continue
    }
    const sourceColumn = sourceColumns.get(column.name)!
    if (columnSignature(sourceColumn) !== columnSignature(column)) {
      changes.push(...alterColumn(sourceTable, column, sourceColumn))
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
        sql: renderAddColumn(sourceTable, column),
        rollbackSql: renderDropColumn(sourceTable, column),
        safe: isSafeColumnAddition(column),
        destructive: false
      })
    }
  }

  const dbConstraints = new Map(filterConstraints(dbTable).map((option) => [optionName(dbTable, option), option]))
  const sourceConstraints = new Map(filterConstraints(sourceTable).map((option) => [optionName(sourceTable, option), option]))
  const matchedDbConstraints = new Set<string>()
  const matchedSourceConstraints = new Set<string>()

  for (const { source, db } of pairUniqueBySignature(
    filterConstraints(sourceTable).filter((option) => !dbConstraints.has(optionName(sourceTable, option))),
    filterConstraints(dbTable).filter((option) => !sourceConstraints.has(optionName(dbTable, option))),
    constraintShapeSignature,
    constraintShapeSignature
  )) {
    const sourceName = optionName(sourceTable, source)
    const dbName = optionName(dbTable, db)
    matchedDbConstraints.add(dbName)
    matchedSourceConstraints.add(sourceName)
    if (dbName !== sourceName) {
      changes.push({
        kind: "renameConstraint",
        object: objectId(sourceTable),
        member: dbName,
        before: toOptionSnapshot(db),
        after: { ...toOptionSnapshot(source), name: sourceName },
        key: `${key}.${dbName}`,
        summary: `rename constraint ${key}.${dbName} to ${sourceName}`,
        sql: renderRenameConstraint(sourceTable, dbName, sourceName),
        rollbackSql: renderRenameConstraint(sourceTable, sourceName, dbName),
        safe: true,
        destructive: false
      })
    }
  }

  for (const [name, option] of dbConstraints) {
    if (matchedDbConstraints.has(name)) {
      continue
    }
    const next = sourceConstraints.get(name)
    if (next === undefined) {
      changes.push({
        kind: "dropConstraint",
        object: objectId(sourceTable),
        member: name,
        before: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `drop constraint ${key}.${name}`,
        sql: renderDropConstraint(sourceTable, option),
        rollbackSql: renderAddConstraint(sourceTable, option),
        safe: false,
        destructive: true
      })
      continue
    }
    if (constraintShapeSignature(option) !== constraintShapeSignature(next)) {
      changes.push({
        kind: "dropConstraint",
        object: objectId(sourceTable),
        member: name,
        before: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `replace constraint ${key}.${name} (drop)`,
        sql: renderDropConstraint(sourceTable, option),
        rollbackSql: renderAddConstraint(sourceTable, option),
        safe: false,
        destructive: true
      })
      changes.push({
        kind: "addConstraint",
        object: objectId(sourceTable),
        member: name,
        after: toOptionSnapshot(next),
        key: `${key}.${name}`,
        summary: `replace constraint ${key}.${name} (add)`,
        sql: renderAddConstraint(sourceTable, next),
        rollbackSql: renderDropConstraint(sourceTable, next),
        safe: false,
        destructive: true
      })
    }
  }

  for (const [name, option] of sourceConstraints) {
    if (matchedSourceConstraints.has(name)) {
      continue
    }
    if (!dbConstraints.has(name)) {
      changes.push({
        kind: "addConstraint",
        object: objectId(sourceTable),
        member: name,
        after: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `add constraint ${key}.${name}`,
        sql: renderAddConstraint(sourceTable, option),
        rollbackSql: renderDropConstraint(sourceTable, option),
        safe: true,
        destructive: false
      })
    }
  }

  const dbIndexes = new Map(filterIndexes(dbTable).map((option) => [optionName(dbTable, option), option]))
  const sourceIndexes = new Map(filterIndexes(sourceTable).map((option) => [optionName(sourceTable, option), option]))
  const matchedDbIndexes = new Set<string>()
  const matchedSourceIndexes = new Set<string>()

  for (const { source, db } of pairUniqueBySignature(
    filterIndexes(sourceTable).filter((option) => !dbIndexes.has(optionName(sourceTable, option))),
    filterIndexes(dbTable).filter((option) => !sourceIndexes.has(optionName(dbTable, option))),
    indexShapeSignature,
    indexShapeSignature
  )) {
    const sourceName = optionName(sourceTable, source)
    const dbName = optionName(dbTable, db)
    matchedDbIndexes.add(dbName)
    matchedSourceIndexes.add(sourceName)
    if (dbName !== sourceName) {
      changes.push({
        kind: "renameIndex",
        object: objectId(sourceTable),
        member: dbName,
        before: toOptionSnapshot(db),
        after: { ...toOptionSnapshot(source), name: sourceName },
        key: `${key}.${dbName}`,
        summary: `rename index ${key}.${dbName} to ${sourceName}`,
        sql: renderRenameIndex(sourceTable, dbName, sourceName),
        rollbackSql: renderRenameIndex(sourceTable, sourceName, dbName),
        safe: true,
        destructive: false
      })
    }
  }

  for (const [name, option] of dbIndexes) {
    if (matchedDbIndexes.has(name)) {
      continue
    }
    const next = sourceIndexes.get(name)
    if (next === undefined) {
      changes.push({
        kind: "dropIndex",
        object: objectId(sourceTable),
        member: name,
        before: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `drop index ${key}.${name}`,
        sql: renderDropIndex(sourceTable, option),
        rollbackSql: renderIndexDefinition(sourceTable, option),
        safe: false,
        destructive: true
      })
      continue
    }
    if (indexShapeSignature(option) !== indexShapeSignature(next)) {
      changes.push({
        kind: "dropIndex",
        object: objectId(sourceTable),
        member: name,
        before: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `replace index ${key}.${name} (drop)`,
        sql: renderDropIndex(sourceTable, option),
        rollbackSql: renderIndexDefinition(sourceTable, option),
        safe: false,
        destructive: true
      })
      changes.push({
        kind: "createIndex",
        object: objectId(sourceTable),
        member: name,
        after: toOptionSnapshot(next),
        key: `${key}.${name}`,
        summary: `replace index ${key}.${name} (create)`,
        sql: renderIndexDefinition(sourceTable, next),
        rollbackSql: renderDropIndex(sourceTable, next),
        safe: false,
        destructive: true
      })
    }
  }

  for (const [name, option] of sourceIndexes) {
    if (matchedSourceIndexes.has(name)) {
      continue
    }
    if (!dbIndexes.has(name)) {
      changes.push({
        kind: "createIndex",
        object: objectId(sourceTable),
        member: name,
        after: toOptionSnapshot(option),
        key: `${key}.${name}`,
        summary: `create index ${key}.${name}`,
        sql: renderIndexDefinition(sourceTable, option),
        rollbackSql: renderDropIndex(sourceTable, option),
        safe: true,
        destructive: false
      })
    }
  }

  return changes
}

export const planPostgresSchemaDiff = (
  desired: SchemaModel,
  observed: SchemaModel
): SchemaPlan => {
  const changes: PendingChange[] = []

  const source = normalizeOptions(desired)
  const database = normalizeOptions(observed)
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
        sql: `create schema if not exists ${quote(schemaName)}`,
        // IF NOT EXISTS cannot establish whether we own this namespace. Never drop it on rollback.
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
        sql: renderRenameEnum(dbEnum, sourceEnum.name),
        rollbackSql: renderRenameEnum(sourceEnum, dbEnum.name),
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
      sql: renderCreateEnum(enumType),
      rollbackSql: renderDropEnum(enumType),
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
        sql: renderDropEnum(enumType),
        rollbackSql: renderCreateEnum(enumType),
        safe: false,
        destructive: true
      })
    }
  }

  changes.push(...diffDomains(source, database), ...diffSequences(source, database), ...diffViews(source, database))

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
      changes.push(...diffExistingTable(table, dbTable))
    }
  }

  for (const { source: sourceTable, db: dbTable } of pairUniqueBySignature(
    source.tables.filter((table) => !dbTables.has(modelIdentityKey(table.schemaName, table.name))),
    database.tables.filter((table) => !sourceTables.has(modelIdentityKey(table.schemaName, table.name))),
    tableShapeSignature,
    tableShapeSignature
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
      sql: renderRenameTable(dbTable, sourceTable.name),
      rollbackSql: renderRenameTable(sourceTable, dbTable.name),
      safe: true,
      destructive: false
    })
    changes.push(...diffExistingTable(sourceTable, dbTable))
  }

  const added = source.tables.filter(table => !matchedSourceTableKeys.has(modelIdentityKey(table.schemaName, table.name)))
  const removed = database.tables.filter(table => !matchedDbTableKeys.has(modelIdentityKey(table.schemaName, table.name)))
  changes.push(...tableChanges(added, "create"), ...tableChanges(removed, "drop"))
  return scheduleChanges(changes, source, database)
}
