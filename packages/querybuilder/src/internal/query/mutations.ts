import * as Casing from "../casing.js"
import { isArray } from "../datatypes/guards.js"
import type { ColumnNode, ExcludedNode } from "../expression-ast.js"
import type { AssignmentClause, ConflictTargetClause, InsertSourceClause } from "./ast.js"
import { isExpressionValue, toMutationValueExpression } from "./dsl-runtime.js"
import { makeRuntimePlan, getAst, getQueryState, currentRequiredList, sourceInputs } from "./plan.js"
import type * as Query from "./plan.js"
import * as Expression from "../scalar.js"
import * as Plan from "../row-set.js"
import { normalizeColumnList } from "../table-options.js"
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

type ConflictColumns = string | readonly string[]
type ConflictInput = ConflictColumns | { readonly columns: ConflictColumns; readonly where?: Query.PredicateInput } |
  { readonly constraint: string }

// Check logical names when building the plan and physical names once the
// renderer's casing is known. Other constraints can be managed externally.
export const conflictConstraintName = (table: Table.AnyTable, name: string, physical = (key: string) => key) => {
  const result = physical(name)
  if (table[Table.TypeId].conflictArbiters.some(key =>
    key.scope === "deferrable" && key.name !== undefined && physical(key.name) === result)) {
    throw new TypeError("A deferrable constraint cannot be a conflict target")
  }
  return result
}

const conflictClause = (
  table: Table.AnyTable, input: ConflictInput, asExpression: DslMutationRuntimeContext["toDialectExpression"]
): ConflictTargetClause => {
  const target = typeof input === "string" || !("columns" in input || "constraint" in input)
    ? { columns: input }
    : input
  const keys = table[Table.TypeId].conflictArbiters
  if ("constraint" in target) {
    return { kind: "constraint", name: conflictConstraintName(table, target.constraint) }
  }
  const columns = normalizeColumnList(target.columns)
  const names = new Set(columns)
  const matches = keys.filter(key => key.columns.length === names.size && key.columns.every(column => names.has(column)))
  // PostgreSQL infers all matching indexes, even when just one is deferrable.
  if (names.size !== columns.length || matches.some(key => key.scope === "deferrable") ||
    !matches.some(key => key.scope === "unconditional" || target.where !== undefined)) {
    throw new TypeError("Conflict target must match a primary key, non-deferrable unique constraint or unique index")
  }
  return target.where === undefined
    ? { kind: "columns", columns }
    : { kind: "columns", columns, where: asExpression(target.where) }
}

// A destination column can share a name with an inherited JavaScript
// property. Only the original object member is evidence of omission.
const inheritedMember = (record: MutationRow, name: string, value: unknown) =>
  Object.hasOwn(Object.prototype, name) && !Object.hasOwn(record, name) &&
  (value === Reflect.get(Object.prototype, name, record) ||
    (name === "constructor" && typeof value === "function" && value.prototype &&
      Object.prototype.isPrototypeOf.call(value.prototype, record)))

// Read each field once. Getters and proxies can supply declared values even
// when neither Object.keys nor the "in" operator reports the property.
export const readMutationRow = (record: MutationRow, fields: readonly string[], omitUndefined = false) => {
  const result: MutationRow = Object.create(null)
  const keys = Object.keys(record)
  // Sparse updates usually supply only a few of the declared fields.
  let names: Iterable<string> = keys
  if (fields.length + keys.length <= 16) {
    for (const field of fields) if (!keys.includes(field)) keys.push(field)
  } else if (fields.length !== keys.length || !keys.every((key, i) => key === fields[i])) {
    names = new Set([...keys, ...fields])
  }
  for (const name of names) {
    const value = record[name]
    if (value === undefined && (omitUndefined || !(name in record))) continue
    if (inheritedMember(record, name, value)) continue
    result[name] = value
  }
  return result
}

