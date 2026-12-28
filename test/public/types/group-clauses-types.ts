import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const items = Table.make("inventory", { category: Column.text(), value: Column.int() })
const count = Q.count(items.value)
const totals = Q.select({ count }).pipe(Q.from(items))
const detail = Q.select({ value: items.value }).pipe(Q.from(items))
const pg = Pg.Renderer.make()
declare const enabled: boolean

// @ts-expect-error ORDER BY cannot read a value that varies across a group
pg.render(totals.pipe(Q.orderBy(items.value)))
// @ts-expect-error ORDER BY can turn a plain selection into an aggregate query
pg.render(detail.pipe(Q.orderBy(count)))
// @ts-expect-error the grouped field must be present on every branch
pg.render(totals.pipe(Q.when(enabled, Q.groupBy(items.value)), Q.orderBy(items.value)))
// @ts-expect-error a scalar HAVING comparison must group its column
pg.render(totals.pipe(Q.having(Q.gt(items.value, 0))))
// @ts-expect-error HAVING also groups the selection
pg.render(detail.pipe(Q.having(Q.gt(count, 1))))
// @ts-expect-error sorting before grouping cannot hide the ungrouped column
pg.render(detail.pipe(Q.orderBy(items.category), Q.groupBy(items.value)))
// @ts-expect-error mixing an aggregate with a raw column in HAVING is invalid
pg.render(totals.pipe(Q.having(Q.gt(count, items.value))))

const compared = Q.select({ above: Q.gt(count, items.value) }).pipe(Q.from(items))
// @ts-expect-error comparing an aggregate to an ungrouped column is invalid in the projection too
pg.render(compared)
pg.render(compared.pipe(Q.groupBy(items.value)))
pg.render(totals.pipe(Q.orderBy(count), Q.having(Q.gt(count, 1))))
pg.render(totals.pipe(Q.having(Q.gt(items.value, 0)), Q.groupBy(items.value)))
pg.render(detail.pipe(Q.orderBy(items.category)))
pg.render(detail.pipe(Q.orderBy(count), Q.groupBy(items.value)))
pg.render(totals.pipe(Q.groupBy(items.value), Q.having(Q.gt(count, items.value))))
const grouped = totals.pipe(Q.groupBy(items.value), Q.orderBy(items.value), Q.with("totals"))
pg.render(Q.select({ n: Q.count(grouped.count) }).pipe(Q.from(grouped)))

const outer = Table.make("outer_items", { id: Column.int() })
const scalarCall = Pg.Function.call("coalesce", count, items.value)
// @ts-expect-error a scalar wrapper inherits aggregate kind without aggregating its other arguments
pg.render(totals.pipe(Q.orderBy(scalarCall)))
pg.render(totals.pipe(Q.orderBy(scalarCall), Q.groupBy(items.value)))
const correlated = totals.pipe(Q.having(Q.gt(outer.id, 0)))
pg.render(Q.select({ id: outer.id }).pipe(Q.from(outer), Q.where(Q.exists(correlated))))
const current = Q.exists(Q.select({ value: items.value }))
// @ts-expect-error the nested projection uses an ungrouped column from the aggregate query
pg.render(totals.pipe(Q.having(current)))
pg.render(totals.pipe(Q.having(current), Q.groupBy(items.value)))
pg.render(totals.pipe(Q.having(Q.exists(detail))))

// @ts-expect-error DISTINCT ON must also use a grouped expression
pg.render(totals.pipe(Pg.Query.distinctOn(items.value)))
// @ts-expect-error an aggregate DISTINCT ON establishes grouping
pg.render(detail.pipe(Pg.Query.distinctOn(count)))
pg.render(totals.pipe(Pg.Query.distinctOn(items.value), Q.groupBy(items.value)))
const fromOuter = Q.select({ id: outer.id }).pipe(Q.from(outer), Q.where(Q.eq(items.value, outer.id)))
// @ts-expect-error correlated predicates also read columns from the grouping scope
pg.render(totals.pipe(Q.having(Q.exists(fromOuter))))
pg.render(totals.pipe(Q.groupBy(items.value), Q.having(Q.exists(fromOuter))))
