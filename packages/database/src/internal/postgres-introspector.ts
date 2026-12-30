import * as PgTypes from "@effect/sql-pg/PgTypes"
import * as Result from "effect/Result"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlSchema from "effect/sql/SqlSchema"
import * as Schema from "effect/Schema"

import { SchemaExpression } from "effect-qb/postgres"
import { renderIdentifier } from "effect-qb/postgres/metadata"
import type { ColumnModel, DomainModel, EnumModel, TableModel, ReferentialAction, TableOptionSpec } from "effect-qb/postgres/metadata"
import type { CatalogModel } from "./postgres-catalog-graph.js"
import type { FilterConfig } from "./postgres-config.js"
import { objectKey as schemaObjectKey } from "./postgres-catalog-refs.js"
import { qualify } from "./postgres-schema-sql.js"
import { readExtensions } from "./postgres-extensions.js"
import { introspectSequences } from "./postgres-sequences.js"
import { canonicalizePostgresTypeName, inferPostgresTypeKind } from "./postgres-type-utils.js"
import { readViews } from "./postgres-view.js"
import { textFunctions } from "./postgres-default.js"

type TableRow = {
  readonly schema_name: string
  readonly table_name: string
  readonly table_oid: number
}

type ColumnRow = {
  readonly schema_name: string
  readonly table_name: string
  readonly table_oid: number
  readonly attnum: number
  readonly column_name: string
  readonly ddl_type: string
  readonly db_type_kind: string
  readonly type_schema: string
  readonly type_kind: string
  readonly nullable: boolean
  readonly has_default: boolean
  readonly default_sql: string | null
  readonly generated_sql: string | null
  readonly identity_generation: "" | "a" | "d"
  readonly attcollation_oid: number
}

type ConstraintRow = {
  readonly schema_name: string
  readonly table_name: string
  readonly constraint_name: string
  readonly constraint_type: "p" | "u" | "f" | "c"
  readonly validated: boolean
  readonly local_attnums: readonly number[] | null
  readonly referenced_columns: readonly string[]
  readonly referenced_schema_name: string | null
  readonly referenced_table_name: string | null
  readonly deferrable: boolean
  readonly initially_deferred: boolean
  readonly check_sql: string | null
  readonly no_inherit: boolean
  readonly nulls_not_distinct: boolean
  readonly on_update: string
  readonly on_delete: string
}

type IndexRow = {
  readonly schema_name: string
  readonly table_name: string
  readonly index_name: string
  readonly index_oid: number
  readonly unique: boolean
  readonly method: string
  readonly predicate_sql: string | null
  readonly indnkeyatts: number
  readonly indnatts: number
  readonly indkey: string
  readonly indclass: string
  readonly indcollation: string
  readonly indoption: string
}

type IndexKeyRow = {
  readonly index_oid: number
  readonly position: number
  readonly key_sql: string
}

type OpclassRow = {
  readonly oid: number
  readonly opcdefault: boolean
  readonly method: string
  readonly visible: boolean
  readonly schema_name: string
  readonly opclass_name: string
}

type CollationRow = {
  readonly oid: number
  readonly schema_name: string
  readonly collation_name: string
}

const EmptyRequest = Schema.Struct({})
const textCall = new RegExp(`\\b(${textFunctions.join("|")})\\b`, "i")

const textArray = (values: readonly string[] | null) =>
  Result.getOrThrow(PgTypes.array(values, PgTypes.OID.text))

const oidArray = (values: readonly number[]) =>
  Result.getOrThrow(PgTypes.array(values, PgTypes.OID.oid))

const FilterRequest = Schema.Struct({
  schemas: Schema.NullOr(Schema.Array(Schema.String)),
  tables: Schema.NullOr(Schema.Array(Schema.String))
})

const TableOidsRequest = Schema.Struct({
  tableOids: Schema.Array(Schema.Number)
})

const IndexOidsRequest = Schema.Struct({
  indexOids: Schema.Array(Schema.Number)
})

const OpclassOidsRequest = Schema.Struct({
  opclassOids: Schema.Array(Schema.Number)
})

const TableRowSchema = Schema.Struct({
  schema_name: Schema.String,
  table_name: Schema.String,
  table_oid: Schema.Number
})

