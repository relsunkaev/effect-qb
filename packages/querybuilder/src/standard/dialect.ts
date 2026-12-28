import { quoteDoubleQuotedIdentifier, type SqlDialect } from "../internal/dialect.js"
import { renderExpression, renderQueryAst, renderSourceReference } from "../internal/dialect-renderers/postgres.js"
import { boundLiteral } from "../internal/sql-fragment.js"

const quoteIdentifier = quoteDoubleQuotedIdentifier

export const standardDialect: SqlDialect<"standard"> = {
  name: "standard",
  quoteIdentifier,
  renderLiteral: boundLiteral("standard"),
  renderTableReference(tableName, baseTableName, schemaName) {
    const renderedBase = schemaName && schemaName !== "public"
      ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(baseTableName)}`
      : quoteIdentifier(baseTableName)
    return tableName === baseTableName
      ? renderedBase
      : `${renderedBase} as ${quoteIdentifier(tableName)}`
  },
  renderConcat(values) {
    return `(${values.join(" || ")})`
  },
  renderSourceReference,
  renderQueryAst,
  renderExpression
}
