import type { SqlDialect } from "../../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../../internal/dialect-renderers/postgres.js"
import { boundLiteral } from "../../internal/sql-fragment.js"
import { checkIdentifierLength } from "./schema-identifier.js"
import { dialectDefaults } from "../../internal/dialect-defaults.js"

/**
 * Built-in runtime dialect implementation for Postgres.
 */
export const postgresDialect: SqlDialect<"postgres"> = {
  ...dialectDefaults,
  name: "postgres",
  quoteIdentifier: value => dialectDefaults.quoteIdentifier(checkIdentifierLength(value)),
  renderLiteral: /*#__PURE__*/ boundLiteral("postgres"),
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
