import { isPreserved } from "./preserved-write.js"
import * as RowSet from "../row-set.js"
import * as Schema from "effect/Schema"
import { branchDescriptor } from "../coercion/branch.js"
import * as ExpressionAst from "../expression-ast.js"
import { dedupeGroupedExpressions } from "../grouping-key.js"
import { sourceType } from "../runtime/branch-type.js"
import { expressionRuntimeSchema } from "../runtime/schema.js"
import { expressionNode } from "./visitor.js"
import type { GroupByResult, ReturningInputPlan, ReturningResult, ReturningSelection, ReturningShape, SelectInputPlan } from "./dsl-selection-types.js"
import { makeExpression, makeRuntimePlan, getAst, updatePlan, selectionMetadata, sourceFields, sourceInputs } from "./plan.js"
import type * as Query from "./plan.js"
import * as Expression from "../scalar.js"
import { makeColumnReferenceSelection, ValuesInputProto } from "./dsl-runtime.js"

export const groupBy = <Values extends readonly Query.GroupByInput[]>(...values: Values) =>
  <P extends Query.Plan.Any>(plan: SelectInputPlan<P>) => updatePlan(plan, {
    ast: {
      groupBy: dedupeGroupedExpressions([...getAst(plan).groupBy, ...values])
    },
    additionalRequired: values.flatMap((value) => Object.keys(value[Expression.TypeId].dependencies))
  }) as GroupByResult<P, Values>

// Conditional spreads can leave the entire RETURNING clause or a nested
// projection empty. Never silently execute a write without the requested rows.
const assertReturningFields = (selection: Query.SelectionShape): void => {
  if (Expression.TypeId in selection) throw new Error("returning requires a projection object")
  const fields = Object.values(selection)
  if (!fields.length) throw new Error("returning requires at least one selected expression")
  for (const field of fields) {
    if (!(Expression.TypeId in field)) assertReturningFields(field)
  }
}

export const returning = <const Input extends object>(selection: ReturningSelection<Input>) => {
  const snapshot = selectionMetadata(selection)
  assertReturningFields(snapshot.selection)
  return <P extends Query.Plan.Any>(plan: ReturningInputPlan<P>) => {
    // JS callers can replace a bound projection. Unresolved dependencies
    // and checked write assertions would survive an unsafe replacement.
    if (Object.keys(getAst(plan).select).length && (isPreserved(plan) ||
      selectionMetadata(getAst(plan).select).required.some(name => !(name in plan[RowSet.TypeId].available)))) {
      throw new TypeError("Cannot replace a preserved or unresolved RETURNING projection")
    }
    return updatePlan(plan, {
      ast: { select: snapshot.selection },
      additionalRequired: snapshot.required
    }) as ReturningResult<P, ReturningShape<Input>>
  }
}

const assertStandalone = (value: Expression.Any) => {
  const { kind, dependencies } = value[Expression.TypeId]
  if (kind !== "scalar" || Object.keys(dependencies).length > 0) {
    throw new Error("values and unnest require standalone scalar expressions")
  }
}

// Validate eagerly, even when an INSERT consumes the rows without reading
// their selection. Defer decoder construction until the source is aliased.
const sourceColumn = (values: readonly Expression.Any[], dialect: string) => {
  values.forEach(assertStandalone)
  return { values, promoted: branchDescriptor(values, dialect) }
}

const sourceColumnMetadata = ({ values, promoted }: ReturnType<typeof sourceColumn>): Expression.Any => {
  const representative = values.find(value => value[Expression.TypeId].dbType === promoted) ?? values[0]!
  const states = values.map(value => expressionNode(value).kind === "literal" ? value[Expression.TypeId]
    : { ...value[Expression.TypeId], runtimeSchema: expressionRuntimeSchema(value) })
  return makeExpression({
    ...representative[Expression.TypeId],
    ...sourceType(states, promoted)
  }, (representative as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId])
}

// Bind each source separately so a bare select does not need to resolve source codecs.
type Profile = { readonly dialect: string; readonly numericDb: Expression.DbType.Any }
type ToExpression = (value: any, context?: "source") => Expression.Any

