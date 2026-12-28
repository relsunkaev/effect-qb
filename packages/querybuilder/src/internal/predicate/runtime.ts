import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import type { PredicateAtom } from "./atom.js"
import type {
  LiteralSetAtom,
  NonNullAtom,
  NullAtom,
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
  readonly polarity: "positive" | "negative"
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

const emptyContext = (): MutableContext => ({
  nonNullKeys: new Set(),
  nullKeys: new Set(),
  eqLiterals: new Map(),
  neqLiterals: new Map(),
  literalSets: new Map(),
  sourceNames: new Set(),
  contradiction: false,
  unknown: false
})

const cloneContext = (context: MutableContext): MutableContext => ({
  nonNullKeys: new Set(context.nonNullKeys),
  nullKeys: new Set(context.nullKeys),
  eqLiterals: new Map(context.eqLiterals),
  neqLiterals: new Map(
    Array.from(context.neqLiterals.entries(), ([key, values]) => [key, new Set(values)])
  ),
  literalSets: new Map(
    Array.from(context.literalSets.entries(), ([key, values]) => [key, new Set(values)])
  ),
  sourceNames: new Set(context.sourceNames),
  contradiction: context.contradiction,
  unknown: context.unknown
})

const freezeContext = (context: MutableContext): RuntimeContext => context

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
      : new Set(Array.from(existing).filter((value) => values.has(value)))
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

const applyAtom = (context: MutableContext, atom: PredicateAtom): void => {
  switch (atom.kind) {
    case "is-null":
      addNull(context, atom.key)
      return
    case "is-not-null":
      addNonNull(context, atom.key)
      return
    case "eq-literal":
      addEqLiteral(context, atom.key, atom.value)
      return
    case "neq-literal":
      addNeqLiteral(context, atom.key, atom.value)
      return
    case "literal-set":
      addLiteralSet(context, atom.key, new Set(atom.values))
      return
    case "eq-column":
      applyEqColumn(context, atom.left, atom.right)
      return
    case "strict-comparison":
      for (const key of atom.keys) addNonNull(context, key)
      return
    case "unknown":
      context.unknown = true
      return
  }
}

const applyNegativeAtom = (context: MutableContext, atom: PredicateAtom): void => {
  switch (atom.kind) {
    case "is-null":
      addNonNull(context, atom.key)
      return
    case "is-not-null":
      addNull(context, atom.key)
      return
    case "eq-literal":
      addNeqLiteral(context, atom.key, atom.value)
      return
    case "neq-literal":
      addEqLiteral(context, atom.key, atom.value)
      return
    case "literal-set":
      addNonNull(context, atom.key)
      return
    case "eq-column":
      addNonNull(context, atom.left)
      addNonNull(context, atom.right)
      return
    case "strict-comparison":
      for (const key of atom.keys) addNonNull(context, key)
      return
    case "unknown":
      context.unknown = true
      return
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

const intersectNeqLiterals = (
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, Set<string>> => {
  const result = new Map<string, Set<string>>()
  for (const [key, leftValues] of left) {
    const rightValues = right.get(key)
    if (rightValues === undefined) {
      continue
    }
    const next = new Set(Array.from(leftValues).filter((value) => rightValues.has(value)))
    if (next.size > 0) {
      result.set(key, next)
    }
  }
  return result
}

const unionLiteralSets = (
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, Set<string>> => {
  const result = new Map<string, Set<string>>()
  for (const [key, leftValues] of left) {
    const rightValues = right.get(key)
    if (rightValues === undefined) {
      continue
    }
    result.set(key, new Set([...leftValues, ...rightValues]))
  }
  return result
}

const intersectContexts = (left: MutableContext, right: MutableContext): MutableContext => {
  if (left.contradiction) {
    return cloneContext(right)
  }
  if (right.contradiction) {
    return cloneContext(left)
  }
  return {
    nonNullKeys: new Set(Array.from(left.nonNullKeys).filter((key) => right.nonNullKeys.has(key))),
    nullKeys: new Set(Array.from(left.nullKeys).filter((key) => right.nullKeys.has(key))),
    eqLiterals: intersectEqLiterals(left.eqLiterals, right.eqLiterals),
    neqLiterals: intersectNeqLiterals(left.neqLiterals, right.neqLiterals),
    literalSets: unionLiteralSets(left.literalSets, right.literalSets),
    sourceNames: new Set(Array.from(left.sourceNames).filter((name) => right.sourceNames.has(name))),
    contradiction: false,
    unknown: left.unknown || right.unknown
  }
}

const analyzeBranchSet = (
  context: MutableContext,
  items: readonly PredicateFormula[],
  polarity: "positive" | "negative"
): MutableContext => {
  let current: MutableContext | undefined
  for (const item of items) {
    const branch = analyzeStack(cloneContext(context), [{ formula: item, polarity }])
    if (branch.contradiction) {
      continue
    }
    current = current === undefined ? branch : intersectContexts(current, branch)
  }
  if (current === undefined) {
    const next = cloneContext(context)
    next.contradiction = true
    return next
  }
  return current
}

const analyzeStack = (context: MutableContext, stack: readonly Frame[]): MutableContext => {
  const queue = [...stack]
  while (queue.length > 0 && !context.contradiction) {
    const frame = queue.shift()!
    switch (frame.formula.kind) {
      case "true":
        if (frame.polarity === "negative") {
          context.contradiction = true
        }
        break
      case "false":
        if (frame.polarity === "positive") {
          context.contradiction = true
        }
        break
      case "atom":
        if (frame.polarity === "positive") {
          applyAtom(context, frame.formula.atom)
        } else {
          applyNegativeAtom(context, frame.formula.atom)
        }
        break
      case "not":
        queue.unshift({
          formula: frame.formula.item,
          polarity: frame.polarity === "positive" ? "negative" : "positive"
        })
        break
      case "all":
        if (frame.polarity === "positive") {
          queue.unshift(...frame.formula.items.map((formula) => ({ formula, polarity: "positive" as const })))
        } else {
          context = analyzeBranchSet(context, frame.formula.items, "negative")
        }
        break
      case "any":
        if (frame.polarity === "positive") {
          context = analyzeBranchSet(context, frame.formula.items, "positive")
        } else {
          queue.unshift(...frame.formula.items.map((formula) => ({ formula, polarity: "negative" as const })))
        }
        break
    }
  }
  return context
}

export const analyzeFormula = (formula: PredicateFormula): RuntimeContext =>
  freezeContext(analyzeStack(emptyContext(), [{ formula, polarity: "positive" }]))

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
  if (ast.kind !== "cast") {
    return undefined
  }
  const source = ast.value as Expression.Any
  return sameDbType(source[Expression.TypeId].dbType, ast.target)
    ? predicateKeyOfExpression(source)
    : undefined
}

export const valueKeyOfLiteral = (value: unknown): string => {
  if (typeof value === "string") {
    return `string:${value}`
  }
  if (typeof value === "number") {
    return `number:${value}`
  }
  if (typeof value === "boolean") {
    return `boolean:${value}`
  }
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

const formulaOfEq = (left: Expression.Any, right: Expression.Any, nullSafe = false): PredicateFormula => {
  const leftKey = predicateKeyOfExpression(left)
  const rightKey = predicateKeyOfExpression(right)
  const a = astOf(left)
  const b = astOf(right)

  if (a.kind === "literal" && b.kind === "literal") {
    if (!nullSafe && (a.value === null || b.value === null)) return unknownTag("eq:null")
    const value = valueKeyOfLiteral(a.value)
    if (value === "unknown") return unknownTag("eq:unsupported")
    return value === valueKeyOfLiteral(b.value) ? trueFormula() : falseFormula()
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
  const equal = atomFormula({ kind: "eq-literal", key, value: valueKeyOfLiteral(literal.value) })
  // Unlike ordinary equality, a negated null-safe comparison can match SQL NULL.
  return nullSafe ? andFormula(atomFormula({ kind: "is-not-null", key }), equal) : equal
}

export const normalizeFormula = (formula: PredicateFormula): PredicateFormula => {
  switch (formula.kind) {
    case "all": {
      const items: PredicateFormula[] = []
      for (const item of formula.items) {
        const normalized = normalizeFormula(item)
        if (normalized.kind === "true") {
          continue
        }
        if (normalized.kind === "false") {
          return falseFormula()
        }
        if (normalized.kind === "all") {
          items.push(...normalized.items)
        } else {
          items.push(normalized)
        }
      }
      if (items.length === 0) {
        return trueFormula()
      }
      if (items.length === 1) {
        return items[0]!
      }
      return { kind: "all", items }
    }
    case "any": {
      const items: PredicateFormula[] = []
      for (const item of formula.items) {
        const normalized = normalizeFormula(item)
        if (normalized.kind === "false") {
          continue
        }
        if (normalized.kind === "true") {
          return trueFormula()
        }
        if (normalized.kind === "any") {
          items.push(...normalized.items)
        } else {
          items.push(normalized)
        }
      }
      if (items.length === 0) {
        return falseFormula()
      }
      if (items.length === 1) {
        return items[0]!
      }
      return { kind: "any", items }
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
    case "isNull": {
      const key = predicateKeyOfExpression(ast.value)
      return key === undefined
        ? unknownTag("isNull:unsupported")
        : atomFormula<NullAtom<string>>({ kind: "is-null", key })
    }
    case "isNotNull": {
      const key = predicateKeyOfExpression(ast.value)
      return key === undefined
        ? unknownTag("isNotNull:unsupported")
        : atomFormula<NonNullAtom<string>>({ kind: "is-not-null", key })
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
      return key !== undefined && literalValues.every((entry): entry is string => entry !== undefined)
        ? atomFormula<LiteralSetAtom<string, string>>({ kind: "literal-set", key, values: literalValues })
        : anyFormula(rest.map((value: Expression.Any) => formulaOfEq(left, value)))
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
