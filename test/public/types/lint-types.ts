import { Column, Query, Table } from "effect-qb"
import * as Lint from "effect-qb/lint"

const people = Table.make("people", { id: Column.int() })
const plan = Query.select(people.columns).pipe(Query.from(people), Query.limit(10))
const custom: Lint.Rule<"review-reads"> = report => {
  // @ts-expect-error rules cannot inspect raw parameters
  report.values
  // @ts-expect-error scope metadata is read-only
  report.unorderedPages.push(1)
  return report.reads.length ? [{ severity: "warning", code: "review-reads", message: "Review read access" }] : []
}

const issues = Lint.check(plan, [Lint.unorderedPagination, Lint.maxParameters(10), custom])
const code: "unordered-pagination" | "parameter-budget" | "review-reads" = issues[0]!.code
const severity: "error" | "warning" = issues[0]!.severity
const scope: number | undefined = issues[0]!.scope
// @ts-expect-error caller may only see diagnostics from supplied rules
const unrelated: "opaque-sql" = issues[0]!.code
// @ts-expect-error default rules do not include custom diagnostics
const wrong: "review-reads" = Lint.check(plan)[0]!.code
// @ts-expect-error diagnostic fields are immutable
issues[0]!.message = "edited"
// @ts-expect-error a table is not a query plan
Lint.check(people)
// @ts-expect-error caller must define a known severity
Lint.check(plan, [() => [{ code: "unknown", severity: "critical", message: "review" }]])
// @ts-expect-error custom rules must return their declared codes
const bad: Lint.Rule<"a"> = () => [{ code: "b", severity: "warning", message: "bad" }]
