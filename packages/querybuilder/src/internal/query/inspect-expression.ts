import { hasSubtype, isArray, isComposite, isDomain } from "../datatypes/guards.js"
import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { flattenSelection } from "../projections.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import type { Plan } from "./plan.js"
import type { QueryCapability, SqlFeature } from "./requirements.js"
import { expressionNode, expressionWalker, type QueryScope, type QueryVisitor } from "./visitor.js"

export const statementCapability = {
  select: "read", set: "read",
  insert: "write", update: "write", delete: "write", merge: "write", truncate: "write",
  createTable: "ddl", createIndex: "ddl", dropTable: "ddl", dropIndex: "ddl", alterTable: "ddl",
  transaction: "transaction", commit: "transaction", rollback: "transaction", savepoint: "transaction",
  rollbackTo: "transaction", releaseSavepoint: "transaction"
} as const satisfies Record<Ast.QueryStatement, QueryCapability>

// PostgreSQL propagates row locks through FROM subqueries and lateral sources,
// but not into a WITH definition or a subquery evaluated as an expression.
const restrictsRowLock = (ast: QueryScope["ast"]): boolean => {
  if (ast.kind === "set" || ast.distinct || ast.distinctOn?.length || ast.groupBy.length ||
    ast.having.length || ast.joins.some(({ kind }) => kind === "left" || kind === "right" || kind === "full") ||
    ast.orderBy.some(({ value }) => value[Expression.TypeId].kind !== "scalar") ||
    flattenSelection(ast.select).some(({ expression }) => expression[Expression.TypeId].kind !== "scalar")) return true
  const restricted = ({ source }: Ast.FromClause | Ast.JoinClause): boolean =>
    typeof source === "object" && source !== null && "kind" in source &&
    (source.kind === "derived" || source.kind === "lateral") && "plan" in source &&
    restrictsRowLock((source.plan as Plan.Any)[Ast.TypeId])
  return (ast.from !== undefined && restricted(ast.from)) || ast.joins.some(restricted)
}

const collectRequirements = (ast: QueryScope["ast"], features: Set<SqlFeature>): void => {
  if (ast.distinctOn?.length) features.add("distinctOn")
  if (ast.lock) features.add(ast.kind === "select" ? "rowLocking" : "mysqlMutationModifier")
  if (ast.kind === "select" && ast.lock && restrictsRowLock(ast)) features.add("extendedRowLocking")
  if (ast.setBase && (ast.setBase as Plan.Any)[Ast.TypeId].lock) features.add("extendedRowLocking")
  if (ast.joins.some((join) => join.kind === "full")) features.add("fullJoin")
  if (ast.joins.some((join) => join.kind === "right")) features.add("rightJoin")
  for (const operation of ast.setOperations ?? []) {
    if ((operation.query as Plan.Any)[Ast.TypeId].lock) features.add("extendedRowLocking")
    if (operation.kind !== "union") features.add(operation.all ? "setAll" : "setIntersection")
  }
  if (ast.kind === "merge") features.add("merge")
  if (ast.conflict) {
    features.add("insertConflict")
    if (ast.conflict.target?.kind === "constraint") features.add("conflictConstraint")
    if (ast.conflict.where || (ast.conflict.target?.kind === "columns" && ast.conflict.target.where)) features.add("conflictWhere")
  }
  if (ast.kind === "update" || ast.kind === "delete") {
    if (ast.limit) features.add("mysqlMutationLimit")
    if (ast.orderBy.length) features.add("mysqlMutationOrder")
    if (ast.targets && ast.targets.length > 1) features.add(ast.kind === "update" ? "multiUpdate" : "multiDelete")
    if (ast.joins.length || ast.fromSources?.length) features.add(ast.kind === "update" ? "joinedUpdate" : "joinedDelete")
  }
  if (statementCapability[ast.kind] === "write" && Object.keys(ast.select).length) features.add("returning")
}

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
export const makeRequirements = () => {
  const requirements = new Set<SqlFeature>()
  const extensions = new Set<string>()
  const typeExtensions = collectTypeExtensions(extensions)
  const expression = (value: Expression.Any, node: ExpressionAst.Any) => {
    const metadata = value[Expression.TypeId]
    typeExtensions(metadata.dbType)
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
  const visitor = {
    statement({ ast }) {
      collectRequirements(ast, requirements)
    },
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
      if (role === "target" && ast.insertSource) {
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
  } satisfies QueryVisitor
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
