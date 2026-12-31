import type * as Expression from "../../internal/scalar.js"
import type { RenderState, SqlDialect } from "../../internal/dialect.js"
import { renderPostgresDdlLiteral } from "../../internal/dialect-renderers/postgres.js"
import * as SchemaExpression from "../../internal/schema-expression-value.js"
import type { DdlExpressionLike } from "../../internal/table-options.js"
import { postgresDialect } from "./dialect.js"

const inlineLiteralDialect: SqlDialect<"postgres"> = {
  ...postgresDialect,
  renderLiteral: renderPostgresDdlLiteral
}

const makeExpressionState = (state: Partial<RenderState> = {}): RenderState => ({
  ...state,
  params: [],
  ctes: [],
  cteSources: new Map()
})

export const renderDdlExpressionSql = (
  expression: DdlExpressionLike,
  state?: Partial<RenderState>
): string =>
  SchemaExpression.isSchemaExpression(expression)
    ? SchemaExpression.render(expression)
    : inlineLiteralDialect.renderExpression(expression as Expression.Any, makeExpressionState(state), inlineLiteralDialect)
