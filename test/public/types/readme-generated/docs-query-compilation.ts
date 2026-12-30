// Generated from docs/query-compilation.md.
import { Analysis, Column, Executor, Projection, Query, Statement, Table } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const products = Table.make("products", {
  sku: Column.text().pipe(Column.primaryKey),
  details: Column.json(Schema.Struct({ stock: Schema.NumberFromString }))
})

const bySku = Statement.make({ sku: products.sku }, ({ sku }) =>
  Query.select({ sku: products.sku, details: products.details }).pipe(
    Query.from(products),
    Query.where(Query.eq(products.sku, sku))
  )
)

const lookup = Pg.Compiler.compile(bySku)
const a = lookup.bind({ sku: "a" })
const b = lookup.bind({ sku: "b" })
const executor = Pg.Executor.make()
const one = executor.execute(a)
const two = executor.prepare(lookup).execute({ sku: "b" })

type Engines = Query.DialectsOf<typeof bySku.plan>
type Syntax = Query.RequirementsOf<typeof bySku.plan>

const info = Query.analyze(bySku.plan)
const reused = lookup.analysis === a.analysis // true
const fields = Analysis.projections(bySku.plan)
const sources = new Set<string>()
Query.visit(bySku.plan, { table: ({ physicalName }) => { sources.add(physicalName) } })

import { Function as F } from "effect-qb"

const sequence = Query.withRecursive(Query.select({ n: Query.literal(1) }), "seq", self =>
  Query.select({ n: F.add(self.n, 1) }).pipe(
    Query.from(self),
    Query.where(Query.lt(self.n, 3))
  )
)
const numbers = Query.select({ n: sequence.n }).pipe(
  Query.from(sequence),
  Query.orderBy(sequence.n)
)

const rowSchema = Query.resultSchema(bySku.plan)
const valid = Schema.is(rowSchema)({ sku: "a", details: { stock: 12 } })
const projection = Projection.compile(bySku.plan)
const columns = projection.columns
const metadata = projection.metadata
const details = Projection.describe(products.details)

import * as Effect from "effect/Effect"

const checked = Pg.Executor.fromClient().pipe(Executor.preciseErrors)
const findSku = checked.prepare(bySku).execute({ sku: "a" })
const onPostgres = findSku.pipe(Effect.provide(Pg.Executor.clientLayer()))

const rawText = Pg.Executor.valueMappings({
  text: { fromDriver: input => String(input), toDriver: value => value.trim() }
})
const mapped = Pg.Executor.make({ valueMappings: rawText })

const target = {
  dialect: "postgres", serverVersion: [16], extensions: ["pg_trgm"]
} as const

const problems = Inspection.check(info, target)
const events: Executor.ExecutionEvent[] = []
const reader = executor.pipe(
  Executor.readOnly,
  Executor.withPolicy(Inspection.allows(target), "deployment"),
  Executor.withObserver(event => events.push(event)),
  Executor.withTracing()
)
const result = reader.prepare(bySku).execute({ sku: "a" })
const writer = executor.pipe(Executor.requireMutationFilter)

const purge = Query.delete(products)
// @ts-expect-error The DELETE lacks a filter or explicit full-table intent.
const blocked = writer.execute(purge)
const approved = writer.execute(purge.pipe(Query.allowAllRows))

export {}
