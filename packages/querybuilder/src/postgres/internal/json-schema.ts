import * as Schema from "effect/Schema"
import { META_SCHEMA_URI_DRAFT_2020_12 } from "effect/JsonSchema"
import {
  remapColumnDefinition,
  type AnyColumnDefinition,
  type ColumnDefinition,
  type ColumnStateOf
} from "../../internal/column-state.js"
import type { PreserveColumnModifiers } from "../../internal/column.js"
import type * as ExpressionAst from "../../internal/expression-ast.js"
import { isDomain } from "../../internal/datatypes/guards.js"
import { identifier } from "../../internal/fragment.js"
import type { WithJsonPathAccess } from "../../internal/json/path-access.js"
import { makeExpression } from "../../internal/query/plan.js"
import * as Expression from "../../internal/scalar.js"
import type { NonEmptyStringInput } from "../../internal/table-options.js"
import { postgresDatatypes } from "../datatypes/index.js"
import { literal } from "./dsl.js"
import { validateIdentifier } from "./schema-identifier.js"

type JsonKind = "json" | "jsonb"

const jsonKind = (db: Expression.DbType.Any): JsonKind | undefined => {
  if (db.dialect !== "standard" && db.dialect !== "postgres") return undefined
  if (isDomain(db)) return jsonKind(db.base)
  return db.kind === "json" || db.kind === "jsonb" ? db.kind : undefined
}

type JsonInput<Kind extends JsonKind> = Expression.Scalar<
  unknown,
  Expression.DbType.Json<"standard" | "postgres", Kind> |
    (Expression.DbType.Domain<"postgres"> & { readonly variant: Kind }),
  Expression.Nullability,
  string,
  Expression.ScalarKind,
  Expression.BindingId
>

type JsonSchema = Readonly<Record<string, unknown>> | boolean
type JsonColumn = AnyColumnDefinition & JsonInput<JsonKind>

type PostgresDb<Db extends Expression.DbType.Any> =
  Expression.DbType.Base<"postgres", Db["kind"]> & Omit<Db, "dialect">

type PostgresCheckedColumnBase<
  Column extends JsonColumn,
  State extends ColumnStateOf<Column>
> = ColumnDefinition<
  State["select"],
  State["insert"],
  State["update"],
  PostgresDb<State["dbType"]>,
  State["nullable"],
  State["hasDefault"],
  State["generated"],
  State["primaryKey"],
  State["unique"],
  State["references"],
  Exclude<State["dependencies"], undefined>
> & PreserveColumnModifiers<Column>

/** A JSON column with a PostgreSQL JSON Schema check. */
export type PostgresCheckedColumn<Column extends JsonColumn> =
  PostgresCheckedColumnBase<Column, ColumnStateOf<Column>> &
  WithJsonPathAccess<PostgresCheckedColumnBase<Column, ColumnStateOf<Column>>>

interface Options<Extension extends string> {
  /** Schema containing pg_jsonschema. Omit to use the PostgreSQL search path. */
  readonly extensionSchema?: NonEmptyStringInput<Extension>
}

type SchemaMatchNode<Value extends Expression.Any> = {
  readonly kind: "customSql"
  readonly dialect: "postgres"
  readonly extension: "pg_jsonschema"
  readonly readOnly: true
  readonly strings: readonly ["", "(", "::json, ", ")"]
  readonly values: readonly [ReturnType<typeof identifier>, ReturnType<typeof literal<string>>, Value]
}

const matchesSchema = <Value extends Expression.Any>(
  kind: JsonKind,
  value: Value,
  schemaJson: string,
  extensionSchema?: string
): ReturnType<typeof makeExpression<
  boolean,
  ReturnType<typeof postgresDatatypes.boolean>,
  Expression.NullabilityOf<Value>,
  "postgres",
  Expression.KindOf<Value>,
  Expression.DependenciesOf<Value>,
  SchemaMatchNode<Value>
>> => {
  const input = value[Expression.TypeId]
  if (jsonKind(input.dbType) !== kind) {
    throw new Error(`matchesSchema requires a PostgreSQL-compatible ${kind} expression`)
  }

  const functionName = `${kind}_matches_schema`
  const functionRef = extensionSchema === undefined
    ? identifier(functionName)
    : identifier(validateIdentifier(extensionSchema), functionName)
  const schemaLiteral = literal(schemaJson)
  const call: SchemaMatchNode<Value> = {
    kind: "customSql",
    dialect: "postgres",
    extension: "pg_jsonschema",
    readOnly: true,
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
export const jsonMatchesSchema = <Value extends JsonInput<"json">, const Extension extends string = string>(
  value: Value,
  schema: JsonSchema,
  options?: Options<Extension>
): ReturnType<typeof matchesSchema<Value>> =>
  matchesSchema("json", value, JSON.stringify(schema), options?.extensionSchema)

/** Validates a jsonb expression against a JSON Schema using pg_jsonschema. */
export const jsonbMatchesSchema = <Value extends JsonInput<"jsonb">, const Extension extends string = string>(
  value: Value,
  schema: JsonSchema,
  options?: Options<Extension>
): ReturnType<typeof matchesSchema<Value>> =>
  matchesSchema("jsonb", value, JSON.stringify(schema), options?.extensionSchema)

const deriveJsonSchema = (codec: Schema.Top): JsonSchema => {
  const { schema, definitions } = Schema.toJsonSchemaDocument(Schema.toEncoded(codec))
  return {
    ...schema,
    $schema: META_SCHEMA_URI_DRAFT_2020_12,
    $defs: definitions
  }
}

/** Checks a json or jsonb column against its encoded codec or an explicit JSON Schema. */
export const checkJsonSchema = <const Name extends string, const Extension extends string = string>(
  options: Options<Extension> & {
    readonly name?: NonEmptyStringInput<Name>
    readonly schema?: JsonSchema
  } = {}
) => {
  const { schema, extensionSchema } = options
  const explicitSchema = schema === undefined ? undefined : JSON.stringify(schema)
  const name = options.name !== undefined
    ? validateIdentifier(options.name)
    : (columnName: string) => validateIdentifier(`${columnName}_json_schema_check`)
  return <Column extends JsonColumn>(column: Column): PostgresCheckedColumn<Column> => {
    const dbType = column[Expression.TypeId].dbType
    const kind = jsonKind(dbType)
    if (kind === undefined) {
      throw new Error("checkJsonSchema requires a PostgreSQL-compatible json or jsonb column")
    }
    return remapColumnDefinition(column, {
      metadata: {
        ...column.metadata,
        dbType: { ...dbType, dialect: "postgres" },
        checks: [
          ...(column.metadata.checks ?? []),
          {
            name,
            predicate: (value) => matchesSchema(
              kind,
              value,
              explicitSchema ?? JSON.stringify(deriveJsonSchema(value.schema)),
              extensionSchema
            )
          }
        ]
      }
    }) as unknown as PostgresCheckedColumn<Column>
  }
}
