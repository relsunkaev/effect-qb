import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import type { PredicateAtom } from "./atom.js"
import type {
  LiteralSetAtom,
  UnknownAtom
} from "./atom.js"
import type {
  AllFormula,
  AnyFormula,
  AtomFormula,
  FalseFormula,
  NotFormula,
  PredicateFormula,
  TrueFormula
} from "./formula.js"

export interface RuntimeContext {
  readonly nonNullKeys: ReadonlySet<string>
  readonly nullKeys: ReadonlySet<string>
  readonly eqLiterals: ReadonlyMap<string, string>
  readonly neqLiterals: ReadonlyMap<string, ReadonlySet<string>>
  readonly literalSets: ReadonlyMap<string, ReadonlySet<string>>
  readonly sourceNames: ReadonlySet<string>
  readonly contradiction: boolean
  readonly unknown: boolean
}

type MutableContext = {
  nonNullKeys: Set<string>
  nullKeys: Set<string>
  eqLiterals: Map<string, string>
  neqLiterals: Map<string, Set<string>>
  literalSets: Map<string, Set<string>>
  sourceNames: Set<string>
  contradiction: boolean
  unknown: boolean
}

type Frame = {
  readonly formula: PredicateFormula
  readonly negated: boolean
}

type AstBackedExpression = Expression.Any & {
  readonly [ExpressionAst.TypeId]: ExpressionAst.Any
}

export const trueFormula = (): TrueFormula => ({ kind: "true" })
export const falseFormula = (): FalseFormula => ({ kind: "false" })
export const atomFormula = <Atom extends PredicateAtom>(atom: Atom): AtomFormula<Atom> => ({ kind: "atom", atom })
export const allFormula = (items: readonly PredicateFormula[]): PredicateFormula =>
  normalizeFormula({ kind: "all", items } satisfies AllFormula<readonly PredicateFormula[]>)
export const anyFormula = (items: readonly PredicateFormula[]): PredicateFormula =>
  normalizeFormula({ kind: "any", items } satisfies AnyFormula<readonly PredicateFormula[]>)
export const notFormula = (item: PredicateFormula): PredicateFormula =>
  normalizeFormula({ kind: "not", item } satisfies NotFormula<PredicateFormula>)

export const andFormula = (left: PredicateFormula, right: PredicateFormula): PredicateFormula =>
  allFormula([left, right])

export const orFormula = (left: PredicateFormula, right: PredicateFormula): PredicateFormula =>
  anyFormula([left, right])

const unknownTag = <Tag extends string>(tag: Tag): AtomFormula<UnknownAtom<Tag>> =>
  atomFormula({ kind: "unknown", tag })

const makeContext = (from?: MutableContext): MutableContext => ({
  nonNullKeys: new Set(from?.nonNullKeys),
  nullKeys: new Set(from?.nullKeys),
  eqLiterals: new Map(from?.eqLiterals),
  // Exclusions are extended in place. Allowed sets are always replaced.
  neqLiterals: new Map(from && Array.from(from.neqLiterals, ([key, values]) => [key, new Set(values)] as const)),
  literalSets: new Map(from?.literalSets),
  sourceNames: new Set(from?.sourceNames),
  contradiction: from?.contradiction ?? false,
  unknown: from?.unknown ?? false
})

export const columnPredicateKey = (tableName: string, columnName: string): string =>
  JSON.stringify([tableName, columnName])

export const sourceNameOfKey = (key: string): string => {
  const separator = key.indexOf("#json:")
  try {
    const parts: unknown = JSON.parse(separator === -1 ? key : key.slice(0, separator))
    if (Array.isArray(parts) && parts.length === 2 && typeof parts[0] === "string" && typeof parts[1] === "string") {
      return parts[0]
    }
  } catch {
    // Also accept dotted keys.
  }
  return key.split(".", 1)[0] ?? key
}

// A correlated SELECT can reuse an outer alias. Replace facts about that
// binding with unknown (including under NOT), leaving other aliases intact.
export const hideBindings = (formula: PredicateFormula, local: object): PredicateFormula => {
  return hidePredicateKeys(formula, key => Object.hasOwn(local, sourceNameOfKey(key)))
}