const TypeRowSchema = Schema.Struct({
  schema_name: Schema.String,
  type_name: Schema.String,
  type_kind: Schema.Literals(["d", "e"]),
  enum_label: Schema.NullOr(Schema.String),
  base_type: Schema.NullOr(Schema.String),
  nullable: Schema.Boolean,
  default_sql: Schema.NullOr(Schema.String),
  check_name: Schema.NullOr(Schema.String),
  validated: Schema.NullOr(Schema.Boolean),
  check_sql: Schema.NullOr(Schema.String)
})

const ColumnRowSchema = Schema.Struct({
  schema_name: Schema.String,
  table_name: Schema.String,
  table_oid: Schema.Number,
  attnum: Schema.Number,
  column_name: Schema.String,
  ddl_type: Schema.String,
  db_type_kind: Schema.String,
  type_schema: Schema.String,
  type_kind: Schema.String,
  nullable: Schema.Boolean,
  has_default: Schema.Boolean,
  default_sql: Schema.NullOr(Schema.String),
  generated_sql: Schema.NullOr(Schema.String),
  identity_generation: Schema.Literals(["", "a", "d"]),
  attcollation_oid: Schema.Number
})

const ConstraintRowSchema = Schema.Struct({
  schema_name: Schema.String,
  table_name: Schema.String,
  constraint_name: Schema.String,
  constraint_type: Schema.Literals(["p", "u", "f", "c"]),
  validated: Schema.Boolean,
  local_attnums: Schema.NullOr(Schema.Array(Schema.Number)),
  referenced_columns: Schema.Array(Schema.String),
  referenced_schema_name: Schema.NullOr(Schema.String),
  referenced_table_name: Schema.NullOr(Schema.String),
  deferrable: Schema.Boolean,
  initially_deferred: Schema.Boolean,
  check_sql: Schema.NullOr(Schema.String),
  no_inherit: Schema.Boolean,
  nulls_not_distinct: Schema.Boolean,
  on_update: Schema.String,
  on_delete: Schema.String
})

const IndexRowSchema = Schema.Struct({
  schema_name: Schema.String,
  table_name: Schema.String,
  index_name: Schema.String,
  index_oid: Schema.Number,
  unique: Schema.Boolean,
  method: Schema.String,
  predicate_sql: Schema.NullOr(Schema.String),
  indnkeyatts: Schema.Number,
  indnatts: Schema.Number,
  indkey: Schema.String,
  indclass: Schema.String,
  indcollation: Schema.String,
  indoption: Schema.String
})

const IndexKeyRowSchema = Schema.Struct({
  index_oid: Schema.Number,
  position: Schema.Number,
  key_sql: Schema.String
})

const OpclassRowSchema = Schema.Struct({
  oid: Schema.Number,
  opcdefault: Schema.Boolean,
  method: Schema.String,
  visible: Schema.Boolean,
  schema_name: Schema.String,
  opclass_name: Schema.String
})

const CollationRowSchema = Schema.Struct({
  oid: Schema.Number,
  schema_name: Schema.String,
  collation_name: Schema.String
})

const DefaultCollationRowSchema = Schema.Struct({
  oid: Schema.Number
})

const normalizeFilter = (filter?: FilterConfig): {
  readonly schemas: readonly string[] | null
  readonly tables: readonly string[] | null
} => ({
  schemas: filter?.schemas?.length ? [...filter.schemas] : null,
  tables: filter?.tables?.length ? [...filter.tables] : null
})

const parseVector = (value: string): readonly number[] =>
  value.trim() === ""
    ? []
    : value.trim().split(" ").map((item) => Number(item))

const parseAction = (value: string): ReferentialAction => {
  switch (value) {
    case "a":
      return "noAction"
    case "r":
      return "restrict"
    case "c":
      return "cascade"
    case "n":
      return "setNull"
    case "d":
      return "setDefault"
    default:
      throw new Error(`Unsupported foreign-key action code '${value}'`)
  }
}

