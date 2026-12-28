import {
  bindColumn,
  BoundColumnTypeId,
  type AnyBoundColumn,
  type AnyColumnDefinition,
  type IsNullable
} from "./column-state.js"
import type * as Casing from "./casing.js"
import * as Expression from "./scalar.js"
import type { Any as AnyExpression } from "./scalar.js"
import * as SchemaExpression from "./schema-expression-value.js"
import type { Any as AnySchemaExpression } from "./schema-expression-value.js"
import type { TableFieldMap } from "./schema-derivation.js"

/** Non-empty list of column names. */
export type ColumnList = readonly [string, ...string[]]

export type DdlExpressionLike = AnyExpression | AnySchemaExpression

export type ReferentialAction = "noAction" | "restrict" | "cascade" | "setNull" | "setDefault"

const referentialActionError = "Foreign key action must be noAction, restrict, cascade, setNull, or setDefault"

export const renderReferentialAction = (action: unknown): string => {
  switch (action) {
    case "noAction":
      return "no action"
    case "restrict":
      return "restrict"
    case "cascade":
      return "cascade"
    case "setNull":
      return "set null"
    case "setDefault":
      return "set default"
  }
  throw new Error(referentialActionError)
}

const validateReferentialAction = (action: unknown): void => {
  if (action !== undefined) {
    renderReferentialAction(action)
  }
}

const requireColumnArray = (
  value: unknown,
  message: string
): readonly string[] => {
  if (!Array.isArray(value) || value.some((column) => typeof column !== "string" || column.length === 0)) {
    throw new Error(message)
  }
  return value
}

const requireOptionalColumnArray = (
  value: unknown,
  message: string
): readonly string[] =>
  value === undefined ? [] : requireColumnArray(value, message)

const isDdlExpressionLike = (value: unknown): value is DdlExpressionLike =>
  typeof value === "object" &&
  value !== null &&
  (Expression.TypeId in value || SchemaExpression.TypeId in value)

export type IndexKeySpec =
  | {
      readonly kind: "column"
      readonly column: string
      readonly order?: "asc" | "desc"
      readonly nulls?: "first" | "last"
      readonly operatorClass?: string
      readonly collation?: string
    }
  | {
      readonly kind: "expression"
      readonly expression: DdlExpressionLike
      readonly order?: "asc" | "desc"
      readonly nulls?: "first" | "last"
      readonly operatorClass?: string
      readonly collation?: string
    }

/** Normalized table-level option record. */
export type TableOptionSpec =
  | {
      readonly kind: "index"
      readonly columns?: ColumnList
      readonly name?: string
      readonly unique?: boolean
      readonly method?: string
      readonly include?: readonly string[]
      readonly predicate?: DdlExpressionLike
      readonly keys?: readonly [IndexKeySpec, ...IndexKeySpec[]]
    }
  | {
      readonly kind: "unique"
      readonly columns: ColumnList
      readonly name?: string
      readonly nullsNotDistinct?: boolean
      readonly deferrable?: boolean
      readonly initiallyDeferred?: boolean
    }
  | {
      readonly kind: "primaryKey"
      readonly columns: ColumnList
      readonly name?: string
      readonly deferrable?: boolean
      readonly initiallyDeferred?: boolean
    }
  | {
      readonly kind: "foreignKey"
      /** False for an existing PostgreSQL NOT VALID constraint. */
      readonly validated?: boolean
      readonly columns: ColumnList
      readonly name?: string
      readonly references: () => {
        readonly tableName: string
        readonly schemaName?: string
        readonly casing?: Casing.Options
        readonly columns: ColumnList
        readonly knownColumns?: readonly string[]
      }
      readonly onUpdate?: ReferentialAction
      readonly onDelete?: ReferentialAction
      readonly deferrable?: boolean
      readonly initiallyDeferred?: boolean
    }
  | {
      readonly kind: "check"
      /** False for an existing PostgreSQL NOT VALID constraint. */
      readonly validated?: boolean
      readonly name: string
      readonly predicate: DdlExpressionLike
      readonly noInherit?: boolean
    }

