import * as Schema from "effect/Schema"
import type * as ExpressionAst from "../../internal/expression-ast.js"
import { identifier } from "../../internal/fragment.js"
import { makeExpression } from "../../internal/query/plan.js"
import * as Expression from "../../internal/scalar.js"
import { postgresDatatypes } from "../datatypes/index.js"
import { literal } from "./dsl.js"

type JsonKind = "json" | "jsonb"

type JsonInput<Kind extends JsonKind> = Expression.Scalar<
  unknown,
  Expression.DbType.Json<"standard" | "postgres", Kind>,
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type JsonSchema = Readonly<Record<string, unknown>> | boolean

interface Options {
  /** Schema containing pg_jsonschema. Omit to use the PostgreSQL search path. */
  readonly extensionSchema?: string
}

const matchesSchema = <Value extends JsonInput<JsonKind>>(
  kind: JsonKind,
  value: Value,
  schema: JsonSchema,
  options?: Options
) => {
  const input = value[Expression.TypeId]
  if (input.dbType.kind !== kind || (input.dbType.dialect !== "standard" && input.dbType.dialect !== "postgres")) {
    throw new Error(`matchesSchema requires a PostgreSQL-compatible ${kind} expression`)
  }

  const functionName = `${kind}_matches_schema`
  const extensionSchema = options?.extensionSchema
  const functionRef = extensionSchema === undefined
    ? identifier(functionName)
    : identifier(extensionSchema, functionName)
  const schemaLiteral = literal(JSON.stringify(schema))
  const call = {
    kind: "customSql",
    dialect: "postgres",
    strings: ["", "(", "::json, ", ")"],
    values: [functionRef, schemaLiteral, value]
  } as const satisfies ExpressionAst.CustomSqlNode

  return makeExpression<
    boolean,
    ReturnType<typeof postgresDatatypes.boolean>,
    Expression.NullabilityOf<Value>,
    "postgres",
    Expression.KindOf<Value>,
    Expression.DependenciesOf<Value>,
    typeof call
  >({
    runtime: undefined as unknown as boolean,
    dbType: postgresDatatypes.boolean(),
    runtimeSchema: Schema.Boolean,
    nullability: input.nullability as Expression.NullabilityOf<Value>,
    dialect: "postgres",
    kind: input.kind as Expression.KindOf<Value>,
    dependencies: input.dependencies
  }, call)
}

/** Validates a json expression against a JSON Schema using pg_jsonschema. */
export const jsonMatchesSchema = <Value extends JsonInput<"json">>(
  value: Value,
  schema: JsonSchema,
  options?: Options
) => matchesSchema("json", value, schema, options)

/** Validates a jsonb expression against a JSON Schema using pg_jsonschema. */
export const jsonbMatchesSchema = <Value extends JsonInput<"jsonb">>(
  value: Value,
  schema: JsonSchema,
  options?: Options
) => matchesSchema("jsonb", value, schema, options)