const stripOrderingSuffix = (value: string): {
  readonly expressionSql: string
  readonly order?: "asc" | "desc"
  readonly nulls?: "first" | "last"
} => {
  let remaining = value.trim()
  let nulls: "first" | "last" | undefined
  let order: "asc" | "desc" | undefined
  if (remaining.toUpperCase().endsWith(" NULLS FIRST")) {
    nulls = "first"
    remaining = remaining.slice(0, -12).trimEnd()
  } else if (remaining.toUpperCase().endsWith(" NULLS LAST")) {
    nulls = "last"
    remaining = remaining.slice(0, -11).trimEnd()
  }
  if (remaining.toUpperCase().endsWith(" DESC")) {
    order = "desc"
    remaining = remaining.slice(0, -5).trimEnd()
  } else if (remaining.toUpperCase().endsWith(" ASC")) {
    order = "asc"
    remaining = remaining.slice(0, -4).trimEnd()
  }
  return {
    expressionSql: remaining,
    order,
    nulls
  }
}

const quoteIdentifier = (value: string): string =>
  `"${value.replaceAll("\"", "\"\"")}"`

const isSimpleIndexColumnReference = (
  sql: string,
  columnName: string
): boolean => {
  const trimmed = sql.trim()
  return trimmed === columnName || trimmed === quoteIdentifier(columnName)
}

const qualifiedName = (
  schemaName: string,
  objectName: string
): string =>
  schemaName === "pg_catalog"
    ? objectName
    : `${renderIdentifier(schemaName)}.${renderIdentifier(objectName)}`

const makeColumnModel = (row: ColumnRow): ColumnModel => ({
  name: row.column_name,
  ddlType: row.type_kind === "d" ? qualify(row.type_schema, row.db_type_kind) : canonicalizePostgresTypeName(row.ddl_type),
  dbTypeKind: row.type_kind === "d" || row.type_kind === "e" ? row.db_type_kind : row.ddl_type.trim().endsWith("[]")
    ? inferPostgresTypeKind(row.ddl_type)
    : inferPostgresTypeKind(row.db_type_kind),
  typeKind: row.type_kind,
  typeSchema: row.type_schema,
  nullable: row.nullable,
  hasDefault: row.has_default || row.identity_generation === "d",
  generated: row.generated_sql !== null || row.identity_generation === "a",
  defaultSql: row.default_sql ?? undefined,
  generatedSql: row.generated_sql ?? undefined,
  identity: row.identity_generation === ""
    ? undefined
    : {
        generation: row.identity_generation === "a" ? "always" : "byDefault"
      },
  column: undefined
})

