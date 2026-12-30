import * as Stream from "effect/Stream"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"
import * as Vector from "effect-qb/postgres/vector"

const points = Table.make("points", { v: Vector.column(3).pipe(Column.unique) })
const planar = Table.make("planar", { v: Vector.column(2) })
const optional = Table.make("optional", { v: Vector.column(3).pipe(Column.nullable) })
const variable = Table.make("variable", { v: Vector.column() })
declare const wide: readonly number[]
declare const conditional: readonly [number, number] | readonly [number, number, number]
const row = { v: [1, 2, 3] } as const
const short = { v: [1, 2] } as const
Query.insert(points, row)
Query.insert(points, { v: wide })
Query.insert(optional, { v: null })
Query.update(points, { v: [1, 2, 3] })
Query.insert(variable, short)
// @ts-expect-error the fixed vector needs three coordinates
Query.insert(points, { v: [1, 2] })
// @ts-expect-error the extended tuple is too long
Query.update(points, { v: [...row.v, 4] })
// @ts-expect-error a nullable vector still has a fixed length
Query.insert(optional, short)
// @ts-expect-error vectors with a known different size cannot be copied
Query.update(points, { v: planar.v })
// @ts-expect-error all alternatives need three coordinates
Query.insert(points, { v: conditional })
// @ts-expect-error even unbounded vectors require a coordinate
Query.insert(variable, { v: [] })

Query.upsert(points, row, "v")
Query.insert(points, row).pipe(Query.onConflict("v", { update: row }))
Query.insert(points).pipe(Query.from(Query.select({ v: points.v }).pipe(Query.from(points))))
// @ts-expect-error compact upserts preserve the caller's tuple
Query.upsert(points, { v: [1, 2] }, "v")
// @ts-expect-error the update arm also needs three coordinates
Query.insert(points, row).pipe(Query.onConflict("v", { update: short }))
// @ts-expect-error an INSERT SELECT copies the source's vector dimension
Query.insert(points).pipe(Query.from(Query.select({ v: planar.v }).pipe(Query.from(planar))))

const statement = Statement.make({ point: points.v, xy: planar.v }, ({ point, xy }) => Query.select({ point, xy }))
const compiled = Pg.Compiler.compile(statement)
compiled.bind({ point: row.v, xy: short.v })
compiled.bindEffect({ point: wide, xy: wide })
// @ts-expect-error point needs three coordinates
compiled.bind({ point: [1, 2], xy: [1, 2] })
// @ts-expect-error the second input retains its own dimension
compiled.bindEffect({ point: row.v, xy: row.v })
declare const executor: ReturnType<typeof Pg.Executor.make>
const prepared = executor.prepare(statement)
// @ts-expect-error execution checks each input before widening
prepared.execute({ point: [1], xy: [1, 2] })
const maybe = Pg.Compiler.compile(Statement.make({ v: optional.v }, ({ v }) => Query.select({ v })))
maybe.bind({ v: null })
// @ts-expect-error nullability does not erase the dimension
maybe.bind(short)

Pg.Executor.insertMany(points, [row])
Pg.Bulk.insert(points, [row, { v: wide }])
// @ts-expect-error each literal row must fit
Pg.Executor.insertMany(points, [row, short])
// @ts-expect-error const inference preserves inline lengths
Pg.Bulk.insert(points, [{ v: [1, 2] }])
Pg.Bulk.upsert(points, [row], { target: "v" })
// @ts-expect-error upserts share the bulk input contract
Pg.Bulk.upsert(points, [short], { target: "v" })
Pg.Bulk.upsert(points, [row], { target: "v", update: row })
// @ts-expect-error the bulk conflict action retains the dimension
Pg.Bulk.upsert(points, [row], { target: "v", update: short })
Stream.make(row).pipe(Pg.Bulk.insertStream(points))
// @ts-expect-error stream retains the source tuple
Stream.make(short).pipe(Pg.Bulk.insertStream(points))
// @ts-expect-error check before validation widens the input
Stream.make(short).pipe(Pg.Bulk.validateRows(points))
declare const driver: Copy.Driver<number>
const copy = Copy.insertStream(points, { driver, columns: ["v"] })
copy(Stream.make(row))
copy(Stream.make({ v: wide }))
// @ts-expect-error COPY shares the bulk dimension check
copy(Stream.make(short))
