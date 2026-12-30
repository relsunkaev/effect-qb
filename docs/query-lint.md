# Lint query plans

Use `effect-qb/lint` in tests or code review to check a plan before compiling
it. The check runs without a connection, rendering SQL or binding inputs.
For a reusable statement, pass `statement.plan`.

```ts
import { Column, Query, Table } from "effect-qb"
import * as Lint from "effect-qb/lint"

const people = Table.make("people", { id: Column.int().pipe(Column.primaryKey) })
const read = Query.select(people.columns).pipe(Query.from(people))
const page = read.pipe(Query.limit(20))
const findings = Lint.check(page)
// One warning with code "unordered-pagination" in scope 0.

const ordered = read.pipe(Query.orderBy(people.id), Query.limit(20))
const checked = Lint.check(ordered, [Lint.unorderedPagination]) // []
```

Each diagnostic has a stable `code`, a `severity` and a human-readable
`message`. When present, `scope` matches `Query.visit` for this plan. Scope 0
is the outer statement. Use codes to decide which findings should fail a test.

## Default rules

| Rule | Code | Severity | What it reports |
| --- | --- | --- | --- |
| `requireInsertColumns` | `missing-insert-columns` | error | The first INSERT or MERGE insert branch missing required columns. |
| `noUnboundedMutation` | `unbounded-mutation` | warning | An UPDATE, DELETE or TRUNCATE that could affect every row, including nested writes. |
| `unorderedPagination` | `unordered-pagination` | warning | A LIMIT or OFFSET without ORDER BY in the same statement. |
| `noOpaqueSql` | `opaque-sql` | warning | The plan contains SQL whose effects the analyzer cannot determine. |

The mutation rule shares the checks used by `Executor.requireMutationFilter`.
Add a filter or mark each intentional full-table write with `Query.allowAllRows`.
Linting leaves execution unchanged. Use [execution policies](query-compilation.md#opt-into-execution-policies)
to reject queries before they reach the driver.

The pagination rule skips a literal LIMIT 0, a lone OFFSET 0, SELECTs without
a source and direct EXISTS operands. EXISTS only cares whether a row exists.
A warning can be harmless when any matching row will do.
Even an ordered page can have ties. Include a unique key in the order when
you need repeatable results.

## Choose rules or add your own

Passing a rule list replaces the defaults. Spread `Lint.defaults` to extend
them. Findings appear in rule order and their code type reflects the rules
you passed.

```ts
const reviewLocks: Lint.Rule<"review-locks"> = ({ capabilities }) =>
  capabilities.includes("locking")
    ? [{ code: "review-locks", severity: "warning", message: "Check lock duration." }]
    : []

const report = Lint.check(page, [...Lint.defaults, reviewLocks, Lint.maxParameters(100)])
```

Rules receive the same immutable [query analysis](query-compilation.md#inspect-without-executing)
plus `unorderedPages`, a list of scope numbers. They can inspect table names,
requirements and capabilities. Bind values and SQL text stay out of the report.

`maxParameters(n)` warns with `parameter-budget` when logical input occurrences
exceed a nonnegative integer budget. Repeated uses count separately.
For a driver's actual bind limit, check the compiled statement's
`parameterCount` after the dialect has assigned placeholders.
