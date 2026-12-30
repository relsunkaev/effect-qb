import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Json, type Plan, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const records = Table.make("records", { id: Column.int(), data: Column.json(Schema.Struct({ n: Schema.Number })) })
const input = { id: records.id }
const literal = Q.select({ id: Q.literal(1) })
// @ts-expect-error the returned SQL has no slot for id
Statement.make(input, () => literal)
// @ts-expect-error a different field with the same name in the projection is not a parameter
Statement.make(input, () => Q.select({ id: records.id }).pipe(Q.from(records)))
// @ts-expect-error unused among several referenced inputs
Statement.make({ ...input, ignored: Column.text() }, ({ id }) => Q.select({ id }))
declare const condition: boolean
// @ts-expect-error both possible SQL statements must bind id
Statement.make(input, ({ id }) => condition ? Q.select({ id }) : literal)

let capturedInput!: Statement.Parameter<"id", typeof records.id>
Statement.make(input, ({ id }) => {
  capturedInput = id
  return Q.select({ id })
})
// @ts-expect-error widening away the owner still preserves the incompatible witness
Statement.make({ id: Column.text() }, () => Q.select({ id: capturedInput }))

const first = Symbol()
const second = Symbol()
const named = Statement.make(input, ({ id }) => {
  const captured = Q.select({ id })
  // @ts-expect-error captured expressions cannot be executed before binding
  Pg.Compiler.compile(captured)
  // @ts-expect-error nesting a captured expression cannot hide its unbound state
  Sq.Executor.make().execute(Q.select({ id: Q.scalar(captured) }))
  // @ts-expect-error a different named scope cannot reuse this slot
  Statement.make(input, () => Q.select({ id }), second)
  // @ts-expect-error mismatched input layouts identify distinct scopes even when names overlap
  Statement.make({ id: Column.text() }, () => Q.select({ id }))
  // @ts-expect-error supplying a fresh slot with the same name does not authorize the captured one
  Statement.make(input, ({ id: local }) => Q.select({ id: local, nested: Q.scalar(captured) }), second)
  return captured
}, first)
const nested = Statement.make({ ...input, limit: Column.int() }, ({ id, limit }) =>
  Q.select({ found: Q.exists(Q.select({ id: records.id }).pipe(Q.from(records), Q.where(Q.eq(records.id, id)))) }).pipe(
    Q.limit(limit)
  ))
const jsonObject = Statement.make(input, ({ id }) => Q.select({ value: Json.buildObject({ id }) }))
const jsonArray = Statement.make(input, ({ id }) => Q.select({ value: Json.buildArray(id) }))
const jsonPath = Statement.make({ data: records.data }, ({ data }) => Q.select({ n: data.n }))
const jsonEdit = Statement.make(input, ({ id }) =>
  Q.select({ data: Json.set(records.data, Json.key("n"), id) }).pipe(Q.from(records)))
const jsonWrite = Statement.make(input, ({ id }) => {
  const data = Json.set(records.data, Json.key("n"), id)
  return Q.update(records, { data })
})
const assignment = Statement.make(input, ({ id }) => Q.update(records, { id }))
const ordinal = Statement.make({ 1: Column.int() }, fields => Q.select({ value: fields[1] }))
const numericName: "1" = Sq.Compiler.compile(ordinal).parameterNames[0]!
const same = Sq.Compiler.compile(named)
const name: "id" = same.parameterNames[0]!
const parameterized: true = same.parameterized
// @ts-expect-error unknown names are outside the declared inputs
const unknownName: "x" = same.parameterNames[0]!
const compiled = Pg.Compiler.compile(nested)
const names: readonly ("id" | "limit")[] = compiled.parameterNames
// @ts-expect-error repeated slots and other literals can change the number of SQL values
const unknownCount: 2 = compiled.parameterCount
const staticQuery = Pg.Compiler.compile(literal)
const noInputs: readonly [] = staticQuery.parameterNames
const staticFlag: false = staticQuery.parameterized
const empty = Pg.Compiler.compile(Statement.make({}, () => literal))
const emptyFlag: true = empty.parameterized
empty.bind({})

const pg = Pg.Renderer.make()
const fixed = {
  dialect: pg.dialect,
  render<P extends Plan.Any>(plan: Q.DialectCompatiblePlan<P, "postgres">) {
    const rendered = pg.render<P>(plan)
    if (rendered.params.length !== 1) throw new Error("Expected a single bind value")
    return { ...rendered, params: [rendered.params[0]] as const }
  }
}
const count: 1 = Pg.Compiler.compile(named, fixed).parameterCount
const effect = Pg.Compiler.compileEffect(named, fixed)
declare const effectResult: Effect.Success<typeof effect>
const effectCount: 1 = effectResult.parameterCount
