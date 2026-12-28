import type { ColumnModel, DomainModel, SchemaModel } from "effect-qb/postgres/metadata"

import { objectKey, parseQualifiedNameLiteral } from "./postgres-catalog-refs.js"
import { comparableDefault, comparableDomainCheck } from "./postgres-default.js"
import type { PendingChange } from "./postgres-operation.js"
import { qualify, quote } from "./postgres-schema-sql.js"
import { canonicalizePostgresTypeName, inferPostgresTypeKind } from "./postgres-type-utils.js"

type Check = DomainModel["checks"][number]
const constraint = ({ name, sql }: Check) => `constraint ${quote(name)} check (${sql})`
const qualified = (domain: DomainModel) => qualify(domain.schemaName, domain.name)

const createDomain = (domain: DomainModel): string => [
  `create domain ${qualified(domain)} as ${domain.baseType}`,
  ...(domain.defaultSql !== undefined ? [`default ${domain.defaultSql}`] : []),
  ...(domain.nullable ? [] : ["not null"]),
  ...domain.checks.map(constraint)
].join(" ")

const alterDomain = (before: DomainModel, after: DomainModel): string => {
  const commands: string[] = []
  const normalize = (sql?: string) => comparableDefault(sql, after.baseType)
  const changed = (check: Check, other: DomainModel) =>
    comparableDomainCheck(other.checks.find(current => current.name === check.name)?.sql, after.baseType) !==
      comparableDomainCheck(check.sql, after.baseType)
  for (const check of before.checks) {
    if (changed(check, after)) commands.push(`drop constraint ${quote(check.name)}`)
  }
  if (normalize(before.defaultSql) !== normalize(after.defaultSql)) {
    commands.push(after.defaultSql === undefined ? "drop default" : `set default ${after.defaultSql}`)
  }
  if (before.nullable !== after.nullable) commands.push(after.nullable ? "drop not null" : "set not null")
  for (const check of after.checks) {
    if (changed(check, before)) commands.push(`add ${constraint(check)}`)
  }
  return commands.map(command => `alter domain ${qualified(after)} ${command}`).join(";\n")
}

const identity = (model: DomainModel) => {
  const schema = model.schemaName ?? "public"
  return {
    object: { kind: "domain" as const, schema, name: model.name },
    key: `${schema}.${model.name}`
  }
}

export const diffDomains = (source: SchemaModel, database: SchemaModel): readonly PendingChange[] => {
  const index = ({ domains }: SchemaModel) =>
    new Map((domains ?? []).map(domain => [objectKey(domain.schemaName, domain.name), domain]))
  const desired = index(source)
  const current = index(database)
  const changes: PendingChange[] = []
  for (const [id, after] of desired) {
    if (!after.managed) continue
    const { object, key } = identity(after)
    const before = current.get(id)
    if (!before) {
      changes.push({
        kind: "createDomain", object, key, after, summary: `create domain ${key}`,
        sql: createDomain(after), rollbackSql: `drop domain ${qualified(after)}`,
        safe: true, destructive: false
      })
    } else if (canonicalizePostgresTypeName(before.baseType) !== canonicalizePostgresTypeName(after.baseType)) {
      changes.push({
        kind: "manual", object, key, before, after, summary: `change base type of domain ${key} from ${before.baseType} to ${after.baseType}`,
        safe: false, destructive: false
      })
    } else {
      const sql = alterDomain(before, after)
      if (sql) changes.push({
        kind: "alterDomain", object, key, before, after, summary: `alter domain ${key}`,
        sql, rollbackSql: alterDomain(after, before), safe: false, destructive: false
      })
    }
  }
  for (const [id, before] of current) {
    if (desired.has(id) || !before.managed) continue
    const { object, key } = identity(before)
    changes.push({
      kind: "dropDomain", object, key, before, summary: `drop domain ${key}`,
      sql: `drop domain ${qualified(before)}`, rollbackSql: createDomain(before),
      safe: false, destructive: true
    })
  }
  return changes
}

/** Reuse pull's column renderer so the domain's base and its default retain their normal codecs. */
export const renderDomain = (
  domain: DomainModel,
  builder: string | undefined,
  renderColumn: (model: ColumnModel) => string
): string => {
  const namespace = builder ?? (domain.schemaName && domain.schemaName !== "public"
    ? `Pg.Schema.make(${JSON.stringify(domain.schemaName)})` : "Pg")
  const type = parseQualifiedNameLiteral(domain.baseType)
  const base = renderColumn({
    name: domain.name,
    ddlType: type?.schemaName ? domain.baseType : canonicalizePostgresTypeName(domain.baseType),
    dbTypeKind: type?.schemaName ? type.name : inferPostgresTypeKind(domain.baseType),
    ...(type?.schemaName ? { typeSchema: type.schemaName } : {}),
    hasDefault: domain.defaultSql !== undefined, nullable: false, generated: false,
    ...(domain.defaultSql !== undefined ? { defaultSql: domain.defaultSql } : {})
  })
  const options: string[] = []
  if (!domain.nullable) options.push("notNull: true")
  if (domain.checks.length) {
    const checks = domain.checks.map(({ name, sql }) =>
      `[${JSON.stringify(name)}]: Pg.SchemaExpression.fromSql(${JSON.stringify(sql)})`)
    options.push(`checks: { ${checks.join(", ")} }`)
  }
  const suffix = options.length ? `, undefined, { ${options.join(", ")} }` : ""
  return `${namespace}.domain(${JSON.stringify(domain.name)}, ${base}${suffix})`
}
