import { Column, Query as Q, Scalar, Table, Type, type UnnestOutputShape, type ValuesOutputShape } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const bound = Table.make("source", { id: Column.int() })
const count = Q.count(1)
const rank = Q.rowNumber({ orderBy: [{ value: Q.literal(1) }] })
// @ts-expect-error A source-free aggregate still requires a query of its own.
Q.values([{ x: count }])
// @ts-expect-error A later cell can also introduce an aggregate.
Q.unnest({ x: [Q.literal(null), count] }, "u")
// @ts-expect-error A window expression has no input rows in a VALUES cell.
Q.values([{ x: rank }])
// @ts-expect-error UNNEST cells cannot host window expressions.
Q.unnest({ x: [rank] }, "u")
// @ts-expect-error A dependent scalar is not standalone.
Q.values([{ x: bound.id }])
// @ts-expect-error The dependency can occur after the first position.
Q.unnest({ x: [1, bound.id] }, "u")
const subquery = Q.scalar(Q.select({ x: count }))
Q.values([{ x: subquery }])
Q.unnest({ x: [subquery] }, "u")

// @ts-expect-error A number and a boolean have no common portable SQL type.
Q.values([{ x: 1 }, { x: true }])
// @ts-expect-error Validate field names independently of property order.
Q.values([{ x: 1, y: "ok" }, { y: "ok", x: null }, { x: false, y: "ok" }])
// @ts-expect-error A null does not make the other two types compatible.
Q.unnest({ x: [true, null, 1] }, "u")
// @ts-expect-error A conflict in a later column is also rejected.
Q.unnest({ x: [1, 2], y: ["text", false] }, "u")
// @ts-expect-error Explicit conflicting collations cannot be combined.
Q.values([{ x: Q.collate("one", "C") }, { x: Q.collate("two", "POSIX") }])

const integer = Q.cast(1, Pg.Type.int4())
const floating = Q.cast(2.5, Pg.Type.float8())
const values = Q.values([
  { x: integer, y: Q.literal("first"), z: null },
  { y: Q.literal("second"), x: floating, z: null },
  { x: null, y: Q.literal(null), z: true }
] as const).pipe(Q.as("v"))
const columns = Q.unnest({ x: [floating, integer], y: ["a", "b"], z: [true, false] }, "u")
const promoted: "float8" = values.x[Scalar.TypeId].dbType.kind
const reversed: "float8" = columns.x[Scalar.TypeId].dbType.kind
const nullable: "maybe" = values.x[Scalar.TypeId].nullability
const required: "never" = columns.x[Scalar.TypeId].nullability
const selected = Q.select({ x: values.x, y: values.y, z: values.z }).pipe(Q.from(values))
const first: Q.ResultRow<typeof selected> = { x: 1, y: "first", z: null }
const last: Q.ResultRow<typeof selected> = { x: null, y: null, z: true }
// @ts-expect-error Homogeneous literal branches stay precise even with SQL NULL.
const other: Q.ResultRow<typeof selected> = { x: 1, y: "unknown", z: null }
Pg.Renderer.make().render(selected)

// @ts-expect-error A zero step never advances the series.
Pg.Query.generateSeries(1, 3, 0)
// @ts-expect-error Negative zero is zero in SQL.
Pg.Query.generateSeries(1, 3, -0)
// @ts-expect-error The literal expression must not bypass the step check.
Pg.Query.generateSeries(1, 3, Q.literal(0))
declare const step: -1 | 0 | 1
// @ts-expect-error Every known choice must be nonzero.
Pg.Query.generateSeries(1, 3, step)
declare const dynamic: number
Pg.Query.generateSeries(1, 3, dynamic)
Pg.Query.generateSeries(1, 3, Q.literal(dynamic))
Pg.Query.generateSeries(3, 1, -1)
Pg.Query.generateSeries(1, 2, 0.5)
Pg.Query.generateSeries(1, 3, undefined, "steps")

