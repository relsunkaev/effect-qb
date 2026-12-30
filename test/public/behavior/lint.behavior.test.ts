import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Fragment, Query as Q, Statement, Table, Type } from "effect-qb"
import * as Lint from "effect-qb/lint"
import * as Pg from "effect-qb/postgres"

const people = Table.make("people", { id: Column.int().pipe(Column.primaryKey), name: Column.text() })
const read = Q.select(people.columns).pipe(Q.from(people))
const remove = Q.delete(people)

test("full-table intent applies only to the flagged mutation, including nested writes", () => {
  const changed = remove.pipe(Q.where(Q.or(Q.eq(people.id, 3), Q.neq(people.id, 3))), Q.returning({ id: people.id }))
  const removed = changed.pipe(Q.with("removed"))
  const query = Q.select({ id: removed.id }).pipe(Q.from(removed))
  const findings = Lint.check(Q.select({ a: Q.exists(query), b: Q.exists(query) }))
  expect(findings).toHaveLength(1)
  const [warning] = findings
  expect(warning).toMatchObject({ code: "unbounded-mutation", severity: "warning" })
  expect(warning?.message).toContain("DELETE may affect every row of people")
  expect(Lint.check(remove.pipe(Q.where(Q.eq(people.id, 3))))).toEqual([])
  expect(Lint.check(Q.update(people, { name: "all" }))[0]?.code).toBe("unbounded-mutation")
  expect(Lint.check(Q.truncate(people))[0]?.code).toBe("unbounded-mutation")
  expect(Lint.check(Q.truncate(people).pipe(Q.allowAllRows))).toEqual([])
  const outer = remove.pipe(Q.allowAllRows, Q.where(Q.exists(query)))
  expect(Lint.check(outer)).toEqual(findings)
})

test("missing columns are errors and a supplied rule list replaces the defaults", () => {
  const pending = Q.insert(people)
  expect(Lint.check(pending)).toEqual([{
    code: "missing-insert-columns", severity: "error", scope: 0,
    message: "Missing required columns id, name for people."
  }])
  expect(Lint.check(pending, [Lint.noUnboundedMutation])).toEqual([])
  expect(Lint.check(pending, [])).toEqual([])
  expect(Lint.check(Q.insert(people, { id: 8, name: "ok" }))).toEqual([])
})

test("pagination uses ORDER BY in each SQL scope, including derived and compound queries", () => {
  const recent = read.pipe(Q.limit(3), Q.as("recent"))
  const outer = Q.select({ id: recent.id }).pipe(Q.from(recent))
  expect(Lint.check(outer.pipe(Q.limit(1))).map(d => d.scope)).toEqual([0, 1])
  const sortedOutside = outer.pipe(Q.orderBy(recent.id), Q.limit(1))
  expect(Lint.check(sortedOutside)).toEqual([expect.objectContaining({
    code: "unordered-pagination", severity: "warning", scope: 1
  })])
  const ordered = read.pipe(Q.orderBy(people.id), Q.limit(1))
  expect(Lint.check(ordered)).toEqual([])
  expect(Lint.check(read.pipe(Q.offset(0)))).toEqual([])
  expect(Lint.check(read.pipe(Q.limit(0), Q.offset(1)))).toEqual([])
  expect(Lint.check(Q.select({ n: Q.literal(1) }).pipe(Q.limit(1)))).toEqual([])
  expect(Lint.check(Q.unionAll(ordered, read.pipe(Q.offset(1)))).map(d => d.scope)).toEqual([2])
})

test("EXISTS ignores row choice but the same page used as a scalar still needs ordering", () => {
  const page = Q.select({ id: people.id }).pipe(Q.from(people), Q.limit(1))
  const query = Q.select({ found: Q.exists(page), first: Q.scalar(page) })
  expect(Lint.check(query).map(d => d.scope)).toEqual([2])
})

test("opaque SQL uses the analyzer's read-only declarations for custom routines", () => {
  const signature = { name: "label", parameters: [Type.text()], returns: Type.text() } as const
  const label = Pg.Function.define(signature)
  const pure = Pg.Function.define({ ...signature, readOnly: true })
  expect(Lint.check(Q.select({ label: label("x") }))[0]?.code).toBe("opaque-sql")
  expect(Lint.check(Q.select({ label: pure("x") }))).toEqual([])
})

test("custom rules receive the same immutable, value-free facts in rule order", () => {
  const secret = "private value"
  const hidden = Fragment.expression({ dbType: Type.text(), schema: Schema.String, nullability: "never" })`lower(${people.name})`
  const query = Q.select({ hidden }).pipe(Q.from(people), Q.where(Q.eq(people.name, secret)), Q.limit(5))
  const audit: Lint.Rule<"review-reads"> = facts => {
    expect(facts.reads).toEqual(["people"])
    expect(facts.unorderedPages).toEqual([0])
    expect(Object.isFrozen(facts)).toBe(true)
    expect(Object.isFrozen(facts.unorderedPages)).toBe(true)
    expect(JSON.stringify(facts)).not.toContain(secret)
    expect(JSON.stringify(facts)).not.toContain("lower(")
    return [{ code: "review-reads", severity: "warning", message: "Check read access" }]
  }
  const issues = Lint.check(query, [audit, ...Lint.defaults, Lint.maxParameters(1)])
  expect(issues.map(d => d.code)).toEqual(["review-reads", "unordered-pagination", "opaque-sql", "parameter-budget"])
  expect(JSON.stringify(issues)).not.toContain(secret)
})

test("logical parameter budgets count repeated references without binding values", () => {
  const lookup = Statement.make({ id: people.id }, ({ id }) => read.pipe(
    Q.where(Q.or(Q.eq(people.id, id), Q.gt(people.id, id)))
  ))
  expect(Lint.check(lookup.plan, [Lint.maxParameters(2)])).toEqual([])
  expect(Lint.check(lookup.plan, [Lint.maxParameters(1)])[0]).toMatchObject({
    code: "parameter-budget", severity: "warning"
  })
  for (const limit of [-1, Infinity, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => Lint.maxParameters(limit)).toThrow(RangeError)
  }
})
