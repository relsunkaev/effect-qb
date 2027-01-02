import { isDomain } from "../../internal/datatypes/guards.js"
import * as Ast from "../../internal/expression-ast.js"
import type { AstBackedExpression } from "../../internal/query/dsl-expression-types.js"
import { isExpressionValue } from "../../internal/query/dsl-runtime.js"
import { makeExpression, type ExpressionInput } from "../../internal/query/plan.js"
import { functionCall, type CallArguments, type FunctionResult } from "../../internal/query/function-call.js"
import type { SafeSqlIdentifierPathInput } from "../../internal/table-options.js"
import { bigIntStringSchema } from "../../internal/runtime/value.js"
import * as Scalar from "../../internal/scalar.js"
import { postgresDatatypes as postgresType } from "../datatypes/index.js"
import { cast, literal, uuidGenerateV4 as uuid } from "../internal/dsl.js"
import { isSequenceDefinition, type AnySequenceDefinition, type SequenceDefinition } from "../sequence.js"
import { arrayExpression, type ArrayConstraint, type ArrayExpression, type ArrayValues } from "./array.js"
import * as time from "./temporal.js"

export interface GeneratedUuid extends AstBackedExpression<
  string, Scalar.DbType.Base<"postgres", "uuid">, "never", "postgres", "scalar", never,
  Ast.FunctionCallNode<"uuid_generate_v4", readonly []>
> {}

export const uuidGenerateV4: () => GeneratedUuid = uuid

const safeUnquotedIdentifier = /^[a-z_][a-z0-9_$]*$/

const quoteIdentifier = (value: string): string =>
  `"${value.replaceAll("\"", "\"\"")}"`

const renderIdentifier = (value: string): string =>
  safeUnquotedIdentifier.test(value)
    ? value
    : quoteIdentifier(value)

const renderQualifiedSequenceName = (
  value: AnySequenceDefinition
): string =>
  value.schemaName === undefined || value.schemaName === "public"
    ? renderIdentifier(value.name)
    : `${renderIdentifier(value.schemaName)}.${renderIdentifier(value.name)}`

// PostgreSQL pg_cast lists exactly these implicit conversions to regclass.
// A number supplied directly is a floating-point literal in the DSL.
const sequenceKinds = ["text", "varchar", "regclass", "oid", "int2", "int4", "int8", "int", "integer", "bigint", "null"] as const
type SequenceKind<Db> = Db extends { readonly base: infer Base } ? SequenceKind<Base>
  : Db extends { readonly kind: infer Kind } ? Kind : never

type SequenceInput = AnySequenceDefinition | string | null | Scalar.Scalar<
  unknown, Scalar.DbType.Base<"standard" | "postgres", string>, Scalar.Nullability,
  "standard" | "postgres", Scalar.ScalarKind, string
>

type NameValue<V> = V extends { readonly [Ast.TypeId]: Ast.LiteralNode<infer Name> } ? Name : V
type SequenceArgument<V extends SequenceInput> =
  [Extract<NameValue<V>, "" | `${string}\0${string}`>] extends [never]
    ? [SequenceKind<Scalar.DbTypeOf<Extract<V, Scalar.Any>>>] extends [typeof sequenceKinds[number]] ? V : never
    : never

type Reference = AstBackedExpression<
  string, ReturnType<typeof postgresType.regclass>, "never", "postgres", "scalar", never,
  Ast.CastNode<ReturnType<typeof literal<string>>, ReturnType<typeof postgresType.regclass>>
>

type Argument<V extends SequenceInput> = V extends Scalar.Any ? V
  : V extends AnySequenceDefinition ? Reference
  : ReturnType<typeof literal<Extract<V, string | null>>>

export interface NextValue<V extends SequenceInput, Name extends "nextval" | "pg_catalog.nextval" = "nextval"> extends AstBackedExpression<
  Scalar.BigIntString, ReturnType<typeof postgresType.int8>, Scalar.NullabilityOf<Argument<V>>,
  "postgres", Scalar.KindOf<Argument<V>>, Scalar.DependenciesOf<Argument<V>>,
  Ast.FunctionCallNode<Name, readonly [Argument<V>]>
