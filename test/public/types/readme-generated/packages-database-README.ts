// Generated from packages/database/README.md.
import { defineConfig } from "effect-db"

export default defineConfig({
  dialect: "postgres",
  db: { urlEnv: "DATABASE_URL" },
  source: { include: ["src/**/*.schema.ts"] },
  filter: { schemas: ["shop"] },
  migrations: { dir: "migrations", table: "effect_qb_migrations" },
  safety: { nonDestructiveDefault: true }
})

import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const shop = Pg.Schema.make("shop")
const quantity = shop.domain("quantity", Column.int(), value => Query.gt(value, 0))
const ids = shop.sequence("order_ids", { start: 1000 })

export const orders = shop.table("orders", {
  id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(ids)), Column.primaryKey),
  units: quantity.column()
})

export const largeOrders = shop.view("large_orders", Query.select({
  id: orders.id, units: orders.units
}).pipe(Query.from(orders), Query.where(Query.gt(orders.units, 100))))

import * as Effect from "effect/Effect"
import * as Catalog from "effect-db/postgres/catalog"
import { planPostgresSchemaDiff } from "effect-db/postgres/push"

export const review = (before: string, desired: string) =>
  Effect.gen(function*() {
    const observed = Catalog.toModel(yield* Catalog.decodeEffect(before))
    const target = Catalog.toModel(yield* Catalog.decodeEffect(desired))
    return {
      dependencies: Catalog.dependencies(target),
      plan: planPostgresSchemaDiff(target, observed)
    }
  })

export {}
