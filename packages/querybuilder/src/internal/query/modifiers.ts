import * as Table from "../table-state.js"
import { assumeFormulaTrue, columnPredicateKey, hidePredicateKeys, formulaOfExpression as formulaOfExpressionRuntime, trueFormula } from "../predicate/runtime.js"
import type * as Query from "./plan.js"
import type * as QueryAst from "./ast.js"
import { concreteDialect, makeRuntimePlan, getAst, getQueryState, currentRequiredList } from "./plan.js"
import * as Expression from "../scalar.js"
import * as Plan from "../row-set.js"
import { setLayout } from "./set-operation.js"

type DslPlanRuntimeContext = {
  readonly profile: {
    readonly dialect: string
  }
  readonly toDialectExpression: (value: any) => Expression.Any
  readonly toDialectNumericExpression: (value: any) => Expression.Any
  readonly extractRequiredFromDialectInputRuntime: (value: any) => readonly string[]
  readonly extractRequiredFromDialectNumericInputRuntime: (value: any) => readonly string[]
  readonly sourceDetails: (source: any) => { readonly sourceName: string; readonly sourceBaseName: string }
  readonly presenceWitnessesOfSourceLike: typeof import("../implication-runtime.js").presenceWitnessesOfSourceLike
  readonly attachInsertSource: (plan: any, source: any) => any
}

type LockMode = "update" | "share" | "lowPriority" | "ignore" | "quick"

export const renderSelectLockMode = (mode: LockMode): string =>
  mode === "update" ? "for update" : "for share"

export const renderMysqlMutationLockMode = (
  mode: LockMode,
  _statement: "update" | "delete"
): string => {
  if (mode === "lowPriority") {
    return " low_priority"
  }
  return mode === "ignore" ? " ignore" : " quick"
}

const outstandingSources = (required: unknown, available: object, added: readonly string[]) =>
  [...new Set([...currentRequiredList(required), ...added])].filter(name => !Object.hasOwn(available, name))

// UPDATE predicates see the old row. Remove evidence at its source so
// neither a later WHERE nor an ON clause can restore it for RETURNING.
const resultPredicate = (ast: QueryAst.Ast<unknown, string, QueryAst.QueryStatement>, value: Expression.Any) => {
  const formula = formulaOfExpressionRuntime(value)
  if (ast.kind !== "update") return formula
  const changed = new Set<string>()
  for (const { tableName, source } of ast.targets ?? []) {
    for (const assignment of ast.set ?? []) {
      if (!assignment.tableName || assignment.tableName === tableName) {
        changed.add(columnPredicateKey(tableName, assignment.columnName))
      }
    }
    const fields = (source as Table.AnyTable)[Table.TypeId].fields
    for (const name of Object.keys(fields)) {
      if (fields[name]!.metadata.generated) changed.add(columnPredicateKey(tableName, name))
    }
  }
  return hidePredicateKeys(formula, key => changed.has(key) ||
    (key.includes("#json:") && Array.from(changed).some(root => key.startsWith(root + "#json:"))))
}

const makeFilter = (kind: "where" | "having", toExpression: (value: Query.PredicateInput) => Expression.Any) =>
  (predicate: Query.PredicateInput) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const predicateExpression = toExpression(predicate)
      const predicateRequired = Object.keys(predicateExpression[Expression.TypeId].dependencies)
      return makeRuntimePlan({
        selection: current.selection,
        required: outstandingSources(current.required, current.available, predicateRequired),
        available: current.available,
        dialect: concreteDialect(current.dialect, predicateExpression[Expression.TypeId].dialect)
      }, {
        ...currentAst,
        [kind]: [...currentAst[kind], { kind, predicate: predicateExpression }]
      }, {
        ...currentQuery,
        assumptions: assumeFormulaTrue(
          currentQuery.assumptions,
          kind === "where" ? resultPredicate(currentAst, predicateExpression) : formulaOfExpressionRuntime(predicateExpression)
        )
      })
    }

export const makeWhere = (toExpression: (value: Query.PredicateInput) => Expression.Any) =>
  makeFilter("where", toExpression)

