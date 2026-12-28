import * as Schema from "effect/Schema"
import { Column, Projection, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const profile = Column.json(Schema.Struct({ score: Schema.NumberFromString }))
const customers = Table.make("customers", { id: Column.int(), name: Column.text(), profile })
const invoices = Table.make("invoices", { customer: Column.int(), amount: Column.int() })
const total = Pg.Function.sum(invoices.amount)
const aggregate = Projection.describe(total)
const field = Projection.describe(customers.profile)
const definition = Projection.describe(profile)
const count = Column.text().pipe(Column.schema(Schema.NumberFromString), Column.nullable)
const nullable = Projection.describe(count)

type AggregateDbType = Expect<Equal<typeof aggregate.dbType.kind, "int8">>
type AggregateKind = Expect<Equal<typeof aggregate.kind, "aggregate">>
type AggregateNullable = Expect<Equal<typeof aggregate.nullability, "maybe">>
type AggregateResult = Expect<Equal<typeof aggregate.resultSchema.Type, Scalar.BigIntString | null>>
type ProfileDefinition = Expect<Equal<typeof definition.resultSchema.Type, { readonly score: number }>>
type ProfileStored = Expect<Equal<Projection.EncodedOf<typeof customers.profile>, { readonly score: string }>>
type ProfileDecoded = Expect<Equal<Projection.DecodedOf<typeof customers.profile>, { readonly score: number }>>
type ProfileSchemaMatches = Expect<Equal<typeof field.resultSchema.Type, Projection.DecodedOf<typeof customers.profile>>>
type NullableMode = Expect<Equal<typeof nullable.nullability, "maybe">>
type NullableInput = Expect<Equal<Projection.EncodedOf<typeof count>, string | null>>
type NullableOutput = Expect<Equal<typeof nullable.resultSchema.Type, number | null>>

const summary = Query.select({ customer: { id: customers.id, name: customers.name }, total }).pipe(
  Query.from(customers), Query.leftJoin(invoices, Query.eq(customers.id, invoices.customer)),
  Query.groupBy(customers.id, customers.name)
)
const projection = Projection.compile(summary)
const schema = Query.resultSchema(summary)
type Expected = { readonly customer: { readonly id: number; readonly name: string }; readonly total: Scalar.BigIntString | null }
type Result = Expect<Equal<Query.ResultRow<typeof summary>, Expected>>
type Decoded = Expect<Equal<typeof schema.Type, Query.ResultRow<typeof summary>>>
type Compiled = Expect<Equal<typeof projection.schema.Type, Query.ResultRow<typeof summary>>>
type Features = Expect<Equal<typeof projection.metadata.requirements[number], Query.SqlFeature>>
// @ts-expect-error no expression or column metadata on raw JSON objects
Projection.describe({ score: "123" })
// @ts-expect-error callers cannot mutate a shared projection
projection.metadata.dependencies.push("other")
// @ts-expect-error callers cannot change the kind of an aggregate
aggregate.kind = "scalar"