export const hidePredicateKeys = (formula: PredicateFormula, hidden: (key: string) => boolean): PredicateFormula => {
  if ("items" in formula) return { ...formula, items: formula.items.map(item => hidePredicateKeys(item, hidden)) }
  if ("item" in formula) return { ...formula, item: hidePredicateKeys(formula.item, hidden) }
  if (formula.kind !== "atom") return formula
  const { atom } = formula
  const hide = "key" in atom ? hidden(atom.key) : "keys" in atom ? atom.keys.some(hidden)
    : "left" in atom && (hidden(atom.left) || hidden(atom.right))
  return hide ? unknownTag("shadow") : formula
}

const addNonNull = (context: MutableContext, key: string): void => {
  context.sourceNames.add(sourceNameOfKey(key))
  if (context.nullKeys.has(key)) {
    context.contradiction = true
  }
  context.nonNullKeys.add(key)
}

const addNull = (context: MutableContext, key: string): void => {
  if (context.nonNullKeys.has(key)) {
    context.contradiction = true
  }
  context.nullKeys.add(key)
}

const addEqLiteral = (context: MutableContext, key: string, value: string): void => {
  addNonNull(context, key)
  const existing = context.eqLiterals.get(key)
  if ((existing !== undefined && existing !== value) ||
      context.neqLiterals.get(key)?.has(value) ||
      context.literalSets.get(key)?.has(value) === false) {
    context.contradiction = true
  }
  context.eqLiterals.set(key, value)
  context.literalSets.set(key, new Set([value]))
}

const addNeqLiteral = (context: MutableContext, key: string, value: string): void => {
  addNonNull(context, key)
  if (context.eqLiterals.get(key) === value) {
    context.contradiction = true
  }
  const values = context.neqLiterals.get(key) ?? new Set<string>()
  values.add(value)
  context.neqLiterals.set(key, values)
}

const addLiteralSet = (context: MutableContext, key: string, values: Set<string>): void => {
  addNonNull(context, key)
  const existingEq = context.eqLiterals.get(key)
  if (existingEq !== undefined && !values.has(existingEq)) {
    context.contradiction = true
  }
  const existing = context.literalSets.get(key)
  const allowed = existing ? intersect(existing, values) : values
  context.literalSets.set(key, allowed)
  if (!allowed.size) context.contradiction = true
}

const applyAtom = (context: MutableContext, atom: PredicateAtom, negated: boolean): void => {
  switch (atom.kind) {
    case "is-null":
    case "is-not-null":
      if ((atom.kind === "is-null") !== negated) addNull(context, atom.key)
      else addNonNull(context, atom.key)
      return
    case "eq-literal":
    case "neq-literal":
      if ((atom.kind === "eq-literal") !== negated) addEqLiteral(context, atom.key, atom.value)
      else addNeqLiteral(context, atom.key, atom.value)
      return
    case "literal-set":
      if (negated) addNonNull(context, atom.key)
      else addLiteralSet(context, atom.key, new Set(atom.values))
      return
    case "eq-column": {
      const { left, right } = atom
      // Both equality and inequality reject NULL. Only equality propagates literals.
      const known = negated ? undefined : context.eqLiterals
      const a = known?.get(left)
      const b = known?.get(right)
      if (a === undefined) {
        if (b !== undefined) return addEqLiteral(context, left, b)
        addNonNull(context, left)
        addNonNull(context, right)
      } else if (b === undefined) {
        addEqLiteral(context, right, a)
      } else if (a !== b) {
        context.contradiction = true
      }
      return
    }
    case "strict-comparison":
      for (const key of atom.keys) addNonNull(context, key)
      return
    case "unknown":
      context.unknown = true
  }
}

const intersect = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  new Set([...left].filter(value => right.has(value)))

const union = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  new Set([...left, ...right])

const mergeLiteralSets = (
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>,
  merge: typeof intersect
): Map<string, Set<string>> => {
  const result = new Map<string, Set<string>>()
  for (const [key, leftValues] of left) {
    const rightValues = right.get(key)
    if (!rightValues) continue
    const values = merge(leftValues, rightValues)
    if (values.size) result.set(key, values)
  }
  return result
}

