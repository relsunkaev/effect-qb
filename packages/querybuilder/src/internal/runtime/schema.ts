import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"

import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import * as Query from "../query/plan.js"
import * as JsonPath from "../json/path.js"
import type { ProjectionScope } from "../projection-model.js"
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
      const element = index < 0 && ast.rest.length === 0 ? ast.elements.at(index) : ast.elements[index]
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

// JSON literals are operands too. Their keys and tuple positions determine
// which stored fields an insert or a merge can change.
const literalJsonAst = (value: unknown): SchemaAST.AST => {
  if (Array.isArray(value)) return new SchemaAST.Arrays(false, value.map(literalJsonAst), [])
  if (isRecord(value)) return new SchemaAST.Objects(Object.entries(value).map(([key, item]) =>
    new SchemaAST.PropertySignature(key, literalJsonAst(item))
  ), [])
  if (value === null) return Schema.Null.ast
  return typeof value === "number" || typeof value === "string" || typeof value === "boolean"
    ? Schema.Literal(value).ast : JsonValueSchema.ast
}

type JsonEdit =
  | { readonly kind: "delete" }
  | { readonly kind: "insert"; readonly value: SchemaAST.AST; readonly after: boolean }
  | { readonly kind: "set"; readonly value: SchemaAST.AST }

const optional = (ast: SchemaAST.AST) => Schema.optionalKey(makeSchemaFromAst(ast)).ast

/** Rebuild only the changed containers, retaining the encoded schemas of untouched siblings. */
const editJsonPathAst = (
  ast: SchemaAST.AST,
  segments: readonly JsonPath.ExactSegment[],
  edit: JsonEdit
): SchemaAST.AST => {
  const [head, ...tail] = segments
  if (head === undefined) return edit.kind === "delete" ? ast : edit.value
  if (ast === JsonValueSchema.ast) return ast
  if (ast._tag === "Suspend") return editJsonPathAst(ast.thunk(), segments, edit)
  if (ast._tag === "Union") {
    return unionAst(ast.types.map((member) => editJsonPathAst(member, segments, edit)))!
  }
  if (head.kind === "key" && ast._tag === "Objects") {
    const existing = ast.propertySignatures.find((property) => property.name === head.key)
    const child = existing?.type ?? propertyAstOf(ast, head.key)
    const siblings = ast.propertySignatures.filter((property) => property.name !== head.key)
    if (!tail.length && edit.kind === "delete") return new SchemaAST.Objects(siblings, ast.indexSignatures)
    if (tail.length && !child) return ast
    let field = editJsonPathAst(child ?? JsonValueSchema.ast, tail, edit)
    if (tail.length && child?.context?.isOptional) field = optional(field)
    if (!tail.length && edit.kind === "insert" && child) {
      // Object insertion is a no-op if the key already exists.
      if (existing && !child.context?.isOptional) return ast
      field = unionAst([child, edit.value])!
    }
    return new SchemaAST.Objects([
      ...siblings,
      new SchemaAST.PropertySignature(head.key, field)
    ], ast.indexSignatures)
  }
  if (head.kind === "index" && ast._tag === "Arrays") {
    const index = head.index < 0 ? ast.elements.length + head.index : head.index
    if (!ast.rest.length && !ast.elements.some((item) => item.context?.isOptional)) {
      const elements = [...ast.elements]
      if (!tail.length && edit.kind === "insert") {
        elements.splice(Math.max(0, index + Number(edit.after)), 0, edit.value)
      } else if (elements[index]) {
        if (!tail.length && edit.kind === "delete") elements.splice(index, 1)
        else elements[index] = editJsonPathAst(elements[index], tail, edit)
      } else if (!tail.length && edit.kind === "set") {
        // An out-of-range write may append/prepend or be ignored by the engine.
        elements.splice(Math.max(0, index), 0, edit.value)
        return unionAst([ast, new SchemaAST.Arrays(ast.isMutable, elements, [])])!
      }
      return new SchemaAST.Arrays(ast.isMutable, elements, [])
    }
    if (!tail.length && edit.kind === "delete" && !ast.elements.length) return ast
    const members = [...ast.elements, ...ast.rest]
    const updated = members.map((member) => editJsonPathAst(member, tail, edit))
    return new SchemaAST.Arrays(ast.isMutable, [], [
      unionAst([...members, ...updated]) ?? JsonValueSchema.ast
    ])
  }
  // A null/scalar intermediate value cannot be traversed by a JSON mutation.
  return ast
}

/** Both PostgreSQL strip_nulls and SQLite merge-patch remove null object keys, never array elements. */
const withoutNull = (ast: SchemaAST.AST): SchemaAST.AST => {
  if (ast._tag === "Null" || ast._tag === "Undefined") return Schema.Never.ast
  if (ast._tag !== "Union") return ast
  const members = ast.types.map(withoutNull)
  return members.every((member, index) => member === ast.types[index]) ? ast :
    unionAst(members.filter((member) => member._tag !== "Never")) ?? Schema.Never.ast
}

