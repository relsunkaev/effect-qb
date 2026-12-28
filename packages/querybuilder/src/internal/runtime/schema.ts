import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"

import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import * as Query from "../query/plan.js"
import * as JsonPath from "../json/path.js"
import type { PredicateFormula } from "../predicate/formula.js"
import { caseResults } from "../predicate/runtime.js"
import { flattenSelection } from "../projections.js"
import { isJsonDbType } from "./driver-value-mapping.js"
import {
  BigIntStringSchema,
  DecimalStringSchema,
  InstantStringSchema,
  JsonValueSchema,
  LocalDateStringSchema,
  LocalDateTimeStringSchema,
  LocalTimeStringSchema,
  OffsetTimeStringSchema,
  YearStringSchema
} from "./value.js"
import type { RuntimeTag } from "../datatypes/shape.js"

export type RuntimeSchema = Schema.Top

type SchemaContext = {
  readonly assumptions: PredicateFormula
  readonly nullabilityOf?: (expression: Expression.Any) => Expression.Nullability
}

const schemaCache = new WeakMap<Expression.Any, RuntimeSchema | undefined>()

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const FiniteNumberSchema = Schema.Number.check(Schema.isFinite())

const runtimeSchemaForTag = (tag: RuntimeTag): RuntimeSchema | undefined => {
  switch (tag) {
    case "string":
      return Schema.String
    case "number":
      return FiniteNumberSchema
    case "bigintString":
      return BigIntStringSchema
    case "boolean":
      return Schema.Boolean
    case "json":
      return JsonValueSchema
    case "localDate":
      return LocalDateStringSchema
    case "localTime":
      return LocalTimeStringSchema
    case "offsetTime":
      return OffsetTimeStringSchema
    case "localDateTime":
      return LocalDateTimeStringSchema
    case "instant":
      return InstantStringSchema
    case "year":
      return YearStringSchema
    case "decimalString":
      return DecimalStringSchema
    case "bytes":
      return Schema.Uint8Array
    case "array":
      return Schema.Array(Schema.Unknown)
    case "record":
      return Schema.Record(Schema.String, Schema.Unknown)
    case "null":
      return Schema.Null
    case "unknown":
      return undefined
  }
}

const runtimeTagOfBaseDbType = (
  dbType: Expression.DbType.Base<string, string>
): RuntimeTag | undefined => {
  return dbType.runtime
}

export const runtimeSchemaForDbType = (
  dbType: Expression.DbType.Any
): RuntimeSchema | undefined => {
  if ("codec" in dbType && Schema.isSchema(dbType.codec)) {
    return dbType.codec
  }
  if (isDomain(dbType)) {
    return runtimeSchemaForDbType(dbType.base)
  }
  if (isArray(dbType)) {
    return Schema.Array(runtimeSchemaForDbType(dbType.element) ?? Schema.Unknown)
  }
  if (isComposite(dbType)) {
    const fields = Object.fromEntries(
      Object.entries(dbType.fields).map(([key, field]) => [key, runtimeSchemaForDbType(field) ?? Schema.Unknown])
    )
    return Schema.Struct(fields as Record<string, RuntimeSchema>)
  }
  if ("variant" in dbType && dbType.variant === "json") {
    return JsonValueSchema
  }
  if ("variant" in dbType && (dbType.variant === "enum" || dbType.variant === "set")) {
    return Schema.String
  }
  const runtimeTag = runtimeTagOfBaseDbType(dbType)
  return runtimeTag === undefined ? undefined : runtimeSchemaForTag(runtimeTag)
}

const makeSchemaFromAst = (ast: SchemaAST.AST): RuntimeSchema =>
  Schema.make<RuntimeSchema>(ast)

const unionAst = (asts: ReadonlyArray<SchemaAST.AST>): SchemaAST.AST | undefined => {
  if (asts.length === 0) {
    return undefined
  }
  if (asts.length === 1) {
    return asts[0]
  }
  return new SchemaAST.Union(asts, { mode: "anyOf" })
}

const propertyAstOf = (
  ast: SchemaAST.AST,
  key: string
): SchemaAST.AST | undefined => {
  switch (ast._tag) {
    case "Suspend":
      return propertyAstOf(ast.thunk(), key)
    case "Objects": {
      const property = ast.propertySignatures.find((entry) => entry.name === key)
      if (property !== undefined) {
        return property.type
      }
      const index = ast.indexSignatures.find((entry) => entry.parameter._tag === "String")
      return index?.type
    }
    case "Union": {
      const values = ast.types.flatMap((member) => {
        const next = propertyAstOf(member, key)
        return next === undefined ? [] : [next]
      })
      return unionAst(values)
    }
    default:
      return undefined
  }
}

