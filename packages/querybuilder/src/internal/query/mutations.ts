import * as Casing from "../casing.js"
import { isPreserved } from "./preserved-write.js"
import { isArray } from "../datatypes/guards.js"
import type { ColumnNode, ExcludedNode } from "../expression-ast.js"
import type { AssignmentClause, InsertSourceClause } from "./ast.js"
import { isExpressionValue, toMutationValueExpression } from "./dsl-runtime.js"
import { makeRuntimePlan, getAst, getQueryState, currentRequiredList, sourceInputs } from "./plan.js"
import type * as Query from "./plan.js"
import * as Expression from "../scalar.js"
import * as Plan from "../row-set.js"
import * as Table from "../table.js"
import { normalizeStatementFlag } from "./statements.js"

type DslMutationRuntimeContext = {
  readonly profile: {
    readonly dialect: string
  }
  readonly toDialectExpression: (value: any) => Expression.Any
  readonly targetSourceDetails: (target: any) => { readonly sourceName: string; readonly sourceBaseName: string }
  readonly sourceDetails: (source: any) => { readonly sourceName: string; readonly sourceBaseName: string }
}

export const expectConflictClause = <
  Conflict extends {
    readonly kind: string
    readonly action: string
    readonly target?: { readonly kind: string; readonly name?: string }
  } | undefined
>(
  conflict: Conflict
): Conflict => conflict

// Constructor properties such as name and length can shadow a class table's
// bound columns. The row set always contains the complete SQL selection.
const targetColumns = (table: Table.AnyTable): Record<string, Expression.Any> => table[Plan.TypeId].selection
type MutationRow = Record<string, unknown>

export const assertInsertColumn = (table: Table.AnyTable, node: ColumnNode | ExcludedNode, defaults?: Casing.Options) => {
  const target = table[Table.TypeId]
  if (node.tableName !== target.name || node.baseTableName !== target.baseName ||
    (node.schemaName ?? "public") !== (target.schemaName ?? "public") ||
    !Object.hasOwn(target.fields, node.columnName) || !Casing.sameColumnNames(node, target, defaults)) {
    throw new TypeError(`Column '${node.tableName}.${node.columnName}' does not belong to the insert target`)
  }
}

export { conflictConstraintName } from "./target-conflict.js"

export { readMutationRow } from "./target-input.js"

const assignmentsFor = (
  target: Table.AnyTable, record: MutationRow, action: "insert" | "update", tableName?: string
): readonly AssignmentClause[] => {
  const { columns, values } = Table.writableChecks(target).writableValues(target, record, action)
  const bound = targetColumns(target)
  // Multi-table UPDATE needs at least one assignment across all targets.
  if (action === "update" && tableName === undefined && columns.length === 0) {
    throw new Error("UPDATE requires at least one assignment")
  }
  return columns.map(columnName => {
    const value = toMutationValueExpression(values[columnName], bound[columnName]!)
    return tableName === undefined ? { columnName, value } : { tableName, columnName, value }
  })
}

const assignmentSources = (assignments: readonly AssignmentClause[], target?: string | ReadonlySet<string>) => {
  let names: Set<string> | undefined
  for (const assignment of assignments) {
    for (const name of Object.keys(assignment.value[Expression.TypeId].dependencies)) {
      if (typeof target === "string" ? target === name : target?.has(name)) continue
      names ??= new Set()
      names.add(name)
    }
  }
  return names ? [...names] : []
}

const insertColumns = (columns: string[]): [string, ...string[]] => {
  if (!columns.length) throw new Error("insert source requires at least one column")
  return columns as [string, ...string[]]
}

const insertQuery = (target: Table.AnyTable, source: Query.Plan.Any): InsertSourceClause => {
  const kind = getQueryState(source)?.statement
  if (kind !== "select" && kind !== "set") throw new Error("expected a SELECT, VALUES or UNNEST as the INSERT source")
  const { columns: names, values: selection } = Table.writableChecks(target).writableValues(target, source[Plan.TypeId].selection, "insert")
  const columns = insertColumns(names)
  if (!columns.every(key => isExpressionValue(selection[key]))) throw new Error("INSERT source requires a flat projection")
  return { kind: "query", columns, query: source }
}

