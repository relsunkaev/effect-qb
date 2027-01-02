import type { SqlDialect } from "../dialect.js"
import type { TransactionClause } from "../query/ast.js"

export const renderTransactionClause = (clause: TransactionClause, dialect: SqlDialect): string => {
  switch (clause.kind) {
    case "transaction": {
      if (dialect.name === "sqlite") {
        if (clause.isolationLevel !== undefined || clause.readOnly !== undefined) {
          throw new Error("Unsupported sqlite transaction options")
        }
        return "begin"
      }
      const modes: string[] = []
      if (clause.isolationLevel !== undefined) modes.push(`isolation level ${clause.isolationLevel}`)
      if (clause.readOnly) modes.push("read only")
      return modes.length ? `start transaction ${modes.join(", ")}` : "start transaction"
    }
    case "commit":
    case "rollback":
      return clause.kind
    case "savepoint":
      return `savepoint ${dialect.quoteIdentifier(clause.name)}`
    case "rollbackTo":
      return `rollback to savepoint ${dialect.quoteIdentifier(clause.name)}`
    case "releaseSavepoint":
      return `release savepoint ${dialect.quoteIdentifier(clause.name)}`
  }
  return dialect.name === "sqlite" ? "begin" : "start transaction"
}