// At a disjunction, keep only facts guaranteed by both viable branches.
// Allowed values accumulate, while excluded values must agree.
const intersectContexts = (left: MutableContext, right: MutableContext): MutableContext => ({
  nonNullKeys: intersect(left.nonNullKeys, right.nonNullKeys),
  nullKeys: intersect(left.nullKeys, right.nullKeys),
  eqLiterals: new Map([...left.eqLiterals].filter(([key, value]) => right.eqLiterals.get(key) === value)),
  neqLiterals: mergeLiteralSets(left.neqLiterals, right.neqLiterals, intersect),
  literalSets: mergeLiteralSets(left.literalSets, right.literalSets, union),
  sourceNames: intersect(left.sourceNames, right.sourceNames),
  contradiction: false,
  unknown: left.unknown || right.unknown
})

const analyzeBranchSet = (
  context: MutableContext,
  items: readonly PredicateFormula[],
  negated: boolean
): MutableContext => {
  let current: MutableContext | undefined
  for (const item of items) {
    const branch = analyzeStack(makeContext(context), [{ formula: item, negated }])
    if (branch.contradiction) continue
    current = current === undefined ? branch : intersectContexts(current, branch)
  }
  if (current) return current
  context.contradiction = true
  return context
}

const analyzeStack = (context: MutableContext, stack: Frame[]): MutableContext => {
  while (stack.length && !context.contradiction) {
    const { formula, negated } = stack.pop()!
    switch (formula.kind) {
      case "true":
      case "false":
        context.contradiction = (formula.kind === "false") !== negated
        break
      case "atom":
        applyAtom(context, formula.atom, negated)
        break
      case "not":
        stack.push({ formula: formula.item, negated: !negated })
        break
      case "all":
      case "any":
        // Negation swaps conjunction and disjunction and negates each operand.
        if ((formula.kind === "any") !== negated) {
          context = analyzeBranchSet(context, formula.items, negated)
        } else {
          for (let i = formula.items.length - 1; i >= 0; i--) {
            stack.push({ formula: formula.items[i]!, negated })
          }
        }
        break
    }
  }
  return context
}

export const analyzeFormula = (formula: PredicateFormula): RuntimeContext =>
  analyzeStack(makeContext(), [{ formula, negated: false }])

const astOf = (value: Expression.Any): ExpressionAst.Any =>
  (value as AstBackedExpression)[ExpressionAst.TypeId]

const columnKeys = new WeakMap<ExpressionAst.ColumnNode, string>()

const columnKey = (ast: ExpressionAst.ColumnNode): string => {
  let key = columnKeys.get(ast)
  if (key === undefined) {
    key = columnPredicateKey(ast.tableName, ast.columnName)
    columnKeys.set(ast, key)
  }
  return key
}

export const predicateKeyOfExpression = (value: Expression.Any): string | undefined => {
  const ast = astOf(value)
  switch (ast.kind) {
    case "column":
      return columnKey(ast)
    case "collate":
      return predicateKeyOfExpression(ast.value)
    case "cast": {
      const source = ast.value[Expression.TypeId].dbType
      if (source.dialect === ast.target.dialect && source.kind === ast.target.kind) return predicateKeyOfExpression(ast.value)
      return
    }
    case "jsonGetText":
    case "jsonPathText":
    case "jsonAccessText":
    case "jsonTraverseText": {
      const { base, segments } = ast as ExpressionAst.JsonAccessNode
      if (!segments.length || segments.length > 8) return
      const path: string[] = []
      for (const segment of segments) {
        if (typeof segment !== "object" || segment?.kind !== "key") return
        path.push(segment.key.replaceAll("\\", "\\\\").replaceAll(".", "\\."))
      }
      const column = astOf(base)
      if (column.kind === "column") return `${columnKey(column)}#json:${path.join(".")}`
    }
  }
}

export const valueKeyOfLiteral = (value: unknown): string => {
  const type = typeof value
  if (type === "string" || type === "number" || type === "boolean") return `${type}:${value}`
  if (value === null) {
    return "null"
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error("Expected a valid Date value")
    }
    return `date:${value.toISOString()}`
  }
  return "unknown"
}

// Both TRUE and FALSE of a strict comparison require non-null operands.
// Non-null operands alone never prove a particular comparison.
const strictComparison = (left: Expression.Any, right: Expression.Any): PredicateFormula =>
  atomFormula({
    kind: "strict-comparison",
    keys: [predicateKeyOfExpression(left), predicateKeyOfExpression(right)].filter(key => key !== undefined)
  })