const sourceRequiredList = (source: any): readonly string[] =>
  typeof source === "object" && source !== null && source.kind === "lateral"
    ? currentRequiredList(source.required)
    : source?.kind === "tableFunction"
      ? source.args.flatMap((arg: Expression.Any) => Object.keys(arg[Expression.TypeId].dependencies)) : []

// SELECT, UPDATE and INSERT share the same public FROM operation. Keep
// its standalone builder independent of joins, set operators and paging.
export const makeFrom = (ctx: DslPlanRuntimeContext) =>
  (source: any) => (plan: any) => {
    const current = plan[Plan.TypeId]
    const ast = getAst(plan)
    const query = getQueryState(plan)
    if (query.statement === "insert") return ctx.attachInsertSource(plan, source)

    const { sourceName, sourceBaseName } = ctx.sourceDetails(source)
    const witnesses = ctx.presenceWitnessesOfSourceLike(source, current.available, query.assumptions)
    const required = sourceRequiredList(source)
    const select = query.statement === "select"
    if (!select && query.statement !== "update") return plan
    if (select && ast.from) throw new Error("SELECT accepts only one FROM source. Use a join for additional sources.")
    const available = {
      ...(select ? {} : current.available),
      [sourceName]: {
        name: sourceName,
        mode: "required" as const,
        baseName: sourceBaseName,
        _presentFormula: trueFormula(),
        _presenceWitnesses: witnesses
      }
    }
    const clause = { kind: "from" as const, tableName: sourceName, baseTableName: sourceBaseName, source }
    return makeRuntimePlan({
      selection: current.selection,
      required: outstandingSources(current.required, available, required),
      available,
      dialect: concreteDialect(current.dialect, source[Plan.TypeId]?.dialect ?? source.dialect)
    }, select ? { ...ast, from: clause } : {
      ...ast, fromSources: [...ast.fromSources ?? [], clause]
    }, query)
  }

export const makeOrderBy = (ctx: DslPlanRuntimeContext) =>
  (value: any, direction: "asc" | "desc" = "asc") =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const expression = ctx.toDialectExpression(value)
      const required = ctx.extractRequiredFromDialectInputRuntime(value)
      return makeRuntimePlan({
        selection: current.selection,
        required: outstandingSources(current.required, current.available, required),
        available: current.available,
        dialect: concreteDialect(current.dialect, expression[Expression.TypeId].dialect)
      }, {
        ...currentAst,
        orderBy: [...currentAst.orderBy, {
          kind: "orderBy",
          value: expression,
          direction
        }]
      }, currentQuery)
    }

