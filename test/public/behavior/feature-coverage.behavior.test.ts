import { expect, test } from "bun:test"
import { Query } from "effect-qb"
import { ddlScenarios } from "../conformance/ddl.js"
import { jsonScenarios } from "../conformance/json.js"
import { windowScenarios } from "../conformance/window.js"
import { scenarios } from "../conformance/scenarios.js"
import { writeScenarios } from "../conformance/writes.js"

test("each SQL feature has an independent scenario that exercises it", () => {
  // Compare inventories only. Each scenario supplies its own expected engines,
  // SQL, parameter order and results without consulting the implementation.
  const covered = new Set<string>()
  for (const { plan, requirements } of Object.values(scenarios)) {
    const observed = Query.analyze(plan).requirements
    for (const feature of requirements) {
      expect(observed).toContain(feature)
      covered.add(feature)
    }
  }
  for (const [feature, { plan }] of Object.entries({ ...ddlScenarios, ...jsonScenarios, ...windowScenarios, ...writeScenarios })) {
    expect(Query.analyze(plan).requirements).toContain(feature)
    covered.add(feature)
  }
  expect([...covered].sort()).toEqual(Object.keys(Query.sqlFeatures).sort())
})

test("the composition matrix retains each context for both predicates", () => {
  for (const predicate of ["matches", "excludes"]) {
    for (const context of ["direct", "alias", "derived", "cte", "nestedCte", "exists", "scalar", "union", "conditional"]) {
      expect(Object.hasOwn(scenarios, `${predicate}.${context}`)).toBe(true)
    }
  }
})
