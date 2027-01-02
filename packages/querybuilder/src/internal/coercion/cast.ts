import { postgresKind } from "../datatypes/postgres-kind.js"
import type * as SchemaAST from "effect/SchemaAST"
import { hasSubtype, isArray, isComposite, isDomain } from "../datatypes/guards.js"
import type { FamilyOfDbType } from "../datatypes/lookup.js"
import {
  mysqlUnsupportedCastKinds,
  type portableDatatypeFamilies,
  postgresAdditionalCastTargets,
  postgresStringCastKinds
} from "../datatypes/matrix.js"
import * as ExpressionAst from "../expression-ast.js"
import { storedAstAtPath } from "../json/schema-path.js"
import type { StoredOf } from "../json/storage.js"
import type { JsonEditRoot } from "../json/types.js"
import * as Expression from "../scalar.js"
import { mergeDialect } from "./dialect.js"
import type { CastTargetError } from "./errors.js"
import type { CanCastDbType } from "./rules.js"

// PostgreSQL checks JSONB scalar casts against the stored JSON token, before
// any driver mapping or Effect schema decodes the result.
// A missing path or SQL NULL propagates. A stored JSON null is a token
// that PostgreSQL 16 rejects, even for a numeric or boolean target.
type StoredToken<Value extends Expression.Any> =
  null extends StoredOf<Value> ? JsonEditRoot<Value> : StoredOf<Value>

type JsonbCompatible<Value, Target extends Expression.DbType.Any> =
  Value extends Expression.Any
    ? FamilyOfDbType<Target> extends "numeric" | "integer" | "real"
      ? [StoredToken<Value>] extends [number] ? true : false
      : FamilyOfDbType<Target> extends "boolean"
        ? [StoredToken<Value>] extends [boolean] ? true : false
        : true
    : true

type SourceOfCast<Db extends Expression.DbType.Any> =
  Db extends { readonly family: "null" }
    ? Db & { readonly castTargets: typeof portableDatatypeFamilies.null.castTargets }
    : Db

export type CheckedCastTarget<
  Value,
  Source extends Expression.DbType.Any,
  Target extends Expression.DbType.Any,
  Dialect extends string
> = 0 extends (1 & Value) | (1 & Target) ? Target
  : CanCastDbType<SourceOfCast<Source>, Target, Dialect> extends true
    ? Source extends Expression.DbType.Json<"postgres", "jsonb">
      ? JsonbCompatible<Value, Target> extends true ? Target : CastTargetError<Source, Target, Dialect>
      : Target
    : CastTargetError<Source, Target, Dialect>

const storedShape = (expression: Expression.Any) => {
  const node = (expression as { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any })[ExpressionAst.TypeId]
  if (node?.kind === "jsonGet" || node?.kind === "jsonPath") {
    const root = node.base?.[Expression.TypeId].runtimeSchema
    return root && node.segments && storedAstAtPath(root.ast, node.segments)
  }
  const schema = expression[Expression.TypeId].runtimeSchema
  return schema && storedAstAtPath(schema.ast, [])
}

const invalidJsonToken = (ast: SchemaAST.AST, expected: "number" | "boolean"): boolean => {
  switch (ast._tag) {
    case "Union": return ast.types.some(token => invalidJsonToken(token, expected))
    case "Literal": return typeof ast.literal !== expected
    case "Number": return expected !== "number"
    case "Boolean": return expected !== "boolean"
    case "Null": case "String": case "Objects": case "Arrays": return true
    default: return false
  }
}

const strings: readonly string[] = postgresStringCastKinds
const targets: Readonly<Record<string, readonly string[]>> = postgresAdditionalCastTargets
const unsupportedMySQL: readonly string[] = mysqlUnsupportedCastKinds

const structured = (db: Expression.DbType.Any) =>
  isArray(db) || hasSubtype(db) || isComposite(db) ||
  ("variant" in db && (db.variant === "enum" || db.variant === "set"))

const supportsPostgresCast = (from: Expression.DbType.Any, to: Expression.DbType.Any): boolean => {
  if (isDomain(from)) return supportsPostgresCast(from.base, to)
  if (isDomain(to)) return supportsPostgresCast(from, to.base)
  const source = postgresKind(from)
  const result = postgresKind(to)
  if (source === "null" || source === result || strings.includes(source) || strings.includes(result)) return true
  if (Object.hasOwn(targets, source) && Object.hasOwn(targets, result)) return targets[source]!.includes(result)
  if (isArray(from) && isArray(to)) return supportsPostgresCast(from.element, to.element)
  const fromStructured = structured(from)
  const toStructured = structured(to)
  // Leave custom scalar descriptors with no declared family to their author.
  if ((!fromStructured && !from.family) || (!toStructured && !to.family)) return true
  return !fromStructured && !toStructured
}

/** Untyped callers get the same native checks for modeled pairs. A custom
 * descriptor or an unknown stored shape remains a caller assertion. */
export const castDialect = (builder: string, expression: Expression.Any, target: Expression.DbType.Any): string => {
  const state = expression[Expression.TypeId]
  const dialect = mergeDialect(builder, state.dialect, state.dbType.dialect, target.dialect)
  if (dialect === "mysql" && unsupportedMySQL.includes(target.kind)) {
    throw new TypeError(`Unsupported MySQL cast target ${target.kind}`)
  }
  if (dialect !== "postgres" && dialect !== "standard") return dialect
  const source = postgresKind(state.dbType)
  const result = postgresKind(target)
  if (!supportsPostgresCast(state.dbType, target)) {
    throw new TypeError(`Unsupported cast from ${source} to ${result}`)
  }
  if (source === "jsonb" && result !== "json" && result !== "jsonb" && targets.jsonb!.includes(result)) {
    const shape = storedShape(expression)
    if (shape && invalidJsonToken(shape, result === "bool" ? "boolean" : "number")) {
      throw new TypeError(`Cannot cast this JSONB value to ${result}`)
    }
  }
  return dialect
}
