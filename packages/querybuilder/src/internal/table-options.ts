import {
  bindColumn,
  BoundColumnTypeId,
  type AnyBoundColumn,
  type DdlPredicate,
  type AnyColumnDefinition,
  type IsNullable
} from "./column-state.js"
import * as Casing from "./casing.js"
import type * as Expression from "./scalar.js"
import type { Any as AnyExpression } from "./scalar.js"
import { IndexCheck, type ValidIndexShape } from "./index-validation.js"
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

export type IndexKeySpec =
  | {
      readonly kind: "column"
      readonly column: string
      readonly expression?: never
      readonly order?: "asc" | "desc"
      readonly nulls?: "first" | "last"
      readonly operatorClass?: string
      readonly collation?: string
    }
  | {
      readonly kind: "expression"
      readonly expression: DdlExpressionLike
      readonly column?: never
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
      readonly strictActions?: boolean
      readonly deferrable?: boolean
      readonly initiallyDeferred?: boolean
    }
  | {
      readonly kind: "check"
      /** False for an existing PostgreSQL NOT VALID constraint. */
      readonly validated?: boolean
      readonly name: string
      readonly predicate: DdlPredicate
      readonly noInherit?: boolean
    }

/** True flags need a real DEFERRABLE clause. Unknown values are checked on construction. */
export type ValidDeferral<Spec> = Spec extends { readonly initiallyDeferred: true }
  ? Spec extends { readonly deferrable: true } ? unknown : never
  : unknown

// Repetition is legal in an index (different opclasses, for example), but
// not in a PRIMARY KEY, UNIQUE, or either side of a REFERENCES declaration.
type DistinctColumns<Names extends readonly string[], Seen extends string = never> =
  Names extends readonly [infer Head extends string, ...infer Tail extends string[]]
    ? string extends Head ? DistinctColumns<Tail, Seen>
      : Head extends Seen ? never : DistinctColumns<Tail, Seen | Head>
    : unknown

export type ValidKeySpec<Spec> = Spec extends { readonly kind: "index" } ? ValidIndexShape<Spec> : Spec extends {
  readonly kind: "unique" | "primaryKey" | "foreignKey"
  readonly columns: infer Columns extends ColumnList
} ? ValidDeferral<Spec> & DistinctColumns<Columns> & (Spec extends {
    readonly references: () => { readonly columns: infer Targets extends ColumnList }
  } ? DistinctColumns<Targets> & (number extends Columns["length"] | Targets["length"]
      ? unknown : MatchingColumnArityInput<Columns, Targets>)
    : unknown)
  : unknown

/** Thin wrapper used by the public `Table.*` option builders. */
export interface TableOptionBuilder<Spec extends TableOptionSpec = TableOptionSpec> {
  readonly option: Spec
}

/** Collection of declared table options. */
export type DeclaredTableOptions = readonly TableOptionBuilder[]