const nonNullField = (ast: SchemaAST.AST): SchemaAST.AST => {
  const present = withoutNull(ast)
  return present === ast ? ast : optional(present)
}

const stripJsonNulls = (ast: SchemaAST.AST): SchemaAST.AST => {
  switch (ast._tag) {
    case "Suspend":
      return Schema.suspend(() => makeSchemaFromAst(stripJsonNulls(ast.thunk()))).ast
    case "Union":
      return unionAst(ast.types.map(stripJsonNulls))!
    case "Arrays":
      return new SchemaAST.Arrays(ast.isMutable, ast.elements.map(stripJsonNulls), ast.rest.map(stripJsonNulls))
    case "Objects":
      return new SchemaAST.Objects(ast.propertySignatures.map(({ name, type }) => {
        const field = nonNullField(stripJsonNulls(type))
        return new SchemaAST.PropertySignature(name, type.context?.isOptional ? optional(field) : field)
      }), ast.indexSignatures.map(({ parameter, type }) =>
        new SchemaAST.IndexSignature(parameter, withoutNull(stripJsonNulls(type)))
      ))
    default:
      return ast
  }
}

/** Mirror JsonMergeValue on encoded operands, including the type-level recursion bound. */
const mergeJsonAst = (
  dialect: string, left: SchemaAST.AST, right: SchemaAST.AST, depth = 0
): SchemaAST.AST => {
  if (depth >= 12) return JsonValueSchema.ast
  if (right._tag === "Unknown" || right._tag === "Any") return JsonValueSchema.ast
  if (right._tag === "Suspend") return mergeJsonAst(dialect, left, right.thunk(), depth)
  if (right._tag === "Union") return unionAst(right.types.map(item => mergeJsonAst(dialect, left, item, depth)))!
  if (dialect === "sqlite" && right._tag !== "Objects") return right
  if (left._tag === "Unknown" || left._tag === "Any") return JsonValueSchema.ast
  if (left._tag === "Suspend") return mergeJsonAst(dialect, left.thunk(), right, depth)
  if (left._tag === "Union") return unionAst(left.types.map(item => mergeJsonAst(dialect, item, right, depth)))!
  if (right._tag === "Objects" && (left._tag === "Objects" || dialect === "sqlite")) {
    const base = left._tag === "Objects" ? left : undefined
    // A record with dynamic keys can overwrite any statically known field.
    if (base?.indexSignatures.length || right.indexSignatures.length) {
      return Schema.Record(Schema.String, JsonValueSchema).ast
    }
    const fields = new Map(base?.propertySignatures.map(({ name, type }) => [name, type]))
    for (const { name, type } of right.propertySignatures) {
      const previous = fields.get(name)
      const patch = dialect === "sqlite" ? nonNullField(type) : type
      let field = patch
      if (dialect === "sqlite" || (dialect === "mysql" && previous)) {
        field = mergeJsonAst(dialect, previous ?? Schema.Null.ast, patch, depth + 1)
        if (previous?.context?.isOptional) {
          // If an optional left key was absent, there is no conflicting value.
          field = unionAst([field, dialect === "mysql" ? patch :
            mergeJsonAst(dialect, Schema.Null.ast, patch, depth + 1)])!
        }
      }
      if (type.context?.isOptional && previous) field = unionAst([field, previous])!
      if (patch.context?.isOptional && (!previous || previous.context?.isOptional || patch !== type)) {
        field = optional(field)
      }
      fields.set(name, field)
    }
    return new SchemaAST.Objects(Array.from(fields, ([name, type]) => new SchemaAST.PropertySignature(name, type)), [])
  }
  // PostgreSQL || and MySQL JSON_MERGE_PRESERVE wrap non-arrays as singletons.
  // Optionality belongs to the source object key. Once present, that value is
  // a required array element even when followed by a required sibling.
  const items = (ast: SchemaAST.AST) => ast._tag === "Arrays"
    ? [...ast.elements, ...ast.rest]
    : [ast.context?.isOptional ? new SchemaAST.Union([ast], { mode: "anyOf" }) : ast]
  const elements = [...items(left), ...items(right)]
  return (left._tag === "Arrays" && left.rest.length) || (right._tag === "Arrays" && right.rest.length) ||
      elements.some((item) => item.context?.isOptional)
    ? new SchemaAST.Arrays(false, [], [unionAst(elements)!])
    : new SchemaAST.Arrays(false, elements, [])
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

const elementSchema = (
  expression: Expression.Any,
  context?: ProjectionScope,
  encoded = true
): RuntimeSchema | undefined => {
  const schema = expressionRuntimeSchema(expression, context)
  const { dbType, runtimeSchema } = expression[Expression.TypeId]
  const stored = encoded && schema !== undefined && (isJsonDbType(dbType) || runtimeSchema !== undefined)
    ? Schema.toEncoded(schema)
    : schema
  const mode = context?.nullabilityOf(expression) ?? expression[Expression.TypeId].nullability
  if (mode === "always") return Schema.Null
  return stored !== undefined && mode === "maybe"
    ? Schema.NullOr(stored)
    : stored
}

const buildStructSchema = (
  entries: readonly { readonly key: string; readonly value: Expression.Any }[],
  context?: ProjectionScope
): RuntimeSchema => {
  const fields = Object.fromEntries(
    entries.map((entry) => [entry.key, elementSchema(entry.value, context) ?? JsonValueSchema])
  )
  return Schema.Struct(fields as Record<string, RuntimeSchema>)
}

const buildTupleSchema = (values: readonly Expression.Any[], context?: ProjectionScope): RuntimeSchema =>
  Schema.Tuple(values.map((value) => elementSchema(value, context) ?? JsonValueSchema))

const deriveCaseSchema = (
  ast: ExpressionAst.CaseNode,
  context?: ProjectionScope
): RuntimeSchema | undefined => {
  if (context === undefined) {
    return unionSchemas([
      ...ast.branches.map((branch) => expressionRuntimeSchema(branch.then)),
      expressionRuntimeSchema(ast.else)
    ])
  }

  return unionSchemas(context.branches(ast).map(({ expression, context }) =>
    expressionRuntimeSchema(expression, context)
  ))
}

const deriveRuntimeSchema = (
  expression: Expression.Any,
  context?: ProjectionScope
): RuntimeSchema | undefined => {
  const state = expression[Expression.TypeId]
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (context && ast.kind === "scalarSubquery") return context.scalar(ast.plan).codec
  if (state.runtimeSchema !== undefined) return state.runtimeSchema
  switch (ast.kind) {
    case "function": {
      if (!ast.collection) return
      const json = ast.collection !== "array"
      const item = elementSchema(ast.args.at(-1)!, context, json) ?? (json ? JsonValueSchema : Schema.Unknown)
      return ast.collection === "object" ? Schema.Record(Schema.String, item) : Schema.Array(item)
    }
    case "column":
    case "excluded":
      return state.runtimeSchema
    case "literal":
      if (isJsonDbType(state.dbType)) return makeSchemaFromAst(literalJsonAst(ast.value))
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
        return selection === undefined ? undefined : expressionRuntimeSchema(selection)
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
    case "jsonDelete":
    case "jsonDeletePath":
    case "jsonRemove":
    case "jsonInsert":
    case "jsonSet": {
      const rootSchema = expressionRuntimeSchema(ast.base!, context)
      const baseSchema = rootSchema === undefined ? undefined : Schema.toEncoded(rootSchema)
      if (baseSchema === undefined || ast.segments === undefined ||
        !exactJsonSegments(ast.segments)) return JsonValueSchema
      const edit: JsonEdit = ast.kind === "jsonSet"
        ? { kind: "set", value: (elementSchema(ast.newValue!, context) ?? JsonValueSchema).ast }
        : ast.kind === "jsonInsert"
          ? { kind: "insert", value: (elementSchema(ast.insert!, context) ?? JsonValueSchema).ast,
              after: ast.insertAfter === true }
          : { kind: "delete" }
      const updated = makeSchemaFromAst(editJsonPathAst(baseSchema.ast, ast.segments, edit))
      return ast.kind === "jsonSet" && ast.createMissing === false ? unionSchemas([updated, baseSchema]) : updated
    }
    case "jsonStripNulls": {
      const schema = expressionRuntimeSchema(ast.value!, context)
      return schema ? makeSchemaFromAst(stripJsonNulls(Schema.toEncoded(schema).ast)) : JsonValueSchema
    }
    case "jsonConcat":
    case "jsonMerge": {
      const left = expressionRuntimeSchema(ast.left!, context)
      const right = expressionRuntimeSchema(ast.right!, context)
      return left && right
        ? makeSchemaFromAst(mergeJsonAst(state.dialect, Schema.toEncoded(left).ast, Schema.toEncoded(right).ast))
        : JsonValueSchema
    }
    case "jsonBuildObject":
      return buildStructSchema(ast.entries ?? [], context)
    case "jsonBuildArray":
      return buildTupleSchema(ast.values ?? [], context)
    case "jsonToJson":
    case "jsonToJsonb":
      return jsonCompatibleSchema(elementSchema(ast.value!, context))
    case "jsonKeys":
      return Schema.Array(Schema.String)
  }
}

export const expressionRuntimeSchema = (
  expression: Expression.Any,
  context?: ProjectionScope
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
