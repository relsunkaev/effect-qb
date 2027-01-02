import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"

import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import type * as JsonPath from "../json/path.js"
import { indexMatches, memberAst, storedAstAtPath, unionAst } from "../json/schema-path.js"
import type { ProjectionScope } from "../projection-model.js"
import { isJsonDbType } from "./driver-value-mapping.js"
import { isRecord, runtimeTag } from "./value-validation.js"
import {
  lazySchema,
  bigIntStringSchema,
  decimalStringSchema,
  instantStringSchema,
  jsonValueSchema,
  localDateStringSchema,
  localDateTimeStringSchema,
  localTimeStringSchema,
  offsetTimeStringSchema,
  yearStringSchema
} from "./value.js"
import type { RuntimeTag } from "../datatypes/shape.js"

export type RuntimeSchema = Schema.Top

const schemaCache = new WeakMap<Expression.Any, RuntimeSchema | undefined>()

const finiteNumberSchema = /*#__PURE__*/ lazySchema(() => Schema.Number.check(Schema.isFinite()))

const runtimeSchemas: Readonly<Record<RuntimeTag, () => RuntimeSchema | undefined>> = {
  string: () => Schema.String,
  number: finiteNumberSchema,
  bigintString: bigIntStringSchema,
  boolean: () => Schema.Boolean,
  json: jsonValueSchema,
  localDate: localDateStringSchema,
  localTime: localTimeStringSchema,
  offsetTime: offsetTimeStringSchema,
  localDateTime: localDateTimeStringSchema,
  instant: instantStringSchema,
  year: yearStringSchema,
  decimalString: decimalStringSchema,
  bytes: () => Schema.Uint8Array,
  array: () => Schema.Array(Schema.Unknown),
  record: () => Schema.Record(Schema.String, Schema.Unknown),
  null: () => Schema.Null,
  unknown: () => undefined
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
  const tag = runtimeTag(dbType)
  return tag !== undefined && Object.hasOwn(runtimeSchemas, tag) ? runtimeSchemas[tag]() : undefined
}

const makeSchemaFromAst = (ast: SchemaAST.AST): RuntimeSchema =>
  Schema.make<RuntimeSchema>(ast)

/** The decoded value of a transformed field can have several valid SQL spellings. */
export const hasTransformedJsonField = (ast: SchemaAST.AST, path: readonly string[]): boolean => {
  const [head, ...tail] = path
  if (head === undefined) return ast.encoding !== undefined
  if (ast._tag === "Suspend") return hasTransformedJsonField(ast.thunk(), path)
  if (ast._tag === "Union") return ast.types.some(member => hasTransformedJsonField(member, path))
  const property = memberAst(ast, head)
  if (property !== undefined) return hasTransformedJsonField(property, tail)
  if (!ast.encoding || ast._tag !== "Objects") return false
  // encodeKeys preserves each property's encoded AST under its new name.
  // Ignore unrelated transforms, regardless of the order of the keys.
  const encoded = memberAst(SchemaAST.toEncoded(ast), head)
  return encoded !== undefined && ast.propertySignatures.some(
    ({ type }) => SchemaAST.toEncoded(type) === encoded && hasTransformedJsonField(type, tail)
  )
}

const exactJsonSegments = (
  segments: readonly JsonPath.CanonicalSegment[]
): segments is readonly (JsonPath.KeySegment | JsonPath.IndexSegment)[] =>
  segments.every((segment) => segment.kind === "key" || segment.kind === "index")

const isLiteral = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"

// JSON literals are operands too. Their keys and tuple positions determine
// which stored fields an insert or a merge can change.
const literalJsonAst = (value: unknown): SchemaAST.AST => {
  if (Array.isArray(value)) return new SchemaAST.Arrays(false, value.map(literalJsonAst), [])
  if (isRecord(value)) return new SchemaAST.Objects(Object.entries(value).map(([key, item]) =>
    new SchemaAST.PropertySignature(key, literalJsonAst(item))
  ), [])
  if (value === null) return Schema.Null.ast
  return isLiteral(value) ? Schema.Literal(value).ast : jsonValueSchema().ast
}