const exactStringEquality = (source: Expression.Any): boolean => {
  const ast = astOf(source)
  if (ast.kind === "collate") return false
  if (ast.kind === "cast") return exactStringEquality(ast.value)
  const base = "base" in ast && "segments" in ast ? ast.base ?? source : source
  return base[Expression.TypeId].dbType.exactStringEquality === true
}

const formulaOfEq = (left: Expression.Any, right: Expression.Any, nullSafe = false): PredicateFormula => {
  const leftKey = predicateKeyOfExpression(left)
  const rightKey = predicateKeyOfExpression(right)
  const a = astOf(left)
  const b = astOf(right)

  if (a.kind === "literal" && b.kind === "literal") {
    if (!nullSafe && (a.value === null || b.value === null)) return unknownTag("eq:null")
    const value = valueKeyOfLiteral(a.value)
    if (value === "unknown") return unknownTag("eq:unsupported")
    if (value === valueKeyOfLiteral(b.value)) return trueFormula()
    return typeof a.value === "string" && typeof b.value === "string" ? unknownTag("eq:collation") : falseFormula()
  }
  if (leftKey !== undefined && rightKey !== undefined) {
    return nullSafe
      ? unknownTag("isNotDistinctFrom:columns")
      : atomFormula({ kind: "eq-column", left: leftKey, right: rightKey })
  }

  const key = leftKey ?? rightKey
  const literal = leftKey === undefined ? a : b
  if (key === undefined || literal.kind !== "literal") {
    return nullSafe ? unknownTag("isNotDistinctFrom:unsupported") : strictComparison(left, right)
  }
  if (literal.value === null) {
    // SQL equality with NULL is UNKNOWN, even when the predicate is negated.
    return nullSafe ? atomFormula({ kind: "is-null", key }) : unknownTag("eq:null")
  }
  const equal = typeof literal.value === "string" && !exactStringEquality(leftKey === undefined ? right : left)
    ? atomFormula({ kind: "strict-comparison", keys: [key] })
    : atomFormula({ kind: "eq-literal", key, value: valueKeyOfLiteral(literal.value) })
  // Unlike ordinary equality, a negated null-safe comparison can match SQL NULL.
  return nullSafe ? andFormula(atomFormula({ kind: "is-not-null", key }), equal) : equal
}

export const normalizeFormula = (formula: PredicateFormula): PredicateFormula => {
  switch (formula.kind) {
    case "all":
    case "any": {
      const all = formula.kind === "all"
      const identity = all ? "true" : "false"
      const items: PredicateFormula[] = []
      for (const item of formula.items) {
        const normalized = normalizeFormula(item)
        if (normalized.kind === identity) continue
        if (normalized.kind === "true" || normalized.kind === "false") return all ? falseFormula() : trueFormula()
        if (normalized.kind === formula.kind) items.push(...normalized.items)
        else items.push(normalized)
      }
      if (!items.length) return all ? trueFormula() : falseFormula()
      return items.length === 1 ? items[0]! : { kind: formula.kind, items }
    }
    case "not": {
      const item = normalizeFormula(formula.item)
      if (item.kind === "true") {
        return falseFormula()
      }
      if (item.kind === "false") {
        return trueFormula()
      }
      return { kind: "not", item }
    }
    default:
      return formula
  }
}

export const nullTestFormula = (kind: "isNull" | "isNotNull", input: Expression.Any) => {
  const key = predicateKeyOfExpression(input)
  return key === undefined
    ? unknownTag(`${kind}:unsupported`)
    : atomFormula({ kind: kind === "isNull" ? "is-null" : "is-not-null", key })
}

