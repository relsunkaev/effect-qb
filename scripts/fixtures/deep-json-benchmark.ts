import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const measure = Schema.Struct({
  count: Schema.NumberFromString,
  samples: Schema.Array(Schema.NumberFromString)
}).pipe(Schema.encodeKeys({ count: "stored_count" }))
const report = Schema.Struct({
  project: Schema.Struct({
    releases: Schema.Array(Schema.Struct({
      version: Schema.String,
      runs: Schema.Array(Schema.Struct({
        summary: Schema.Struct({
          timings: Schema.Struct({ read: measure, write: measure }),
          status: Schema.NullOr(Schema.String)
        })
      }))
    }))
  })
})
const logs = Table.make("logs", { id: Column.int(), report: Pg.Column.jsonb(report) })
const summary = logs.report.project.releases[0].runs[0].summary
const query = Query.select({
  report: logs.report,
  count: summary.timings.write.stored_count,
  sample: summary.timings.read.samples[0],
  status: summary.status
}).pipe(Query.from(logs))
Pg.Compiler.compile(query)

declare const row: Query.ResultRow<typeof query>
const decoded: number = row.report.project.releases[0].runs[0].summary.timings.write.count
const stored: string | null = row.count
const sample: string | null = row.sample
const status: string | null = row.status
// @ts-expect-error nested paths refer to the encoded keys
summary.timings.write.count
// @ts-expect-error only whole documents are decoded
const wrong: number | null = row.count
