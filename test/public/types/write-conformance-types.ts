import { Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import type { Engine } from "../conformance/scenarios.js"
import { invalidMysqlWrites, writeScenarios as writes } from "../conformance/writes.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type Cases = typeof writes
type ExpectedDialects<K extends keyof Cases> = {
  [D in Engine]: Cases[K]["supported"][D] extends true ? D : never
}[Engine]

// Mutations without RETURNING have no projected columns. The live tests
// check the resulting database contents independently of the returned rows.
type Matches = {
  [K in keyof Cases]:
    Equal<Query.DialectsOf<Cases[K]["plan"]>, ExpectedDialects<K>> extends false ? `${K} dialects` :
    Equal<Query.RequirementsOf<Cases[K]["plan"]>, Cases[K]["requirements"][number]> extends false ? `${K} requirements` :
    Equal<Query.ResultRow<Cases[K]["plan"]>, {}> extends false ? `${K} result` : true
}
type Matrix = Assert<Matches[keyof Matches]>

const postgres = Pg.Executor.make()
const mysql = My.Executor.make()
const sqlite = Sq.Executor.make()
postgres.execute(writes.merge.plan)
postgres.prepare(writes.conflictConstraint.plan)
Pg.Compiler.compile(writes.truncateOptions.plan)
mysql.execute(writes.truncate.plan)
mysql.prepare(writes.multiDelete.plan)
My.Compiler.compile(writes.multiUpdate.plan)
mysql.prepare(writes.mysqlMutationOrder.plan)
mysql.execute(writes.mysqlMutationModifier.plan)
mysql.execute(writes.mysqlMutationLimit.plan)
sqlite.prepare(writes.conflictWhere.plan)
sqlite.execute(writes.joinedUpdate.plan)
mysql.execute(writes.joinedDelete.plan)
sqlite.execute(writes.insertConflict.plan)

// @ts-expect-error MERGE requires PostgreSQL
mysql.execute(writes.merge.plan)
// @ts-expect-error MySQL cannot truncate with RESTART IDENTITY
mysql.prepare(writes.truncateOptions.plan)
// @ts-expect-error SQLite does not implement TRUNCATE
Sq.Compiler.compile(writes.truncate.plan)
// @ts-expect-error SQLite cannot target a named constraint
sqlite.prepare(writes.conflictConstraint.plan)
// @ts-expect-error MySQL cannot filter a conflict action
mysql.execute(writes.conflictWhere.plan)
// @ts-expect-error SQLite supports joined updates but not joined deletes
sqlite.execute(writes.joinedDelete.plan)
// @ts-expect-error A multi-table UPDATE requires MySQL
Pg.Renderer.make().render(writes.multiUpdate.plan)
// @ts-expect-error A multi-table DELETE requires MySQL
postgres.prepare(writes.multiDelete.plan)
// @ts-expect-error UPDATE IGNORE is specific to MySQL
postgres.execute(writes.mysqlMutationModifier.plan)
// @ts-expect-error Ordered mutations require MySQL
sqlite.prepare(writes.mysqlMutationOrder.plan)
// @ts-expect-error Limited mutations require MySQL
Pg.Compiler.compile(writes.mysqlMutationLimit.plan)

type InvalidWrites = typeof invalidMysqlWrites
type InvalidDialects = Assert<Equal<Query.DialectsOf<InvalidWrites[keyof InvalidWrites]>, never>>
// A union of valid plans does not mean both clauses occur in the same statement.
type Alternatives = typeof writes.joinedUpdate.plan | typeof writes.mysqlMutationOrder.plan
type ValidDialects = Assert<Equal<Query.DialectsOf<Alternatives>, "mysql">>
// @ts-expect-error Joined updates cannot use ORDER BY
mysql.execute(invalidMysqlWrites.joinedOrder)
// @ts-expect-error Joined deletes cannot use LIMIT
mysql.prepare(invalidMysqlWrites.joinedLimit)
// @ts-expect-error A join added later has the same restriction
My.Compiler.compile(invalidMysqlWrites.orderThenJoin)
// @ts-expect-error A limit added first still excludes joined deletes
My.Renderer.make().render(invalidMysqlWrites.limitThenJoin)
// @ts-expect-error ORDER BY requires a single table
mysql.prepare(invalidMysqlWrites.multiOrder)
// @ts-expect-error LIMIT requires a single table
mysql.execute(invalidMysqlWrites.multiLimit)
// @ts-expect-error Extra UPDATE FROM sources also count as tables
mysql.execute(invalidMysqlWrites.fromLimit)
