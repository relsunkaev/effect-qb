import type { Brand } from "effect/Brand"
import type * as Schema from "effect/Schema"
import { Column, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
const columns = { id: Column.int().pipe(Column.brand.qualified, Column.primaryKey) }
const west = Pg.Schema.make("west").table("accounts", columns)
const east = Pg.Schema.make("east").table("accounts", columns)
const local = Table.alias(west, "local")
const alsoLocal = Table.alias(local, "recent")
type AccountId = number & Brand<"west.accounts.id">
type Select = Assert<Equal<Table.SelectOf<typeof west>["id"], AccountId>>
type SchemaRow = Assert<Equal<Schema.Schema.Type<typeof west.schemas.insert>["id"], AccountId>>
type Alias = Assert<Equal<Scalar.RuntimeOf<typeof alsoLocal.id>, AccountId>>
type AliasRow = Assert<Equal<Table.SelectOf<typeof local>["id"], AccountId>>
type AliasSchema = Assert<Equal<Schema.Schema.Type<ReturnType<typeof decoded>>["id"], AccountId>>
const decoded = () => Table.selectSchema(local)
declare const westId: AccountId
declare const eastId: Table.SelectOf<typeof east>["id"]
const valid: Table.InsertOf<typeof west> = { id: westId }
// @ts-expect-error a different schema owns a different identity
const invalid: Table.InsertOf<typeof west> = { id: eastId }
const sessions = Table.make("sessions", {
  owner: Column.int().pipe(Column.references(() => local.id), Column.nullable),
  account: Column.int().pipe(Column.references(Pg.ForeignKey.references(west, t => t.id)))
})
type Foreign = Assert<Equal<Table.InsertOf<typeof sessions>["owner"], AccountId | null | undefined>>
type ForeignTarget = Assert<Equal<Table.UpdateOf<typeof sessions>["account"], AccountId | undefined>>
const accepted: Table.UpdateOf<typeof sessions> = { owner: westId, account: westId }
// @ts-expect-error inherited keys retain their parent's schema
const rejected: Table.UpdateOf<typeof sessions> = { account: eastId }

const billing = Symbol("account")
const archive = Symbol("account")
const source = Table.make("accounts", { id: Column.int().pipe(Column.brand.as(billing)) })
const other = Table.make("accounts", { id: Column.int().pipe(Column.brand.as(archive)) })
const payments = Table.make("payments", { account: Column.int().pipe(Column.references(() => source.id)) })
declare const billingId: Table.SelectOf<typeof source>["id"]
declare const archiveId: Table.SelectOf<typeof other>["id"]
const insert: Table.InsertOf<typeof payments> = { account: billingId }
// @ts-expect-error equal descriptions are not equal unique symbols
const mismatch: Table.InsertOf<typeof payments> = { account: archiveId }
declare const dynamic: symbol
// @ts-expect-error one identity cannot be inferred from a wide symbol
Column.brand.as(dynamic)
const selected = Query.select({ id: local.id, owner: sessions.owner }).pipe(
  Query.from(local), Query.innerJoin(sessions, Query.eq(local.id, sessions.owner))
)
type JoinedId = Assert<Equal<Query.ResultRow<typeof selected>["id"], AccountId>>

const joint = Pg.Schema.make("west").table("joint", {
  org: Column.int().pipe(Column.brand.qualified),
  owner: Column.int().pipe(Column.brand.as(billing))
}).pipe(Table.primaryKey(t => [t.org, t.owner]))
const localPair = Table.make("items", { user: Column.int(), orgId: Column.int(), note: Column.text() })
const linked = Table.foreignKey(localPair, [localPair.user, localPair.orgId], () => [joint.owner, joint.org])
type LinkedId = Assert<Equal<Table.SelectOf<typeof linked>["user"], typeof billingId>>
type LinkedOrg = Assert<Equal<Table.SelectOf<typeof linked>["orgId"], number & Brand<"west.joint.org">>>
const linkedPipe = localPair.pipe(
  Table.foreignKey(t => [t.user, t.orgId], () => [joint.owner, joint.org]),
  Table.unique(t => t.note)
)
type LinkedPipe = Assert<Equal<Table.SelectOf<typeof linkedPipe>, Table.SelectOf<typeof linked>>>
// @ts-expect-error identity follows each referenced position independently
const transposed: Table.UpdateOf<typeof linkedPipe> = { orgId: billingId }
