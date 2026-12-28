import { isArray } from "../datatypes/guards.js"
import type { AssignmentClause, InsertSourceClause } from "./ast.js"
import { isExpressionValue, toMutationValueExpression } from "./dsl-runtime.js"
import { makeRuntimePlan, getAst, getQueryState, currentRequiredList } from "./plan.js"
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
  readonly buildConflictTarget: (target: any, input: any) => any
  readonly mutationTargetClauses: (target: any) => readonly any[]
  readonly mutationAvailableSources: (target: any) => Record<string, any>
  readonly normalizeConflictColumns: (target: any, columns: string | readonly string[]) => readonly string[]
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

type TargetColumns = Table.AnyTable & Record<string, Expression.Any>
type MutationRow = Record<string, unknown>

const writableColumns = (target: Table.AnyTable, record: MutationRow, action: "insert" | "update") => {
  Table.assertWritable(target)
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`${action} values must be a record`)
  }
  const { fields } = target[Table.TypeId]
  const columns = Object.keys(record)
  for (const name of columns) {
    if (!Object.hasOwn(fields, name)) throw new Error(`unknown ${action} column '${name}'`)
    if (fields[name]!.metadata.generated) throw new Error(`cannot write to generated column '${name}'`)
  }
  return columns
}

const assignmentsFor = (
  target: TargetColumns, values: MutationRow, action: "insert" | "update", tableName?: string
): readonly AssignmentClause[] => {
  const columns = writableColumns(target, values, action)
  // Multi-table UPDATE needs at least one assignment across all targets.
  if (action === "update" && tableName === undefined && columns.length === 0) {
    throw new Error("UPDATE requires at least one assignment")
  }
  return columns.map(columnName => ({
    ...(tableName === undefined ? {} : { tableName }),
    columnName,
    value: toMutationValueExpression(values[columnName], target[columnName]!)
  }))
}

const insertColumns = (target: Table.AnyTable, record: MutationRow): [string, ...string[]] => {
  const [head, ...tail] = writableColumns(target, record, "insert")
  if (head === undefined) throw new Error("insert source requires at least one column")
  return [head, ...tail]
}

const insertQuery = (target: Table.AnyTable, source: Query.Plan.Any): InsertSourceClause => {
  const kind = getQueryState(source)?.statement
  if (kind !== "select" && kind !== "set") throw new Error("expected a SELECT, VALUES or UNNEST as the INSERT source")
  const selection: MutationRow = source[Plan.TypeId].selection
  const columns = insertColumns(target, selection)
  if (!columns.every(key => isExpressionValue(selection[key]))) throw new Error("INSERT source requires a flat projection")
  return { kind: "query", columns, query: source }
}

const insertRows = (target: TargetColumns, first: MutationRow, rest: readonly MutationRow[]): InsertSourceClause => {
  const columns = insertColumns(target, first)
  // Align by key even when rows were constructed in different property orders.
  const normalize = (row: MutationRow) => ({
    values: columns.map(columnName => ({
      columnName,
      value: toMutationValueExpression(row[columnName], target[columnName]!)
    }))
  })
  return { kind: "values", columns, rows: [normalize(first), ...rest.map(normalize)] }
}

const insertArrays = (target: TargetColumns, input: Record<string, readonly unknown[]>): InsertSourceClause => {
  const columns = insertColumns(target, input)
  const values = columns.map(columnName => ({ columnName, values: input[columnName]! }))
  // PostgreSQL UNNEST flattens multidimensional arrays and cannot transport SQL
  // expressions. Preserve row boundaries and target codecs via ordinary VALUES.
  if (values.some(entry => isArray(target[entry.columnName]![Expression.TypeId].dbType)
    || entry.values.some(isExpressionValue))) {
    const row = (i: number) => Object.fromEntries(values.map(entry => [entry.columnName, entry.values[i]]))
    return insertRows(target, row(0), values[0]!.values.slice(1).map((_, i) => row(i + 1)))
  }
  return { kind: "unnest", columns, values }
}

export const makeDslMutationRuntime = (ctx: DslMutationRuntimeContext) => {
  const insert = (target: any, values?: Record<string, unknown>) => {
    const { sourceName, sourceBaseName } = ctx.targetSourceDetails(target)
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

  const attachInsertSource = (plan: any, source: any) => {
    const current = plan[Plan.TypeId]
    const currentAst = getAst(plan)
    const currentQuery = getQueryState(plan)
    const target = currentQuery.target
    const insertSource: InsertSourceClause = source?.kind === "values"
      ? insertRows(target, source.rows[0], source.rows.slice(1))
      : source?.kind === "unnest"
        ? insertArrays(target, source.values)
        : insertQuery(target, source)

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

  const onConflict = (target: any, options: any = {}) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const insertTarget = currentAst.into!.source as TargetColumns
      const conflictTarget = expectConflictClause({
        kind: "conflict",
        action: "doNothing",
        target: ctx.buildConflictTarget(insertTarget, target)
      }).target
      const updateAssignments = options.update !== undefined
        ? assignmentsFor(insertTarget, options.update, "update")
        : []
      const updateWhere = options.where === undefined
        ? undefined
        : ctx.toDialectExpression(options.where)
      const targetWhere = conflictTarget.kind === "columns" ? conflictTarget.where : undefined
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
    const targets = ctx.mutationTargetClauses(target)
    const primaryTarget = targets[0]!
    const targetNames = new Set(targets.map((entry: any) => entry.tableName))
    if (Array.isArray(target)) {
      for (const name of Object.keys(values)) {
        if (!targetNames.has(name)) throw new Error(`unknown update target '${name}'`)
      }
    }
    const assignments = Array.isArray(target)
      ? targets.flatMap(({ source, tableName }) =>
          assignmentsFor(source, Object.hasOwn(values, tableName) ? (values as Record<string, MutationRow>)[tableName]! : {}, "update", tableName))
      : assignmentsFor(target, values, "update")
    if (assignments.length === 0) throw new Error("UPDATE requires at least one assignment")
    const required = assignments
      .flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies))
      .filter((name, index, list) => !targetNames.has(name) && list.indexOf(name) === index)
    return makeRuntimePlan({
      selection: {},
      required,
      available: ctx.mutationAvailableSources(target),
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

  const upsert = (target: any, values: Record<string, unknown>, conflictColumns: string | readonly string[], updateValues?: Record<string, unknown>) => {
    const { sourceName, sourceBaseName } = ctx.targetSourceDetails(target)
    const assignments = assignmentsFor(target, values, "insert")
    const updateAssignments = updateValues !== undefined ? assignmentsFor(target, updateValues, "update") : []
    const required = [
      ...assignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies)),
      ...updateAssignments.flatMap((entry) => Object.keys(entry.value[Expression.TypeId].dependencies))
    ]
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
      conflict: {
        kind: "conflict",
        target: {
          kind: "columns",
          columns: ctx.normalizeConflictColumns(target, conflictColumns) as readonly [string, ...string[]]
        },
        action: updateAssignments.length > 0 ? "doUpdate" : "doNothing",
        values: updateAssignments.length > 0 ? updateAssignments : undefined
      }
    }, {
      capabilities: "write",
      statement: "insert",
      target,
      insertSource: "ready"
    })
  }

  const delete_ = (target: any) => {
    const targets = ctx.mutationTargetClauses(target)
    const primaryTarget = targets[0]!
    return makeRuntimePlan({
      selection: {},
      required: [],
      available: ctx.mutationAvailableSources(target),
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