> {}

/** Advance a sequence. PostgreSQL's strict nextval(regclass) propagates SQL NULL. */
export function nextVal(value: AnySequenceDefinition): NextValue<SequenceDefinition<string, string | undefined>>
export function nextVal<const V extends SequenceInput>(value: V & SequenceArgument<NoInfer<V>>): NextValue<V>
export function nextVal(value: SequenceInput): Scalar.Any {
  return sequenceCall("nextval", value)
}

const sequenceCall = (name: "nextval" | "pg_catalog.nextval", value: unknown): Scalar.Any & { readonly [Ast.TypeId]: Ast.FunctionCallNode } => {
  const input = isSequenceDefinition(value)
    ? cast(literal(renderQualifiedSequenceName(value)), postgresType.regclass())
    : value === null || typeof value === "string" ? literal(value) : value
  if (!isExpressionValue(input)) throw new TypeError("Expected a PostgreSQL sequence or expression")
  const ast = (input as { readonly [Ast.TypeId]?: Ast.Any })[Ast.TypeId]
  if (ast?.kind === "literal" && typeof ast.value === "string" && (ast.value.trim() === "" || ast.value.includes("\0"))) {
    throw new TypeError("Expected a nonempty sequence name")
  }
  const state = input[Scalar.TypeId]
  let db: Scalar.DbType.Any = state?.dbType
  while (db && isDomain(db)) db = db.base
  if (!state || !["standard", "postgres"].includes(state.dialect) ||
    !["standard", "postgres"].includes(db?.dialect) || !sequenceKinds.some(kind => kind === db.kind)) {
    throw new TypeError("nextVal requires a sequence, sequence name or regclass-compatible expression")
  }
  return makeExpression({
    runtime: undefined as unknown as Scalar.BigIntString, dbType: postgresType.int8(), runtimeSchema: bigIntStringSchema(),
    nullability: state.nullability, dialect: "postgres", kind: state.kind, dependencies: state.dependencies
  }, { kind: "function", name, args: [input] })
}

export function call<const Name extends string, const V extends ArrayValues>(
  name: Name & (Lowercase<Name> extends "array" ? unknown : never),
  ...values: V & ArrayConstraint<NoInfer<V>>
): ArrayExpression<V>
export function call<const Name extends string, const V extends SequenceInput>(
  name: Name & (Lowercase<Name> extends "nextval" | "pg_catalog.nextval" ? unknown : never),
  value: V & SequenceArgument<NoInfer<V>>
): NextValue<V, Lowercase<Name> & ("nextval" | "pg_catalog.nextval")>
export function call<const Name extends string>(
  name: Name & (Lowercase<Name> extends "uuid_generate_v4" ? unknown : never)
): ReturnType<typeof uuidGenerateV4>
export function call<const Name extends string, const V extends readonly ExpressionInput[]>(
  name: Name & SafeSqlIdentifierPathInput<Name>,
  ...args: CallArguments<"postgres", Name, V>
): FunctionResult<"postgres", Lowercase<Name>, V>
export function call(name: string, ...args: readonly (ExpressionInput | AnySequenceDefinition)[]): Scalar.Any {
  const key = name.toLowerCase()
  if (key === "nextval" || key === "pg_catalog.nextval") {
    if (args.length !== 1) throw new TypeError("nextval requires one sequence")
    return sequenceCall(key, args[0])
  }
  if (key === "uuid_generate_v4") {
    if (args.length !== 0) throw new TypeError("uuid_generate_v4 takes no arguments")
    return uuidGenerateV4()
  }
  if (args.some(isSequenceDefinition)) throw new TypeError("Sequence argument requires nextval")
  if (key === "array") return arrayExpression(args as readonly ExpressionInput[])
  return functionCall({
    dialect: "postgres", literal, time, extract: postgresType.numeric, text: postgresType.text
  }, name, args as readonly ExpressionInput[])
}
