import { Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { ddlScenarios as ddl } from "../conformance/ddl.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type Cases = typeof ddl
type Engines = keyof Cases[keyof Cases]["supported"]
type Supported<K extends keyof Cases> = {
  [D in Engines]: Cases[K]["supported"][D] extends true ? D : never
}[Engines]
type Required<K extends keyof Cases> = K | (K extends "transactionIsolation" ? "transactionOptions" : K extends "forwardGenerated" ? "chainedGenerated" : never)
type Checks = {
  [K in keyof Cases]:
    Equal<Query.DialectsOf<Cases[K]["plan"]>, Supported<K>> extends false ? `${K} dialects` :
    Equal<Query.RequirementsOf<Cases[K]["plan"]>, Required<K>> extends false ? `${K} requirements` :
    Equal<Query.ResultRow<Cases[K]["plan"]>, {}> extends false ? `${K} inference` : true
}
type Matrix = Assert<Checks[keyof Checks]>

const postgres = Pg.Executor.make()
const mysql = My.Executor.make()
const sqlite = Sq.Executor.make()
postgres.execute(ddl.identityColumn.plan)
postgres.prepare(ddl.arrayColumn.plan)
postgres.execute(ddl.deferrablePrimaryKey.plan)
postgres.execute(ddl.deferrableUnique.plan)
postgres.prepare(ddl.uniqueNullsNotDistinct.plan)
postgres.execute(ddl.transactionIsolation.plan)
mysql.prepare(ddl.transactionOptions.plan)
mysql.execute(ddl.createTableIfNotExists.plan)
mysql.execute(ddl.dropTableIfExists.plan)
sqlite.execute(ddl.createIndexIfNotExists.plan)
sqlite.prepare(ddl.dropIndexIfExists.plan)
sqlite.execute(ddl.deferrableForeignKey.plan)

// @ts-expect-error MySQL lacks conditional CREATE INDEX
mysql.execute(ddl.createIndexIfNotExists.plan)
// @ts-expect-error MySQL lacks conditional DROP INDEX
mysql.prepare(ddl.dropIndexIfExists.plan)
// @ts-expect-error MySQL foreign keys are immediate
My.Compiler.compile(ddl.deferrableForeignKey.plan)
// @ts-expect-error SQLite rejects SQL identity columns
sqlite.execute(ddl.identityColumn.plan)
// @ts-expect-error SQL arrays are PostgreSQL-only
My.Renderer.make().render(ddl.arrayColumn.plan)
// @ts-expect-error SQLite cannot defer a primary key
sqlite.prepare(ddl.deferrablePrimaryKey.plan)
// @ts-expect-error MySQL cannot defer a unique constraint
mysql.execute(ddl.deferrableUnique.plan)
// @ts-expect-error NULLS NOT DISTINCT requires PostgreSQL
Sq.Compiler.compile(ddl.uniqueNullsNotDistinct.plan)
// @ts-expect-error SQLite transactions do not support READ ONLY
sqlite.execute(ddl.transactionOptions.plan)
// @ts-expect-error MySQL sets isolation separately
mysql.prepare(ddl.transactionIsolation.plan)
