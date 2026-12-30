import * as PgTypes from "@effect/sql-pg/PgTypes"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"
import * as SqlSchema from "effect/sql/SqlSchema"
import { normalizeSequenceOptions, type DomainModel, type SchemaModel, type SequenceModel, type ViewModel } from "effect-qb/postgres/metadata"

import { dependencies } from "./postgres-catalog-graph.js"
import { objectKey } from "./postgres-catalog-refs.js"
import type { FilterConfig } from "./postgres-config.js"
import type { PendingChange } from "./postgres-operation.js"

const textArray = (values?: readonly string[]) =>
  Result.getOrThrow(PgTypes.array(values?.length ? values : null, PgTypes.OID.text))

/** Exclude serial, identity, extension and column-owned sequences. Never read or reset a counter. */
export const introspectSequences = (
  sql: SqlClient.SqlClient,
  filter?: FilterConfig,
  domains: readonly DomainModel[] = [],
  views: readonly ViewModel[] = []
) => {
  const required = dependencies({ dialect: "postgres", tables: [], enums: [], domains, views })
    // A sequence referenced as a relation (e.g. SELECT last_value FROM ...)
    // cannot be distinguished from a table until this catalog read.
    .filter(edge => edge.kind === "sequence" || edge.kind === "relation")
    .map(edge => edge.requires)
  return SqlSchema.findAll({
    Request: Schema.Struct({}),
    Result: Schema.Struct({
      schemaName: Schema.String,
      name: Schema.String,
      dataType: Schema.Literals(["smallint", "integer", "bigint"]),
      increment: Schema.String,
      min: Schema.String,
      max: Schema.String,
      start: Schema.String,
      cache: Schema.String,
      cycle: Schema.Boolean
    }),
    execute: () => sql.unsafe(`
      select n.nspname as "schemaName", c.relname as name, s.seqtypid::regtype::text as "dataType",
        s.seqincrement::text as increment, s.seqmin::text as min, s.seqmax::text as max,
        s.seqstart::text as start, s.seqcache::text as cache, s.seqcycle as cycle
      from pg_catalog.pg_sequence s
      join pg_catalog.pg_class c on c.oid = s.seqrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
        and not exists (
          select 1 from pg_catalog.pg_depend d
          where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i', 'e')
        )
        and (
          (($1::text[] is null or n.nspname = any($1)) and ($2::text[] is null or c.relname = any($2)))
          or exists (
            select 1 from pg_catalog.pg_depend d
            left join pg_catalog.pg_attrdef a on d.classid = 'pg_attrdef'::regclass and a.oid = d.objid
            left join pg_catalog.pg_constraint k on d.classid = 'pg_constraint'::regclass and k.oid = d.objid
            join pg_catalog.pg_class t on t.oid = coalesce(a.adrelid, k.conrelid)
            join pg_catalog.pg_namespace tn on tn.oid = t.relnamespace
            where d.refclassid = 'pg_class'::regclass and d.refobjid = c.oid
              and ($1::text[] is null or tn.nspname = any($1))
              and ($2::text[] is null or t.relname = any($2))
          )
          or (n.nspname, c.relname) in (select * from unnest($3::text[], $4::text[]))
        )
      order by n.nspname, c.relname
    `, [
      textArray(filter?.schemas), textArray(filter?.tables),
      textArray(required.map(ref => ref.schema)), textArray(required.map(ref => ref.name))
    ])
  })({}).pipe(Effect.map(rows =>
    rows.map((row): SequenceModel => ({ kind: "sequence", ...row, managed: false }))))
}

export const renderSequenceOptions = (sequence: SequenceModel): string => {
  const { dataType, increment, min, max, start, cache, cycle } = normalizeSequenceOptions(sequence)
  return `as ${dataType} increment by ${increment} minvalue ${min} maxvalue ${max} start with ${start} cache ${cache} ${cycle ? "cycle" : "no cycle"}`
}

const sameOptions = (before: SequenceModel, after: SequenceModel): boolean => {
  const left = normalizeSequenceOptions(before)
  const right = normalizeSequenceOptions(after)
  return left.dataType === right.dataType && left.increment === right.increment && left.min === right.min &&
    left.max === right.max && left.start === right.start && left.cache === right.cache && left.cycle === right.cycle
}

const identity = (sequence: SequenceModel) => {
  const schema = sequence.schemaName ?? "public"
  const name = sequence.name
  return {
    object: { kind: "sequence" as const, schema, name },
    key: `${schema}.${name}`
  }
}

/** Explicit declarations opt in to creation and alterations. A live catalog alone cannot prove drop ownership. */
export const diffSequences = (source: SchemaModel, database: SchemaModel): readonly PendingChange[] => {
  const desired = new Map((source.sequences ?? []).map(s => [objectKey(s.schemaName, s.name), s]))
  const existing = new Map((database.sequences ?? []).map(s => [objectKey(s.schemaName, s.name), s]))
  const changes: PendingChange[] = []
  for (const [id, after] of desired) {
    if (!after.managed) continue
    const { object, key } = identity(after)
    const before = existing.get(id)
    if (!before) {
      changes.push({
        kind: "createSequence", object, key, after, summary: `create sequence ${key}`,
        safe: true, destructive: false
      })
    } else if (!sameOptions(before, after)) {
      // Changing direction, enabling wraparound or shrinking bounds can invalidate live IDs.
      const safe = before.increment === after.increment && before.dataType === after.dataType &&
        (before.cycle || !after.cycle) && BigInt(after.min) <= BigInt(before.min) && BigInt(after.max) >= BigInt(before.max)
      changes.push({
        kind: "alterSequence", object, key, before, after, summary: `alter sequence ${key}`,
        safe, destructive: false
      })
    }
  }
  for (const [id, before] of existing) {
    if (desired.has(id) || !before.managed) continue
    const { object, key } = identity(before)
    changes.push({
      kind: "dropSequence", object, key, before, summary: `drop sequence ${key}`,
      safe: false, destructive: true
    })
  }
  return changes
}

export const renderSequenceExpression = (
  sequence: SequenceModel,
  schemaBuilderIdentifier?: string,
  postgres = "Pg"
): string => {
  const namespace = sequence.schemaName === undefined || sequence.schemaName === "public"
    ? postgres
    : schemaBuilderIdentifier ?? `${postgres}.Schema.make(${JSON.stringify(sequence.schemaName)})`
  const { dataType, increment, min, max, start, cache, cycle, managed } = normalizeSequenceOptions(sequence)
  // PostgreSQL derives implicit bounds from the integer type and direction, and the initial value from those bounds.
  const defaults = normalizeSequenceOptions({ dataType, increment: BigInt(increment) })
  const options = {
    ...(dataType !== "bigint" && { dataType }),
    ...(increment !== "1" && { increment }),
    ...(min !== defaults.min && { min }),
    ...(max !== defaults.max && { max }),
    ...(start !== (BigInt(increment) > 0n ? min : max) && { start }),
    ...(cache !== "1" && { cache }),
    ...(cycle && { cycle }),
    ...(!managed && { managed })
  }
  const suffix = Object.keys(options).length ? `, ${JSON.stringify(options)}` : ""
  return `${namespace}.sequence(${JSON.stringify(sequence.name)}${suffix})`
}