const insertRows = (target: Table.AnyTable, first: MutationRow, rest: readonly MutationRow[]): InsertSourceClause => {
  const { columns: names, values: firstRow } = Table.writableChecks(target).writableValues(target, first, "insert")
  const bound = targetColumns(target)
  const columns = insertColumns(names)
  // Align by key even when rows were constructed in different property orders.
  const normalize = (row: MutationRow) => ({
    values: columns.map(columnName => ({
      columnName,
      value: toMutationValueExpression(row[columnName], bound[columnName]!)
    }))
  })
  return { kind: "values", columns, rows: [normalize(firstRow), ...rest.map(normalize)] }
}

const insertArrays = (target: Table.AnyTable, input: Record<string, readonly unknown[]>): InsertSourceClause => {
  const { columns: names, values: arrays } = Table.writableChecks(target).writableValues(target, input, "insert")
  const bound = targetColumns(target)
  const columns = insertColumns(names)
  const values = columns.map(columnName => ({ columnName, values: arrays[columnName] as readonly unknown[] }))
  // PostgreSQL UNNEST flattens multidimensional arrays and cannot transport SQL
  // expressions. Preserve row boundaries and target codecs via ordinary VALUES.
  if (values.some(entry => isArray(bound[entry.columnName]![Expression.TypeId].dbType)
    || entry.values.some(isExpressionValue))) {
    const row = (i: number) => Object.fromEntries(values.map(entry => [entry.columnName, entry.values[i]]))
    return insertRows(target, row(0), values[0]!.values.slice(1).map((_, i) => row(i + 1)))
  }
  return { kind: "unnest", columns, values }
}

export const makeInsert = (targetSourceDetails: DslMutationRuntimeContext["targetSourceDetails"]) =>
  (target: any, values?: Record<string, unknown>) => {
    const { sourceName, sourceBaseName } = targetSourceDetails(target)
    const assignments = values === undefined
      ? []
      : assignmentsFor(target, values, "insert")
    const required = assignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies))
    const insertState = values === undefined ? "missing" : "ready"
    return makeRuntimePlan({
      selection: {},
      required: required.filter((name, index, list) => name !== sourceName && list.indexOf(name) === index),
      available: {
        [sourceName]: {
          name: sourceName,
          mode: "required",
          baseName: sourceBaseName
        }
      },
      dialect: target[Plan.TypeId].dialect
    }, {
      kind: "insert",
      select: {},
      into: {
        kind: "from",
        tableName: sourceName,
        baseTableName: sourceBaseName,
        source: target
      },
      values: assignments,
      conflict: undefined
    }, {
      capabilities: "write",
      statement: "insert",
      target,
      insertSource: insertState
    })
  }

export const attachInsertSource = (plan: any, source: any) => {
  const current = plan[Plan.TypeId]
  const currentAst = getAst(plan)
  const currentQuery = getQueryState(plan)
  const target = currentQuery.target
  const values = source?.kind === "values" ? source.rows : source?.values
  const inputs = sourceInputs.get(values)
  if (inputs) Table.writableChecks(target).checkSnapshot(target, source.kind === "values" ? values[0] : values, inputs)
  const insertSource: InsertSourceClause = source?.kind === "values"
    ? insertRows(target, source.rows[0], source.rows.slice(1))
    : source?.kind === "unnest"
      ? insertArrays(target, source.values)
      : insertQuery(target, source)
  if (currentAst.conflict?.checkDuplicateKeys) {
    target[Table.TypeId].checks.assertUniqueValues(target, insertSource, currentAst.conflict.target)
  }

  return makeRuntimePlan({
    selection: current.selection,
    required: insertSource.kind === "query" ? currentRequiredList(source[Plan.TypeId].required) : [],
    available: current.available,
    dialect: current.dialect
  }, {
    ...currentAst,
    values: [],
    insertSource
  }, {
    assumptions: currentQuery.assumptions,
    capabilities: currentQuery.capabilities,
    statement: currentQuery.statement,
    target,
    insertSource: "ready"
  })
}

const mutationTarget = (source: Table.AnyTable) => {
  const { name, baseName } = source[Table.TypeId]
  return { kind: "from" as const, tableName: name, baseTableName: baseName, source }
}

const writableSource = ({ tableName: name, baseTableName: baseName }: ReturnType<typeof mutationTarget>) =>
  ({ name, mode: "required" as const, baseName })

