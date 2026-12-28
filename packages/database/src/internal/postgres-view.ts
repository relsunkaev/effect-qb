import * as PgTypes from "@effect/sql-pg/PgTypes"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlSchema from "effect/sql/SqlSchema"
import type { SchemaModel, ViewModel } from "effect-qb/postgres/metadata"
import { astMapper, locationOf, parse, type PGNode } from "pgsql-ast-parser"
import { objectKey } from "./postgres-catalog-refs.js"
import type { FilterConfig } from "./postgres-config.js"
import type { PendingChange } from "./postgres-operation.js"
import { qualify } from "./postgres-schema-sql.js"

const textArray = (values: readonly string[] | undefined) =>
  Result.getOrThrow(PgTypes.array(values?.length ? values : null, PgTypes.OID.text))

const ViewRow = Schema.Struct({
  schema_name: Schema.String,
  view_name: Schema.String,
  materialized: Schema.Boolean,
  definition: Schema.String,
  dependency_schema: Schema.NullOr(Schema.String),
  dependency_name: Schema.NullOr(Schema.String)
})

const stripTerminator = (sql: string) => sql.trim().replace(/;$/, "")

/** Introspect direct relation dependencies from PostgreSQL's rewrite rules. */
export const readViews = (filter?: FilterConfig): Effect.Effect<readonly ViewModel[], unknown, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* SqlSchema.findAll({
      Request: Schema.Struct({}),
      Result: ViewRow,
      execute: () => sql.unsafe(`
        select n.nspname as schema_name, v.relname as view_name,
               v.relkind = 'm' as materialized, pg_get_viewdef(v.oid, false) as definition,
               refs.schema_name as dependency_schema, refs.name as dependency_name
          from pg_class v
          join pg_namespace n on v.relnamespace = n.oid
          left join lateral (
            select distinct rn.nspname as schema_name, r.relname as name
              from pg_rewrite w
              join pg_depend d on d.objid = w.oid and d.classid = 'pg_rewrite'::regclass
              join pg_class r on d.refobjid = r.oid and d.refclassid = 'pg_class'::regclass
              join pg_namespace rn on r.relnamespace = rn.oid
             where w.ev_class = v.oid and w.rulename = '_RETURN' and r.oid <> v.oid
          ) refs on true
         where v.relkind in ('v', 'm')
           and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
           and ($1::text[] is null or n.nspname = any($1))
           and ($2::text[] is null or v.relname = any($2))
         order by 1, 2, 5, 6
      `, [textArray(filter?.schemas), textArray(filter?.tables)])
    })({})
    const views = new Map<string, ViewModel>()
    for (const row of rows) {
      const key = objectKey(row.schema_name, row.view_name)
      const dependencies = [...(views.get(key)?.dependencies ?? [])]
      if (row.dependency_schema !== null && row.dependency_name !== null) {
        dependencies.push({ schemaName: row.dependency_schema, name: row.dependency_name })
      }
      views.set(key, {
        kind: "view", schemaName: row.schema_name, name: row.view_name,
        sql: stripTerminator(row.definition), materialized: row.materialized, dependencies
      })
    }
    return [...views.values()]
  })

/** Raw SQL is deliberately metadata only. PostgreSQL cannot recover application codecs. */
export const renderView = (model: ViewModel, builder = "Pg"): string =>
  `${builder}.View.fromSql(${JSON.stringify({
    schemaName: model.schemaName ?? "public", name: model.name,
    materialized: model.materialized, sql: model.sql, dependencies: model.dependencies
  })})`

// Walk every property, including DISTINCT ON and window clauses omitted by the
// parser's visitor. Compare numeric tokens without rounding them to JS numbers.
const canonicalQuery = (value: unknown, sql: string): unknown => {
  if (Array.isArray(value)) return value.map(item => canonicalQuery(item, sql))
  if (value === null || typeof value !== "object") return value
  const node = value as PGNode & Record<string, unknown>
  switch (node.type) {
    case "select":
      if (node.for) throw new Error("Views cannot contain locks")
      break
    case "parameter":
    case "insert":
    case "update":
    case "delete":
    case "merge":
      throw new Error("Views cannot contain mutations, locks or unbound parameters")
    case "integer":
    case "numeric": {
      const { start, end } = locationOf(node)
      return { type: node.type, value: sql.slice(start, end) }
    }
  }
  return Object.fromEntries(Object.keys(node).filter(key => key !== "_location").sort()
    .map(key => [key, canonicalQuery(node[key], sql)]))
}

