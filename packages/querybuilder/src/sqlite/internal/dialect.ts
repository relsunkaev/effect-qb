import type { SqlDialect } from "../../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../../internal/dialect-renderers/sqlite.js"
import { boundLiteral } from "../../internal/sql-fragment.js"
import { dialectDefaults } from "../../internal/dialect-defaults.js"

/**
 * Built-in runtime dialect implementation for SQLite.
 */
export const sqliteDialect: SqlDialect<"sqlite"> = {
  ...dialectDefaults,
  name: "sqlite",
  renderLiteral: /*#__PURE__*/ boundLiteral("sqlite"),
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
