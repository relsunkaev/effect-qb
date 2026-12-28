import { Cast, Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import * as Mysql from "effect-qb/mysql"

const identity = Table.make("ids", {
  id: Column.int().pipe(Pg.Column.identityByDefault, Column.primaryKey)
})
const arrays = Table.make("lists", {
  tags: Column.int().pipe(Column.nullable, Pg.Column.array()),
  counts: Column.int().pipe(Pg.Column.array(), Column.default(Cast.to("{1,2}", Pg.Type.array(Type.int()))))
})
const row: Table.InsertOf<typeof arrays> = { tags: null }
const tags: Table.UpdateOf<typeof arrays> = { tags: null }
const result: Table.SelectOf<typeof arrays> = { tags: null, counts: [1, 2] }
void [row, tags, result]
Pg.Renderer.make().render(Query.createTable(identity))
Pg.Renderer.make().render(Query.createTable(arrays))
Pg.Column.int2().pipe(Pg.Column.identityAlways)
Pg.Column.int8().pipe(Pg.Column.identityByDefault)
Column.bigint().pipe(Pg.Column.identityAlways, Column.primaryKey)
// @ts-expect-error PostgreSQL identity syntax does not work in SQLite
Sqlite.Renderer.make().render(Query.createTable(identity))
// @ts-expect-error PostgreSQL arrays do not work in MySQL
Mysql.Renderer.make().render(Query.createTable(arrays))
// @ts-expect-error identity requires an integer
Column.text().pipe(Pg.Column.identityAlways)
// @ts-expect-error an integer domain is not an integer for PostgreSQL identity
Pg.domain("number_id", Column.int()).column().pipe(Pg.Column.identityByDefault)
// @ts-expect-error nullable columns cannot be identity columns
Column.int().pipe(Column.nullable, Pg.Column.identityByDefault)
// @ts-expect-error identity columns cannot be nullable, even after another modifier
Column.int().pipe(Pg.Column.identityAlways, Column.index, Column.nullable)
// @ts-expect-error arrays cannot be identity columns
Column.int().pipe(Pg.Column.array(), Pg.Column.identityByDefault)
// @ts-expect-error an identity column cannot be turned into an array
Column.int().pipe(Pg.Column.identityByDefault, Pg.Column.array())
// @ts-expect-error a scalar default cannot be reused for an array
Column.int().pipe(Column.default(Query.literal(1)), Pg.Column.array())
// @ts-expect-error a scalar generated value cannot be reused for an array
Column.int().pipe(Column.generated(Query.literal(1)), Pg.Column.array())
// @ts-expect-error a scalar foreign key does not allow an array of keys
Column.int().pipe(Column.references(() => identity.id), Pg.Column.array())
// @ts-expect-error identity must not replace a default
Column.int().pipe(Column.default(Query.literal(1)), Pg.Column.identityByDefault)
// @ts-expect-error a default must not replace identity
Column.int().pipe(Pg.Column.identityByDefault, Column.default(Query.literal(1)))
// @ts-expect-error a generated expression must not replace identity
Column.int().pipe(Pg.Column.identityAlways, Column.generated(Query.literal(1)))

const child = Table.make("child", {
  parentId: Column.int().pipe(Pg.Column.foreignKey({ target: () => identity.id, deferrable: true }), Column.nullable)
})
const unique = Table.make("unique_child", {
  tag: Column.int().pipe(Pg.Column.unique.options({ deferrable: true, nullsNotDistinct: true }), Column.nullable)
})
const foreignDdl = Query.createTable(child)
const uniqueDdl = Query.createTable(unique)
const foreignFeature: Query.RequirementsOf<typeof foreignDdl> = "deferrableForeignKey"
const nullFeature: Query.RequirementsOf<typeof uniqueDdl> = "uniqueNullsNotDistinct"
const uniqueFeature: Query.RequirementsOf<typeof uniqueDdl> = "deferrableUnique"
void [foreignFeature, nullFeature, uniqueFeature]
Sqlite.Renderer.make().render(foreignDdl)
// @ts-expect-error MySQL does not support deferrable foreign keys
Mysql.Renderer.make().render(foreignDdl)
// @ts-expect-error SQLite does not support deferred uniqueness or nulls not distinct
Sqlite.Renderer.make().render(uniqueDdl)
