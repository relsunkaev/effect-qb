import * as Schema from "effect/Schema"
import { Column, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const Profile = Schema.Struct({ count: Schema.NumberFromString })

export const accounts = Table.make("accounts", {
  id: Column.text().pipe(Column.primaryKey),
  profile: Pg.Column.jsonb(Profile)
})

export const documents = Table.make("documents", {
  id: Column.int().pipe(Column.primaryKey),
  payload: Column.json(Profile)
}).pipe(Unique.make((table) => table.id))

export const archived = Pg.Schema.make("archive").table("accounts", {
  profile: Pg.Column.jsonb(Profile).pipe(Pg.Column.checkJsonSchema())
})

export const nullableDocuments = Table.make("nullable_documents", {
  payload: Column.json(Profile).pipe(Column.nullable)
})

export class AccountRecord extends Table.Class<AccountRecord>("account_records")({
  id: Column.int().pipe(Column.primaryKey),
  profile: Pg.Column.jsonb(Profile)
}) {}