const writableValues = (target: Table.AnyTable, record: MutationRow, action: "insert" | "update") => {
  Table.assertWritable(target)
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`${action} values must be a record`)
  }
  const { fields } = target[Table.TypeId]
  const values = readMutationRow(record, Object.keys(fields))
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(fields, name)) throw new Error(`unknown ${action} column '${name}'`)
    if (fields[name]!.metadata.generated) throw new Error(`cannot write to generated column '${name}'`)
  }
  return values
}

const assignmentsFor = (
  target: Table.AnyTable, record: MutationRow, action: "insert" | "update", tableName?: string
): readonly AssignmentClause[] => {
  const values = writableValues(target, record, action)
  const bound = targetColumns(target)
  const columns = Object.keys(values)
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

const insertColumns = (values: MutationRow): [string, ...string[]] => {
  const [head, ...tail] = Object.keys(values)
  if (head === undefined) throw new Error("insert source requires at least one column")
  return [head, ...tail]
}

const insertQuery = (target: Table.AnyTable, source: Query.Plan.Any): InsertSourceClause => {
  const kind = getQueryState(source)?.statement
  if (kind !== "select" && kind !== "set") throw new Error("expected a SELECT, VALUES or UNNEST as the INSERT source")
  const selection = writableValues(target, source[Plan.TypeId].selection, "insert")
  const columns = insertColumns(selection)
  if (!columns.every(key => isExpressionValue(selection[key]))) throw new Error("INSERT source requires a flat projection")
  return { kind: "query", columns, query: source }
}

const insertRows = (target: Table.AnyTable, first: MutationRow, rest: readonly MutationRow[]): InsertSourceClause => {
  const firstRow = writableValues(target, first, "insert")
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
  const arrays = writableValues(target, input, "insert") as typeof input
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
  const insert = (target: any, values?: Record<string, unknown>) => {
    const { sourceName, sourceBaseName } = ctx.targetSourceDetails(target)
    const assignments = values === undefined
      ? []
      : assignmentsFor(target, values, "insert")
    const insertState = values === undefined ? "missing" : "ready"
    return makeRuntimePlan({
      selection: {},
      required: assignmentSources(assignments, sourceName),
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
    // Never replace a field concealed by a proxy with a database default.
    // Fields added normally after the source was captured stay out of it.
    const values = source?.kind === "values" ? source.rows : source?.values
    const inputs = sourceInputs.get(values)
    if (inputs) {
      const snapshot = source.kind === "values" ? values[0] : values
      for (const key of Object.keys(target[Table.TypeId].fields)) {
        if (Object.hasOwn(snapshot, key)) continue
        for (const row of inputs) {
          // The target is known only now. A revoked proxy cannot establish
          // whether this column is omitted or would silently lose a value.
          let hidden: boolean
          try {
            const value = row[key]
            hidden = (value !== undefined || key in row || Object.hasOwn(row, key)) &&
              !inheritedMember(row, key, value) && !Object.getOwnPropertyNames(row).includes(key)
          } catch (cause) {
            throw new TypeError(`Insert source must remain readable until column '${key}' is checked`, { cause })
          }
          if (hidden) throw new TypeError(`Insert source must expose column '${key}'`)
        }
      }
    }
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
      const insertTarget = currentAst.into!.source as Table.AnyTable
      const conflictTarget = conflictClause(insertTarget, target, ctx.toDialectExpression)
      const updateAssignments = options.update !== undefined
        ? assignmentsFor(insertTarget, options.update, "update")
        : []
      const updateWhere = options.where === undefined
        ? undefined
        : ctx.toDialectExpression(options.where)
      const targetWhere = conflictTarget.kind === "columns" ? conflictTarget.where : undefined
      const required = [
        ...currentRequiredList(current.required),
        ...assignmentSources(updateAssignments),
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
    const { targets, available } = mutationTargets(target)
    const primaryTarget = targets[0]!
    const targetNames = Array.isArray(target) ? new Set<string>(targets.map(entry => entry.tableName)) : undefined
    let assignments: readonly AssignmentClause[]
    if (targetNames) {
      const rows = readMutationRow(values, [...targetNames])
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
      ...assignmentSources(matchedAssignments),
      ...assignmentSources(notMatchedAssignments),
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
