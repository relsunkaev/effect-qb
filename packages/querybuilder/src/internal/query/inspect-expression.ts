import { postgresGroupable, postgresSortable } from "../datatypes/capabilities.js"
import { hasSubtype, isArray, isComposite, isDomain } from "../datatypes/guards.js"
import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { windowFrameFeature } from "../window-frame.js"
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

const unsortable = (value: Expression.Any) => !postgresSortable(value[Expression.TypeId].dbType)
const unorderedTerm = (term: ExpressionAst.WindowOrderByNode) => unsortable(term.value)
const ungroupable = (value: Expression.Any) => !postgresGroupable(value[Expression.TypeId].dbType)

const collectRequirements = (ast: QueryScope["ast"], features: Set<SqlFeature>): void => {
  if (ast.distinctOn?.length) features.add("distinctOn")
  if (ast.orderBy.some(unorderedTerm)) features.add("nonPostgresOrdering")
  if (ast.groupBy.some(ungroupable) || ast.distinctOn?.some(ungroupable) ||
    (ast.distinct && !ast.distinctOn?.length && flattenSelection(ast.select).some(field => ungroupable(field.expression))) ||
    (ast.setOperations?.some(op => op.kind !== "union" || !op.all) &&
      ast.setOperations.at(-1)!.types.some(db => !postgresGroupable(db)))) {
    features.add("nonPostgresGrouping")
  }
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
    if (!ast.conflict.target) features.add("mysqlMutationModifier")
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
const makeExpressionRequirements = (renderOnly = false) => {
  const requirements = new Set<SqlFeature>()
  const extensions = new Set<string>()
  const typeExtensions = collectTypeExtensions(extensions)
  const checkPosition = (index: number | undefined) => {
    if (index === undefined) return
    if (index < -4294967296 || index > 4294967295) requirements.add("jsonLargeIndex")
    else if (index < -2147483648 || index > 2147483647) requirements.add("jsonWideIndex")
  }
  const pathRequirements = (segments: ExpressionAst.JsonSegmentTuple) => {
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]
      // A malformed foreign node still receives the renderer's path diagnostic.
      if (segment == null) continue
      if (segment.kind === "wildcard") requirements.add("jsonWildcard")
      if (segment.kind === "index") checkPosition(segment.index)
      if (segment.kind === "slice") {
        requirements.add("jsonSlice")
        checkPosition(segment.start)
        checkPosition(segment.end)
        if ((segment.start < 0) === (segment.end < 0) && segment.start > segment.end) {
          requirements.add("jsonDescendingSlice")
        }
      }
      if (segment.kind === "descend") {
        requirements.add("jsonDescend")
        if (i === segments.length - 1 || segments[i + 1]?.kind === "descend") requirements.add("jsonUnboundedDescend")
      }
    }
  }
  const expression = (value: Expression.Any, node: ExpressionAst.Any) => {
    const metadata = value[Expression.TypeId]
    if (!renderOnly) typeExtensions(metadata.dbType)
    if ("modifiers" in node) {
      if (node.modifiers?.filter) requirements.add("aggregateFilter")
      if (node.modifiers?.orderBy) {
        requirements.add("aggregateOrder")
        if (node.modifiers.orderBy.some(unorderedTerm)) requirements.add("nonPostgresOrdering")
      }
      if (node.modifiers?.distinct &&
        (node.kind === "function" ? node.args.some(unsortable) : "value" in node && unsortable(node.value))) {
        requirements.add("nonPostgresOrdering")
      }
    }
    if ("segments" in node && node.segments) pathRequirements(node.segments)
    switch (node.kind) {
      case "window": {
        if (node.partitionBy.some(unsortable) || node.orderBy.some(unorderedTerm)) {
          requirements.add("nonPostgresOrdering")
        }
        const feature = node.frame && windowFrameFeature(node.frame, node.orderBy)
        if (feature) requirements.add(feature)
        break
      }
      case "jsonInsert":
        if (node.segments?.at(-1)?.kind === "index") {
          requirements.add(node.insertAfter ? "jsonInsertAfter" : "jsonInsertArrayIndex")
        }
        break
      case "jsonStripNulls":
      case "jsonPathMatch":
        requirements.add(node.kind)
        break
      case "jsonPathExists":
        if (typeof node.query === "object" && "segments" in node.query) pathRequirements(node.query.segments)
        break
      case "contains":
      case "containedBy": {
        const kind = node.left[Expression.TypeId].dbType.kind
        if (kind === "json" || kind === "jsonb") requirements.add("jsonContainment")
        break
      }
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
        if (node.withinGroup) {
          requirements.add("orderedSet")
          if (unsortable(node.args.at(-1)!)) requirements.add("nonPostgresOrdering")
        }
        if (node.name === "uuid_generate_v4" && metadata.dialect === "postgres") extensions.add("uuid-ossp")
        break
      case "customSql":
        if (node.extension !== undefined) extensions.add(node.extension)
    }
  }
  return { requirements, extensions, expression, typeExtensions }
}

// A projected expression can contain a scalar subquery. Carry statement
// traversal on those nodes so a simple projection uses only expression rules.
export const requirementsVisitor = ({
  requirements, typeExtensions, expression
}: ReturnType<typeof makeExpressionRequirements>) => {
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
      const source = clause.source as Table.AnyTable
      const metadata = source[Table.TypeId]
      if (!metadata || role !== "target") return
      if (Table.writableChecks(source).invalidAssignment(ast, clause, metadata.fields)) {
        requirements.add("nonPostgresAssignment")
      }
      if (ast.insertSource) {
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
  return visitor
}

export const makeRequirements = (renderOnly = false) => {
  const state = makeExpressionRequirements(renderOnly)
  return { ...state, visitor: requirementsVisitor(state) }
}

export const inspectExpression = (value: Expression.Any): {
  readonly requirements: readonly SqlFeature[]
  readonly extensions: readonly string[]
} => {
  if (!expressionNode(value)) {
    return Object.freeze({ requirements: Object.freeze([]), extensions: Object.freeze(typeExtensions(value[Expression.TypeId].dbType)) })
  }
  const state = makeExpressionRequirements()
  const { requirements, extensions, expression } = state
  expressionWalker(expression, query => query.visitQuery(query.plan, query.requirementsVisitor(state)))(value)
  return Object.freeze({ requirements: Object.freeze([...requirements]), extensions: Object.freeze([...extensions]) })
}