const mutationTargets = (target: Table.AnyTable | Table.AnyTable[]) => {
  const targets = Array.isArray(target) ? target.map(mutationTarget) : [mutationTarget(target)]
  const available = targets.length === 1
    ? { [targets[0]!.tableName]: writableSource(targets[0]!) }
    : Object.fromEntries(targets.map(entry => [entry.tableName, writableSource(entry)]))
  return { targets, available }
}

export const makeDslMutationRuntime = (ctx: DslMutationRuntimeContext) => {
  const insert = makeInsert(ctx.targetSourceDetails)
  const onConflict = (target: any, options: any = {}) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const insertTarget = currentAst.into!.source as Table.AnyTable
      if (isPreserved(plan)) throw new TypeError("A conflict action can invalidate preserved writes")
      if (currentAst.conflict) throw new TypeError("An INSERT can only have one conflict handler")
      const checks = Table.writableChecks(insertTarget)
      const conflictTarget = target === undefined && ctx.profile.dialect === "mysql"
        ? undefined
        : checks.conflictClause(insertTarget, target, ctx.toDialectExpression)
      const updateAssignments = options.update !== undefined
        ? assignmentsFor(insertTarget, options.update, "update")
        : []
      const checkDuplicateKeys = updateAssignments.length > 0 && options.checkDuplicateKeys === true
      if (checkDuplicateKeys) checks.assertUniqueValues(insertTarget, currentAst.insertSource, conflictTarget)
      const updateWhere = options.where === undefined
        ? undefined
        : ctx.toDialectExpression(options.where)
      const targetWhere = conflictTarget?.kind === "columns" ? conflictTarget.where : undefined
      const required = [
        ...currentRequiredList(current.required),
        ...updateAssignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies)),
        ...(updateWhere ? Object.keys(updateWhere[Expression.TypeId].dependencies) : []),
        ...(targetWhere ? Object.keys(targetWhere[Expression.TypeId].dependencies) : [])
      ].filter((name, index, list) =>
        !(name in current.available) && list.indexOf(name) === index)
      return makeRuntimePlan({
        selection: current.selection,
        required,
        available: current.available,
        dialect: current.dialect
      }, {
        ...currentAst,
        conflict: {
          kind: "conflict",
          target: conflictTarget,
          ...(checkDuplicateKeys && { checkDuplicateKeys: true }),
          action: updateAssignments.length === 0 ? "doNothing" : "doUpdate",
          values: updateAssignments.length === 0 ? undefined : updateAssignments,
          where: updateWhere
        }
      }, {
        assumptions: currentQuery.assumptions,
        capabilities: currentQuery.capabilities,
        statement: currentQuery.statement,
        target: currentQuery.target,
        insertSource: currentQuery.insertSource
      })
    }

  const update = (target: any, values: Record<string, unknown>) => {
    const { targets, available } = mutationTargets(target)
    const primaryTarget = targets[0]!
    const targetNames = Array.isArray(target) ? new Set<string>(targets.map(entry => entry.tableName)) : undefined
    let assignments: readonly AssignmentClause[]
    if (targetNames) {
      const rows = Table.writableChecks(primaryTarget.source).readMutationRow(values, [...targetNames])
      for (const name of Object.keys(rows)) {
        if (!targetNames.has(name)) throw new Error(`unknown update target '${name}'`)
      }
      assignments = targets.flatMap(({ source, tableName }) =>
        assignmentsFor(source, Object.hasOwn(rows, tableName) ? rows[tableName] as MutationRow : {}, "update", tableName))
    } else {
      assignments = assignmentsFor(target, values, "update")
    }
    if (assignments.length === 0) throw new Error("UPDATE requires at least one assignment")
    const required = assignmentSources(assignments, targetNames ?? primaryTarget.tableName)
    return makeRuntimePlan({
      selection: {},
      required,
      available,
      dialect: primaryTarget.source[Plan.TypeId].dialect
    }, {
      kind: "update",
      select: {},
      target: primaryTarget,
      targets,
      set: assignments
    }, {
      capabilities: "write",
      statement: "update"
    })
  }

  const upsert = (target: any, values: MutationRow, columns: string | readonly string[], update?: MutationRow) =>
    onConflict(columns, { update })(insert(target, values))

  const delete_ = (target: any) => {
    const { targets, available } = mutationTargets(target)
    const primaryTarget = targets[0]!
    return makeRuntimePlan({
      selection: {},
      required: [],
      available,
      dialect: primaryTarget.source[Plan.TypeId].dialect
    }, {
      kind: "delete",
      select: {},
      target: primaryTarget,
      targets
    }, {
      capabilities: "write",
      statement: "delete"
    })
  }

  const truncate = (target: any, options: { readonly restartIdentity?: boolean; readonly cascade?: boolean } = {}) => {
    const restartIdentity = normalizeStatementFlag(options.restartIdentity)
    const cascade = normalizeStatementFlag(options.cascade)
    const { sourceName, sourceBaseName } = ctx.targetSourceDetails(target)
    return makeRuntimePlan({
      selection: {},
      required: [],
      available: {},
      dialect: target[Plan.TypeId].dialect
    }, {
      kind: "truncate",
      select: {},
      target: {
        kind: "from",
        tableName: sourceName,
        baseTableName: sourceBaseName,
        source: target
      },
      truncate: {
        kind: "truncate",
        restartIdentity,
        cascade
      }
    }, {
      capabilities: "write",
      statement: "truncate"
    })
  }

  const merge = (target: any, source: any, on: any, options: any = {}) => {
    const { sourceName: targetName, sourceBaseName: targetBaseName } = ctx.targetSourceDetails(target)
    const { sourceName: usingName, sourceBaseName: usingBaseName } = ctx.sourceDetails(source)
    if (targetName === usingName) throw new Error("MERGE source and target must have different names")
    const onExpression = ctx.toDialectExpression(on)
    const matched = options.whenMatched
    const notMatched = options.whenNotMatched
    if (!matched && !notMatched) throw new Error("MERGE requires at least one action")
    const deletion = matched?.delete
    const changes = matched?.update
    if (matched && (deletion === undefined ? changes === undefined : deletion !== true || changes !== undefined)) {
      throw new Error("MERGE WHEN MATCHED requires one UPDATE or DELETE action")
    }
    const matchedPredicate = matched?.predicate === undefined ? undefined : ctx.toDialectExpression(matched.predicate)
    const matchedAssignments = changes !== undefined
      ? assignmentsFor(target, changes, "update")
      : []
    const notMatchedPredicate = notMatched?.predicate === undefined ? undefined : ctx.toDialectExpression(notMatched.predicate)
    const notMatchedAssignments = notMatched
      ? assignmentsFor(target, notMatched.values, "insert")
      : []
    if (notMatched && notMatchedAssignments.length === 0) {
      throw new Error("MERGE WHEN NOT MATCHED requires at least one insert value")
    }
    const required = [
      ...Object.keys(onExpression[Expression.TypeId].dependencies),
      ...matchedAssignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies)),
      ...notMatchedAssignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies)),
      ...(matchedPredicate ? Object.keys(matchedPredicate[Expression.TypeId].dependencies) : []),
      ...(notMatchedPredicate ? Object.keys(notMatchedPredicate[Expression.TypeId].dependencies) : [])
    ].filter((name, index, values) =>
      name !== targetName && name !== usingName && values.indexOf(name) === index)
    return makeRuntimePlan({
      selection: {},
      required,
      available: {
        [targetName]: {
          name: targetName,
          mode: "required",
          baseName: targetBaseName
        },
        [usingName]: {
          name: usingName,
          mode: "required",
          baseName: usingBaseName
        }
      },
      dialect: target[Plan.TypeId].dialect
    }, {
      kind: "merge",
      select: {},
      target: {
        kind: "from",
        tableName: targetName,
        baseTableName: targetBaseName,
        source: target
      },
      using: {
        kind: "from",
        tableName: usingName,
        baseTableName: usingBaseName,
        source
      },
      merge: {
        kind: "merge",
        on: onExpression,
        whenMatched: matched
          ? (deletion === true
            ? {
                kind: "delete",
                predicate: matchedPredicate
              }
            : {
                kind: "update",
                values: matchedAssignments,
                predicate: matchedPredicate
              })
          : undefined,
        whenNotMatched: notMatched
          ? {
              kind: "insert",
              values: notMatchedAssignments,
              predicate: notMatchedPredicate
            }
          : undefined
      }
    }, {
      capabilities: "write",
      statement: "merge"
    })
  }

  return {
    insert,
    attachInsertSource,
    onConflict,
    update,
    upsert,
    delete_,
    truncate,
    merge
  }
}
