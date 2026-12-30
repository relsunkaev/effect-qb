import { Column, Query as Q, Table, Type, type Plan } from "effect-qb"
import * as Lint from "effect-qb/lint"
import * as Pg from "effect-qb/postgres"

const users = Table.make("users", { id: Column.int(), name: Column.text() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const page = read.pipe(Q.limit(1))
export const orderedPages = Lint.enforce([Lint.unorderedPagination])
const defaults = Lint.enforce()
const keepType: typeof read = read.pipe(orderedPages)
page.pipe(Lint.enforce([]))
page.pipe(Lint.enforce([Lint.noOpaqueSql]))
// @ts-expect-error the selected policy rejects a known unordered LIMIT
page.pipe(orderedPages)
// @ts-expect-error the default rules also reject an unordered OFFSET
read.pipe(Q.offset(5), defaults)
read.pipe(Q.offset(0), defaults)
read.pipe(Q.limit(0), Q.offset(4), defaults)
Q.select({ n: Q.literal(1) }).pipe(Q.limit(1), orderedPages)
page.pipe(Q.orderBy(users.id), orderedPages)
Q.select({ found: Q.exists(page) }).pipe(orderedPages)
// @ts-expect-error a scalar subquery still observes row choice
Q.select({ found: Q.exists(page), first: Q.scalar(page) }).pipe(orderedPages)

const relation = page.pipe(Q.as("recent"))
const outer = Q.select({ id: relation.id }).pipe(Q.from(relation), Q.orderBy(relation.id))
// @ts-expect-error ORDER BY in the outer SELECT does not order the inner LIMIT
outer.pipe(orderedPages)
// @ts-expect-error EXISTS only exempts its direct operand, not nested pages
Q.select({ found: Q.exists(outer) }).pipe(orderedPages)
// @ts-expect-error set operands still need their own order
Q.unionAll(read, page).pipe(orderedPages)
const local = read.pipe(Q.orderBy(users.id), Q.limit(1), Q.as("local"))
// @ts-expect-error a nested order cannot satisfy a page on its parent
Q.select({ id: local.id }).pipe(Q.from(local), Q.limit(1), orderedPages)

const custom: Lint.Rule<"unordered-pagination"> = () => []
page.pipe(Lint.enforce([custom]))
declare const rules: readonly Lint.Rule[]
declare const chosen: typeof Lint.unorderedPagination | typeof Lint.noOpaqueSql
declare const count: number
declare const broad: Plan.Any
page.pipe(Lint.enforce(rules))
page.pipe(Lint.enforce([chosen]))
read.pipe(Q.limit(count), orderedPages)
defaults(broad)
page.pipe(Lint.enforce([Lint.maxParameters(0)]))

const remove = Q.delete(users)
remove.pipe(orderedPages)
// @ts-expect-error selected unbounded mutation rule
remove.pipe(Lint.enforce([Lint.noUnboundedMutation]))
remove.pipe(Q.allowAllRows, defaults)
remove.pipe(Q.where(Q.eq(users.id, 1)), defaults)
// @ts-expect-error required insert columns are missing
Q.insert(users).pipe(Lint.enforce([Lint.requireInsertColumns]))
Q.insert(users).pipe(orderedPages)
const routine = Pg.Function.define({ name: "label", parameters: [Type.text()], returns: Type.text() })
const opaque = Q.select({ name: routine("x") })
// @ts-expect-error an undeclared routine may have side effects
opaque.pipe(Lint.enforce([Lint.noOpaqueSql]))
opaque.pipe(orderedPages)
