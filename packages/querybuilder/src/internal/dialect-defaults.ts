import { quoteDoubleQuotedIdentifier, type SqlDialect } from "./dialect.js"

// Shared identifier and string syntax has no dependency on a renderer.
export const dialectDefaults: Pick<SqlDialect, "quoteIdentifier" | "renderTableReference" | "renderConcat"> = {
  quoteIdentifier: quoteDoubleQuotedIdentifier,
  renderTableReference(tableName, baseTableName, schemaName) {
    const { quoteIdentifier } = this
    const renderedBase = schemaName && schemaName !== "public"
      ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(baseTableName)}`
      : quoteIdentifier(baseTableName)
    return tableName === baseTableName
      ? renderedBase
      : `${renderedBase} as ${quoteIdentifier(tableName)}`
  },
  renderConcat(values) {
    return `(${values.join(" || ")})`
  }
}
