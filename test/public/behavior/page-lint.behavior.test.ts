import { expect, test } from "bun:test"
import { Column, Query as Q, Table, type Plan } from "effect-qb"
import * as Lint from "effect-qb/lint"

const users = Table.make("users", { id: Column.int() })
const read = Q.select(users.columns).pipe(Q.from(users))
const page = read.pipe(Q.limit(1))
const ordered = Lint.enforce([Lint.unorderedPagination])

test("selected warnings become errors only for the opted-in consumer", () => {
  expect(page.pipe(Lint.enforce([]))).toBe(page)
  expect(page.pipe(Lint.enforce([Lint.noOpaqueSql]))).toBe(page)
  const custom: Lint.Rule<"unordered-pagination"> = () => []
  expect(page.pipe(Lint.enforce([custom]))).toBe(page)
  const dynamic: readonly Lint.Rule[] = [Lint.unorderedPagination, Lint.maxParameters(0)]
  const apply = Lint.enforce(dynamic)
  expect(() => page.pipe(apply)).toThrow(Lint.LintError)
  try {
    page.pipe(apply)
  } catch (error) {
    if (!(error instanceof Lint.LintError)) throw error
    expect(error.diagnostics).toEqual(Lint.check(page, dynamic))
    expect(error.diagnostics.map(d => d.code)).toEqual(["unordered-pagination", "parameter-budget"])
  }
})

test("ordering must be local, and only the direct EXISTS operand is exempt", () => {
  const found = Q.select({ found: Q.exists(page) })
  expect(found.pipe(ordered)).toBe(found)
  const query: Plan.Any = Q.select({ found: Q.exists(page), first: Q.scalar(page) })
  expect(() => ordered(query)).toThrow(Lint.LintError)
  expect(Lint.check(query)).toEqual([expect.objectContaining({ code: "unordered-pagination", scope: 2 })])
  const source = page.pipe(Q.as("recent"))
  const outer = Q.select({ id: source.id }).pipe(Q.from(source), Q.orderBy(source.id))
  const nested: Plan.Any = Q.select({ found: Q.exists(outer) })
  expect(() => ordered(nested)).toThrow(Lint.LintError)
  expect(Lint.check(nested)).toEqual([expect.objectContaining({ code: "unordered-pagination", scope: 2 })])
})

test("computed limits and custom policies use live inspection facts", () => {
  const take = (size: number) => read.pipe(Q.limit(size), ordered)
  expect(() => take(0)).not.toThrow()
  expect(() => take(1)).toThrow(Lint.LintError)
  expect(() => read.pipe(Q.limit(0), Q.offset(1), ordered)).not.toThrow()
  const custom: Lint.Rule<"read"> = ({ reads }) => reads.length
    ? [{ code: "read", severity: "error", message: "Unexpected read" }] : []
  expect(() => read.pipe(Lint.enforce([custom]))).toThrow("Unexpected read")
  const mutation: Plan.Any = Q.delete(users)
  expect(() => mutation.pipe(Lint.enforce())).toThrow(Lint.LintError)
  expect(mutation.pipe(ordered)).toBe(mutation)
})