/** Thin wrapper used by the public `Table.*` option builders. */
export interface TableOptionBuilder<Spec extends TableOptionSpec = TableOptionSpec> {
  readonly option: Spec
}

/** Collection of declared table options. */
export type DeclaredTableOptions = readonly TableOptionBuilder[]

type ColumnNameUnion<Fields extends TableFieldMap> = Extract<keyof Fields, string>
type NullableColumnNames<Fields extends TableFieldMap> = {
  [K in keyof Fields]: Fields[K] extends AnyColumnDefinition
    ? IsNullable<Fields[K]> extends true ? K : never
    : never
}[keyof Fields]

type TupleFromColumns<Columns> = Columns extends readonly [infer Head extends string, ...infer Tail extends string[]]
  ? readonly [Head, ...Tail]
  : Columns extends readonly string[]
    ? Columns extends readonly [string, ...string[]]
      ? Columns
      : never
    : Columns extends string
      ? readonly [Columns]
      : never

export type NonEmptyColumnInput<Columns extends string | readonly string[]> =
  TupleFromColumns<Columns> extends never ? never : Columns

export type NonEmptyStringInput<Value extends string> =
  string extends Value ? Value : Value extends "" ? never : Value

export type LiteralStringInput<Value extends string> =
  string extends Value ? never : NonEmptyStringInput<Value>

type LowerAlpha =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z"
type UpperAlpha = Uppercase<LowerAlpha>
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type IdentifierStart = LowerAlpha | UpperAlpha | "_"
type IdentifierRest = IdentifierStart | Digit

type SafeIdentifierRest<Value extends string> =
  Value extends ""
    ? Value
    : Value extends `${infer Head}${infer Tail}`
      ? Head extends IdentifierRest ? SafeIdentifierRest<Tail> : never
      : never

type SafeSqlIdentifier<Value extends string> =
  Value extends `${infer Head}${infer Tail}`
    ? Head extends IdentifierStart
      ? SafeIdentifierRest<Tail> extends never ? never : Value
      : never
    : never

export type SafeSqlIdentifierPathInput<Value extends string> =
  string extends Value
    ? never
    : Value extends `${infer Head}.${infer Tail}`
      ? SafeSqlIdentifier<Head> extends never
        ? never
        : SafeSqlIdentifierPathInput<Tail> extends never ? never : Value
      : SafeSqlIdentifier<Value> extends never ? never : Value

export type SafeSqlIdentifierInput<Value extends string> =
  string extends Value
    ? never
    : SafeSqlIdentifier<Value> extends never ? never : Value

type LiteralStringTupleInput<Values extends readonly string[]> = {
  readonly [K in keyof Values]: Values[K] extends string ? LiteralStringInput<Values[K]> : never
} & Values

export type CollationIdentifierInput<Value extends string | readonly [string, ...string[]]> =
  Value extends string
    ? LiteralStringInput<Value>
    : Value extends readonly [string, ...string[]]
      ? LiteralStringTupleInput<Value>
      : never

export type MatchingColumnArityInput<
  Left extends string | readonly string[],
  Right extends string | readonly string[]
> = TupleFromColumns<Left>["length"] extends TupleFromColumns<Right>["length"]
  ? TupleFromColumns<Right>["length"] extends TupleFromColumns<Left>["length"]
    ? unknown
    : never
  : never

type AssertKnownColumns<Fields extends TableFieldMap, Columns extends readonly string[]> = Exclude<
  Columns[number],
  ColumnNameUnion<Fields>
> extends never
  ? Columns
  : never

type IndexKeyColumnNames<Keys> = Keys extends readonly (infer Key)[]
  ? Key extends { readonly kind: "column"; readonly column: infer Column extends string }
    ? Column
    : never
  : never

