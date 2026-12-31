import * as Schema from "effect/Schema"
import { SchemaExpression } from "effect-qb/postgres"
import { normalizeSequenceOptions, renderDdlExpressionSql, type ColumnModel, type IndexKeySpec, type TableModel, type TableOptionSpec } from "effect-qb/postgres/metadata"
import { optionName } from "./postgres-schema-sql.js"
import { schemasOf, type CatalogModel } from "./postgres-catalog-model.js"
import { objectKey, parseQualifiedNameLiteral } from "./postgres-identifier.js"

const text = Schema.String.check(Schema.isPattern(/^[^\0]+$/))
const integer = Schema.String.check(Schema.isPattern(/^-?[0-9]+$/))
const optional = Schema.optionalKey
const qualified = { schemaName: text, name: text }
const extensions = optional(Schema.Array(text))
const columns = Schema.NonEmptyArray(text)
const timing = { deferrable: optional(Schema.Boolean), initiallyDeferred: optional(Schema.Boolean) }
const action = optional(Schema.Literals(["noAction", "restrict", "cascade", "setNull", "setDefault"]).annotate({
  message: "Foreign key action must be noAction, restrict, cascade, setNull, or setDefault"
}))
const indexKey = {
  order: optional(Schema.Literals(["asc", "desc"]).annotate({ message: "Postgres index key order must be asc or desc" })),
  nulls: optional(Schema.Literals(["first", "last"]).annotate({ message: "Postgres index key nulls must be first or last" })),
  operatorClass: optional(text),
  collation: optional(text)
}

const options = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("primaryKey"), name: optional(text), columns, ...timing }),
  Schema.Struct({
    kind: Schema.Literal("unique"), name: optional(text), columns, ...timing, nullsNotDistinct: optional(Schema.Boolean)
  }),
  Schema.Struct({
    kind: Schema.Literal("foreignKey"), name: optional(text), columns, ...timing,
    references: Schema.Struct({ schemaName: text, tableName: text, columns }),
    onDelete: action, onUpdate: action, validated: optional(Schema.Boolean)
  }),
  Schema.Struct({
    kind: Schema.Literal("check"), name: text, predicate: text, noInherit: optional(Schema.Boolean), validated: optional(Schema.Boolean)
  }),
  Schema.Struct({
    kind: Schema.Literal("index"), name: optional(text),
    columns: optional(columns), unique: optional(Schema.Boolean), method: optional(text),
    include: optional(Schema.Array(text)), predicate: optional(text),
    keys: optional(Schema.NonEmptyArray(Schema.Union([
      Schema.Struct({ kind: Schema.Literal("column"), column: text, ...indexKey }),
      Schema.Struct({ kind: Schema.Literal("expression"), expression: text, ...indexKey })
    ])))
  })
])

const column = Schema.Struct({
  name: text,
  ddlType: text,
  dbTypeKind: text,
  typeKind: optional(text),
  typeSchema: optional(text),
  nullable: Schema.Boolean,
  hasDefault: Schema.Boolean,
  generated: Schema.Boolean,
  defaultSql: optional(text),
  generatedSql: optional(text),
  identity: optional(Schema.Struct({ generation: Schema.Literals(["always", "byDefault"]) }))
})

const table = Schema.Struct({
  kind: Schema.Literal("table"), ...qualified, extensions, columns: Schema.Array(column), options: Schema.Array(options)
}).check(Schema.makeFilter(table => {
  const primary = table.options.find(o => o.kind === "primaryKey")
  const invalid = table.columns.find(c => c.nullable && (c.identity || primary?.columns.includes(c.name)))
  return invalid ? `Column ${table.schemaName}.${table.name}.${invalid.name} cannot be nullable with an identity or primary key` : true
}))

const catalog = Schema.Struct({
  version: Schema.Literal(1),
  dialect: Schema.Literal("postgres"),
  schemas: Schema.Array(text),
  textFunctionOverloads: optional(Schema.Array(text)),
  visibleOperatorClasses: optional(Schema.Array(Schema.Struct({ method: text, ...qualified }))),
  extensions: optional(Schema.Array(Schema.Struct({
    kind: Schema.Literal("extension"), ...qualified, version: text, types: optional(Schema.Array(text))
  }))),
  enums: Schema.Array(Schema.Struct({
    kind: Schema.Literal("enum"), ...qualified, values: Schema.Array(Schema.String.check(Schema.isPattern(/^[^\0]*$/)))
  })),
  domains: Schema.Array(Schema.Struct({
    kind: Schema.Literal("domain"), ...qualified, extensions, baseType: text, nullable: Schema.Boolean, defaultSql: optional(text),
    managed: Schema.Boolean,
    checks: Schema.Array(Schema.Struct({ name: text, sql: text, validated: optional(Schema.Boolean) }))
  })),
  sequences: Schema.Array(Schema.Struct({
    kind: Schema.Literal("sequence"), ...qualified, dataType: Schema.Literals(["smallint", "integer", "bigint"]),
    increment: integer, start: integer, min: integer, max: integer, cache: integer, cycle: Schema.Boolean, managed: Schema.Boolean
  })),
  tables: Schema.Array(table),
  views: Schema.Array(Schema.Struct({
    kind: Schema.Literal("view"), ...qualified, extensions, sql: text, materialized: Schema.Boolean,
    dependencies: Schema.Array(Schema.Struct(qualified))
  }))
})

