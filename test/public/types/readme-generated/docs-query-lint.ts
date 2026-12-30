// Generated from docs/query-lint.md.
import { Column, Query, Table } from "effect-qb"
import * as Lint from "effect-qb/lint"

const people = Table.make("people", { id: Column.int().pipe(Column.primaryKey) })
const read = Query.select(people.columns).pipe(Query.from(people))
const page = read.pipe(Query.limit(20))
const findings = Lint.check(page)
// One warning with code "unordered-pagination" in scope 0.

const ordered = read.pipe(Query.orderBy(people.id), Query.limit(20))
const checked = Lint.check(ordered, [Lint.unorderedPagination]) // []

const reviewLocks: Lint.Rule<"review-locks"> = ({ capabilities }) =>
  capabilities.includes("locking")
    ? [{ code: "review-locks", severity: "warning", message: "Check lock duration." }]
    : []

const report = Lint.check(page, [...Lint.defaults, reviewLocks, Lint.maxParameters(100)])

export {}