/** The decoded value of a transformed field can have several valid SQL spellings. */
export const hasTransformedJsonField = (ast: SchemaAST.AST, path: readonly string[]): boolean => {
  const [head, ...tail] = path
  if (head === undefined) return ast.encoding !== undefined
  if (ast._tag === "Suspend") return hasTransformedJsonField(ast.thunk(), path)
  if (ast._tag === "Union") return ast.types.some(member => hasTransformedJsonField(member, path))
  const property = propertyAstOf(ast, head)
  if (property !== undefined) return hasTransformedJsonField(property, tail)
  if (!ast.encoding || ast._tag !== "Objects") return false
  // encodeKeys preserves each property's encoded AST under its new name.
  // Ignore unrelated transforms, regardless of the order of the keys.
  const encoded = propertyAstOf(SchemaAST.toEncoded(ast), head)
  return encoded !== undefined && ast.propertySignatures.some(
    ({ type }) => SchemaAST.toEncoded(type) === encoded && hasTransformedJsonField(type, tail)
  )
}

const numberAstOf = (
  ast: SchemaAST.AST,
  index: number
): SchemaAST.AST | undefined => {
  switch (ast._tag) {
    case "Suspend":
      return numberAstOf(ast.thunk(), index)
    case "Arrays": {
      const element = ast.elements[index]
      if (element !== undefined) {
        return element
      }
      if (ast.rest.length === 0) {
        return undefined
      }
      return unionAst(ast.rest)
    }
    case "Union": {
      const values = ast.types.flatMap((member) => {
        const next = numberAstOf(member, index)
        return next === undefined ? [] : [next]
      })
      return unionAst(values)
    }
    default:
      return undefined
  }
}

const exactJsonSegments = (
  segments: readonly JsonPath.CanonicalSegment[]
): segments is readonly (JsonPath.KeySegment | JsonPath.IndexSegment)[] =>
  segments.every((segment) => segment.kind === "key" || segment.kind === "index")

const schemaAstAtExactJsonPath = (
  schema: RuntimeSchema,
  segments: readonly JsonPath.CanonicalSegment[]
): SchemaAST.AST | undefined => {
  // SQL paths address stored keys and return stored values, not decoded leaves.
  let current: SchemaAST.AST = Schema.toEncoded(schema).ast
  for (const segment of segments) {
    if (segment.kind === "key") {
      const property = propertyAstOf(current, segment.key)
      if (property === undefined) {
        return undefined
      }
      current = property
      continue
    }
    if (segment.kind === "index") {
      const next = numberAstOf(current, segment.index)
      if (next === undefined) {
        return undefined
      }
      current = next
      continue
    }
    return undefined
  }
  return current
}

/**
 * Rebuild changed containers using the stored shape. Reusing the
 * original document schema would reject shape-changing SQL mutation results.
 */
const setJsonPathAst = (
  ast: SchemaAST.AST,
  segments: readonly JsonPath.ExactSegment[],
  next: SchemaAST.AST
): SchemaAST.AST => {
  const [head, ...tail] = segments
  if (head === undefined) return next
  if (ast._tag === "Suspend") return setJsonPathAst(ast.thunk(), segments, next)
  if (ast._tag === "Union") {
    return new SchemaAST.Union(ast.types.map((member) => setJsonPathAst(member, segments, next)), { mode: "anyOf" })
  }
  if (head.kind === "key" && ast._tag === "Objects") {
    const existing = ast.propertySignatures.find((property) => property.name === head.key)
    const child = existing?.type ?? propertyAstOf(ast, head.key)
    const updated = tail.length === 0 ? next : child === undefined
      ? JsonValueSchema.ast
      : setJsonPathAst(child, tail, next)
    // Missing intermediate containers may remain missing in the database.
    const field = tail.length > 0 && child?.context?.isOptional === true
      ? Schema.optionalKey(makeSchemaFromAst(updated)).ast
      : updated
    return new SchemaAST.Objects([
      ...ast.propertySignatures.filter((property) => property.name !== head.key),
      new SchemaAST.PropertySignature(head.key, field)
    ], ast.indexSignatures)
  }
  if (head.kind === "index" && ast._tag === "Arrays") {
    const index = head.index < 0 ? ast.elements.length + head.index : head.index
    if (ast.rest.length === 0 && index >= 0 && index < ast.elements.length) {
      return new SchemaAST.Arrays(ast.isMutable, ast.elements.map((element, position) =>
        position === index ? setJsonPathAst(element, tail, next) : element
      ), [])
    }
    // An array write can affect one existing element or append a new one.
    const members = [...ast.elements, ...ast.rest]
    const updated = tail.length === 0 ? [next] : members.map((member) => setJsonPathAst(member, tail, next))
    return new SchemaAST.Arrays(ast.isMutable, [], [
      unionAst([...members, ...updated]) ?? JsonValueSchema.ast
    ])
  }
  // A null/scalar intermediate value cannot be traversed by a JSON mutation.
  return ast
}

