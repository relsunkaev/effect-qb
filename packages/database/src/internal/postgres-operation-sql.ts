import { restoreOption, restoreTable } from "./postgres-catalog-snapshot.js"
import { renderAlterDomain, renderCreateDomain } from "./postgres-domain.js"
import type { ScheduledChange, ScheduledExecution, SchemaChange, SchemaPlan } from "./postgres-operation.js"
import * as SQL from "./postgres-schema-sql.js"
import { renderSequenceOptions } from "./postgres-sequences.js"
import { stripTerminator } from "./postgres-view.js"

type Statements = { readonly sql: string; readonly rollbackSql?: string }

/** The only DDL rendering step. Consume detached operations, never application callbacks or live schema objects. */
const statements = (change: ScheduledExecution): Statements => {
  const { schema, name } = change.object
  const table = { schemaName: schema, name }
  const qualified = SQL.qualify(schema, name)
  switch (change.kind) {
    case "createSchema":
      // IF NOT EXISTS cannot establish namespace ownership. Never drop it on rollback.
      return { sql: `create schema if not exists ${SQL.quote(name)}` }
    case "createEnum":
      return { sql: SQL.renderCreateEnum(change.after), rollbackSql: SQL.renderDropEnum(change.after) }
    case "dropEnum":
      return { sql: SQL.renderDropEnum(change.before), rollbackSql: SQL.renderCreateEnum(change.before) }
    case "alterEnumAddValue":
      return { sql: `alter type ${qualified} add value if not exists '${change.member!.replaceAll("'", "''")}'` }
    case "renameEnum":
      return {
        sql: SQL.renderRenameEnum(change.before, change.after.name),
        rollbackSql: SQL.renderRenameEnum(change.after, change.before.name)
      }
    case "createDomain":
      return { sql: renderCreateDomain(change.after), rollbackSql: `drop domain ${qualified}` }
    case "alterDomain":
      return {
        sql: renderAlterDomain(change.before, change.after),
        rollbackSql: renderAlterDomain(change.after, change.before)
      }
    case "dropDomain":
      return { sql: `drop domain ${qualified}`, rollbackSql: renderCreateDomain(change.before) }
    case "createSequence":
      return { sql: `create sequence ${qualified} ${renderSequenceOptions(change.after)}`, rollbackSql: `drop sequence ${qualified}` }
    case "alterSequence":
      return {
        sql: `alter sequence ${qualified} ${renderSequenceOptions(change.after)}`,
        rollbackSql: `alter sequence ${qualified} ${renderSequenceOptions(change.before)}`
      }
    case "dropSequence":
      return { sql: `drop sequence ${qualified}` }
    case "createView": {
      const kind = change.after.materialized ? "materialized view" : "view"
      return { sql: `create ${kind} ${qualified} as ${stripTerminator(change.after.sql)}`, rollbackSql: `drop ${kind} ${qualified}` }
    }
    case "replaceView":
      return { sql: `create or replace view ${qualified} as ${stripTerminator(change.after.sql)}` }
    case "dropView":
      return { sql: `drop ${change.before.materialized ? "materialized view" : "view"} ${qualified}` }
    case "createTable":
      return { sql: SQL.renderCreateTable(restoreTable(change.after)), rollbackSql: SQL.renderDropTable(table) }
    case "dropTable":
      return { sql: SQL.renderDropTable(table) }
    case "renameTable":
      return {
        sql: SQL.renderRenameTable(change.before, change.after.name),
        rollbackSql: SQL.renderRenameTable(change.after, change.before.name)
      }
    case "addColumn":
      return { sql: SQL.renderAddColumn(table, change.after), rollbackSql: SQL.renderDropColumn(table, change.after) }
    case "dropColumn":
      return { sql: SQL.renderDropColumn(table, change.before) }
    case "renameColumn":
      return {
        sql: SQL.renderRenameColumn(table, change.before.name, change.after.name),
        rollbackSql: SQL.renderRenameColumn(table, change.after.name, change.before.name)
      }
    case "setDefault":
    case "dropDefault":
    case "setNotNull":
    case "dropNotNull":
    case "alterColumnType": {
      const attribute = change.kind === "alterColumnType" ? "type"
        : change.kind === "setDefault" || change.kind === "dropDefault" ? "default" : "nullable"
      return {
        sql: SQL.renderAlterColumn(table, change.after, attribute),
        rollbackSql: SQL.renderAlterColumn(table, change.before, attribute)
      }
    }
    case "addConstraint": {
      const option = restoreOption(change.after)
      return { sql: SQL.renderAddConstraint(table, option), rollbackSql: SQL.renderDropConstraint(table, option) }
    }
    case "dropConstraint": {
      const option = restoreOption(change.before)
      return { sql: SQL.renderDropConstraint(table, option), rollbackSql: SQL.renderAddConstraint(table, option) }
    }
    case "validateConstraint": {
      const owner = change.object.kind === "domain" ? "domain" : "table"
      return { sql: `alter ${owner} ${qualified} validate constraint ${SQL.quote(change.after.name)}` }
    }
    case "createIndex": {
      const option = restoreOption(change.after)
      return { sql: SQL.renderIndexDefinition(table, option), rollbackSql: SQL.renderDropIndex(table, option) }
    }
    case "dropIndex": {
      const option = restoreOption(change.before)
      return { sql: SQL.renderDropIndex(table, option), rollbackSql: SQL.renderIndexDefinition(table, option) }
    }
    case "renameConstraint":
    case "renameIndex": {
      const rename = change.kind === "renameIndex" ? SQL.renderRenameIndex : SQL.renderRenameConstraint
      return { sql: rename(table, change.member!, change.after.name!), rollbackSql: rename(table, change.after.name!, change.member!) }
    }
  }
}

export const renderPlan = (scheduled: readonly ScheduledChange[]): SchemaPlan => {
  const changes = scheduled.map((change): SchemaChange => {
    if (change.transaction === "manual") return change
    const rendered = statements(change)
    const reversible = rendered.rollbackSql !== undefined
    return {
      ...change, ...rendered, reversible,
      risks: reversible ? change.risks : [...change.risks, "irreversible"]
    }
  })
  const executableChanges = changes.filter(change => change.transaction !== "manual")
  return {
    changes,
    safeChanges: executableChanges.filter((change): change is SchemaPlan["safeChanges"][number] => change.safe),
    unsafeChanges: changes.filter((change): change is SchemaPlan["unsafeChanges"][number] => !change.safe),
    executableChanges,
    manualChanges: changes.filter(change => change.transaction === "manual")
  }
}