const readTypes = (
  sql: SqlClient.SqlClient,
  filter: ReturnType<typeof normalizeFilter>,
  tableOids: readonly number[]
) => SqlSchema.findAll({
  Request: TableOidsRequest,
  Result: TypeRowSchema,
  execute: request => sql.unsafe(`
    with recursive selected_types(oid) as (
      (
        select a.atttypid from pg_catalog.pg_attribute a
          where a.attrelid = any($2::oid[]) and a.attnum > 0 and not a.attisdropped
        union
        -- A cast in a default, predicate or view can depend on a type
        -- even when no selected column has that type.
        select d.refobjid from pg_depend d
          left join pg_attrdef a on d.classid = 'pg_attrdef'::regclass and a.oid = d.objid
          left join pg_constraint c on d.classid = 'pg_constraint'::regclass and c.oid = d.objid
          left join pg_index i on d.classid = 'pg_class'::regclass and i.indexrelid = d.objid
          left join pg_rewrite w on d.classid = 'pg_rewrite'::regclass and w.oid = d.objid and w.rulename = '_RETURN'
          left join pg_class v on v.oid = w.ev_class and v.relkind in ('v', 'm')
          left join pg_namespace vn on vn.oid = v.relnamespace
          where d.refclassid = 'pg_type'::regclass and (
            coalesce(a.adrelid, c.conrelid, i.indrelid) = any($2)
            or (v.oid is not null and ($1::text[] is null or vn.nspname = any($1))
                and ($3::text[] is null or v.relname = any($3)))
          )
        union
        select root.oid from pg_type root join pg_namespace rn on rn.oid = root.typnamespace
          where $3::text[] is null and root.typtype in ('d', 'e')
          and ($1::text[] is null or rn.nspname = any($1))
      )
      union
      select case when parent.typtype = 'd' then parent.typbasetype else parent.typelem end
        from selected_types s join pg_type parent on parent.oid = s.oid
        where parent.typtype = 'd' or parent.typelem <> 0
    )
    select n.nspname as schema_name, t.typname as type_name, t.typtype::text as type_kind,
      e.enumlabel as enum_label,
      case when bn.nspname = 'pg_catalog' then format_type(t.typbasetype, t.typtypmod)
           when b.oid is not null then
             case when pg_catalog.pg_type_is_visible(coalesce(element.oid, b.oid))
                  then format('%I.', bn.nspname) else '' end || format_type(t.typbasetype, t.typtypmod)
           end || repeat('[]', greatest(t.typndims - 1, 0)) as base_type,
      not t.typnotnull as nullable,
      pg_get_expr(t.typdefaultbin, 0, true) as default_sql,
      con.conname as check_name, con.convalidated as validated, pg_get_expr(con.conbin, 0, true) as check_sql
    from pg_catalog.pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join selected_types s on s.oid = t.oid
    left join pg_enum e on e.enumtypid = t.oid
    left join pg_type b on b.oid = t.typbasetype
    left join pg_type element on element.oid = b.typelem and b.typcategory = 'A'
    left join pg_namespace bn on bn.oid = b.typnamespace
    left join pg_constraint con on con.contypid = t.oid and con.contype = 'c'
    where t.typtype in ('d', 'e') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and not exists (select 1 from pg_depend d
        where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e')
    order by n.nspname, t.typname, con.conname, e.enumsortorder
  `, [textArray(filter.schemas), oidArray(request.tableOids), textArray(filter.tables)])
})({ tableOids }).pipe(Effect.map(rows => {
  const domains = new Map<string, DomainModel>()
  const enums = new Map<string, EnumModel>()
  for (const row of rows) {
    const key = schemaObjectKey(row.schema_name, row.type_name)
    if (row.type_kind === "e") {
      if (row.enum_label === null) throw new Error(`Cannot represent empty PostgreSQL enum '${row.type_name}'`)
      const current = enums.get(key)
      enums.set(key, {
        kind: "enum", name: row.type_name, schemaName: row.schema_name,
        values: current ? [...current.values, row.enum_label] : [row.enum_label]
      })
      continue
    }
    if (row.base_type === null) throw new Error(`Missing base type for domain '${row.type_name}'`)
    const checks = [...(domains.get(key)?.checks ?? [])]
    if (row.check_name !== null) {
      if (row.check_sql === null) throw new Error(`Missing check SQL for domain constraint '${row.check_name}'`)
      checks.push({ name: row.check_name, sql: row.check_sql, ...(row.validated === false ? { validated: false } : {}) })
    }
    domains.set(key, {
      kind: "domain", managed: false, name: row.type_name, schemaName: row.schema_name, baseType: row.base_type,
      nullable: row.nullable, checks,
      ...(row.default_sql !== null ? { defaultSql: row.default_sql } : {})
    })
  }
  return { domains: [...domains.values()], enums: [...enums.values()] }
}))