export const formulaOfExpression = (value: Expression.Any): PredicateFormula => {
  const ast = astOf(value)
  switch (ast.kind) {
    case "literal":
      if (ast.value === true) {
        return trueFormula()
      }
      if (ast.value === false) {
        return falseFormula()
      }
      return unknownTag("literal:non-boolean")
    case "isNull":
    case "isNotNull":
      return nullTestFormula(ast.kind, ast.value)
    case "not":
      return notFormula(formulaOfExpression(ast.value))
    case "eq":
      return formulaOfEq(ast.left, ast.right)
    case "neq":
      return notFormula(formulaOfEq(ast.left, ast.right))
    case "isNotDistinctFrom":
      return formulaOfEq(ast.left, ast.right, true)
    case "isDistinctFrom":
      return notFormula(formulaOfEq(ast.left, ast.right, true))
    case "and":
      return allFormula(ast.values.map(formulaOfExpression))
    case "or":
      return anyFormula(ast.values.map(formulaOfExpression))
    case "in": {
      const [left, ...rest] = ast.values
      if (left === undefined) {
        return falseFormula()
      }
      const key = predicateKeyOfExpression(left)
      const literalValues = rest.map((entry: Expression.Any) => {
        const entryAst = astOf(entry)
        return entryAst.kind === "literal" && entryAst.value !== null ? valueKeyOfLiteral(entryAst.value) : undefined
      })
      if (key !== undefined && literalValues.every((entry): entry is string => entry !== undefined)) {
        return !exactStringEquality(left) && literalValues.some(key => key.startsWith("string:"))
          ? atomFormula({ kind: "strict-comparison", keys: [key] })
          : atomFormula<LiteralSetAtom<string, string>>({ kind: "literal-set", key, values: literalValues })
      }
      return anyFormula(rest.map((value: Expression.Any) => formulaOfEq(left, value)))
    }
    case "notIn": {
      const [left, ...rest] = ast.values
      return left === undefined
        ? trueFormula()
        : allFormula(rest.map((value: Expression.Any) => notFormula(formulaOfEq(left, value))))
    }
    case "between": {
      // NOT BETWEEN can match even if one bound is NULL.
      const [value, lower, upper] = ast.values
      return value && lower && upper
        ? andFormula(strictComparison(value, lower), strictComparison(value, upper))
        : unknownTag("variadic:between")
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte":
    case "like":
    case "ilike":
    case "contains":
    case "containedBy":
    case "overlaps":
      return strictComparison(ast.left, ast.right)
    default:
      return unknownTag(`expr:${ast.kind}`)
  }
}

export const formulaOfPredicate = (value: Expression.Any | boolean): PredicateFormula =>
  value === true
    ? trueFormula()
    : value === false
      ? falseFormula()
      : formulaOfExpression(value)

export const assumeFormulaTrue = (assumptions: PredicateFormula, formula: PredicateFormula): PredicateFormula =>
  assumptions.kind === "true" ? formula : andFormula(assumptions, formula)

export const assumeFormulaFalse = (assumptions: PredicateFormula, formula: PredicateFormula): PredicateFormula =>
  assumeFormulaTrue(assumptions, notFormula(formula))

export const contradictsFormula = (assumptions: PredicateFormula, formula: PredicateFormula): boolean =>
  analyzeFormula(assumeFormulaTrue(assumptions, formula)).contradiction

export const impliesFormula = (assumptions: PredicateFormula, formula: PredicateFormula): boolean =>
  analyzeFormula(assumeFormulaFalse(assumptions, formula)).contradiction

export const guaranteedSourceNames = (assumptions: PredicateFormula): ReadonlySet<string> =>
  analyzeFormula(assumptions).sourceNames

/** Reachable CASE outputs and the facts in scope when that output is selected. */
export const caseResults = (
  ast: ExpressionAst.CaseNode,
  assumptions: PredicateFormula,
  nullabilityOf: (value: Expression.Any) => Expression.Nullability
) => {
  const results: Array<{ readonly expression: Expression.Any; readonly assumptions: PredicateFormula }> = []
  for (const branch of ast.branches) {
    const when = formulaOfExpression(branch.when)
    if (contradictsFormula(assumptions, when)) continue
    results.push({ expression: branch.then, assumptions: assumeFormulaTrue(assumptions, when) })
    // A nullable WHEN also falls through on UNKNOWN. Only apply the
    // negated predicate when the condition is known to be two-valued.
    if (nullabilityOf(branch.when) !== "never") continue
    if (impliesFormula(assumptions, when)) return results
    assumptions = assumeFormulaFalse(assumptions, when)
  }
  results.push({ expression: ast.else, assumptions })
  return results
}
