import type { ColumnModel, DomainModel, SchemaModel } from "effect-qb/postgres/metadata"

import { inferTypeNameFromDdl } from "./postgres-catalog-refs.js"
import { objectKey } from "./postgres-identifier.js"
import { comparableDefault, comparableDomainCheck } from "./postgres-default.js"
import { validateConstraint, type PendingChange } from "./postgres-operation.js"
import { qualify, quote } from "./postgres-schema-sql.js"
import { canonicalizePostgresTypeName, comparableTypeName, inferPostgresTypeKind } from "./postgres-type-utils.js"

type Check = DomainModel["checks"][number]
const constraint = ({ name, sql, validated }: Check) =>
  `constraint ${quote(name)} check (${sql})${validated === false ? " not valid" : ""}`
const qualified = (domain: DomainModel) => qualify(domain.schemaName, domain.name)

export const renderCreateDomain = (domain: DomainModel): string => {
  const create = [
    `create domain ${qualified(domain)} as ${domain.baseType}`,
    ...(domain.defaultSql !== undefined ? [`default ${domain.defaultSql}`] : []),
    ...(domain.nullable ? [] : ["not null"]),
    ...domain.checks.filter(c => c.validated !== false).map(constraint)
  ].join(" ")
  const staged = domain.checks.filter(c => c.validated === false)
  return [create, ...staged.map(check => `alter domain ${qualified(domain)} add ${constraint(check)}`)].join(";\n")
}

const sameCheck = (check: Check, domain: DomainModel) =>
  comparableDomainCheck(domain.checks.find(current => current.name === check.name)?.sql, domain.baseType) ===
    comparableDomainCheck(check.sql, domain.baseType)

const domainChanges = (before: DomainModel, after: DomainModel) => ({
  added: after.checks.filter(check => !sameCheck(check, before)),
  removed: before.checks.filter(check => !sameCheck(check, after)),
  defaultChanged: comparableDefault(before.defaultSql, after.baseType) !== comparableDefault(after.defaultSql, after.baseType),
  nullableChanged: before.nullable !== after.nullable
})

export const renderAlterDomain = (before: DomainModel, after: DomainModel): string => {
  const { added, removed, defaultChanged, nullableChanged } = domainChanges(before, after)
  const commands: string[] = []
  for (const check of removed) commands.push(`drop constraint ${quote(check.name)}`)
  if (defaultChanged) {
    commands.push(after.defaultSql === undefined ? "drop default" : `set default ${after.defaultSql}`)
  }
  if (nullableChanged) commands.push(after.nullable ? "drop not null" : "set not null")
  for (const check of added) commands.push(`add ${constraint(check)}`)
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
        safe: true, destructive: false
      })
    } else if (comparableTypeName(before.baseType) !== comparableTypeName(after.baseType)) {
      changes.push({
        kind: "manual", object, key, before, after, summary: `change base type of domain ${key} from ${before.baseType} to ${after.baseType}`,
        safe: false, destructive: false
      })
    } else {
      // ALTER only replaces changed checks. Unchanged checks retain their
      // current state until a separate VALIDATE scans existing values.
      const checks = after.checks.map(check => {
        const current = before.checks.find(previous => previous.name === check.name)
        if (!current || !sameCheck(current, after)) return check
        if (current.validated === false && check.validated !== false) {
          changes.push(validateConstraint(object, current.name, { ...current, kind: "domainCheck" }))
        }
        return current
      })
      const { added, removed, defaultChanged, nullableChanged } = domainChanges(before, after)
      if (added.length || removed.length || defaultChanged || nullableChanged) changes.push({
        kind: "alterDomain", object, key, before, after: { ...after, checks }, summary: `alter domain ${key}`,
        safe: false, destructive: false
      })
    }
  }
  for (const [id, before] of current) {
    if (desired.has(id) || !before.managed) continue
    const { object, key } = identity(before)
    changes.push({
      kind: "dropDomain", object, key, before, summary: `drop domain ${key}`,
      safe: false, destructive: true
    })
  }
  return changes
}

/** Reuse pull's column renderer so the domain's base and its default retain their normal codecs. */
export const renderDomain = (
  domain: DomainModel,
  builder: string | undefined,
  renderColumn: (model: ColumnModel) => string,
  postgres = "Pg"
): string => {
  const namespace = builder ?? (domain.schemaName && domain.schemaName !== "public"
    ? `${postgres}.Schema.make(${JSON.stringify(domain.schemaName)})` : postgres)
  const type = inferTypeNameFromDdl(domain.baseType)
  const base = renderColumn({
    name: domain.name,
    ddlType: type.schemaName ? domain.baseType : canonicalizePostgresTypeName(domain.baseType),
    dbTypeKind: type.schemaName ? type.kind : inferPostgresTypeKind(domain.baseType),
    ...(type.schemaName ? { typeSchema: type.schemaName } : {}),
    hasDefault: domain.defaultSql !== undefined, nullable: false, generated: false,
    ...(domain.defaultSql !== undefined ? { defaultSql: domain.defaultSql } : {})
  })
  const options: string[] = []
  if (!domain.nullable) options.push("notNull: true")
  if (domain.checks.length) {
    const checks = domain.checks.map(({ name, sql }) =>
      `[${JSON.stringify(name)}]: ${postgres}.SchemaExpression.fromSql(${JSON.stringify(sql)})`)
    options.push(`checks: { ${checks.join(", ")} }`)
  }
  const suffix = options.length ? `, undefined, { ${options.join(", ")} }` : ""
  return `${namespace}.domain(${JSON.stringify(domain.name)}, ${base}${suffix})`
}
