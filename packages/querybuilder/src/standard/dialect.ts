import type { SqlDialect } from "../internal/dialect.js"
import { dialectDefaults } from "../internal/dialect-defaults.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../internal/dialect-renderers/postgres.js"
import { boundLiteral } from "../internal/sql-fragment.js"

export const standardDialect: SqlDialect<"standard"> = {
  name: "standard",
  ...dialectDefaults,
  renderLiteral: boundLiteral("standard"),
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