const unionSchemas = (schemas: ReadonlyArray<RuntimeSchema | undefined>): RuntimeSchema | undefined => {
  const resolved = schemas.filter((schema): schema is RuntimeSchema => schema !== undefined)
  if (resolved.length === 0) {
    return undefined
  }
  if (resolved.length === 1) {
    return resolved[0]
  }
  return Schema.Union(resolved)
}

const firstSelectedExpression = (
  plan: Query.Plan.Any
): Expression.Any | undefined => {
  const selection = Query.getAst(plan).select
  return flattenSelection(selection as Record<string, unknown>)[0]?.expression
}

const isJsonCompatibleAst = (ast: SchemaAST.AST): boolean => {
  ast = SchemaAST.toType(ast)
  switch (ast._tag) {
    case "String":
    case "Number":
    case "Boolean":
    case "Null":
    case "Arrays":
    case "Objects":
      return true
    case "Literal":
      return typeof ast.literal === "string" ||
        typeof ast.literal === "number" ||
        typeof ast.literal === "boolean"
    case "Union":
      return ast.types.every(isJsonCompatibleAst)
    case "Suspend":
      return isJsonCompatibleAst(ast.thunk())
    default:
      return false
  }
}

const jsonCompatibleSchema = (schema: RuntimeSchema | undefined): RuntimeSchema | undefined => {
  if (schema === undefined) {
    return undefined
  }
  const ast = SchemaAST.toType(schema.ast)
  return isJsonCompatibleAst(ast) ? schema : JsonValueSchema
}

const jsonInputRuntimeSchema = (
  expression: Expression.Any,
  context?: SchemaContext
): RuntimeSchema | undefined => {
  const schema = expressionRuntimeSchema(expression, context)
  const { dbType, runtimeSchema } = expression[Expression.TypeId]
  const stored = schema !== undefined && (isJsonDbType(dbType) || runtimeSchema !== undefined)
    ? Schema.toEncoded(schema)
    : schema
  const mode = context?.nullabilityOf?.(expression) ?? expression[Expression.TypeId].nullability
  if (mode === "always") return Schema.Null
  return stored !== undefined && mode === "maybe"
    ? Schema.NullOr(stored)
    : stored
}

const buildStructSchema = (
  entries: readonly { readonly key: string; readonly value: Expression.Any }[],
  context?: SchemaContext
): RuntimeSchema => {
  const fields = Object.fromEntries(
    entries.map((entry) => [entry.key, jsonInputRuntimeSchema(entry.value, context) ?? JsonValueSchema])
  )
  return Schema.Struct(fields as Record<string, RuntimeSchema>)
}

const buildTupleSchema = (values: readonly Expression.Any[], context?: SchemaContext): RuntimeSchema =>
  Schema.Tuple(values.map((value) => jsonInputRuntimeSchema(value, context) ?? JsonValueSchema))

const deriveCaseSchema = (
  ast: ExpressionAst.CaseNode,
  context?: SchemaContext
): RuntimeSchema | undefined => {
  if (context === undefined) {
    return unionSchemas([
      ...ast.branches.map((branch) => expressionRuntimeSchema(branch.then)),
      expressionRuntimeSchema(ast.else)
    ])
  }

  return unionSchemas(caseResults(ast, context.assumptions).map(({ expression, assumptions }) =>
    expressionRuntimeSchema(expression, { ...context, assumptions })
  ))
}

