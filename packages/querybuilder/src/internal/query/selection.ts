import * as Schema from "effect/Schema"
import * as ExpressionAst from "../expression-ast.js"
import { dedupeGroupedExpressions } from "../grouping-key.js"
import type { ReturningInputPlan, ReturningResult, ReturningSelection } from "./dsl-selection-types.js"
import { makeExpression, makeRuntimePlan, getAst, updatePlan, selectionMetadata } from "./plan.js"
import type * as Query from "./plan.js"
import * as Expression from "../scalar.js"

type DslQueryRuntimeContext = {
  readonly profile: {
    readonly dialect: string
    readonly numericDb: Expression.DbType.Any
  }
  readonly ValuesInputProto: object
  readonly normalizeValuesRow: (row: any) => Record<string, Expression.Any>
  readonly normalizeUnnestColumns: (columns: any) => Record<string, readonly Expression.Any[]>
  readonly makeColumnReferenceSelection: (alias: string, selection: Record<string, Expression.Any>) => any
  readonly toDialectNumericExpression: (value: any) => Expression.Any
}

export const groupBy = (...values: readonly Expression.Any[]) =>
  (plan: Query.Plan.Any) => updatePlan(plan, {
    ast: {
      groupBy: dedupeGroupedExpressions([...getAst(plan).groupBy, ...values])
    },
    additionalRequired: values.flatMap((value) => Object.keys(value[Expression.TypeId].dependencies))
  })

export const returning = <const Selection extends Query.SelectionShape>(selection: ReturningSelection<Selection>) =>
  <P extends Query.Plan.Any>(plan: ReturningInputPlan<P>) => {
    const snapshot = selectionMetadata(selection)
    return updatePlan(plan, {
      ast: { select: snapshot.selection },
      additionalRequired: snapshot.required
    }) as ReturningResult<P, Selection>
  }

const assertStandalone = (value: Expression.Any) => {
  const { kind, dependencies } = value[Expression.TypeId]
  if (kind !== "scalar" || Object.keys(dependencies).length > 0) {
    throw new Error("values and unnest require standalone scalar expressions")
  }
}

const sourceColumnMetadata = (values: readonly Expression.Any[]): Expression.Any => {
  const firstNonNull = values.find((value) => value[Expression.TypeId].nullability !== "always")
  const representative = firstNonNull ?? values[0]!
  const isAlwaysNull = firstNonNull === undefined
  const isNullable = values.some((value) => value[Expression.TypeId].nullability !== "never")
  const schemas = new Set(values.filter((value) => value[Expression.TypeId].nullability !== "always")
    .map((value) => value[Expression.TypeId].runtimeSchema))
  const schemaUnion = schemas.has(undefined) ? [] : [...schemas] as Schema.Top[]
  return makeExpression({
    ...representative[Expression.TypeId],
    runtimeSchema: schemaUnion.length > 1 ? Schema.Union(schemaUnion) : schemaUnion[0],
    nullability: isAlwaysNull ? "always" : isNullable ? "maybe" : "never"
  }, (representative as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId])
}

export const makeDslQueryRuntime = (ctx: DslQueryRuntimeContext) => {
  const values = (rows: readonly [Record<string, any>, ...Record<string, any>[]]) => {
    const [first, ...rest] = rows
    if (first === undefined) throw new Error("values requires at least one row")
    const normalizedRows = [
      ctx.normalizeValuesRow(first),
      ...rest.map((row) => ctx.normalizeValuesRow(row))
    ] satisfies readonly [Record<string, Expression.Any>, ...Record<string, Expression.Any>[]]
    const columnNames = Object.keys(normalizedRows[0])
    if (columnNames.length === 0) throw new Error("values rows must project at least one column")
    if (normalizedRows.some((row) => Object.keys(row).length !== columnNames.length ||
      !columnNames.every((name) => Object.hasOwn(row, name)))) {
      throw new Error("values rows must project the same columns")
    }
    for (const row of normalizedRows) for (const name of columnNames) assertStandalone(row[name]!)
    const source = Object.assign(Object.create(ctx.ValuesInputProto), {
      kind: "values",
      dialect: ctx.profile.dialect,
      rows: normalizedRows
    })
    // Inserts consume the rows directly. Derive result schemas only when the selection is read.
    let selection: Record<string, Expression.Any> | undefined
    return Object.defineProperty(source, "selection", {
      enumerable: true,
      get: () => selection ??= Object.fromEntries(columnNames.map((name) => [
        name, sourceColumnMetadata(normalizedRows.map((row) => row[name]!))
      ]))
    })
  }

  const unnest = (columns: Record<string, readonly any[]>, alias: string) => {
    const columnValues = Object.values(columns)
    const first = columnValues[0]
    if (first === undefined) throw new Error("unnest requires at least one column array")
    if (columnValues.some((values) => !Array.isArray(values) || values.length === 0)) {
      throw new Error("unnest column arrays must contain at least one value")
    }
    if (columnValues.some((values) => values.length !== first.length)) {
      throw new Error("unnest column arrays must have the same length")
    }
    const normalizedColumns = ctx.normalizeUnnestColumns(columns)
    for (const column of Object.values(normalizedColumns)) column.forEach(assertStandalone)
    const columnNames = Object.keys(normalizedColumns)
    const selection = Object.fromEntries(
      columnNames.map((columnName) => [columnName, sourceColumnMetadata(normalizedColumns[columnName]!)])
    ) as Record<string, Expression.Any>
    const columnsSelection = ctx.makeColumnReferenceSelection(alias, selection)
    return {
      ...columnsSelection,
      kind: "unnest",
      name: alias,
      baseName: alias,
      dialect: ctx.profile.dialect,
      values: columns,
      arrays: normalizedColumns,
      columns: columnsSelection
    }
  }

  const generateSeries = (start: any, stop: any, step?: any, alias = "series") => {
    const startExpression = ctx.toDialectNumericExpression(start)
    const stopExpression = ctx.toDialectNumericExpression(stop)
    const stepExpression = step === undefined ? undefined : ctx.toDialectNumericExpression(step)
    // The range can contain many values. Its result codec is independent of
    // the first argument's literal schema or custom column mapping.
    const columns = ctx.makeColumnReferenceSelection(alias, {
      value: makeExpression({
        runtime: undefined,
        dbType: ctx.profile.numericDb,
        runtimeSchema: Schema.Number,
        nullability: "never",
        dialect: ctx.profile.dialect,
        kind: "scalar",
        dependencies: {}
      }, { kind: "column", tableName: alias, columnName: "value" })
    })
    return {
      ...columns,
      kind: "tableFunction",
      name: alias,
      baseName: alias,
      dialect: ctx.profile.dialect,
      functionName: "generate_series",
      args: stepExpression === undefined
        ? [startExpression, stopExpression] as readonly Expression.Any[]
        : [startExpression, stopExpression, stepExpression] as readonly Expression.Any[],
      columns
    }
  }

  const select = (selection: any = {}) => {
    const snapshot = selectionMetadata(selection, ctx.profile.dialect)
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

  return {
    values,
    unnest,
    generateSeries,
    select
  }
}
