import { type SqlDialect } from "../../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../../internal/dialect-renderers/sqlite.js"
import { boundLiteral } from "../../internal/sql-fragment.js"
import { standardDialect } from "../../standard/dialect.js"

/**
 * Built-in runtime dialect implementation for SQLite.
 */
export const sqliteDialect: SqlDialect<"sqlite"> = {
  ...standardDialect,
  name: "sqlite",
  renderLiteral: boundLiteral("sqlite"),
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
