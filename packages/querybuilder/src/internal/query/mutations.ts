import * as Casing from "../casing.js"
import { isPreserved } from "./preserved-write.js"
import { isArray } from "../datatypes/guards.js"
import type { ColumnNode, ExcludedNode } from "../expression-ast.js"
import type { AssignmentClause, InsertSourceClause } from "./ast.js"
import { isExpressionValue } from "./is-expression.js"
import { toMutationValueExpression } from "./dsl-runtime.js"
import { makeRuntimePlan, getAst, getQueryState, currentRequiredList, sourceInputs } from "./plan.js"
import type * as Query from "./plan.js"
import * as Expression from "../scalar.js"
import * as Plan from "../row-set.js"
import * as Table from "../table-state.js"
import { normalizeStatementFlag } from "./statements.js"
import { sourceDetails, targetSourceDetails } from "./source-details.js"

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
  const values = Table.writableChecks(target).writableValues(target, record, action)
  const bound = targetColumns(target)
  const columns = Object.keys(values)
  // Multi-table UPDATE needs at least one assignment across all targets.
  if (action === "update" && tableName === undefined && columns.length === 0) {
    throw new Error("UPDATE requires at least one assignment")
  }
  return columns.map(columnName => ({
    ...(tableName === undefined ? {} : { tableName }),
    columnName,
    value: toMutationValueExpression(values[columnName], bound[columnName]!)
  }))
}

const insertColumns = (values: MutationRow): [string, ...string[]] => {
  const [head, ...tail] = Object.keys(values)
  if (head === undefined) throw new Error("insert source requires at least one column")
  return [head, ...tail]
}

const insertQuery = (target: Table.AnyTable, source: Query.Plan.Any): InsertSourceClause => {
  const kind = getQueryState(source)?.statement
  if (kind !== "select" && kind !== "set") throw new Error("expected a SELECT, VALUES or UNNEST as the INSERT source")
  const selection = Table.writableChecks(target).writableValues(target, source[Plan.TypeId].selection, "insert")
  const columns = insertColumns(selection)
  if (!columns.every(key => isExpressionValue(selection[key]))) throw new Error("INSERT source requires a flat projection")
  return { kind: "query", columns, query: source }
}

const insertRows = (target: Table.AnyTable, first: MutationRow, rest: readonly MutationRow[]): InsertSourceClause => {
  const firstRow = Table.writableChecks(target).writableValues(target, first, "insert")
  const bound = targetColumns(target)
  const columns = insertColumns(firstRow)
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
  const arrays = Table.writableChecks(target).writableValues(target, input, "insert") as typeof input
  const bound = targetColumns(target)
  const columns = insertColumns(arrays)
  const values = columns.map(columnName => ({ columnName, values: arrays[columnName]! }))
  // PostgreSQL UNNEST flattens multidimensional arrays and cannot transport SQL
  // expressions. Preserve row boundaries and target codecs via ordinary VALUES.
  if (values.some(entry => isArray(bound[entry.columnName]![Expression.TypeId].dbType)
    || entry.values.some(isExpressionValue))) {
    const row = (i: number) => Object.fromEntries(values.map(entry => [entry.columnName, entry.values[i]]))
    return insertRows(target, row(0), values[0]!.values.slice(1).map((_, i) => row(i + 1)))
  }
  return { kind: "unnest", columns, values }
}

