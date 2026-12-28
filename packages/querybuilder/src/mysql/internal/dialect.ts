import { quoteBacktickIdentifier, type SqlDialect } from "../../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../../internal/dialect-renderers/mysql.js"
import { boundLiteral } from "../../internal/sql-fragment.js"
import { standardDialect } from "../../standard/dialect.js"

const quoteIdentifier = quoteBacktickIdentifier

/** Built-in runtime dialect implementation for MySQL. */
export const mysqlDialect: SqlDialect<"mysql"> = {
  ...standardDialect,
  name: "mysql",
  quoteIdentifier,
  renderLiteral: boundLiteral("mysql"),
  renderTableReference(tableName, baseTableName, schemaName) {
    const renderedBase = schemaName && schemaName !== "public"
      ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(baseTableName)}`
      : quoteIdentifier(baseTableName)
    return tableName === baseTableName
      ? renderedBase
      : `${renderedBase} as ${quoteIdentifier(tableName)}`
  },
  renderConcat(values) {
    return `concat(${values.join(", ")})`
  },
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