// PostgreSQL removes redundant aliases and relation qualifiers from single-source projections.
// Normalize the parsed references so string literals, mixed-case names and actual aliases survive.
const normalizeViewQuery = (sql: string): string => {
  const statements = parse(sql, { locationTracking: true })
  const statement = statements[0]
  if (statements.length !== 1 || !statement ||
    !["select", "union", "union all", "with", "with recursive", "values"].includes(statement.type)) {
    throw new Error("A view requires a single query")
  }
  let soleSource: string | undefined
  const mapper = astMapper((base) => ({
    selection(value) {
      const previous = soleSource
      const source = value.from?.length === 1 ? value.from[0] : undefined
      // ORDER BY may resolve an unqualified name to a projection alias
      // instead of the input column with the same name.
      const shadows = value.orderBy?.some(({ by }) => by.type === "ref" &&
        value.columns?.some(({ expr, alias }) => alias?.name === by.name &&
          (expr.type !== "ref" || expr.name !== by.name)))
      soleSource = !shadows && source?.type === "table" ? source.name.alias ?? source.name.name : undefined
      const result = base.super().selection(value)
      soleSource = previous
      return result
    },
    selectionColumn(value) {
      const { expr, alias } = value
      return base.super().selectionColumn(expr.type === "ref" && expr.name === alias?.name ? { expr } : value)
    },
    ref(value) {
      return soleSource && value.table?.name === soleSource ? { type: "ref", name: value.name } : value
    },
    cast(value) {
      // pg_get_viewdef resolves untyped string literals to text. A column
      // cast, another SQL type or a user-defined type named text is significant.
      const { operand, to } = value
      if (to.kind !== "array" && !to.doubleQuoted && !to.config &&
        (to.schema === undefined || to.schema === "pg_catalog")) {
        if (to.name === "text" && (operand.type === "string" || operand.type === "null")) return operand
        if (to.name === "double precision" && (operand.type === "numeric" || operand.type === "integer")) {
          return { ...value, to: { name: "float8" } }
        }
        if ((to.name === "timestamp" || to.name === "timestamp without time zone") && operand.type === "string") {
          // pg_get_viewdef formats a timestamp without a zone or trailing fraction zeros.
          const date = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z?$/.exec(operand.value)
          if (date) return {
            ...value,
            to: { name: "timestamp" },
            operand: { type: "string", value: `${date[1]} ${date[2]}.${(date[3] ?? "").padEnd(6, "0")}` }
          }
        }
      }
      return base.super().cast(value)
    }
  }))
  const normalized = mapper.statement(statement)
  if (!normalized) throw new Error("Missing view query")
  return JSON.stringify(canonicalQuery(normalized, sql))
}

export const sameView = (actual: ViewModel, desired: ViewModel): boolean => {
  if (actual.materialized !== desired.materialized) return false
  if (stripTerminator(actual.sql) === stripTerminator(desired.sql)) return true
  try {
    return normalizeViewQuery(actual.sql) === normalizeViewQuery(desired.sql)
  } catch {
    // Leave unrecognized PostgreSQL syntax for manual review.
    return false
  }
}

/** Only declarations in the desired catalog opt into management. Never infer DROP. */
export const diffViews = (source: SchemaModel, database: SchemaModel): readonly PendingChange[] => {
  const observed = new Map(database.views?.map(view => [objectKey(view.schemaName, view.name), view]))
  const changes: PendingChange[] = []
  for (const after of source.views ?? []) {
    const before = observed.get(objectKey(after.schemaName, after.name))
    if (before && sameView(before, after)) continue

    const object = { kind: after.kind, schema: after.schemaName ?? "public", name: after.name }
    const key = `${object.schema}.${object.name}`
    const name = qualify(object.schema, object.name)
    const base = { key, object, after, destructive: false }
    const kind = after.materialized ? "materialized view" : "view"
    // Validate a single statement, but execute the original SQL, preserving casts,
    // identifier quoting, and all application-defined operators and literals.
    try {
      normalizeViewQuery(after.sql)
    } catch {
      changes.push({
        ...base, ...(before && { before }), kind: "manual", safe: false,
        summary: `review unsupported or invalid ${kind} query for ${key}`
      })
      continue
    }
    const query = stripTerminator(after.sql)
    if (!before) {
      changes.push({
        ...base, kind: "createView", safe: true,
        summary: `create ${kind} ${key}`,
        sql: `create ${kind} ${name} as ${query}`,
        rollbackSql: `drop ${kind} ${name}`
      })
    } else if (after.materialized || before.materialized) {
      changes.push({
        ...base, before, kind: "manual", safe: false,
        summary: `review materialized view recreation and dependents for ${key}`
      })
    } else {
      // PostgreSQL may reject a projection change. Do not fall back to DROP,
      // or assume that reverting appended columns with REPLACE is possible.
      changes.push({
        ...base, before, kind: "replaceView", safe: false,
        summary: `replace view ${key}`,
        sql: `create or replace view ${name} as ${query}`
      })
    }
  }
  return changes
}
