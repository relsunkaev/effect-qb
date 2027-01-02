import * as Schema from "effect/Schema"
import {
  remapColumnDefinition,
  type AnyColumnDefinition,
  type ColumnCheck,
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
import { postgresDatatypes } from "../datatypes/index.js"
import { makeDialectLiteral, type DialectLiteralExpression } from "../../internal/query/literal.js"
import { profile, type BoolDb, type Dialect, type NullDb, type NumericDb, type TextDb, type TimestampDb } from "./profile.js"
import { deriveJsonSchema, type JsonSchema } from "./json-schema-document.js"
import type { Provenance, Report, Reviewed } from "../json-schema.js"
import { type IdentifierInput, validateIdentifier } from "./schema-identifier.js"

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
>

// ColumnDefinition intersects every check tuple with readonly ColumnCheck[].
// Spreading the intersection directly widens all earlier entries to an array.
type CheckTuple<Checks extends readonly ColumnCheck[], Result extends readonly ColumnCheck[] = readonly []> =
  number extends Checks["length"] ? Checks
  : Result["length"] extends Checks["length"] ? Result
  : CheckTuple<Checks, readonly [...Result, Checks[Result["length"]]]>

type ChecksOf<Column extends JsonColumn> =
  Column["metadata"] extends { readonly checks: infer Checks extends readonly ColumnCheck[] } ? CheckTuple<Checks> : readonly []

/** A JSON column with a PostgreSQL JSON Schema check and its policy. */
export type PostgresCheckedColumn<
  Column extends JsonColumn,
  Source extends Provenance = Provenance,
  Name extends string | undefined = string | undefined
> = PostgresCheckedColumnBase<Column, ColumnStateOf<Column>> &
  // JSON path navigation only needs the stored shape. Feed it the base
  // definition so it does not recursively inspect the modifier history.
  WithJsonPathAccess<PostgresCheckedColumnBase<Column, ColumnStateOf<Column>>> &
  PreserveColumnModifiers<Column, false, true> & {
    readonly metadata: {
      readonly checks: readonly [...ChecksOf<Column>, {
        readonly name: Name extends string ? Name : (columnName: string) => string
        readonly predicate: ColumnCheck["predicate"]
        readonly source: Source
        readonly extension: "pg_jsonschema"
      }]
    }
  }

interface Options<Extension extends string> {
  /** Schema containing pg_jsonschema. Omit to use the PostgreSQL search path. */
  readonly extensionSchema?: IdentifierInput<Extension>
}

type SchemaMatchNode<Value extends Expression.Any> = {
  readonly kind: "customSql"
  readonly dialect: "postgres"
  readonly extension: "pg_jsonschema"
  readonly readOnly: true
  readonly strings: readonly ["", "(", "::json, ", ")"]
  readonly values: readonly [ReturnType<typeof identifier>, DialectLiteralExpression<string, Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb>, Value]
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
  const schemaLiteral = makeDialectLiteral(profile, schemaJson)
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

type DocumentInput = Report | Reviewed | { readonly source?: never; readonly schema?: JsonSchema }
type SourceOf<Input> = Input extends { readonly source: infer S extends Provenance } ? S :
  Input extends { readonly schema: JsonSchema } ? "explicit" :
  "schema" extends keyof Input ? "derived" | "explicit" : "derived"
type NameOf<Input> = Input extends { readonly name: infer N extends string } ? N : undefined

/** Checks a json or jsonb column against its encoded codec or an explicit JSON Schema. */
export const checkJsonSchema = <
  const Name extends string,
  const Extension extends string = string,
  const Input extends DocumentInput & { readonly name?: string; readonly extensionSchema?: string } = {}
>(
  options?: Input & Options<Extension> & { readonly name?: IdentifierInput<Name> }
) => {
  const { schema, extensionSchema } = options ?? {}
  const source = options?.source ?? (schema === undefined ? "derived" : "explicit")
  const explicitSchema = schema === undefined ? undefined : JSON.stringify(schema)
  const name = options?.name !== undefined
    ? validateIdentifier(options.name)
    : (columnName: string) => validateIdentifier(`${columnName}_json_schema_check`)
  return <Column extends JsonColumn>(column: Column): PostgresCheckedColumn<Column, SourceOf<Input>, NameOf<Input>> => {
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
            source,
            extension: "pg_jsonschema",
            predicate: (value) => matchesSchema(
              kind,
              value,
              explicitSchema ?? JSON.stringify(deriveJsonSchema(value.schema)),
              extensionSchema
            )
          }
        ]
      }
    }) as unknown as PostgresCheckedColumn<Column, SourceOf<Input>, NameOf<Input>>
  }
}
