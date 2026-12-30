import { hasSubtype, isArray, isComposite, isDomain } from "../datatypes/guards.js"
import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import { statementCapability, type SqlFeature } from "./requirements.js"
import { expressionNode, expressionWalker, type QueryVisitor } from "./visitor.js"

const collectTypeExtensions = (extensions: Set<string>) => {
  const seen = new Set<Expression.DbType.Any>()
  const typeExtensions = (db: Expression.DbType.Any) => {
    if (seen.has(db)) return
    seen.add(db)
    if ("extension" in db && typeof db.extension === "string") extensions.add(db.extension)
    if (isArray(db)) typeExtensions(db.element)
    else if (isDomain(db)) typeExtensions(db.base)
    else if (hasSubtype(db)) typeExtensions(db.subtype)
    else if (isComposite(db)) Object.values(db.fields).forEach(typeExtensions)
  }
  return typeExtensions
}

export const typeExtensions = (db: Expression.DbType.Any): readonly string[] => {
  const extensions = new Set<string>()
  collectTypeExtensions(extensions)(db)
  return [...extensions]
}

/** One collector for full plans, independent projections and schema expressions. */
export const makeRequirements = (renderOnly = false) => {
  const requirements = new Set<SqlFeature>()
  const extensions = new Set<string>()
  const typeExtensions = collectTypeExtensions(extensions)
  const expression = (value: Expression.Any, node: ExpressionAst.Any) => {
    const metadata = value[Expression.TypeId]
    if (!renderOnly) typeExtensions(metadata.dbType)
    if ("modifiers" in node) {
      if (node.modifiers?.filter) requirements.add("aggregateFilter")
      if (node.modifiers?.orderBy) requirements.add("aggregateOrder")
    }
    switch (node.kind) {
      case "regexMatch":
      case "regexIMatch":
      case "regexNotMatch":
      case "regexNotIMatch":
        requirements.add("regex")
        break
      case "comparisonAny":
      case "comparisonAll":
        requirements.add("quantifiedComparison")
        break
      case "function":
        if (node.withinGroup) requirements.add("orderedSet")
        if (node.name === "uuid_generate_v4" && metadata.dialect === "postgres") extensions.add("uuid-ossp")
        break
      case "customSql":
        if (node.extension !== undefined) extensions.add(node.extension)
    }
  }
  const visitor: Required<Pick<QueryVisitor, "requirements" | "cte" | "source" | "expression">> = {
    requirements,
    cte(_, source) {
      if (statementCapability[source.plan[Ast.TypeId].kind as Ast.QueryStatement] === "write") requirements.add("modifyingCte")
    },
    source({ ast }, clause, role, structured) {
      if (structured) {
        if (structured.kind === "lateral") requirements.add("lateral")
        if (structured.kind === "tableFunction" && structured.functionName === "generate_series") requirements.add("generateSeries")
        return
      }
      const metadata = (clause.source as Table.AnyTable)[Table.TypeId]
      if (!metadata) return
      if (!renderOnly && role === "target" && ast.insertSource) {
        // UNNEST casts its arrays to the target types without creating cast expression nodes.
        for (const column of ast.insertSource.columns) {
          const field = metadata.fields[column]
          if (field) typeExtensions(field.metadata.dbType)
        }
      }
    },
    expression(_, value, node) {
      expression(value, node)
    }
  }
  return { requirements, extensions, visitor, expression, typeExtensions }
}

export const inspectExpression = (value: Expression.Any): {
  readonly requirements: readonly SqlFeature[]
  readonly extensions: readonly string[]
} => {
  if (!expressionNode(value)) {
    return Object.freeze({ requirements: Object.freeze([]), extensions: Object.freeze(typeExtensions(value[Expression.TypeId].dbType)) })
  }
  const { requirements, extensions, visitor, expression } = makeRequirements()
  expressionWalker(expression, (query) => query.visitQuery(query.plan, visitor))(value)
  return Object.freeze({ requirements: Object.freeze([...requirements]), extensions: Object.freeze([...extensions]) })
}