export const makeValues = ({ dialect }: Profile, toExpression: ToExpression) => {
  const normalizeRow = (row: Record<string, unknown>) =>
    Object.fromEntries(sourceFields(row).map(([key, value]) => [key, toExpression(value, "source")]))

  return (rows: readonly [Record<string, any>, ...Record<string, any>[]]) => {
    const [first, ...rest] = rows
    if (first === undefined) throw new Error("values requires at least one row")
    const normalizedRows = [
      normalizeRow(first),
      ...rest.map(normalizeRow)
    ] satisfies readonly [Record<string, Expression.Any>, ...Record<string, Expression.Any>[]]
    const columnNames = Object.keys(normalizedRows[0])
    if (columnNames.length === 0) throw new Error("values rows must project at least one column")
    if (normalizedRows.some((row) => Object.keys(row).length !== columnNames.length ||
      !columnNames.every((name) => Object.hasOwn(row, name)))) {
      throw new Error("values rows must project the same columns")
    }
    const columns = columnNames.map(name =>
      [name, sourceColumn(normalizedRows.map(row => row[name]!), dialect)] as const)
    const source = Object.assign(Object.create(ValuesInputProto), {
      kind: "values",
      dialect,
      rows: normalizedRows
    })
    sourceInputs.set(normalizedRows, rows.slice())
    // Inserts consume the rows directly. Derive result schemas only when the selection is read.
    let selection: Record<string, Expression.Any> | undefined
    return Object.defineProperty(source, "selection", {
      enumerable: true,
      get: () => selection ??= Object.fromEntries(columns.map(([name, column]) => [name, sourceColumnMetadata(column)]))
    })
  }
}

export const makeUnnest = ({ dialect }: Profile, toExpression: ToExpression) =>
  (columns: Record<string, readonly any[]>, alias: string): Query.AnyUnnestSource => {
    const entries = sourceFields(columns)
    const first = entries[0]?.[1]
    if (first === undefined) throw new Error("unnest requires at least one column array")
    if (entries.some(([, values]) => !Array.isArray(values) || values.length === 0)) {
      throw new Error("unnest column arrays must contain at least one value")
    }
    if (entries.some(([, values]) => values.length !== first.length)) {
      throw new Error("unnest column arrays must have the same length")
    }
    // Inserts use raw values for the destination codecs. Keep the same rows
    // as SELECT even when the caller reuses the original buffers.
    const snapshot = Object.fromEntries(entries.map(([name, values]) => {
      const copy = values.slice()
      if (copy.includes(undefined)) throw new Error("unnest column arrays cannot contain undefined")
      return [name, copy]
    }))
    sourceInputs.set(snapshot, [columns])
    const normalizedColumns = Object.fromEntries(Object.entries(snapshot).map(([key, values]) =>
      [key, values.map(value => toExpression(value, "source"))]
    ))
    const selection = Object.fromEntries(Object.entries(normalizedColumns).map(([name, values]) =>
      [name, sourceColumnMetadata(sourceColumn(values, dialect))]
    )) as Record<string, Expression.Any>
    const columnsSelection = makeColumnReferenceSelection(alias, selection)
    return {
      ...columnsSelection,
      kind: "unnest",
      name: alias,
      baseName: alias,
      dialect,
      values: snapshot,
      arrays: normalizedColumns,
      columns: columnsSelection
    }
  }

export const makeGenerateSeries = (
  profile: Profile,
  toNumericExpression: ToExpression
) =>
  (start: any, stop: any, step?: any, alias = "series") => {
    const startExpression = toNumericExpression(start)
    const stopExpression = toNumericExpression(stop)
    const stepExpression = step === undefined ? undefined : toNumericExpression(step)
    if (stepExpression) {
      const node = expressionNode(stepExpression)
      if (node.kind === "literal" && node.value === 0) throw new RangeError("generateSeries step cannot be zero")
    }
    // The range can contain many values. Its result codec is independent of
    // the first argument's literal schema or custom column mapping.
    const columns = makeColumnReferenceSelection(alias, {
      value: makeExpression({
        runtime: undefined,
        dbType: profile.numericDb,
        runtimeSchema: Schema.Number,
        nullability: "never",
        dialect: profile.dialect,
        kind: "scalar",
        dependencies: {}
      }, { kind: "column", tableName: alias, columnName: "value" })
    })
    return {
      ...columns,
      kind: "tableFunction",
      name: alias,
      baseName: alias,
      dialect: profile.dialect,
      functionName: "generate_series",
      args: stepExpression === undefined
        ? [startExpression, stopExpression] as readonly Expression.Any[]
        : [startExpression, stopExpression, stepExpression] as readonly Expression.Any[],
      columns
    }
  }

export const makeSelect = ({ dialect }: Profile) =>
  (selection: Query.SelectionShape = {}) => {
    const snapshot = selectionMetadata(selection, dialect)
    return makeRuntimePlan({
      ...snapshot,
      available: {}
    }, {
      kind: "select",
      select: snapshot.selection
    }, {
      capabilities: "read",
      statement: "select"
    })
  }