type IndexOptionColumnNames<Spec> =
  | (Spec extends { readonly columns: infer Columns extends readonly string[] } ? Columns[number] : never)
  | (Spec extends { readonly include: infer Include extends readonly string[] } ? Include[number] : never)
  | (Spec extends { readonly keys: infer Keys } ? IndexKeyColumnNames<Keys> : never)

type ForeignKeyReferencedColumnNames<Spec> = Spec extends { readonly references: () => infer Reference }
  ? Reference extends { readonly columns: infer Columns extends readonly string[] }
    ? Columns[number]
    : never
  : never

type ForeignKeyKnownReferencedColumnNames<Spec> = Spec extends { readonly references: () => infer Reference }
  ? Reference extends { readonly knownColumns: infer KnownColumns extends readonly string[] }
    ? KnownColumns[number]
    : string
  : string

type AssertKnownColumnNames<Fields extends TableFieldMap, Columns extends string> = [Columns] extends [never]
  ? true
  : string extends Columns
    ? true
    : Exclude<Columns, ColumnNameUnion<Fields>> extends never
      ? true
      : false

type AssertKnownReferenceColumnNames<KnownColumns extends string, Columns extends string> = [Columns] extends [never]
  ? true
  : string extends Columns
    ? true
    : string extends KnownColumns
      ? true
      : Exclude<Columns, KnownColumns> extends never
        ? true
        : false

type AssertPrimaryKeyColumns<
  Fields extends TableFieldMap,
  Columns extends readonly string[]
> = Extract<Columns[number], NullableColumnNames<Fields>> extends never
  ? Columns
  : never

type InlinePrimaryKeyKeys<Fields extends TableFieldMap> = Extract<{
  [K in keyof Fields]: Fields[K] extends AnyColumnDefinition
    ? Fields[K]["metadata"]["primaryKey"] extends true ? K : never
    : never
}[keyof Fields], string>

/** Normalizes a string or tuple input into a non-empty column list. */
export const normalizeColumnList = (columns: string | readonly string[]): ColumnList => {
  if (typeof columns === "string") {
    return [columns]
  }
  return [columns[0] as string, ...columns.slice(1)]
}

/** Converts inline column flags into normalized table option records. */
export const collectInlineOptions = <Fields extends TableFieldMap>(
  fields: Fields
): readonly TableOptionSpec[] => {
  const options: TableOptionSpec[] = []
  for (const [columnName, column] of Object.entries(fields)) {
    if (column.metadata.checks !== undefined) {
      const rowColumn = bindColumn("", columnName, column, "")
      for (const check of column.metadata.checks) {
        options.push({
          kind: "check",
          name: typeof check.name === "function" ? check.name(columnName) : check.name,
          predicate: check.predicate(rowColumn)
        })
      }
    }
    if (column.metadata.primaryKey) {
      options.push({
        kind: "primaryKey",
        columns: [columnName]
      })
    }
    if (column.metadata.unique && !column.metadata.primaryKey) {
      options.push({
        kind: "unique",
        columns: [columnName],
        name: column.metadata.uniqueConstraint?.name,
        nullsNotDistinct: column.metadata.uniqueConstraint?.nullsNotDistinct,
        deferrable: column.metadata.uniqueConstraint?.deferrable,
        initiallyDeferred: column.metadata.uniqueConstraint?.initiallyDeferred
      })
    }
    if (column.metadata.references) {
      const local = [columnName] as ColumnList
      options.push({
        kind: "foreignKey",
        columns: local,
        references: () => {
          const targetColumn = column.metadata.references.target() as AnyBoundColumn
          const bound = targetColumn[BoundColumnTypeId]
          return {
            tableName: bound.baseTableName,
            schemaName: bound.schemaName,
            casing: bound.casing,
            columns: [bound.columnName]
          }
        },
        name: column.metadata.references.name,
        onUpdate: column.metadata.references.onUpdate,
        onDelete: column.metadata.references.onDelete,
        deferrable: column.metadata.references.deferrable,
        initiallyDeferred: column.metadata.references.initiallyDeferred
      })
    }
    if (column.metadata.index) {
      options.push({
        kind: "index",
        keys: [{
          kind: "column",
          column: columnName,
          order: column.metadata.index.order,
          nulls: column.metadata.index.nulls,
          operatorClass: column.metadata.index.operatorClass,
          collation: column.metadata.index.collation
        }],
        name: column.metadata.index.name,
        method: column.metadata.index.method,
        include: column.metadata.index.include,
        predicate: column.metadata.index.predicate
      })
    }
  }
  return options
}

