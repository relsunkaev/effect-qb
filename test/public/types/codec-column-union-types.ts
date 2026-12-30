import { Column, Query as Q, Table } from "effect-qb"
import * as Schema from "effect/Schema"

declare const pickColumn: boolean
declare const pickOperand: boolean
const t = Table.make("t", {
  decoded: Column.text().pipe(Column.schema(Schema.NumberFromString)),
  plain: Column.text()
})
const column = pickColumn ? t.decoded : t.plain
const operand = pickOperand ? Q.literal("42") : t.plain
Q.eq(t.plain, operand)
Q.eq(column, t.plain)
Q.eq(t.plain, column)
Q.eq(t.decoded, 42)
// @ts-expect-error A plain string does not satisfy the decoded number column.
Q.eq(t.decoded, "42")
// @ts-expect-error Every possible target must accept the bound value.
Q.eq(column, "42")
// @ts-expect-error The target column can also be the right operand.
Q.eq("42", column)
// @ts-expect-error Wrapped literals use the same target codec.
Q.eq(column, Q.literal("42"))
// @ts-expect-error Both operands can be independent unions.
Q.isNotDistinctFrom(column, operand)
// @ts-expect-error The left operand can also be a wrapped literal.
Q.isNotDistinctFrom(operand, column)
// @ts-expect-error A list entry must be accepted by either target.
Q.in(column, "42")
// @ts-expect-error The bounds must be accepted by either target.
Q.between(column, "42", "43")
