import * as Schema from "effect/Schema"
import { Cast, Column, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"

const app = Pg.Schema.make("app")
const positive = app.domain("positive", Column.int().pipe(Column.default(Query.literal(1))), value =>
  Query.gt(value, 0), { name: "gt_zero" })
const payload = app.domain("payload", Pg.Column.jsonb(Schema.Struct({ quantity: Schema.NumberFromString })), value =>
  Pg.Jsonb.matchesSchema(value, { type: "object" }))
const records = app.table("records", {
  amount: positive.column(),
  other: positive.column().pipe(Column.nullable),
  info: payload.column()
})
const row: Table.InsertOf<typeof records> = { info: { quantity: 4 }, other: null }
Query.insert(records, row)
const decoded: Table.SelectOf<typeof records> = { amount: 1, other: null, info: { quantity: 4 } }
const stored: Scalar.RuntimeOf<typeof records.info.quantity> = "12"
const cast = Cast.to(1, positive.type())
const num: Scalar.RuntimeOf<typeof cast> = 1
const nested = app.domain("nested", payload.column())
const nestedCast = Cast.to(records.info, nested.type())
declare const decodedCast: Scalar.RuntimeOf<typeof nestedCast>
const quantity: number = decodedCast.quantity
// @ts-expect-error domain casts decode whole-column JSON through the original codec
const storedQuantity: Scalar.RuntimeOf<typeof nestedCast> = { quantity: "4" }
const flag = app.domain("flag", Column.boolean())
app.domain("enabled", flag.column(), value => value)
declare const discovered: unknown
if (Pg.Metadata.isEnumDefinition(discovered)) {
  // @ts-expect-error discovered enums can have a schema name
  const publicOnly: undefined = discovered.schemaName
}
void [decoded, stored, num]
// @ts-expect-error domain retains the base column codec
const invalid: Table.InsertOf<typeof records> = { info: { quantity: "4" } }
// @ts-expect-error SQL path into a domain returns encoded data
const invalidPath: Scalar.RuntimeOf<typeof records.info.quantity> = 4
// @ts-expect-error domain checks require a Boolean
Pg.domain("invalid", Column.int(), v => v)
// @ts-expect-error check cannot refer to another table
app.domain("invalid", Column.int(), v => Query.gt(v, records.amount))
// @ts-expect-error aggregate cannot be a domain check
app.domain("invalid", Column.int(), v => Query.gt(Query.max(v), 0))
// @ts-expect-error no SELECT subqueries in a PostgreSQL domain check
app.domain("invalid", Column.int(), () => Query.exists(Query.select({ id: Query.literal(1) })))
// @ts-expect-error only standard and PostgreSQL database types
app.domain("invalid", My.Column.custom(Schema.String, My.Type.tinytext()))
// @ts-expect-error a domain cannot inherit table constraints
app.domain("invalid", Column.int().pipe(Column.primaryKey))
// @ts-expect-error a domain requires an unbound column definition
app.domain("invalid", records.amount)
// @ts-expect-error a domain must have a name
app.domain("", Column.int())
// @ts-expect-error a PostgreSQL domain cannot be rendered by MySQL
My.Renderer.make().render(Query.select({ info: records.info }).pipe(Query.from(records)))

const required = app.domain("required", Column.int(), undefined, { notNull: true })
// @ts-expect-error null is prohibited by the domain even on a nullable column
required.column().pipe(Column.nullable)
// @ts-expect-error nullability of the base cannot contradict the domain
app.domain("invalid", Column.int().pipe(Column.nullable), undefined, { notNull: true })
const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })
const eventPayload = app.domain("event_payload", Pg.Column.jsonb(payloadCodec).pipe(Pg.Column.checkJsonSchema()))
const events = app.table("events", { info: eventPayload.column() })
Query.insert(events, { info: { quantity: 4 } })
Pg.Jsonb.matchesSchema(events.info, true)
// @ts-expect-error supply a nonempty extension schema or omit the option
Pg.Jsonb.matchesSchema(events.info, true, { extensionSchema: "" })
// @ts-expect-error column checks cannot qualify a function with an empty schema
Pg.Column.checkJsonSchema({ extensionSchema: "" })
// @ts-expect-error the underlying type is jsonb
Pg.Json.matchesSchema(events.info, true)
const parents = app.table("parents", { id: Column.int().pipe(Column.primaryKey) })
const foreignKey = Column.int().pipe(Column.references(() => parents.id))
const identity = Column.int().pipe(Pg.Column.identityByDefault)
const indexed = Column.int().pipe(Pg.Column.index({}), Column.nullable)
// @ts-expect-error foreign keys belong to a table
app.domain("bad", foreignKey)
// @ts-expect-error by-default identity belongs to a table
app.domain("invalid", identity)
// @ts-expect-error index metadata cannot be silently dropped, including through a second modifier
app.domain("invalid", indexed)

const lists = app.table("lists", { amounts: positive.column().pipe(Pg.Column.array()) })
Query.insert(lists, { amounts: [1, 2] })
// @ts-expect-error a default on the element domain does not make the array optional
const missing: Table.InsertOf<typeof lists> = {}
// @ts-expect-error a NOT NULL domain prohibits null elements
required.column().pipe(Pg.Column.array({ nullableElements: true }))
