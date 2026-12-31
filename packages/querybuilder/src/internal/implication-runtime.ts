import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import * as Plan from "./row-set.js"
import * as Table from "./table.js"
import type { PredicateFormula } from "./predicate/formula.js"
import {
  assumeFormulaTrue,
  columnPredicateKey,
  contradictsFormula,
  analyzeFormula,
  type RuntimeContext,
  guaranteedSourceNames,
  trueFormula
} from "./predicate/runtime.js"
import type { SourceLike } from "./query/plan.js"
import type { projectionScope, ProjectionScope } from "./projection-model.js"

export interface ImplicationScope {
  readonly assumptions: PredicateFormula
  readonly facts: RuntimeContext
  readonly absentSourceNames: ReadonlySet<string>
  readonly optional: (name: string) => boolean
}

type AstBackedExpression = Expression.Any & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.Any
}

const presentFormulaOfSource = (source: Plan.Source): PredicateFormula =>
  source._presentFormula ?? trueFormula()

// Only the lateral source needs to bring in projection decoding. Its
// dependencies become known when it is joined, not when it is declared.
export const LateralScopeId = Symbol()

const collectPresenceWitnesses = (
  selection: unknown,
  output: Set<string>,
  resolve?: ProjectionScope["source"]
): void => {
  if (typeof selection !== "object" || selection === null) {
    return
  }
  if (Expression.TypeId in selection && ExpressionAst.TypeId in selection) {
    const expression = selection as AstBackedExpression
    const ast = expression[ExpressionAst.TypeId]
    if (ast.kind === "column" && (resolve?.(expression)?.nullability ?? expression[Expression.TypeId].nullability) === "never") {
      output.add(columnPredicateKey(ast.tableName, ast.columnName))
    }
    return
  }
  for (const value of Object.values(selection as Record<string, unknown>)) {
    collectPresenceWitnesses(value, output, resolve)
  }
}

const tableWitnesses = new WeakMap<object, readonly string[]>()

export const presenceWitnessesOfSourceLike = (
  source: SourceLike & { readonly [LateralScopeId]?: typeof projectionScope },
  available: Readonly<Record<string, Plan.Source>>,
  assumptions: PredicateFormula
): readonly string[] => {
  if (typeof source !== "object" || source === null) {
    return []
  }
  if (Table.TypeId in source) {
    const selection = (source as Plan.Any)[Plan.TypeId].selection
    const cached = tableWitnesses.get(selection)
    if (cached) return cached
    const output = new Set<string>()
    collectPresenceWitnesses(selection, output)
    const keys = Object.freeze([...output])
    tableWitnesses.set(selection, keys)
    return keys
  }
  const output = new Set<string>()
  if ("columns" in source) {
    collectPresenceWitnesses(source.columns, output, source[LateralScopeId]?.(available, assumptions).source)
  }
  return [...output]
}

const absentSourceNames = (
  sources: readonly [string, Plan.Source][],
  assumptions: PredicateFormula,
  nullKeys: ReadonlySet<string>
): Set<string> => {
  const absent = new Set<string>()
  for (const [name, source] of sources) {
    if (source.mode === "required") continue
    if (source._presenceWitnesses?.some((key) => nullKeys.has(key)) ||
        contradictsFormula(assumptions, presentFormulaOfSource(source))) {
      absent.add(name)
    }
  }
  let previous = 0
  while (previous !== absent.size) {
    previous = absent.size
    for (const [name, source] of sources) {
      if (absent.has(name)) {
        continue
      }
      for (const dependency of guaranteedSourceNames(presentFormulaOfSource(source))) {
        if (absent.has(dependency)) {
          absent.add(name)
          break
        }
      }
    }
  }
  return absent
}

export const resolveImplicationScope = (
  available: Readonly<Record<string, Plan.Source>>,
  initialAssumptions: PredicateFormula
): ImplicationScope => {
  const sources = Object.entries(available)
  let assumptions = initialAssumptions
  let facts = analyzeFormula(assumptions)
  const required = new Set<string>()
  for (const [name, source] of sources) {
    if (source.mode === "required") required.add(name)
  }
  let applied: Set<string> | undefined
  let absent: Set<string> | undefined

  // Only a new ON condition can change the facts. Reuse the final analysis
  // for nullability, presence and result schema narrowing.
  for (;;) {
    for (const name of facts.sourceNames) required.add(name)
    const previous = assumptions
    for (const name of required) {
      const formula = available[name]?._presentFormula
      if (formula && formula.kind !== "true" && !applied?.has(name) && !absent?.has(name)) {
        assumptions = assumeFormulaTrue(assumptions, formula)
        applied ??= new Set()
        applied.add(name)
      }
    }
    if (previous !== assumptions) facts = analyzeFormula(assumptions)
    absent = absentSourceNames(sources, assumptions, facts.nullKeys)
    if (previous === assumptions) break
  }

  return {
    assumptions,
    facts,
    absentSourceNames: absent,
    optional: name => !required.has(name) && Object.hasOwn(available, name) && available[name]?.mode === "optional"
  }
}
