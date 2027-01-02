import { Column, Query } from "effect-qb"
import { primaryKey, text } from "effect-qb/column"
import { make } from "effect-qb/table"
import * as DirectQuery from "effect-qb/query"
import { Renderer } from "effect-qb/postgres"
import { make as makeRenderer } from "effect-qb/postgres/renderer"
import { int4 } from "effect-qb/postgres/type"

const users = make("users", { id: Column.text().pipe(primaryKey), email: text() })
const lookup = DirectQuery.select({ email: users.email }).pipe(
  Query.from(users),
  DirectQuery.where(Query.eq(users.id, "alice"))
)
const renderer: typeof Renderer.make = makeRenderer
export const sql = renderer().render(lookup).sql
export const idType = int4