const deriveRuntimeSchema = (
  expression: Expression.Any,
  context?: SchemaContext
): RuntimeSchema | undefined => {
  const state = expression[Expression.TypeId]
  if (state.runtimeSchema !== undefined) {
    return state.runtimeSchema
  }
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  switch (ast.kind) {
    case "column":
    case "excluded":
      return state.runtimeSchema
    case "literal":
      if (ast.value === null) {
        return Schema.Null
      }
      if (typeof ast.value === "string" || typeof ast.value === "number" || typeof ast.value === "boolean") {
        return Schema.Literal(ast.value)
      }
      return runtimeSchemaForDbType(state.dbType)
    case "cast":
      return runtimeSchemaForDbType(ast.target)
    case "isNull":
    case "isNotNull":
    case "not":
    case "eq":
    case "neq":
    case "lt":
    case "lte":
    case "gt":
    case "gte":
    case "like":
    case "ilike":
    case "isDistinctFrom":
    case "isNotDistinctFrom":
    case "contains":
    case "containedBy":
    case "overlaps":
    case "and":
    case "or":
    case "in":
    case "notIn":
    case "between":
    case "exists":
    case "inSubquery":
    case "comparisonAny":
    case "comparisonAll":
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys":
    case "jsonPathExists":
    case "jsonPathMatch":
      return Schema.Boolean
    case "upper":
    case "lower":
    case "concat":
    case "jsonGetText":
    case "jsonPathText":
    case "jsonAccessText":
    case "jsonTraverseText":
    case "jsonTypeOf":
      return Schema.String
    case "count":
      return runtimeSchemaForDbType(state.dbType)
    case "jsonLength":
      return FiniteNumberSchema
    case "max":
    case "min":
      return expressionRuntimeSchema(ast.value, context)
    case "case":
      return deriveCaseSchema(ast, context)
    case "coalesce":
      return unionSchemas(ast.values.map((value) => expressionRuntimeSchema(value, context)))
    case "scalarSubquery":
      {
        const selection = firstSelectedExpression(ast.plan)
        return selection === undefined ? undefined : expressionRuntimeSchema(selection, context)
      }
    case "window":
      return ast.function === "over" && ast.value !== undefined
        ? expressionRuntimeSchema(ast.value, context)
        : runtimeSchemaForDbType(state.dbType)
    case "jsonGet":
    case "jsonPath":
    case "jsonAccess":
    case "jsonTraverse": {
      const rootSchema = expressionRuntimeSchema(ast.base!, context)
      const baseSchema = rootSchema === undefined ? undefined : Schema.toEncoded(rootSchema)
      const segments = ast.segments
      if (baseSchema === undefined || segments === undefined || !exactJsonSegments(segments)) {
        return JsonValueSchema
      }
      const subAst = schemaAstAtExactJsonPath(baseSchema, segments)
      return subAst === undefined ? JsonValueSchema : makeSchemaFromAst(subAst)
    }
    case "jsonSet": {
      const rootSchema = expressionRuntimeSchema(ast.base!, context)
      const baseSchema = rootSchema === undefined ? undefined : Schema.toEncoded(rootSchema)
      const nextSchema = jsonInputRuntimeSchema(ast.newValue!, context)
      if (baseSchema === undefined || nextSchema === undefined || ast.segments === undefined ||
        !exactJsonSegments(ast.segments)) return JsonValueSchema
      const updated = makeSchemaFromAst(setJsonPathAst(baseSchema.ast, ast.segments, nextSchema.ast))
      return ast.createMissing === false ? unionSchemas([updated, baseSchema]) : updated
    }
    case "jsonDelete":
    case "jsonDeletePath":
    case "jsonRemove":
    case "jsonInsert":
      return JsonValueSchema
    case "jsonStripNulls":
      return JsonValueSchema
    case "jsonConcat":
    case "jsonMerge":
      return JsonValueSchema
    case "jsonBuildObject":
      return buildStructSchema(ast.entries ?? [], context)
    case "jsonBuildArray":
      return buildTupleSchema(ast.values ?? [], context)
    case "jsonToJson":
    case "jsonToJsonb":
      return jsonCompatibleSchema(jsonInputRuntimeSchema(ast.value!, context))
    case "jsonKeys":
      return Schema.Array(Schema.String)
  }
}

export const expressionRuntimeSchema = (
  expression: Expression.Any,
  context?: SchemaContext
): RuntimeSchema | undefined => {
  if (context !== undefined) {
    return deriveRuntimeSchema(expression, context) ?? runtimeSchemaForDbType(expression[Expression.TypeId].dbType)
  }
  const cached = schemaCache.get(expression)
  if (cached !== undefined || schemaCache.has(expression)) {
    return cached
  }
  const resolved = deriveRuntimeSchema(expression) ?? runtimeSchemaForDbType(expression[Expression.TypeId].dbType)
  schemaCache.set(expression, resolved)
  return resolved
}