export const makeDslPlanRuntime = (ctx: DslPlanRuntimeContext) => {
  const buildSetOperation = (kind: QueryAst.SetOperatorKind, all: boolean, left: any, right: any) => {
    const leftState = left[Plan.TypeId]
    const leftAst = getAst(left)
    const dialect = concreteDialect(leftState.dialect, right[Plan.TypeId].dialect)
    const layout = setLayout(left, right, dialect === "standard" ? ctx.profile.dialect : dialect)
    // SQL INTERSECT binds tighter than UNION and EXCEPT on PostgreSQL and
    // MySQL. Keep the left plan grouped if flattening would regroup its rows.
    // An all-NULL compound resolves to text on PostgreSQL. Keep the
    // boundary so its output can be cast when a later arm supplies a type.
    const resolvedNull = leftAst.setOperations?.at(-1)?.types.some((db, i) =>
      db.family === "null" && layout.types[i]!.family !== "null")
    const flattenLeft = leftAst.kind === "set" && !leftAst.effectCtes?.length && !resolvedNull &&
      !(kind === "intersect" && leftAst.setOperations?.some(op => op.kind !== "intersect"))
    return makeRuntimePlan({
      selection: leftState.selection,
      required: undefined,
      available: {},
      dialect
    }, {
      kind: "set",
      select: leftState.selection,
      setBase: flattenLeft ? leftAst.setBase : left,
      setOperations: [
        ...(flattenLeft ? leftAst.setOperations ?? [] : []),
        {
          kind,
          all,
          query: right,
          ...layout
        }
      ]
    }, {
      statement: "set"
    })
  }

  const join = (kind: QueryAst.JoinKind, table: any, on: any) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      const currentQuery = getQueryState(plan)
      const onExpression = kind === "cross" ? undefined : ctx.toDialectExpression(on)
      const onFormula = onExpression ? resultPredicate(currentAst, onExpression) : trueFormula()
      const { sourceName, sourceBaseName } = ctx.sourceDetails(table)
      const presenceWitnesses = ctx.presenceWitnessesOfSourceLike(table, current.available, currentQuery.assumptions)
      const sourceRequired = sourceRequiredList(table)
      if ((kind === "right" || kind === "full") && sourceRequired.some(name => Object.hasOwn(current.available, name))) {
        throw new TypeError("A RIGHT or FULL JOIN source cannot depend on its left side")
      }
      const baseAvailable = (kind === "right" || kind === "full"
        ? Object.fromEntries(
          Object.entries(current.available as Record<string, any>).map(([name, source]) => [name, { ...source, mode: "optional" }])
        )
        : current.available) as Record<string, any>
      const nextAvailable = {
        ...baseAvailable,
        [sourceName]: {
          name: sourceName,
          mode: (kind === "left" || kind === "full") ? "optional" : "required",
          baseName: sourceBaseName,
          _presentFormula: (kind === "inner" || kind === "left") ? onFormula : trueFormula(),
          _presenceWitnesses: presenceWitnesses
        }
      }
      return makeRuntimePlan({
        selection: current.selection,
        required: outstandingSources(current.required, nextAvailable, [...sourceRequired, ...Object.keys(onExpression?.[Expression.TypeId].dependencies ?? {})]),
        available: nextAvailable,
        dialect: concreteDialect(current.dialect, table[Plan.TypeId]?.dialect ?? table.dialect, onExpression?.[Expression.TypeId].dialect)
      }, {
        ...currentAst,
        joins: [...currentAst.joins, {
          kind,
          tableName: sourceName,
          baseTableName: sourceBaseName,
          source: table,
          ...(onExpression && { on: onExpression })
        }]
      }, {
        ...currentQuery,
        assumptions: kind === "inner"
          ? assumeFormulaTrue(currentQuery.assumptions, onFormula)
          : kind === "right" || kind === "full"
            ? [...currentAst.where, ...currentAst.having].reduce(
                (prior, clause) => assumeFormulaTrue(prior, resultPredicate(currentAst, clause.predicate)),
                trueFormula() as ReturnType<typeof resultPredicate>
              )
            : currentQuery.assumptions
      })
    }

  const lock = (mode: LockMode, options: { readonly nowait?: boolean; readonly skipLocked?: boolean } = {}) =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      if (currentAst.lock) throw new TypeError("LOCK has already been specified")
      const currentQuery = getQueryState(plan)
      return makeRuntimePlan({ ...current }, {
        ...currentAst,
        lock: {
          kind: "lock",
          mode,
          nowait: options.nowait ?? false,
          skipLocked: options.skipLocked ?? false
        }
      }, currentQuery)
    }

  const distinct = () =>
    (plan: any) => {
      const current = plan[Plan.TypeId]
      const currentAst = getAst(plan)
      if (currentAst.distinct) throw new TypeError("DISTINCT has already been specified")
      const currentQuery = getQueryState(plan)
      return makeRuntimePlan({ ...current }, {
        ...currentAst,
        distinct: true
      }, currentQuery)
    }

  const page = (clause: "limit" | "offset") => (value: any) => (plan: any) => {
    const current = plan[Plan.TypeId]
    const ast = getAst(plan)
    if (ast[clause]) throw new TypeError(`${clause.toUpperCase()} has already been specified`)
    const expression = ctx.toDialectNumericExpression(value)
    const required = ctx.extractRequiredFromDialectNumericInputRuntime(value)
    return makeRuntimePlan({
      ...current,
      required: outstandingSources(current.required, current.available, required),
      dialect: concreteDialect(current.dialect, expression[Expression.TypeId].dialect)
    }, { ...ast, [clause]: expression }, getQueryState(plan))
  }

  return {
    buildSetOperation,
    from: makeFrom(ctx),
    having: makeFilter("having", ctx.toDialectExpression),
    crossJoin: (table: any) => join("cross", table, undefined),
    join,
    orderBy: makeOrderBy(ctx),
    lock,
    distinct,
    limit: page("limit"),
    offset: page("offset")
  }
}