// One dynamic cell or a choice between homogeneous batches never mixes SQL types.
declare const single: 1 | true
const singleRow = Q.values([{ x: single }]).pipe(Q.as("single"))
const singleColumn = Q.unnest({ x: [single] }, "single")
const possibleBoolean: Scalar.RuntimeOf<typeof singleRow.x> = true
const possibleNumber: Scalar.RuntimeOf<typeof singleColumn.x> = 1
declare const batches: readonly [{ x: number }, { x: number }] | readonly [{ x: boolean }, { x: boolean }]
const batch = Q.values(batches).pipe(Q.as("batch"))
const choice: Scalar.RuntimeOf<typeof batch.x> = true

// A typed NULL affects SQL type resolution, even when the other value is an integer.
const big = Q.cast(2, Pg.Type.int8())
const absent = Q.cast(null, Pg.Type.float8())
const sameType = Q.values([{ x: floating }, { x: absent }]).pipe(Q.as("nullable"))
const sameMode: "maybe" = sameType.x[Scalar.TypeId].nullability
const allNull = Q.unnest({ x: [null, null] }, "all_null")
const allNullMode: "always" = allNull.x[Scalar.TypeId].nullability
const typed = Q.values([{ x: big }, { x: absent }]).pipe(Q.as("typed"))
const typedPlan = Q.select({ x: typed.x }).pipe(Q.from(typed))
const typedNumber: Q.ResultRow<typeof typedPlan> = { x: 2 }
const typedNull: Q.ResultRow<typeof typedPlan> = { x: null }
// @ts-expect-error The float8 result does not use the int8 string representation.
const typedString: Q.ResultRow<typeof typedPlan> = { x: "2" }

const projectedLiteral = Q.values([{ x: big }, { x: 3 }] as const).pipe(Q.as("projected"))
// Projected numeric literals are bound as floating-point SQL values.
const projectedNumber: "real" = projectedLiteral.x[Scalar.TypeId].dbType.kind
const numericRow: Scalar.RuntimeOf<typeof projectedLiteral.x> = 2
// @ts-expect-error The driver's promoted floating-point result is numeric.
const stringRow: Scalar.RuntimeOf<typeof projectedLiteral.x> = "2"

declare const alternateColumns: { x: readonly [true, false] | readonly [1, 2] }
const alternate = Q.unnest(alternateColumns, "alternate")
const alternateBoolean: Scalar.RuntimeOf<typeof alternate.x> = true
declare const hiddenAggregate: readonly [{ x: number }] | readonly [{ n: typeof count }]
// @ts-expect-error Every batch must have scalar cells, even when the batch keys differ.
Q.values(hiddenAggregate)
declare const incompatible: readonly [{ x: number }, { x: boolean }] | readonly [{ x: 1 }, { x: 2 }]
// @ts-expect-error Every batch must have compatible types within a column.
Q.values(incompatible)

// The exported source shape helpers resolve SQLite SQL NULLs the same way.
const nil = Q.literal(null)
type SqliteValues = ValuesOutputShape<
  readonly [{ x: 1 }, { x: null }], "sqlite",
  ReturnType<typeof Type.text>, ReturnType<typeof Sq.Type.double>, ReturnType<typeof Type.boolean>,
  ReturnType<typeof Type.timestamp>, Scalar.DbTypeOf<typeof nil>
>
type SqliteArrays = UnnestOutputShape<
  { x: readonly [null, 1] }, "sqlite",
  ReturnType<typeof Type.text>, ReturnType<typeof Sq.Type.double>, ReturnType<typeof Type.boolean>,
  ReturnType<typeof Type.timestamp>, Scalar.DbTypeOf<typeof nil>
>
declare const sqliteRows: SqliteValues
declare const sqliteColumns: SqliteArrays
const oneKind: "double" = sqliteRows.x[Scalar.TypeId].dbType.kind
const oneMode: "maybe" = sqliteColumns.x[Scalar.TypeId].nullability
