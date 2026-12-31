import { expect, test } from "bun:test"
import { Metadata, SchemaExpression, View } from "effect-qb/postgres"
import {
  enumKey, isViewDefinition, normalizeDdlExpressionSql, renderDdlExpressionSql, tableKey, toViewModel
} from "effect-qb/postgres/metadata"

test("PostgreSQL metadata exports keep their identity and synchronous SQL behavior", () => {
  expect(Metadata.tableKey).toBe(tableKey)
  expect(Metadata.enumKey).toBe(enumKey)
  expect(tableKey(undefined, "users")).toBe("public.users")
  expect(enumKey("app", "role")).toBe("app.role")

  expect(SchemaExpression.renderDdlExpressionSql).toBe(renderDdlExpressionSql)
  expect(SchemaExpression.normalizeDdlExpressionSql).toBe(normalizeDdlExpressionSql)
  const expression = SchemaExpression.fromSql("  ((1.00))  ")
  expect(renderDdlExpressionSql(expression)).toBe("((1.00))")
  expect(normalizeDdlExpressionSql(expression)).toBe("1.00")

  const view = View.fromSql({ name: "counts", materialized: false, dependencies: [], sql: "select 1" })
  expect(isViewDefinition(view)).toBe(true)
  expect(toViewModel(view)).toBe(View.toViewModel(view))
})
