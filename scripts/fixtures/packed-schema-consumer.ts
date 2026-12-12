import { Query, Table } from "effect-qb"
import { AccountRecord, accounts, archived, documents, nullableDocuments } from "./dist/schema.js"

const account: Table.InsertOf<typeof accounts> = { id: "a1", profile: { count: 2 } }
const document: Table.InsertOf<typeof documents> = { id: 1, payload: { count: 2 } }
const archive: Table.InsertOf<typeof archived> = { profile: { count: 2 } }
const nullableDocument: Table.InsertOf<typeof nullableDocuments> = { payload: null }
const accountRecord: Table.InsertOf<typeof AccountRecord> = { id: 1, profile: { count: 2 } }

// @ts-expect-error insert values are decoded
const invalid: Table.InsertOf<typeof accounts> = { id: "a2", profile: { count: "2" } }

const plan = Query.select({ count: accounts.profile.count }).pipe(Query.from(accounts))
const row: Query.ResultRow<typeof plan> = { count: "2" }
// @ts-expect-error JSON paths return stored values
const invalidRow: Query.ResultRow<typeof plan> = { count: 2 }