export type Catalog = typeof catalog.Type
export type TableSnapshot = Catalog["tables"][number]
export type ColumnSnapshot = TableSnapshot["columns"][number]
export type OptionSnapshot = TableSnapshot["options"][number]

const strict = { onExcessProperty: "error" } as const
const readCatalog = Schema.decodeUnknownSync(catalog, strict)
const readOption = Schema.decodeUnknownSync(options, strict)
const readColumn = Schema.decodeUnknownSync(column, strict)
const readTable = Schema.decodeUnknownSync(table, strict)

// Optional metadata keys are often explicitly undefined in driver rows.
const defined = (record: object) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined))

export const toColumnSnapshot = ({ column: _live, ...fields }: ColumnModel): ColumnSnapshot =>
  readColumn(defined(fields))

export function toOptionSnapshot<Option extends TableOptionSpec>(
  option: Option
): Extract<OptionSnapshot, { readonly kind: Option["kind"] }>
export function toOptionSnapshot(option: TableOptionSpec): OptionSnapshot {
  switch (option.kind) {
    case "foreignKey": {
      const { schemaName = "public", tableName, columns } = option.references()
      return readOption(defined({ ...option, references: { schemaName, tableName, columns } }))
    }
    case "check":
      return readOption(defined({ ...option, predicate: renderDdlExpressionSql(option.predicate) }))
    case "index":
      return readOption(defined({
        ...option,
        predicate: option.predicate === undefined ? undefined : renderDdlExpressionSql(option.predicate),
        keys: option.keys?.map((key) => defined(key.kind === "column" ? key : {
          ...key, expression: renderDdlExpressionSql(key.expression)
        }))
      }))
    default:
      return readOption(defined(option))
  }
}

export const toTableSnapshot = (value: TableModel): TableSnapshot =>
  readTable({
    kind: value.kind, schemaName: value.schemaName ?? "public", name: value.name,
    ...(value.extensions ? { extensions: value.extensions } : {}),
    columns: value.columns.map(toColumnSnapshot),
    options: value.options.map(toOptionSnapshot)
  })

const assertUnique = (values: readonly string[], category: string): void => {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) throw new Error(`Duplicate ${category} in PostgreSQL catalog: ${value}`)
    seen.add(value)
  }
}

type Named = { readonly schemaName?: string; readonly name: string }
const qualify = <A extends Named>(item: A) => ({ ...item, schemaName: item.schemaName ?? "public" })
const key = (item: Named) => objectKey(item.schemaName, item.name)
const ordered = <A extends Named>(objects: readonly A[]): readonly A[] =>
  [...objects].sort((a, b) => key(a) < key(b) ? -1 : key(a) === key(b) ? 0 : 1)

