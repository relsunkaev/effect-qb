import { Column, Query, Table } from "effect-qb"
import * as Lint from "effect-qb/lint"
import * as Pg from "effect-qb/postgres"
import * as Ci from "effect-qb/postgres/citext"
import * as Copy from "effect-qb/postgres/copy"
import * as Relation from "effect-qb/relations"
import { driverConformance } from "effect-qb/testing"

const people = Table.make("people", { id: Column.int().pipe(Column.primaryKey) })
const emails = Table.make("emails", { owner: Column.int(), address: Ci.column() })

export const addresses = Relation.many({ from: people, to: emails, on: Query.eq(people.id, emails.owner) })
export const find = Query.select({ id: people.id }).pipe(Query.from(people),
  Query.where(Relation.exists(addresses, row => Ci.eq(row.address, "ada@example.org"))))
export const report = Lint.check(find, [Lint.noOpaqueSql])
export const contract = driverConformance(Pg.Executor.make())
declare const copy: Copy.Driver<number>
export const load = Copy.insertStream(emails, { columns: ["owner", "address"], driver: copy })
