import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"
import * as SqlSchema from "effect/sql/SqlSchema"
import type { DomainModel, TableModel, ViewModel } from "effect-qb/postgres/metadata"
import { identity, type CatalogModel, type Extension } from "./postgres-catalog-graph.js"
import type { PendingChange } from "./postgres-operation.js"

/** PostgreSQL records direct dependencies on extension members, including functions used in checks. */
export const readExtensions = (sql: SqlClient.SqlClient) => SqlSchema.findAll({
  Request: Schema.Struct({}),
  Result: Schema.Struct({
    name: Schema.String, schema_name: Schema.String, version: Schema.String,
    type_names: Schema.NullOr(Schema.Array(Schema.String)),
    owner_kind: Schema.NullOr(Schema.Literals(["table", "view", "domain"])),
    owner_schema: Schema.NullOr(Schema.String), owner_name: Schema.NullOr(Schema.String)
  }),
  execute: () => sql.unsafe(`
    with members as (
      select classid, objid, refobjid as extension_oid
      from pg_catalog.pg_depend where deptype = 'e' and refclassid = 'pg_extension'::regclass
    ), member_types as (
      select m.extension_oid, t.typnamespace, array_agg(t.typname::text order by t.typname) as names
      from members m join pg_catalog.pg_type t on m.classid = 'pg_type'::regclass and m.objid = t.oid
      where t.typtype = 'b'
      group by m.extension_oid, t.typnamespace
    ), targets as (
      select * from members
      union all
      select m.classid, t.typarray, m.extension_oid
      from members m join pg_catalog.pg_type t on m.classid = 'pg_type'::regclass and m.objid = t.oid
      where t.typarray <> 0
    ), owners as (
      select m.extension_oid,
        case when d.classid = 'pg_class'::regclass then coalesce(i.indrelid, d.objid)
             else coalesce(a.adrelid, c.conrelid, w.ev_class) end as relation_oid,
        case when d.classid = 'pg_type'::regclass then d.objid else c.contypid end as type_oid
      from targets m join pg_catalog.pg_depend d on d.refclassid = m.classid and d.refobjid = m.objid
      left join pg_catalog.pg_index i on d.classid = 'pg_class'::regclass and i.indexrelid = d.objid
      left join pg_catalog.pg_attrdef a on d.classid = 'pg_attrdef'::regclass and a.oid = d.objid
      left join pg_catalog.pg_constraint c on d.classid = 'pg_constraint'::regclass and c.oid = d.objid
      left join pg_catalog.pg_rewrite w on d.classid = 'pg_rewrite'::regclass and w.oid = d.objid and w.rulename = '_RETURN'
    ), dependents as (
      select o.extension_oid, case when r.relkind = 'r' then 'table' else 'view' end as kind,
        r.relnamespace as namespace, r.relname as name
      from owners o join pg_catalog.pg_class r on r.oid = o.relation_oid and r.relkind in ('r', 'v', 'm')
      union
      select o.extension_oid, 'domain', t.typnamespace, t.typname
      from owners o join pg_catalog.pg_type t on t.oid = o.type_oid and t.typtype = 'd'
    )
    select e.extname as name, n.nspname as schema_name, e.extversion as version, mt.names as type_names,
      d.kind as owner_kind, dn.nspname as owner_schema, d.name as owner_name
    from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace
    left join member_types mt on mt.extension_oid = e.oid and mt.typnamespace = e.extnamespace
    left join dependents d on d.extension_oid = e.oid
    left join pg_catalog.pg_namespace dn on dn.oid = d.namespace
    order by e.extname
  `)
})({}).pipe(Effect.map(rows => {
  const installed = new Map<string, Extension>()
  const references = new Map<string, string[]>()
  for (const row of rows) {
    installed.set(row.name, {
      kind: "extension", name: row.name, schemaName: row.schema_name, version: row.version,
      ...(row.type_names ? { types: row.type_names } : {})
    })
    if (!row.owner_kind || !row.owner_schema || !row.owner_name) continue
    const key = identity({ kind: row.owner_kind, schema: row.owner_schema, name: row.owner_name })
    const names = references.get(key) ?? []
    names.push(row.name)
    references.set(key, names)
  }
  const withExtensions = <A extends TableModel | ViewModel | DomainModel>(item: A): A => {
    const key = identity({ kind: item.kind, schema: item.schemaName ?? "public", name: item.name })
    const extensions = references.get(key)
    return extensions ? { ...item, extensions } : item
  }
  return { extensions: [...installed.values()], withExtensions }
}))

/** A missing prerequisite blocks its dependents, but unrelated DDL can still proceed. */
export const diffExtensions = (source: CatalogModel, database: CatalogModel): readonly PendingChange[] => {
  // A source-only model or an older snapshot has no inventory. It cannot establish absence.
  if (!database.extensions) return []
  const observed = new Map(database.extensions.map(item => [item.name, item]))
  const desired = new Map(source.extensions?.map(item => [item.name, item]))
  const required = new Set(desired.keys())
  for (const item of [...source.tables, ...source.domains ?? [], ...source.views ?? []]) {
    for (const name of item.extensions ?? []) required.add(name)
  }
  const changes: PendingChange[] = []
  for (const name of required) {
    const before = observed.get(name)
    const after = desired.get(name)
    if (before && (!after || (before.schemaName === after.schemaName && before.version === after.version))) continue
    const requirement = after ? `${name} ${after.version} in schema ${after.schemaName}` : name
    changes.push({
      kind: "manual", key: name, object: { kind: "extension", schema: after?.schemaName ?? "", name },
      ...(before ? { before } : {}), after: after ?? { kind: "extension", name },
      summary: `externally managed extension ${requirement} is ${before ? "installed as " + before.version + " in schema " + before.schemaName : "missing"}`,
      safe: false, destructive: false
    })
  }
  return changes
}