export const introspectPostgresSchema = (
  filter?: FilterConfig
): Effect.Effect<CatalogModel, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.gen(function*() {
      const normalizedFilter = normalizeFilter(filter)
      const tables = yield* SqlSchema.findAll({
        Request: FilterRequest,
        Result: TableRowSchema,
        execute: (request) => sql.unsafe(`
        select
          n.nspname as schema_name,
          c.relname as table_name,
          c.oid as table_oid
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'r'
          and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
          and not exists (select 1 from pg_catalog.pg_depend d
            where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
          and ($1::text[] is null or n.nspname = any($1))
          and ($2::text[] is null or c.relname = any($2))
        order by n.nspname, c.relname
      `, [textArray(request.schemas), textArray(request.tables)])
      })(normalizedFilter)

      const tableOids = tables.map((table) => table.table_oid)
      const schemas = normalizedFilter.tables ? [] : yield* SqlSchema.findAll({
        Request: EmptyRequest,
        Result: Schema.Struct({ name: Schema.String }),
        execute: () => sql.unsafe(`
          select nspname as name from pg_catalog.pg_namespace
          where nspname !~ '^pg_' and nspname <> 'information_schema'
            and ($1::text[] is null or nspname = any($1)) order by nspname
        `, [textArray(normalizedFilter.schemas)])
      })({})
      const { extensions, withExtensions } = yield* readExtensions(sql)
      const { domains, enums } = yield* readTypes(sql, normalizedFilter, tableOids)
      const views = yield* readViews(filter)
      const sequences = yield* introspectSequences(sql, filter, domains, views)
      const objects = {
        extensions,
        ...(schemas.length ? { schemas: schemas.map(schema => schema.name) } : {}),
        ...(domains.length ? { domains: domains.map(withExtensions) } : {}),
        ...(views.length ? { views: views.map(withExtensions) } : {}),
        ...(sequences.length ? { sequences } : {})
      }
      if (tableOids.length === 0) {
        return {
          dialect: "postgres",
          ...objects,
          enums,
          tables: []
        } satisfies CatalogModel
      }

      const columns = yield* SqlSchema.findAll({
        Request: TableOidsRequest,
        Result: ColumnRowSchema,
        execute: (request) => sql.unsafe(`
        select
          n.nspname as schema_name,
          c.relname as table_name,
          c.oid as table_oid,
          a.attnum as attnum,
          a.attname as column_name,
          -- format_type keeps the element's modifiers, e.g. vector(3)[].
          case when t.typcategory = 'A' and tn.nspname <> 'pg_catalog' and pg_catalog.pg_type_is_visible(element.oid)
               then format('%I.', tn.nspname) else '' end || format_type(a.atttypid, a.atttypmod)
               || repeat('[]', greatest(a.attndims - 1, 0)) as ddl_type,
          t.typname as db_type_kind,
          tn.nspname as type_schema,
          t.typtype::text as type_kind,
          not a.attnotnull as nullable,
          ad.adbin is not null and a.attgenerated = '' as has_default,
          case when a.attgenerated = '' then pg_get_expr(ad.adbin, ad.adrelid, true) else null end as default_sql,
          case when a.attgenerated <> '' then pg_get_expr(ad.adbin, ad.adrelid, true) else null end as generated_sql,
          a.attidentity::text as identity_generation,
          a.attcollation as attcollation_oid
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_type t on t.oid = a.atttypid
        left join pg_type element on element.oid = t.typelem
        join pg_namespace tn on tn.oid = t.typnamespace
        left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
        where a.attnum > 0
          and not a.attisdropped
          and c.oid = any($1::oid[])
        order by n.nspname, c.relname, a.attnum
      `, [oidArray(request.tableOids)])
      })({ tableOids })

      const constraints = yield* SqlSchema.findAll({
        Request: TableOidsRequest,
        Result: ConstraintRowSchema,
        execute: (request) => sql.unsafe(`
        select
          n.nspname as schema_name,
          c.relname as table_name,
          con.conname as constraint_name,
          con.contype::text as constraint_type,
          con.convalidated as validated,
          con.conkey as local_attnums,
          array(
            select a.attname::text from unnest(con.confkey) with ordinality as k(attnum, pos)
            join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum
            order by k.pos
          ) as referenced_columns,
          fn.nspname as referenced_schema_name,
          fc.relname as referenced_table_name,
          con.condeferrable as deferrable,
          con.condeferred as initially_deferred,
          case when con.contype = 'c' then pg_get_expr(con.conbin, con.conrelid, true) else null end as check_sql,
          con.connoinherit as no_inherit,
          coalesce(conind.indnullsnotdistinct, false) as nulls_not_distinct,
          con.confupdtype::text as on_update,
          con.confdeltype::text as on_delete
        from pg_constraint con
        join pg_class c on c.oid = con.conrelid
        join pg_namespace n on n.oid = c.relnamespace
        left join pg_class fc on fc.oid = con.confrelid
        left join pg_namespace fn on fn.oid = fc.relnamespace
        left join pg_index conind on conind.indexrelid = con.conindid
        where c.oid = any($1::oid[])
          and con.contype in ('p', 'u', 'f', 'c')
        order by n.nspname, c.relname, con.conname
      `, [oidArray(request.tableOids)])
      })({ tableOids })

      const indexes = yield* SqlSchema.findAll({
        Request: TableOidsRequest,
        Result: IndexRowSchema,
        execute: (request) => sql.unsafe(`
        select
          n.nspname as schema_name,
          c.relname as table_name,
          idx.relname as index_name,
          idx.oid as index_oid,
          ind.indisunique as unique,
          am.amname as method,
          pg_get_expr(ind.indpred, ind.indrelid, true) as predicate_sql,
          ind.indnkeyatts as indnkeyatts,
          ind.indnatts as indnatts,
          ind.indkey::text as indkey,
          ind.indclass::text as indclass,
          ind.indcollation::text as indcollation,
          ind.indoption::text as indoption
        from pg_index ind
        join pg_class idx on idx.oid = ind.indexrelid
        join pg_class c on c.oid = ind.indrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_am am on am.oid = idx.relam
        left join pg_constraint con on con.conindid = ind.indexrelid and con.contype in ('p', 'u', 'x')
        where c.oid = any($1::oid[])
          and not ind.indisprimary
          and con.oid is null
        order by n.nspname, c.relname, idx.relname
      `, [oidArray(request.tableOids)])
      })({ tableOids })

      const indexOids = indexes.map((index) => index.index_oid)
      const indexKeys = indexOids.length === 0
        ? []
        : yield* SqlSchema.findAll({
            Request: IndexOidsRequest,
            Result: IndexKeyRowSchema,
            execute: (request) => sql.unsafe(`
            select
              ind.indexrelid as index_oid,
              pos.n as position,
              pg_get_indexdef(ind.indexrelid, pos.n, true) as key_sql
            from pg_index ind
            cross join lateral generate_series(1, ind.indnkeyatts) as pos(n)
            where ind.indexrelid = any($1::oid[])
            order by ind.indexrelid, pos.n
          `, [oidArray(request.indexOids)])
          })({ indexOids })

      // A visible lower(varchar) can change the meaning of lower(label::text).
      // Look up overloads once, only for catalogs with a relevant expression.
      const usesTextFunction = columns.some(c => c.generated_sql && textCall.test(c.generated_sql)) ||
        constraints.some(c => c.check_sql && textCall.test(c.check_sql)) ||
        indexes.some(i => i.predicate_sql && textCall.test(i.predicate_sql)) ||
        indexKeys.some(k => textCall.test(k.key_sql))
      const overloads = usesTextFunction
        ? yield* SqlSchema.findAll({
            Request: EmptyRequest,
            Result: Schema.Struct({ name: Schema.String }),
            execute: () => sql.unsafe(`
            select distinct p.proname::text as name
            from pg_catalog.pg_proc p
            where p.proname = any($1::text[])
              and p.pronamespace <> 'pg_catalog'::regnamespace
              and p.pronargs >= 1
              and p.pronargs - p.pronargdefaults <= case when p.provariadic = 0 then 1 else 2 end
              and (case when p.pronargs = 1 and p.provariadic <> 0 then p.provariadic else p.proargtypes[0] end)
                in ('pg_catalog.varchar'::regtype, 'pg_catalog.text'::regtype)
              and pg_catalog.pg_function_is_visible(p.oid)
            order by name
          `, [textArray(textFunctions)])
          })({})
        : []

      const opclassOids = indexes.flatMap((index) => parseVector(index.indclass))
      const opclassRows = opclassOids.length === 0
        ? []
        : yield* SqlSchema.findAll({
            Request: OpclassOidsRequest,
            Result: OpclassRowSchema,
            execute: (request) => sql.unsafe(`
            select
              op.oid,
              op.opcdefault,
              am.amname as method,
              pg_catalog.pg_opclass_is_visible(op.oid) as visible,
              n.nspname as schema_name,
              op.opcname as opclass_name
            from pg_opclass op
            join pg_am am on am.oid = op.opcmethod
            join pg_namespace n on n.oid = op.opcnamespace
            where op.oid = any($1::oid[])
            order by am.amname, n.nspname, op.opcname
          `, [oidArray(request.opclassOids)])
          })({ opclassOids: [...new Set(opclassOids)] })
      const opclassByOid = new Map(opclassRows.map((row) => [row.oid, row] as const))
      const visibleOperatorClasses = opclassRows
        .filter(row => row.visible && !row.opcdefault && row.schema_name !== "pg_catalog")
        .map(row => ({ method: row.method, schemaName: row.schema_name, name: row.opclass_name }))
      const collations = yield* SqlSchema.findAll({
        Request: EmptyRequest,
        Result: CollationRowSchema,
        execute: () => sql.unsafe(`
        select
          c.oid,
          n.nspname as schema_name,
          c.collname as collation_name
        from pg_collation c
        join pg_namespace n on n.oid = c.collnamespace
      `)
      })({})
      const collationByOid = new Map(collations.map((row) => [row.oid, row] as const))
      const defaultCollationRow = yield* SqlSchema.findAll({
        Request: EmptyRequest,
        Result: DefaultCollationRowSchema,
        execute: () => sql.unsafe(`
        select c.oid
        from pg_collation c
        where c.collname = 'default'
          and c.collnamespace = 'pg_catalog'::regnamespace
        limit 1
      `)
      })({})
      const defaultCollationOid = defaultCollationRow[0]?.oid ?? 0

      const columnsByTable = new Map<string, ColumnModel[]>()
      const attnumByTable = new Map<string, Map<number, string>>()
      const attcollationByTable = new Map<string, Map<number, number>>()
      for (const column of columns) {
        const key = schemaObjectKey(column.schema_name, column.table_name)
        const list = columnsByTable.get(key) ?? []
        list.push(makeColumnModel(column))
        columnsByTable.set(key, list)
        const attnums = attnumByTable.get(key) ?? new Map<number, string>()
        attnums.set(column.attnum, column.column_name)
        attnumByTable.set(key, attnums)
        const attcollations = attcollationByTable.get(key) ?? new Map<number, number>()
        attcollations.set(column.attnum, column.attcollation_oid)
        attcollationByTable.set(key, attcollations)
      }

      const optionsByTable = new Map<string, TableOptionSpec[]>()
      for (const constraint of constraints) {
        const key = schemaObjectKey(constraint.schema_name, constraint.table_name)
        const list = optionsByTable.get(key) ?? []
        const attnums = attnumByTable.get(key) ?? new Map<number, string>()
        const localColumns = (constraint.local_attnums ?? []).map((attnum) => attnums.get(attnum)).filter((value): value is string => value !== undefined)
        switch (constraint.constraint_type) {
          case "p":
            list.push({
              kind: "primaryKey",
              name: constraint.constraint_name,
              columns: localColumns as [string, ...string[]],
              deferrable: constraint.deferrable,
              initiallyDeferred: constraint.initially_deferred
            })
            break
          case "u":
            list.push({
              kind: "unique",
              name: constraint.constraint_name,
              columns: localColumns as [string, ...string[]],
              nullsNotDistinct: constraint.nulls_not_distinct,
              deferrable: constraint.deferrable,
              initiallyDeferred: constraint.initially_deferred
            })
            break
          case "f": {
            list.push({
              kind: "foreignKey",
              ...(!constraint.validated ? { validated: false } : {}),
              name: constraint.constraint_name,
              columns: localColumns as [string, ...string[]],
              references: () => ({
                tableName: constraint.referenced_table_name ?? "",
                schemaName: constraint.referenced_schema_name ?? undefined,
                columns: [...constraint.referenced_columns] as [string, ...string[]]
              }),
              onUpdate: parseAction(constraint.on_update),
              onDelete: parseAction(constraint.on_delete),
              deferrable: constraint.deferrable,
              initiallyDeferred: constraint.initially_deferred
            })
            break
          }
          case "c":
            if (constraint.check_sql === null) {
              throw new Error(`Missing check SQL for constraint '${constraint.constraint_name}'`)
            }
            list.push({
              kind: "check",
              ...(!constraint.validated ? { validated: false } : {}),
              name: constraint.constraint_name,
              predicate: SchemaExpression.fromSql(constraint.check_sql),
              noInherit: constraint.no_inherit
            })
            break
        }
        optionsByTable.set(key, list)
      }

      const keySqlByIndex = new Map<number, IndexKeyRow[]>()
      for (const key of indexKeys) {
        const list = keySqlByIndex.get(key.index_oid) ?? []
        list.push(key)
        keySqlByIndex.set(key.index_oid, list)
      }

      for (const index of indexes) {
        const key = schemaObjectKey(index.schema_name, index.table_name)
        const list = optionsByTable.get(key) ?? []
        const attnums = attnumByTable.get(key) ?? new Map<number, string>()
        const attcollations = attcollationByTable.get(key) ?? new Map<number, number>()
        const indkey = parseVector(index.indkey)
        const indclass = parseVector(index.indclass)
        const indcollation = parseVector(index.indcollation)
        const indoption = parseVector(index.indoption)
        const keys = (keySqlByIndex.get(index.index_oid) ?? []).map((entry) => {
          const attnum = indkey[entry.position - 1] ?? 0
          const opclass = indclass[entry.position - 1]
          const collation = indcollation[entry.position - 1]
          const optionBits = indoption[entry.position - 1] ?? 0
          const order = (optionBits & 1) === 1 ? "desc" : "asc"
          const nulls = (optionBits & 2) === 2 ? "first" : "last"
          const parsed = stripOrderingSuffix(entry.key_sql)
          const opclassRow = opclass === undefined ? undefined : opclassByOid.get(opclass)
          const operatorClass = opclassRow?.opcdefault === false
            ? qualifiedName(opclassRow.schema_name, opclassRow.opclass_name)
            : undefined
          const collationName = collation === undefined || collation === 0
            ? undefined
            : (() => {
                const collationRow = collationByOid.get(collation)
                return collationRow === undefined
                  ? undefined
                  : qualifiedName(collationRow.schema_name, collationRow.collation_name)
              })()
          if (attnum > 0) {
            const columnName = attnums.get(attnum)
            if (columnName === undefined) {
              throw new Error(`Unknown index column attnum '${attnum}' on ${index.schema_name}.${index.table_name}`)
            }
            const columnCollation = attcollations.get(attnum) ?? defaultCollationOid
            if (!isSimpleIndexColumnReference(parsed.expressionSql, columnName)) {
              throw new Error(`Unsupported PostgreSQL index key definition '${entry.key_sql}' on ${index.index_name}`)
            }
            return {
              kind: "column" as const,
              column: columnName,
              order: parsed.order ?? order,
              nulls: parsed.nulls ?? nulls,
              operatorClass,
              collation: collation !== columnCollation ? collationName : undefined
            }
          }
          return {
            kind: "expression" as const,
            expression: SchemaExpression.fromSql(parsed.expressionSql),
            order: parsed.order ?? order,
            nulls: parsed.nulls ?? nulls,
            operatorClass,
            collation: collation !== defaultCollationOid ? collationName : undefined
          }
        })
        const include = indkey
          .slice(index.indnkeyatts, index.indnatts)
          .map((attnum) => attnums.get(attnum))
          .filter((value): value is string => value !== undefined)
        list.push({
          kind: "index",
          name: index.index_name,
          unique: index.unique,
          method: index.method,
          keys: keys as any,
          include,
          predicate: index.predicate_sql === null
            ? undefined
            : SchemaExpression.fromSql(index.predicate_sql)
        } as TableOptionSpec)
        optionsByTable.set(key, list)
      }

      const tableModels: TableModel[] = tables.map((table) => {
        const key = schemaObjectKey(table.schema_name, table.table_name)
        return {
          kind: "table",
          schemaName: table.schema_name,
          name: table.table_name,
          columns: columnsByTable.get(key) ?? [],
          options: optionsByTable.get(key) ?? []
        }
      })

      return {
        dialect: "postgres",
        ...objects,
        ...(overloads.length ? { textFunctionOverloads: overloads.map(row => row.name) } : {}),
        ...(visibleOperatorClasses.length ? { visibleOperatorClasses } : {}),
        enums,
        tables: tableModels.map(withExtensions)
      } satisfies CatalogModel
    }))