type ColumnNameUnion<Fields extends TableFieldMap> = Extract<keyof Fields, string>
type NullableColumnNames<Fields extends TableFieldMap> = {
  [K in keyof Fields]: Fields[K] extends AnyColumnDefinition
    ? true extends IsNullable<Fields[K]> ? K : never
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
          if (!allowsForeignKey(column.metadata.dbType, targetColumn.metadata.dbType)) {
            throw new Error(`Incompatible foreign key column '${columnName}' referencing '${bound.columnName}'`)
          }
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
        strictActions: column.metadata.references.strictActions,
        deferrable: column.metadata.references.deferrable,
        initiallyDeferred: column.metadata.references.initiallyDeferred
      })
    }
    if (column.metadata.index) {
      options.push({
        kind: "index",
        ...(IndexCheck in column.metadata.index ? { [IndexCheck]: column.metadata.index[IndexCheck] } : {}),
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

const uniqueColumns = (columns: readonly string[], casing?: Casing.Options): void => {
  if (columns.length <= 1) return
  if (new Set(columns).size !== columns.length) throw new Error("Key columns must be distinct")
  Casing.assertDistinct(casing, "columns", columns)
}

// Normalize aliases and exact cross-width integer equality. Key proofs
// rely on this stricter equivalence, independently of FK conversion.
const postgresKeyGroups = {
  int: "integer", int2: "integer", int4: "integer", int8: "integer", bigint: "integer",
  decimal: "numeric", numeric: "numeric", real: "real", float4: "real", float8: "float8",
  text: "text", varchar: "text", char: "char", name: "name",
  date: "date", datetime: "timestamp", timestamp: "timestamp", timestamptz: "timestamptz",
  time: "time", timetz: "timetz", blob: "bytea", bytea: "bytea",
  bit: "bit", varbit: "varbit", oid: "oid", regclass: "regclass"
} as const

// Further PostgreSQL 16 B-tree operator-family matches and implicit casts.
// These go from the referencing column to the referenced key. The reverse
// need not exist, and a cast need not preserve uniqueness in a join.
const foreignKeyTargets = {
  integer: ["numeric", "real", "float8", "oid", "regclass"],
  numeric: ["real", "float8"], real: ["float8"], float8: ["real"],
  text: ["char", "name"], char: ["text", "name"], name: ["text"],
  date: ["timestamp", "timestamptz"], timestamp: ["date", "timestamptz"], timestamptz: ["date", "timestamp"],
  time: ["timetz"], bit: ["varbit"], varbit: ["bit"], oid: ["regclass"], regclass: ["oid"]
} as const

export type ForeignKeyTargets<Local> = Local extends keyof typeof foreignKeyTargets
  ? typeof foreignKeyTargets[Local][number] : never

export type ReferenceStorage<Db extends Expression.DbType.Any> =
  Db extends { readonly base: infer Base extends Expression.DbType.Any } ? ReferenceStorage<Base> :
  Db extends { readonly dialect: "standard" | "postgres"; readonly kind: infer Kind extends keyof typeof postgresKeyGroups }
    ? typeof postgresKeyGroups[Kind]
    : Db

const storageKind = (db: Expression.DbType.Any): string =>
  (db.dialect === "standard" || db.dialect === "postgres") && Object.hasOwn(postgresKeyGroups, db.kind)
    ? postgresKeyGroups[db.kind as keyof typeof postgresKeyGroups] : db.kind

export const compatibleForeignKeyTypes = (local: Expression.DbType.Any, target: Expression.DbType.Any): boolean => {
  if (local.dialect !== target.dialect && local.dialect !== "standard" && target.dialect !== "standard") return false
  if ("base" in local) return compatibleForeignKeyTypes(local.base as Expression.DbType.Any, target)
  if ("base" in target) return compatibleForeignKeyTypes(local, target.base as Expression.DbType.Any)
  return storageKind(local) === storageKind(target)
}

export const allowsForeignKey = (local: Expression.DbType.Any, target: Expression.DbType.Any): boolean => {
  if (compatibleForeignKeyTypes(local, target)) return true
  if ((local.dialect !== "standard" && local.dialect !== "postgres") ||
      (target.dialect !== "standard" && target.dialect !== "postgres")) return false
  if ("base" in local) return allowsForeignKey(local.base as Expression.DbType.Any, target)
  if ("base" in target) return allowsForeignKey(local, target.base as Expression.DbType.Any)
  const kind = storageKind(local)
  if (!Object.hasOwn(foreignKeyTargets, kind)) return false
  const targets: readonly string[] = foreignKeyTargets[kind as keyof typeof foreignKeyTargets]
  return targets.includes(storageKind(target))
}

// References stay lazy for self-references and mutually dependent tables.
export const checkedReference = (option: TableOptionSpec): TableOptionSpec => {
  if (option?.kind !== "foreignKey" || typeof option.references !== "function") return option
  return {
    ...option,
    references: () => {
      const target = option.references()
      if (Array.isArray(target?.columns)) {
        if (option.columns.length !== target.columns.length) {
          throw new Error("Foreign key and referenced key must have the same number of columns")
        }
        uniqueColumns(target.columns, target.casing)
      }
      return target
    }
  }
}

export const validateOptions = <Fields extends TableFieldMap>(
  tableName: string,
  fields: Fields,
  options: unknown,
  casing?: Casing.Options
): void => {
  const tableOptions = (Array.isArray(options) ? options : [options]) as readonly TableOptionSpec[]
  Casing.assertDistinct(casing, "columns", Object.keys(fields))
  if (tableOptions.length === 0) return
  const names = new Set<string>()
  const indexes = new Set<string>()
  let primary = false
  for (const option of tableOptions) {
    if (typeof option?.name === "string") {
      const namespace = option.kind === "index" ? indexes : names
      if (namespace.has(option.name)) throw new Error(`Duplicate ${option.kind === "index" ? "index" : "constraint"} name '${option.name}' on '${tableName}'`)
      namespace.add(option.name)
    }
    if (option?.kind !== "primaryKey" && option?.kind !== "unique" && option?.kind !== "foreignKey") continue
    if (option.initiallyDeferred && !option.deferrable) throw new Error("INITIALLY DEFERRED requires DEFERRABLE")
    if (!Array.isArray(option.columns)) continue
    uniqueColumns(option.columns, casing)
    if (option.kind === "primaryKey") {
      if (primary) throw new Error(`Table '${tableName}' cannot declare multiple primary keys`)
      primary = true
      for (const name of option.columns) {
        if (Object.hasOwn(fields, name) && fields[name]?.metadata.nullable) {
          throw new Error(`Primary key column '${tableName}.${name}' cannot be nullable`)
        }
      }
    }
    if (option.kind === "foreignKey" && option.strictActions) {
      const actions = [option.onDelete, option.onUpdate]
      for (const name of option.columns) {
        const field = fields[name]?.metadata
        if (field && !field.nullable &&
            (actions.includes("setNull") || (actions.includes("setDefault") && !field.hasDefault))) {
          throw new Error(`Foreign key action would set required column '${tableName}.${name}' to NULL`)
        }
      }
    }
  }
  Casing.assertDistinct(casing, "constraints", names)
  Casing.assertDistinct(casing, "indexes", indexes)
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
> = AssertPrimaryKeyColumns<Fields,
  // A selector built without a table can choose any field. When some are
  // nullable, use a typed selector or pass the table first to prove the key.
  string extends Columns[number] ? readonly [ColumnNameUnion<Fields>] : AssertKnownColumns<Fields, Columns>
>

// A nullable field has an implicit NULL default. The database still has
// to check that an explicit non-null default has a corresponding parent.
type ActionConflict<Field extends AnyColumnDefinition, Action> =
  Field["metadata"]["nullable"] extends false
    ? Action extends "setNull" ? true :
      Action extends "setDefault" ? Field["metadata"]["hasDefault"] extends false ? true : never : never
    : never

export type ValidInlineActions<Fields extends TableFieldMap> =
  [Extract<Fields[keyof Fields]["metadata"]["references"], { readonly strictActions: true }>] extends [never] ? Fields :
  true extends {
    [K in keyof Fields]: Fields[K]["metadata"]["references"] extends infer R extends { readonly strictActions: true }
      ? ActionConflict<Fields[K], R[keyof R & ("onUpdate" | "onDelete")]>
      : never
  }[keyof Fields] ? never : Fields

export type ValidActions<Fields extends TableFieldMap, Spec> =
  Spec extends { readonly strictActions: true; readonly columns: infer Keys extends ColumnList }
    ? true extends {
        [K in Extract<string extends Keys[number] ? keyof Fields : Keys[number], keyof Fields>]:
          ActionConflict<Fields[K], Spec[keyof Spec & ("onUpdate" | "onDelete")]>
      }[Extract<string extends Keys[number] ? keyof Fields : Keys[number], keyof Fields>]
      ? never : unknown
    : unknown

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
