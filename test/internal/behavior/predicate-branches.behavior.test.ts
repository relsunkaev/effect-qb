import { expect, test } from "bun:test"
import { Column, Query, Table } from "#standard"
import { analyzeFormula, formulaOfExpression, predicateKeyOfExpression } from "#internal/predicate/runtime.ts"

const { label } = Table.make("items", { label: Column.text().pipe(Column.nullable, Column.exactStringEquality) })
const key = predicateKeyOfExpression(label)!

test("alternative branches combine allowed literals but only retain shared exclusions", () => {
  const places = Query.and(
    Query.neq(label, "hidden"),
    Query.or(
      Query.and(Query.eq(label, "west"), Query.neq(label, "east")),
      Query.and(Query.eq(label, "east"), Query.neq(label, "west")),
      Query.isNull(label)
    )
  )
  const facts = analyzeFormula(formulaOfExpression(places))
  expect(facts.contradiction).toBe(false)
  expect(facts.nonNullKeys.has(key)).toBe(true)
  expect(facts.literalSets.get(key)).toEqual(new Set(["string:west", "string:east"]))
  expect(facts.neqLiterals.get(key)).toEqual(new Set(["string:hidden"]))
})

test("negation preserves the facts from the only possible branch", () => {
  const predicate = Query.not(Query.or(
    Query.isNull(label),
    Query.and(Query.isNotNull(label), Query.neq(label, "east"))
  ))
  const facts = analyzeFormula(formulaOfExpression(predicate))
  expect(facts.contradiction).toBe(false)
  expect(facts.eqLiterals.get(key)).toBe("string:east")
  const impossible = Query.and(predicate, Query.neq(label, "east"))
  expect(analyzeFormula(formulaOfExpression(impossible)).contradiction).toBe(true)
})
