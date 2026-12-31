export {
  TypeId,
  fromSql,
  isSchemaExpression,
  render,
  type Any,
  type SchemaExpression
} from "../internal/schema-expression-value.js"
export { fromAst, normalize, parseExpression, toAst } from "../internal/schema-expression.js"

export { renderDdlExpressionSql } from "./internal/schema-ddl.js"
export { normalizeDdlExpressionSql } from "./internal/schema-ddl-normalize.js"