// SQLite creates intermediate containers during json_set and json_insert.
// Creating one is safe if the next path component supplies its only required
// member. A missing parent and a parent whose value is JSON null are distinct.
const canCreateParent = (ast: SchemaAST.AST, segment: JsonPath.ExactSegment): boolean => {
  switch (ast._tag) {
    case "Suspend": return canCreateParent(ast.thunk(), segment)
    case "Union": return ast.types.some(member => canCreateParent(member, segment))
    case "Null": return false
    case "Objects": return segment.kind === "key" && ast.propertySignatures.every(property =>
      property.name === segment.key || property.type.context?.isOptional)
    case "Arrays": return segment.kind === "index" && ast.elements.every((element, index) =>
      index === segment.index || element.context?.isOptional)
    default: return true
  }
}

/** Require only the deepest parent that cannot be constructed completely. */
export const requiredJsonParent = (
  expression: Expression.Any, segments: readonly JsonPath.ExactSegment[]
): number => {
  const schema = expressionRuntimeSchema(expression)
  if (!schema || schema === jsonValueSchema()) return 0
  let current = SchemaAST.toEncoded(schema.ast)
  let required = 0
  for (let index = 1; index < segments.length; index++) {
    const part = segments[index - 1]!
    const child = memberAst(current, part.kind === "key" ? part.key : part.index)
    if (!child) break
    current = child
    if (!canCreateParent(current, segments[index]!)) required = index
  }
  return required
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
  if (ast === jsonValueSchema().ast) return ast
  if (ast._tag === "Suspend") return editJsonPathAst(ast.thunk(), segments, edit)
  if (ast._tag === "Union") {
    return unionAst(ast.types.map((member) => editJsonPathAst(member, segments, edit)))!
  }
  if (head.kind === "key" && ast._tag === "Objects") {
    const existing = ast.propertySignatures.find((property) => property.name === head.key)
    const child = existing?.type ?? memberAst(ast, head.key)
    const siblings = ast.propertySignatures.filter((property) => property.name !== head.key)
    if (!tail.length && edit.kind === "delete") return new SchemaAST.Objects(siblings, ast.indexSignatures)
    if (tail.length && !child) return ast
    let field = editJsonPathAst(child ?? jsonValueSchema().ast, tail, edit)
    if (tail.length && (!existing || child?.context?.isOptional)) field = optional(field)
    if (!tail.length && edit.kind === "insert" && child) {
      // Object insertion is a no-op if the key already exists.
      if (existing && !child.context?.isOptional) return ast
      field = unionAst([child, edit.value])!
    }
    // Effect validates explicit properties against matching index signatures
    // too. The edited key now has its own schema. Keep the original index
    // constraints on every other key, including template-literal records.
    const indexes = ast.indexSignatures.map(index => {
      const matches = indexMatches(index.parameter)
      if (!matches(head.key)) return index
      const remaining = Schema.String.check(Schema.makeFilter(key => key !== head.key && matches(key)))
      return new SchemaAST.IndexSignature(remaining.ast, index.type)
    })
    return new SchemaAST.Objects([
      ...siblings,
      new SchemaAST.PropertySignature(head.key, field)
    ], indexes)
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
      unionAst([...members, ...updated]) ?? jsonValueSchema().ast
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
  if (depth >= 12) return jsonValueSchema().ast
  if (right._tag === "Unknown" || right._tag === "Any") return jsonValueSchema().ast
  if (right._tag === "Suspend") return mergeJsonAst(dialect, left, right.thunk(), depth)
  if (right._tag === "Union") return unionAst(right.types.map(item => mergeJsonAst(dialect, left, item, depth)))!
  if (dialect === "sqlite" && right._tag !== "Objects") return right
  if (left._tag === "Unknown" || left._tag === "Any") return jsonValueSchema().ast
  if (left._tag === "Suspend") return mergeJsonAst(dialect, left.thunk(), right, depth)
  if (left._tag === "Union") return unionAst(left.types.map(item => mergeJsonAst(dialect, item, right, depth)))!
  if (right._tag === "Objects" && (left._tag === "Objects" || dialect === "sqlite")) {
    const base = left._tag === "Objects" ? left : undefined
    // A record with dynamic keys can overwrite any statically known field.
    if (base?.indexSignatures.length || right.indexSignatures.length) {
      return Schema.Record(Schema.String, jsonValueSchema()).ast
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
      return isLiteral(ast.literal)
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
  return isJsonCompatibleAst(schema.ast) ? schema : jsonValueSchema()
}

const elementSchema = (
  expression: Expression.Any,
  context?: ProjectionScope,
  encoded = true
): RuntimeSchema | undefined => {
  const schema = expressionRuntimeSchema(expression, context)
  // JSON carries stored values even when the codec is derived from a CASE,
  // COALESCE, or aggregate. Native arrays keep the full element codec.
  const stored = encoded && schema !== undefined ? Schema.toEncoded(schema) : schema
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
    entries.map((entry) => [entry.key, elementSchema(entry.value, context) ?? jsonValueSchema()])
  )
  return Schema.Struct(fields as Record<string, RuntimeSchema>)
}

const buildTupleSchema = (values: readonly Expression.Any[], context?: ProjectionScope): RuntimeSchema =>
  Schema.Tuple(values.map((value) => elementSchema(value, context) ?? jsonValueSchema()))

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

const booleanKinds = new Set<ExpressionAst.Any["kind"]>([
  "isNull", "isNotNull", "not", "eq", "neq", "lt", "lte", "gt", "gte", "like", "ilike",
  "isDistinctFrom", "isNotDistinctFrom", "contains", "containedBy", "overlaps", "and", "or",
  "in", "notIn", "between", "exists", "inSubquery", "comparisonAny", "comparisonAll",
  "jsonHasKey", "jsonKeyExists", "jsonHasAnyKeys", "jsonHasAllKeys", "jsonPathExists", "jsonPathMatch"
])

const stringKinds = new Set<ExpressionAst.Any["kind"]>([
  "upper", "lower", "concat", "jsonGetText", "jsonPathText", "jsonAccessText", "jsonTraverseText", "jsonTypeOf"
])

// Constructors for JSON writes and object builders carry this resolver.
// Reading a column (including a JSON path) does not require the schema
// transforms for changing stored documents.
export const jsonSchema = (
  ast: ExpressionAst.Any, dialect: string, context?: ProjectionScope
): RuntimeSchema | undefined => {
  switch (ast.kind) {
    case "jsonDelete":
    case "jsonDeletePath":
    case "jsonRemove":
    case "jsonInsert":
    case "jsonSet": {
      const rootSchema = expressionRuntimeSchema(ast.base!, context)
      const baseSchema = rootSchema === undefined ? undefined : Schema.toEncoded(rootSchema)
      if (baseSchema === undefined || ast.segments === undefined ||
        !exactJsonSegments(ast.segments)) return jsonValueSchema()
      const edit: JsonEdit = ast.kind === "jsonSet"
        ? { kind: "set", value: (elementSchema(ast.newValue!, context) ?? jsonValueSchema()).ast }
        : ast.kind === "jsonInsert"
          ? { kind: "insert", value: (elementSchema(ast.insert!, context) ?? jsonValueSchema()).ast,
              after: ast.insertAfter === true }
          : { kind: "delete" }
      const updated = makeSchemaFromAst(editJsonPathAst(baseSchema.ast, ast.segments, edit))
      return ast.kind === "jsonSet" && ast.createMissing === false ? unionSchemas([updated, baseSchema]) : updated
    }
    case "jsonStripNulls": {
      const schema = expressionRuntimeSchema(ast.value!, context)
      return schema ? makeSchemaFromAst(stripJsonNulls(Schema.toEncoded(schema).ast)) : jsonValueSchema()
    }
    case "jsonConcat":
    case "jsonMerge": {
      const left = expressionRuntimeSchema(ast.left!, context)
      const right = expressionRuntimeSchema(ast.right!, context)
      return left && right
        ? makeSchemaFromAst(mergeJsonAst(dialect, Schema.toEncoded(left).ast, Schema.toEncoded(right).ast))
        : jsonValueSchema()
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

const deriveRuntimeSchema = (
  expression: Expression.Any,
  context?: ProjectionScope,
  windowed = false
): RuntimeSchema | undefined => {
  const state = expression[Expression.TypeId]
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  const schema = context?.source(expression)?.codec ?? state.runtimeSchema
  // A value window carries its input codec for binding literals. At projection
  // time resolve that input again with the joins visible to the window.
  if (schema !== undefined && !(context && ast?.kind === "window")) return schema
  switch (ast.kind) {
    case "function": {
      if (!ast.collection) return
      const json = ast.collection !== "array"
      const owner = windowed ? context : context?.aggregate(expression)
      const item = elementSchema(ast.args.at(-1)!, owner, json) ?? (json ? jsonValueSchema() : Schema.Unknown)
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
      if (isLiteral(ast.value)) return Schema.Literal(ast.value)
      return runtimeSchemaForDbType(state.dbType)
    case "cast":
      return runtimeSchemaForDbType(ast.target)
    case "count":
      return runtimeSchemaForDbType(state.dbType)
    case "jsonLength":
      return finiteNumberSchema()
    case "max":
    case "min":
      return expressionRuntimeSchema(ast.value, context)
    case "case":
      return deriveCaseSchema(ast, context)
    case "coalesce":
      return unionSchemas(ast.values.map((value) => expressionRuntimeSchema(value, context)))
    case "window": {
      // A CASE guard can narrow this row, but a window reads other rows
      // from the query after WHERE and before the guard.
      if (!ast.value) return runtimeSchemaForDbType(state.dbType)
      const rows = context?.window ?? context
      // OVER keeps a collection local even when all its arguments are outer references.
      if (ast.function === "over") return deriveRuntimeSchema(ast.value, rows, true)
      const input = expressionRuntimeSchema(ast.value, rows)
      // An empty array, for example, needs no wider element codec.
      if (!ast.defaultValue || !context || (input && Schema.is(input)(ast.defaultValue[Expression.TypeId].runtime))) return input
      return unionSchemas([input, expressionRuntimeSchema(ast.defaultValue)])
    }
    case "jsonGet":
    case "jsonPath":
    case "jsonAccess":
    case "jsonTraverse": {
      const rootSchema = expressionRuntimeSchema(ast.base!, context)
      const subAst = rootSchema && ast.segments && storedAstAtPath(rootSchema.ast, ast.segments)
      return subAst === undefined ? jsonValueSchema() : makeSchemaFromAst(subAst)
    }
    default:
      if (booleanKinds.has(ast.kind)) return Schema.Boolean
      if (stringKinds.has(ast.kind)) return Schema.String
      if ("jsonSchema" in ast) return ast.jsonSchema?.(ast, state.dialect, context)
  }
}

export const expressionRuntimeSchema = (
  expression: Expression.Any,
  context?: ProjectionScope
): RuntimeSchema | undefined => {
  if (context === undefined && schemaCache.has(expression)) return schemaCache.get(expression)
  const resolved = deriveRuntimeSchema(expression, context) ?? runtimeSchemaForDbType(expression[Expression.TypeId].dbType)
  if (context === undefined) schemaCache.set(expression, resolved)
  return resolved
}
