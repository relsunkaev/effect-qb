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

const cloneSets = (sets?: Map<string, Set<string>>) =>
  new Map(sets && Array.from(sets, ([key, values]) => [key, new Set(values)] as const))

const makeContext = (from?: MutableContext): MutableContext => ({
  nonNullKeys: new Set(from?.nonNullKeys),
  nullKeys: new Set(from?.nullKeys),
  eqLiterals: new Map(from?.eqLiterals),
  neqLiterals: cloneSets(from?.neqLiterals),
  literalSets: cloneSets(from?.literalSets),
  sourceNames: new Set(from?.sourceNames),
  contradiction: from?.contradiction ?? false,
  unknown: from?.unknown ?? false
})

export const columnPredicateKey = (tableName: string, columnName: string): string =>
  JSON.stringify([tableName, columnName])

const columnPredicateKeyParts = (key: string): readonly [string, string] | undefined => {
  const jsonSeparator = key.indexOf("#json:")
  const columnKey = jsonSeparator === -1 ? key : key.slice(0, jsonSeparator)
  try {
    const parsed = JSON.parse(columnKey) as unknown
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
      ? [parsed[0], parsed[1]]
      : undefined
  } catch {
    return undefined
  }
}

const sourceNameOfKey = (key: string): string => columnPredicateKeyParts(key)?.[0] ?? key.split(".", 1)[0] ?? key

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
  const keys = "key" in atom ? [atom.key] : "keys" in atom ? atom.keys : "left" in atom ? [atom.left, atom.right] : []
  return keys.some(hidden) ? unknownTag("shadow") : formula
}

const addSourceName = (context: MutableContext, key: string): void => {
  context.sourceNames.add(sourceNameOfKey(key))
}

const addNonNull = (context: MutableContext, key: string): void => {
  addSourceName(context, key)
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
  if (existing !== undefined && existing !== value) {
    context.contradiction = true
  }
  const neqValues = context.neqLiterals.get(key)
  if (neqValues?.has(value)) {
    context.contradiction = true
  }
  const existingSet = context.literalSets.get(key)
  if (existingSet !== undefined && !existingSet.has(value)) {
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

const addLiteralSet = (context: MutableContext, key: string, values: ReadonlySet<string>): void => {
  addNonNull(context, key)
  const existingEq = context.eqLiterals.get(key)
  if (existingEq !== undefined && !values.has(existingEq)) {
    context.contradiction = true
  }
  const existing = context.literalSets.get(key)
  context.literalSets.set(
    key,
    existing === undefined
      ? new Set(values)
      : intersect(existing, values)
  )
  if (context.literalSets.get(key)?.size === 0) {
    context.contradiction = true
  }
}

const applyEqColumn = (context: MutableContext, left: string, right: string): void => {
  const leftValue = context.eqLiterals.get(left)
  const rightValue = context.eqLiterals.get(right)
  if (leftValue === undefined && rightValue === undefined) {
    addNonNull(context, left)
    addNonNull(context, right)
    return
  }
  if (leftValue === undefined && rightValue !== undefined) {
    addNonNull(context, left)
    addEqLiteral(context, left, rightValue)
    return
  }
  if (leftValue !== undefined && rightValue === undefined) {
    addNonNull(context, right)
    addEqLiteral(context, right, leftValue)
    return
  }
  if (leftValue === rightValue) {
    addEqLiteral(context, left, leftValue!)
    addEqLiteral(context, right, rightValue!)
    return
  }
  context.contradiction = true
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
    case "eq-column":
      if (negated) {
        addNonNull(context, atom.left)
        addNonNull(context, atom.right)
      } else applyEqColumn(context, atom.left, atom.right)
      return
    case "strict-comparison":
      for (const key of atom.keys) addNonNull(context, key)
      return
    case "unknown":
      context.unknown = true
  }
}

const intersectEqLiterals = (
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>
): Map<string, string> => {
  const result = new Map<string, string>()
  for (const [key, value] of left) {
    if (right.get(key) === value) {
      result.set(key, value)
    }
  }
  return result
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
  eqLiterals: intersectEqLiterals(left.eqLiterals, right.eqLiterals),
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

const columnKeyOfExpression = (value: Expression.Any): string | undefined => {
  const ast = astOf(value)
  return ast.kind === "column" ? columnPredicateKey(ast.tableName, ast.columnName) : undefined
}

const sameDbType = (left: Expression.DbType.Any, right: Expression.DbType.Any): boolean =>
  left.dialect === right.dialect && left.kind === right.kind

const escapeJsonPathPredicateKeySegment = (value: string): string =>
  value.replaceAll("\\", "\\\\").replaceAll(".", "\\.")

const jsonPathPredicateKeyOfExpression = (value: Expression.Any): string | undefined => {
  const ast = astOf(value)
  switch (ast.kind) {
    case "jsonGetText":
    case "jsonPathText":
    case "jsonAccessText":
    case "jsonTraverseText": {
      const jsonAst = ast as ExpressionAst.JsonAccessNode
      const segments = jsonAst.segments
      if (segments.length === 0 || segments.length > 8) {
        return undefined
      }
      const path: Array<string> = []
      for (const segment of segments) {
        if (typeof segment !== "object" || segment === null || segment.kind !== "key") {
          return undefined
        }
        path.push(segment.key)
      }
      if (path.length === 0) {
        return undefined
      }
      const baseKey = columnKeyOfExpression(jsonAst.base)
      return baseKey === undefined
        ? undefined
        : `${baseKey}#json:${path.map(escapeJsonPathPredicateKeySegment).join(".")}`
    }
    default:
      return undefined
  }
}

export const predicateKeyOfExpression = (value: Expression.Any): string | undefined =>
  columnKeyOfExpression(value) ?? castPredicateKeyOfExpression(value) ?? jsonPathPredicateKeyOfExpression(value)

const castPredicateKeyOfExpression = (value: Expression.Any): string | undefined => {
  const ast = astOf(value)
  if (ast.kind === "collate") return predicateKeyOfExpression(ast.value)
  if (ast.kind !== "cast") {
    return undefined
  }
  const source = ast.value as Expression.Any
  return sameDbType(source[Expression.TypeId].dbType, ast.target)
    ? predicateKeyOfExpression(source)
    : undefined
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
    case "isNotNull": {
      const key = predicateKeyOfExpression(ast.value)
      return key === undefined
        ? unknownTag(`${ast.kind}:unsupported`)
        : atomFormula({ kind: ast.kind === "isNull" ? "is-null" : "is-not-null", key })
    }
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
      return allFormula(ast.values.map((value: Expression.Any) => formulaOfExpression(value)))
    case "or":
      return anyFormula(ast.values.map((value: Expression.Any) => formulaOfExpression(value)))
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
  assumptions.kind === "true" ? notFormula(formula) : andFormula(assumptions, notFormula(formula))

export const contradictsFormula = (assumptions: PredicateFormula, formula: PredicateFormula): boolean =>
  analyzeFormula(andFormula(assumptions, formula)).contradiction

export const impliesFormula = (assumptions: PredicateFormula, formula: PredicateFormula): boolean =>
  analyzeFormula(andFormula(assumptions, notFormula(formula))).contradiction

export const guaranteedNonNullKeys = (assumptions: PredicateFormula): ReadonlySet<string> =>
  analyzeFormula(assumptions).nonNullKeys

export const guaranteedNullKeys = (assumptions: PredicateFormula): ReadonlySet<string> =>
  analyzeFormula(assumptions).nullKeys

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