const validate = (value: unknown): Catalog => {
  const snapshot = readCatalog(value)
  const { tables, views, sequences, domains, enums, schemas } = snapshot
  assertUnique(schemas, "schema")
  assertUnique((snapshot.extensions ?? []).map(item => item.name), "extension")
  for (const item of [...tables, ...domains, ...views]) assertUnique(item.extensions ?? [], "extension dependency")
  const relations = [...tables, ...views, ...sequences].map(key)
  assertUnique([...enums, ...domains, ...tables, ...views].map(key), "type")
  const namespaces = new Set(schemas)
  for (const item of [...enums, ...domains, ...sequences, ...tables, ...views]) {
    if (!namespaces.has(item.schemaName)) throw new Error(`Missing schema for ${key(item)}`)
  }
  for (const item of enums) assertUnique(item.values, "enum label")
  for (const item of sequences) normalizeSequenceOptions(item)
  for (const item of domains) assertUnique(item.checks.map((check) => check.name), "domain check")
  const columnsByTable = new Map(tables.map((item) => [key(item), new Set(item.columns.map((field) => field.name))]))
  for (const item of tables) {
    assertUnique(item.columns.map((field) => field.name), "column")
    for (const field of item.columns) {
      const expectedDefault = field.identity?.generation === "byDefault" || field.defaultSql !== undefined
      const expectedGenerated = field.identity?.generation === "always" || field.generatedSql !== undefined
      if (field.hasDefault !== expectedDefault || field.generated !== expectedGenerated ||
          (expectedDefault && expectedGenerated) || (field.identity && (field.generatedSql || field.defaultSql))) {
        throw new Error(`Invalid default, generated or identity metadata for ${field.name} on ${key(item)}`)
      }
    }
    const table = restoreTable(item)
    const constraints: string[] = []
    if (item.options.filter((option) => option.kind === "primaryKey").length > 1) {
      throw new Error(`Multiple primary keys on ${key(item)}`)
    }
    const fields = columnsByTable.get(key(item))!
    const checkField = (name: string) => {
      if (!fields.has(name)) throw new Error(`Unknown column ${name} on ${key(item)}`)
    }
    for (const [index, option] of item.options.entries()) {
      const name = optionName(table, table.options[index]!)
      if (option.kind !== "index") constraints.push(name)
      if (option.kind === "index" || option.kind === "primaryKey" || option.kind === "unique") {
        relations.push(objectKey(item.schemaName, name))
      }
      if ("columns" in option) option.columns?.forEach(checkField)
      if (option.kind !== "index" && option.kind !== "check") {
        assertUnique(option.columns, "constraint column")
        if (option.initiallyDeferred && !option.deferrable) {
          throw new Error(`Initially deferred constraint must be deferrable on ${key(item)}`)
        }
      }
      if (option.kind === "index") {
        if (!option.keys && !option.columns) throw new Error(`Missing index keys on ${key(item)}`)
        if (option.method) {
          const method = parseQualifiedNameLiteral(option.method)
          if (!method || method.schemaName !== undefined) throw new Error(`Invalid index method on ${key(item)}`)
        }
        option.include?.forEach(checkField)
        const keys = new Set(option.keys?.flatMap(k => k.kind === "column" ? [k.column] : []) ?? option.columns)
        assertUnique([...keys, ...option.include ?? []], "included column")
        for (const k of option.keys ?? []) if (k.kind === "column") checkField(k.column)
      } else if (option.kind === "foreignKey") {
        const ref = option.references
        assertUnique(ref.columns, "referenced column")
        const foreignFields = columnsByTable.get(objectKey(ref.schemaName, ref.tableName))
        if (option.columns.length !== ref.columns.length || (foreignFields && ref.columns.some((name) => !foreignFields.has(name)))) {
          throw new Error(`Invalid foreign key on ${key(item)}`)
        }
      }
    }
    assertUnique(constraints, "constraint")
  }
  assertUnique(relations, "relation")
  return {
    ...snapshot,
    schemas: [...schemas].sort(),
    ...(snapshot.extensions ? { extensions: ordered(snapshot.extensions) } : {}),
    enums: ordered(enums),
    domains: ordered(domains),
    sequences: ordered(sequences),
    tables: ordered(tables),
    views: ordered(views).map((view) => ({ ...view, dependencies: ordered(view.dependencies) }))
  }
}

/** Detach live query-builder values, schemas and closures. Preserve semantic order, including column and enum order. */
export const fromModel = (model: CatalogModel): Catalog => validate({
  version: 1,
  dialect: model.dialect,
  schemas: schemasOf(model),
  ...(model.textFunctionOverloads?.length ? { textFunctionOverloads: [...model.textFunctionOverloads].sort() } : {}),
  ...(model.visibleOperatorClasses?.length ? { visibleOperatorClasses: model.visibleOperatorClasses } : {}),
  ...(model.extensions ? { extensions: model.extensions } : {}),
  tables: model.tables.map(toTableSnapshot),
  enums: model.enums.map(qualify),
  domains: (model.domains ?? []).map((item) => defined(qualify(item))),
  sequences: (model.sequences ?? []).map(qualify),
  views: (model.views ?? []).map((view) => ({ ...qualify(view), dependencies: view.dependencies.map(qualify) }))
})

export function restoreOption<Option extends OptionSnapshot>(
  option: Option
): Extract<TableOptionSpec, { readonly kind: Option["kind"] }>
export function restoreOption(option: OptionSnapshot): TableOptionSpec {
  switch (option.kind) {
    case "foreignKey":
      return { ...option, references: () => option.references }
    case "check":
      return { ...option, predicate: SchemaExpression.fromSql(option.predicate) }
    case "index": {
      const { keys, predicate, ...rest } = option
      const toKey = (item: NonNullable<typeof keys>[number]): IndexKeySpec =>
        item.kind === "column" ? item : { ...item, expression: SchemaExpression.fromSql(item.expression) }
      return {
        ...rest,
        ...(predicate === undefined ? {} : { predicate: SchemaExpression.fromSql(predicate) }),
        ...(keys === undefined ? {} : { keys: [toKey(keys[0]), ...keys.slice(1).map(toKey)] as const })
      }
    }
    default:
      return option
  }
}

export const restoreTable = (item: TableSnapshot): TableModel => ({ ...item, options: item.options.map(restoreOption) })

/** Reconstruct the metadata used by the planner without importing or evaluating the original source modules. */
export const toModel = (snapshot: Catalog): CatalogModel => {
  const { version: _version, ...model } = validate(snapshot)
  return { ...model, tables: model.tables.map(restoreTable) }
}

export const encode = (snapshot: Catalog): string => JSON.stringify(validate(snapshot), null, 2) + "\n"

/** Validates version, object shapes, identities and references. Use decodeEffect for SQL syntax checks. */
export const decode = (input: string): Catalog => validate(JSON.parse(input))