export const insert = (target: any, values?: Record<string, unknown>) => {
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

export const makeOnConflict = (dialect: string, toExpression: (value: Query.ExpressionInput) => Expression.Any) =>
  (target: any, options: any = {}) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const insertTarget = currentAst.into!.source as Table.AnyTable
      if (isPreserved(plan)) throw new TypeError("A conflict action can invalidate preserved writes")
      if (currentAst.conflict) throw new TypeError("An INSERT can only have one conflict handler")
      const checks = Table.writableChecks(insertTarget)
      const conflictTarget = target === undefined && dialect === "mysql"
        ? undefined
        : checks.conflictClause(insertTarget, target, toExpression)
      const updateAssignments = options.update !== undefined
        ? assignmentsFor(insertTarget, options.update, "update")
        : []
      const checkDuplicateKeys = updateAssignments.length > 0 && options.checkDuplicateKeys === true
      if (checkDuplicateKeys) checks.assertUniqueValues(insertTarget, currentAst.insertSource, conflictTarget)
      const updateWhere = options.where === undefined
        ? undefined
        : toExpression(options.where)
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

const mutationTargetClauses = (target: Table.AnyTable | readonly Table.AnyTable[]) => {
  const tables: readonly Table.AnyTable[] = Array.isArray(target) ? target : [target as Table.AnyTable]
  return tables.map((source) => {
    const { sourceName: tableName, sourceBaseName: baseTableName } = targetSourceDetails(source)
    return { kind: "from" as const, tableName, baseTableName, source }
  })
}

const mutationAvailableSources = (targets: ReturnType<typeof mutationTargetClauses>) =>
  Object.fromEntries(targets.map(({ tableName, baseTableName }) =>
    [tableName, { name: tableName, mode: "required" as const, baseName: baseTableName }]))

export const update = (target: any, values: Record<string, unknown>) => {
  const targets = mutationTargetClauses(target)
  const primaryTarget = targets[0]!
  const targetNames = new Set(targets.map((entry) => entry.tableName))
  const rows = Array.isArray(target) ? Table.writableChecks(primaryTarget.source).readMutationRow(values, [...targetNames]) : undefined
  if (rows) {
    for (const name of Object.keys(rows)) {
      if (!targetNames.has(name)) throw new Error(`unknown update target '${name}'`)
    }
  }
  const assignments = rows
    ? targets.flatMap(({ source, tableName }) =>
        assignmentsFor(source, Object.hasOwn(rows, tableName) ? rows[tableName] as MutationRow : {}, "update", tableName))
    : assignmentsFor(target, values, "update")
  if (assignments.length === 0) throw new Error("UPDATE requires at least one assignment")
  const required = assignments
    .flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies))
    .filter((name, index, list) => !targetNames.has(name) && list.indexOf(name) === index)
  return makeRuntimePlan({
    selection: {},
    required,
    available: mutationAvailableSources(targets),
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

export const delete_ = (target: any) => {
  const targets = mutationTargetClauses(target)
  const primaryTarget = targets[0]!
  return makeRuntimePlan({
    selection: {},
    required: [],
    available: mutationAvailableSources(targets),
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

export const truncate = (target: any, options: { readonly restartIdentity?: boolean; readonly cascade?: boolean } = {}) => {
  const restartIdentity = normalizeStatementFlag(options.restartIdentity)
  const cascade = normalizeStatementFlag(options.cascade)
  const { sourceName, sourceBaseName } = targetSourceDetails(target)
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

export const makeMerge = (toExpression: (value: Query.ExpressionInput) => Expression.Any) =>
  (target: any, source: any, on: any, options: any = {}) => {
    const { sourceName: targetName, sourceBaseName: targetBaseName } = targetSourceDetails(target)
    const { sourceName: usingName, sourceBaseName: usingBaseName } = sourceDetails(source)
    if (targetName === usingName) throw new Error("MERGE source and target must have different names")
    const onExpression = toExpression(on)
    const matched = options.whenMatched
    const notMatched = options.whenNotMatched
    if (!matched && !notMatched) throw new Error("MERGE requires at least one action")
    const deletion = matched?.delete
    const changes = matched?.update
    if (matched && (deletion === undefined ? changes === undefined : deletion !== true || changes !== undefined)) {
      throw new Error("MERGE WHEN MATCHED requires one UPDATE or DELETE action")
    }
    const matchedPredicate = matched?.predicate === undefined ? undefined : toExpression(matched.predicate)
    const matchedAssignments = changes !== undefined
      ? assignmentsFor(target, changes, "update")
      : []
    const notMatchedPredicate = notMatched?.predicate === undefined ? undefined : toExpression(notMatched.predicate)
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
