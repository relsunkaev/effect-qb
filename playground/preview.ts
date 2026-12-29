import { Column, Projection, Query, Table } from "effect-qb"
import * as Lint from "effect-qb/lint"
import { Renderer as MySQL } from "effect-qb/mysql"
import { Renderer as Postgres } from "effect-qb/postgres"
import { Renderer as SQLite } from "effect-qb/sqlite"

const renderers = { postgres: Postgres.make(), mysql: MySQL.make(), sqlite: SQLite.make() }
export type Dialect = keyof typeof renderers

export interface Field {
  name: string
  type: "int" | "text" | "boolean"
  nullable: boolean
  selected: boolean
}

export interface Example {
  dialect: Dialect
  table: string
  fields: Field[]
  filter: number | null
  value: string | null
  order: number | null
  limit: string
}

export const initial: Example = {
  dialect: "postgres",
  table: "users",
  fields: [
    { name: "id", type: "int", nullable: false, selected: true },
    { name: "name", type: "text", nullable: false, selected: true },
    { name: "city", type: "text", nullable: false, selected: true }
  ],
  filter: 2, value: "Berlin", order: null, limit: ""
}

function identifier(name: string) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name)) {
    throw new Error("Use a name starting with a letter, then letters, numbers or underscores (up to 63 characters).")
  }
}

function parse(field: Field, value: string | null) {
  if (value === null) {
    if (!field.nullable) throw new Error(`${field.name} cannot be null. Make it nullable or change the filter.`)
    return null
  }
  if (field.type === "boolean") {
    if (value !== "true" && value !== "false") throw new Error("Choose true or false for a boolean.")
    return value === "true"
  }
  if (field.type === "int") {
    if (!/^-?(0|[1-9]\d*)$/.test(value) || +value < -2147483648 || +value > 2147483647) {
      throw new Error("Use a 32-bit integer for the filter.")
    }
    return Number(value)
  }
  return value
}

const column = (field: Field) => {
  const definition = Column[field.type]()
  return field.nullable ? definition.pipe(Column.nullable) : definition
}

/** Construct the plan from typed inputs. The displayed snippet is never evaluated. */
export function preview({ dialect, table, fields, filter, value, order, limit }: Example) {
  identifier(table)
  for (const field of fields) {
    identifier(field.name)
    if (Object.hasOwn(Object.prototype, field.name)) {
      throw new Error(`The column name "${field.name}" is reserved. Choose another name.`)
    }
  }
  if (new Set(fields.map(field => field.name.toLowerCase())).size !== fields.length) {
    throw new Error("Give each column a unique name.")
  }
  const selected = fields.filter(field => field.selected)
  if (!selected.length) throw new Error("Select at least one column.")
  if (limit && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(+limit) || +limit < 1)) {
    throw new Error("Use a positive whole number for the limit or leave it blank.")
  }
  const source = Table.make(table, Object.fromEntries(fields.map(field => [field.name, column(field)])))
  const selection = Object.fromEntries(selected.map(field => [field.name, source.columns[field.name]!]))
  const where = filter === null ? undefined : fields[filter]
  const sort = order === null ? undefined : fields[order]
  const operand = where ? parse(where, value) : undefined

  const base = Query.select(selection).pipe(Query.from(source))
  const key = where && source.columns[where.name]
  const filtered = key ? base.pipe(Query.where(operand === null ? Query.isNull(key) : Query.eq(key, operand!))) : base
  const ordered = sort ? filtered.pipe(Query.orderBy(source.columns[sort.name]!)) : filtered
  const query = limit ? ordered.pipe(Query.limit(Number(limit))) : ordered
  const rendered = renderers[dialect].render(query)
  const projection = Projection.compile(query)
  const driverRow: Record<string, unknown> = {}
  const types = projection.columns.map(({ path, nullability, dbType }, i) => {
    const name = path[0]!
    const matched = where?.name === name
    const fallback = dbType.kind === "int" ? i + 1 : dbType.kind === "boolean" ? true : "Ada"
    const sample = matched ? operand : nullability === "maybe" ? null : fallback
    driverRow[name] = dialect !== "postgres" && typeof sample === "boolean" ? Number(sample) : sample
    const scalar = dbType.kind === "int" ? "number" : dbType.kind === "boolean" ? "boolean" : "string"
    const inferred = matched ? JSON.stringify(operand) : scalar + (nullability === "maybe" ? " | null" : "")
    return `  readonly ${name}: ${inferred}`
  })

  return {
    sql: rendered.sql, params: rendered.params, diagnostics: Lint.check(query),
    type: `type Row = {\n${types.join("\n")}\n}`,
    driverRow, sample: projection.decode(rendered, driverRow)
  }
}
