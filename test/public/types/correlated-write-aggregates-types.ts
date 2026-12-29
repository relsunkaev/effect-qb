import { Aggregate, Column, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"

const t = Table.make("write_aggregates", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
const row = { id: 1, amount: 3 }
const insert = Q.insert(t, row)
const minimum = Q.select({ value: Q.min(t.amount) })
const amount = Q.coalesce(Q.scalar(minimum), 0)
const n = Q.scalar(Q.select({ n: Q.count(t.id) }))
const condition = Q.gt(amount, 0)
const pg = Pg.Renderer.make()

// @ts-expect-error INSERT cannot own an aggregate in RETURNING
insert.pipe(Q.returning({ n }))
// @ts-expect-error nested projections also cannot aggregate the mutation
Q.update(t, { amount: 1 }).pipe(Q.returning({ value: { amount } }))
// @ts-expect-error DELETE cannot own the aggregate either
Q.delete(t).pipe(Q.returning({ n }))
// @ts-expect-error correlated aggregate in UPDATE SET
Q.update(t, { amount })
// @ts-expect-error correlated aggregate in an upsert assignment
Q.upsert(t, row, "id", { amount })
// @ts-expect-error the same restriction applies when adding a conflict action later
insert.pipe(Q.onConflict("id", { update: { amount } }))
// @ts-expect-error a conflict predicate cannot aggregate the target
insert.pipe(Pg.Query.onConflict("id", { update: { amount: 1 }, where: condition }))
// @ts-expect-error a conflict target predicate cannot aggregate the target
insert.pipe(Pg.Query.onConflict({ columns: ["id"], where: condition }, { update: { amount: 1 } }))
// @ts-expect-error a write predicate cannot aggregate the target
Q.delete(t).pipe(Q.where(condition))
// @ts-expect-error bulk returning uses the same aggregate ownership rule
Pg.Bulk.insert(t, [row], { returning: { n } })
// @ts-expect-error bulk upsert cannot aggregate the mutation in SET
Pg.Bulk.upsert(t, [row], { target: "id", update: { amount } })
// @ts-expect-error bulk upsert cannot aggregate the mutation in RETURNING
Pg.Bulk.upsert(t, [row], { target: "id", update: { amount: 1 }, returning: { n } })

const local = Q.coalesce(Q.scalar(minimum.pipe(Q.from(t))), 0)
const returning = { amount: local }
pg.render(Q.update(t, returning).pipe(Q.returning(returning)))
pg.render(Q.delete(t).pipe(Q.where(Q.gt(local, 0)), Q.returning(returning)))
pg.render(insert.pipe(Q.onConflict("id", { update: returning }), Q.returning(returning)))
Pg.Bulk.insert(t, [row], { returning })
Pg.Bulk.upsert(t, [row], { target: "id", update: returning, returning })

const s = Table.alias(t, "s")
const excluded = Q.excluded(t.amount)
const min = Q.min(excluded)
const missingLocal = Q.coalesce(Q.scalar(Q.select({ min })), 0)
const unrelated = Q.coalesce(Q.scalar(Q.select({ min }).pipe(Q.from(s))), 0)
// @ts-expect-error EXCLUDED is supplied by the write, even without a named table dependency
Q.upsert(t, row, "id", { amount: missingLocal })
// @ts-expect-error an unrelated FROM does not make this aggregate local
insert.pipe(Q.onConflict("id", { update: { amount: unrelated } }))
// @ts-expect-error bulk upsert must keep the same restriction on EXCLUDED
Pg.Bulk.upsert(t, [row], { target: "id", update: { amount: unrelated } })

for (const value of [
  Q.min(Q.coalesce(s.amount, excluded)),
  min.pipe(Aggregate.filter(Q.gt(s.id, 0))),
  min.pipe(Aggregate.orderBy(s.id))
]) {
  const amount = Q.coalesce(Q.scalar(Q.select({ value }).pipe(Q.from(s))), 0)
  pg.render(Q.upsert(t, row, "id", { amount }))
  Pg.Bulk.upsert(t, [row], { target: "id", update: { amount } })
}

const on = Q.eq(t.id, s.id)
const sourceValue = Q.coalesce(Q.scalar(Q.select({ value: Q.min(s.amount) })), 0)
const sourceCondition = Q.gt(sourceValue, 0)
const values = { id: s.id, amount: s.amount }
const merged = { update: { amount: s.amount } }
// @ts-expect-error a correlated aggregate cannot belong to MERGE ON
pg.render(Q.merge(t, s, condition, { whenMatched: merged }))
// @ts-expect-error WHEN MATCHED UPDATE cannot aggregate the target
pg.render(Q.merge(t, s, on, { whenMatched: { ...merged, predicate: condition } }))
// @ts-expect-error WHEN MATCHED DELETE cannot aggregate the source
Pg.Executor.make().execute(Q.merge(t, s, on, { whenMatched: { delete: true, predicate: sourceCondition } }))
// @ts-expect-error the missing-row predicate cannot aggregate the source
pg.render(Q.merge(t, s, on, { whenNotMatched: { values, predicate: sourceCondition } }))
// @ts-expect-error UPDATE values cannot aggregate the target
Q.merge(t, s, on, { whenMatched: { update: { amount } } })
// @ts-expect-error INSERT values cannot aggregate the source
pg.render(Q.merge(t, s, on, { whenNotMatched: { values: { id: s.id, amount: sourceValue } } }))
const localCondition = Q.gt(local, 0)
pg.render(Q.merge(t, s, Q.all(on, localCondition), {
  whenMatched: { predicate: localCondition, update: { amount: local } },
  whenNotMatched: { predicate: localCondition, values: { id: s.id, amount: local } }
}))

const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
const archive = Pg.Schema.make("archive").table("write_aggregates", fields)
const foreignSource = Table.alias(archive, "s")
// @ts-expect-error MERGE ON binds both physical tables, even under an alias
pg.render(Q.merge(t, s, Q.eq(t.id, foreignSource.id), { whenMatched: merged }))
// @ts-expect-error a matching source name does not authorize an assignment
pg.render(Q.merge(t, s, on, { whenMatched: { update: { amount: foreignSource.amount } } }))
// @ts-expect-error the missing-row action can only use the actual source
pg.render(Q.merge(t, s, on, { whenNotMatched: { values: { id: s.id, amount: foreignSource.amount } } }))
// @ts-expect-error the target also needs a physical binding in predicates
pg.render(Q.merge(t, s, on, { whenMatched: { delete: true, predicate: Q.gt(archive.id, 0) } }))

const one = Q.select({ amount: Q.literal(1) })
const ordered = Q.coalesce(Q.scalar(one.pipe(Q.orderBy(archive.id))), 0)
const orderedLocally = Q.coalesce(Q.scalar(one.pipe(Q.orderBy(t.id))), 0)
pg.render(Q.upsert(t, row, "id", { amount: orderedLocally }))
// @ts-expect-error ORDER BY borrows the surrounding UPDATE binding
Q.update(t, { amount: ordered })
// @ts-expect-error nested ordering in RETURNING cannot borrow an unrelated column
pg.render(insert.pipe(Q.returning({ amount: ordered })))
// @ts-expect-error conflict expressions check nested ORDER BY
Q.upsert(t, row, "id", { amount: ordered })
// @ts-expect-error nested HAVING checks the same outer binding
Q.upsert(t, row, "id", { amount: Q.coalesce(Q.scalar(one.pipe(Q.having(Q.gt(archive.id, 0)))), 0) })

const other = Table.alias(Table.make("other", fields), "s")
const pair = [t, s] as const
My.Compiler.compile(My.Query.update(pair, { write_aggregates: { amount: s.amount } }).pipe(Q.where(on)))
My.Compiler.compile(My.Query.delete(pair).pipe(Q.where(on)))
// @ts-expect-error SET must reference one of the two bound tables
My.Query.update(pair, { write_aggregates: { amount: other.amount } })
// @ts-expect-error an aliased table in DELETE WHERE must match its physical table
My.Query.delete(pair).pipe(Q.where(Q.eq(t.id, other.id)))

const source = Table.make("third", fields)
const wrongThird = Table.alias(t, "third")
const deferred = My.Query.update(pair, { write_aggregates: { amount: wrongThird.amount } }).pipe(Q.from(source), Q.where(on))
// @ts-expect-error adding FROM cannot satisfy a same-named alias of another table
My.Compiler.compile(deferred)
My.Compiler.compile(My.Query.update(pair, { write_aggregates: { amount: source.amount } }).pipe(Q.from(source), Q.where(on)))
declare const updateFirst: boolean
const second = { s: { amount: 7 } }
const alternatives: { write_aggregates: { amount: typeof other.amount } } | typeof second = updateFirst ? { write_aggregates: { amount: other.amount } } : second
// @ts-expect-error every arm of a disjoint union must bind its own expressions
My.Query.update(pair, alternatives)
const validAlternatives: { write_aggregates: { amount: typeof s.amount } } | typeof second = updateFirst ? { write_aggregates: { amount: s.amount } } : second
My.Compiler.compile(My.Query.update(pair, validAlternatives).pipe(Q.where(on)))
// @ts-expect-error a valid target cannot hide a misspelled table
My.Query.update(pair, { ...second, third: { amount: 4 } })