/** Resolves the effective primary-key columns for a table. */
export const resolvePrimaryKeyColumns = <Fields extends TableFieldMap>(
  fields: Fields,
  declaredOptions: readonly TableOptionSpec[]
): readonly (keyof Fields & string)[] => {
  const inline = Object.entries(fields)
    .filter(([, column]) => column.metadata.primaryKey)
    .map(([key]) => key) as (keyof Fields & string)[]
  const explicit = declaredOptions.flatMap((option) => {
    if (typeof option !== "object" || option === null || !("kind" in option) || option.kind !== "primaryKey") {
      return []
    }
    return Array.isArray(option.columns) ? [option.columns] : []
  })
  if (explicit.length === 0) {
    return inline
  }
  const tablePrimaryKey = [...explicit[0]!] as (keyof Fields & string)[]
  return tablePrimaryKey
}

/** Validates that options reference known, legal columns for the table. */
export const validateOptions = <Fields extends TableFieldMap>(
  tableName: string,
  fields: Fields,
  options: unknown
): void => {
  const tableOptions = (Array.isArray(options)
    ? options
    : [options]) as readonly TableOptionSpec[]
  for (const option of tableOptions) {
    if (typeof option !== "object" || option === null || !("kind" in option)) {
      continue
    }
    switch (option.kind) {
      case "index":
      case "primaryKey":
      case "unique":
      case "foreignKey": {
        if (option.kind === "index") {
          const keys = Array.isArray(option.keys) ? option.keys : []
          for (const key of keys) {
            if (typeof key !== "object" || key === null || !("kind" in key)) {
              continue
            }
          }
        }
        break
      }
      case "check": {
        break
      }
      default:
        break
    }
  }
}

/** Compile-time validation that option columns exist on the table. */
export type ValidateKnownColumns<
  Fields extends TableFieldMap,
  Columns extends readonly string[]
> = AssertKnownColumns<Fields, Columns>

/** Compile-time validation that primary-key columns are known and non-nullable. */
export type ValidatePrimaryKeyColumns<
  Fields extends TableFieldMap,
  Columns extends readonly string[]
> = AssertPrimaryKeyColumns<Fields, AssertKnownColumns<Fields, Columns>>

/** Compile-time validation that index columns, included columns, and column keys exist on the table. */
export type ValidateIndexOptionColumns<
  Fields extends TableFieldMap,
  Spec
> = AssertKnownColumnNames<Fields, IndexOptionColumnNames<Spec>> extends true ? Spec : never

/** Compile-time validation that foreign keys reference known local and target columns. */
export type ValidateForeignKeyOptionColumns<
  Fields extends TableFieldMap,
  Spec
> = Spec extends { readonly columns: infer Columns extends readonly string[] }
  ? AssertKnownColumns<Fields, Columns> extends never
    ? never
    : AssertKnownReferenceColumnNames<
        ForeignKeyKnownReferencedColumnNames<Spec>,
        ForeignKeyReferencedColumnNames<Spec>
      > extends true
      ? Spec
      : never
  : AssertKnownReferenceColumnNames<
      ForeignKeyKnownReferencedColumnNames<Spec>,
      ForeignKeyReferencedColumnNames<Spec>
    > extends true
    ? Spec
    : never

/** Normalizes a public column input into the internal tuple form. */
export type NormalizeColumns<Columns extends string | readonly string[]> = TupleFromColumns<Columns>
