import { type SqlDialect } from "../../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../../internal/dialect-renderers/postgres.js"
import { boundLiteral } from "../../internal/sql-fragment.js"
import { checkIdentifierLength } from "./schema-identifier.js"
import { standardDialect } from "../../standard/dialect.js"

/**
 * Built-in runtime dialect implementation for Postgres.
 */
export const postgresDialect: SqlDialect<"postgres"> = {
  ...standardDialect,
  name: "postgres",
  quoteIdentifier: value => standardDialect.quoteIdentifier(checkIdentifierLength(value)),
  renderLiteral: boundLiteral("postgres"),
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
