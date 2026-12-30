import { pipeArguments, type Pipeable } from "effect/Pipeable"
import * as Schema from "effect/Schema"

import * as Plan from "./row-set.js"
import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import type { Any as AnyExpression } from "./scalar.js"
import type { ExpressionRequirements } from "./query/plan-types.js"
import type { SqlFeature } from "./query/requirements.js"
import type { TrueFormula } from "./predicate/formula.js"
import type { BoundColumnFrom } from "./column-state.js"
import { bindColumn, BoundColumnTypeId, type AnyBoundColumn, type AnyColumnDefinition } from "./column-state.js"
import {
  collectInlineOptions,
  resolvePrimaryKeyColumns,
  type ColumnList,
  type DdlExpressionLike,
  type IndexKeySpec,
  type LiteralStringInput,
  type NonEmptyStringInput,
  type ReferentialAction,
  type TableOptionSpec,
  type ValidateForeignKeyOptionColumns,
  type ValidateIndexOptionColumns,
  type ValidateKnownColumns,
  type ValidatePrimaryKeyColumns,
  validateOptions
} from "./table-options.js"
import {
  deriveInsertSchema,
  deriveSelectSchema,
  deriveUpdateSchema,
  type InsertRow,
  type SelectRow,
  type TableFieldMap,
  type TableSchemaVariant,
  type UpdateRow
} from "./schema-derivation.js"
import * as Casing from "./casing.js"

/** Symbol used to attach table-definition metadata. */
export const TypeId: unique symbol = Symbol.for("effect-qb/Table")
/** Symbol for the normalized table option list. */
export const OptionsSymbol: unique symbol = Symbol.for("effect-qb/Table/normalizedOptions")
/** Symbol used by `Table.Class` to declare table-level options. */
export const options: unique symbol = Symbol.for("effect-qb/Table/declaredOptions")

const CacheSymbol: unique symbol = Symbol.for("effect-qb/Table/cache")
const SchemaCacheSymbol: unique symbol = Symbol.for("effect-qb/Table/schemaCache")
const DeclaredOptionsSymbol: unique symbol = Symbol.for("effect-qb/Table/factoryDeclaredOptions")
const ResolveOptionSymbol: unique symbol = Symbol.for("effect-qb/Table/resolveOption")
declare const CheckDialectsTypeId: unique symbol
declare const OptionContext: unique symbol

type InlinePrimaryKeyKeys<Fields extends TableFieldMap> = Extract<{
  [K in keyof Fields]: Fields[K]["metadata"]["primaryKey"] extends true ? K : never
}[keyof Fields], string>

type FieldDialects<Fields extends TableFieldMap> = Fields[keyof Fields][typeof import("./column-state.js").ColumnTypeId]["dbType"]["dialect"]
type ConcreteFieldDialects<Fields extends TableFieldMap> = Exclude<FieldDialects<Fields>, "standard">
type TableDialect<Fields extends TableFieldMap> = [ConcreteFieldDialects<Fields>] extends [never]
  ? "standard"
  : ConcreteFieldDialects<Fields>
type TableKind = "schema" | "alias"
type DefaultSchemaName = "public"
type NonEmptyFieldMap<Fields extends TableFieldMap> =
  string extends keyof Fields ? Fields : "" extends keyof Fields ? never : Fields
type FieldColumnName<Fields extends TableFieldMap> = Extract<keyof Fields, string>
type FieldColumnList<Fields extends TableFieldMap> = readonly [FieldColumnName<Fields>, ...FieldColumnName<Fields>[]]
export type SchemaTableDefinition = TableDefinition<any, any, any, "schema", any, any>
type LooseTableSelection = any
type ConcreteSelector<
  Table extends SchemaTableDefinition,
  Selection extends AnyColumnSelection
> = SchemaTableDefinition extends Table ? never : (table: Table) => Selection
type ColumnNameOfBound<Column> = Column extends {
  readonly [BoundColumnTypeId]: {
    readonly columnName: infer ColumnName extends string
  }
} ? ColumnName : never
type BoundColumnTupleNames<Columns extends readonly AnyBoundColumn[]> =
  Columns extends readonly [infer Head extends AnyBoundColumn, ...infer Tail extends AnyBoundColumn[]]
    ? readonly [ColumnNameOfBound<Head>, ...BoundColumnTupleNames<Tail>]
    : readonly []
type ColumnSelectionNames<Selection> =
  Selection extends AnyBoundColumn
    ? readonly [ColumnNameOfBound<Selection>]
    : Selection extends readonly [infer Head extends AnyBoundColumn, ...infer Tail extends AnyBoundColumn[]]
      ? readonly [ColumnNameOfBound<Head>, ...BoundColumnTupleNames<Tail>]
      : never
export type TableColumnSelection<Table extends SchemaTableDefinition> =
  TableColumn<Table> | readonly [TableColumn<Table>, ...TableColumn<Table>[]]
export type TableColumn<Table extends SchemaTableDefinition> =
  SchemaTableDefinition extends Table ? AnyBoundColumn
    : Table["columns"][Extract<keyof Table[typeof TypeId]["fields"], string>]
export type AnyColumnSelection = AnyBoundColumn | readonly [AnyBoundColumn, ...AnyBoundColumn[]]
export type SelectedColumns<Selection extends AnyColumnSelection> = ColumnSelectionNames<Selection>

// Infer the target tuple from the local columns. Every branch of a
// conditional selector must have the same arity.
type ReferenceSelection<Local extends AnyColumnSelection, All extends AnyColumnSelection = Local> =
  Local extends AnyColumnSelection
    ? MatchingSelectionArityInput<All, Local> & (
        Local extends readonly AnyBoundColumn[]
          ? Local["length"] extends 1 ? AnyBoundColumn | readonly [AnyBoundColumn]
            : { readonly [K in keyof Local]: AnyBoundColumn }
          : AnyBoundColumn | readonly [AnyBoundColumn]
      )
    : never

type MatchingSelectionArityInput<
  Left extends AnyColumnSelection,
  Right extends AnyColumnSelection
> = SelectedColumns<Left>["length"] extends SelectedColumns<Right>["length"]
  ? SelectedColumns<Right>["length"] extends SelectedColumns<Left>["length"]
    ? unknown
    : never
  : never
type FieldIndexKeySpec<Fields extends TableFieldMap> =
  | (Extract<IndexKeySpec, { readonly kind: "column" }> & { readonly column: FieldColumnName<Fields> })
  | Extract<IndexKeySpec, { readonly kind: "expression" }>
type ClassOptionSpec<Fields extends TableFieldMap = TableFieldMap> =
  | (Omit<Extract<TableOptionSpec, { readonly kind: "index" }>, "columns" | "include" | "keys"> & {
      readonly columns?: FieldColumnList<Fields>
      readonly include?: readonly FieldColumnName<Fields>[]
      readonly keys?: readonly [FieldIndexKeySpec<Fields>, ...FieldIndexKeySpec<Fields>[]]
    })
  | (Omit<Extract<TableOptionSpec, { readonly kind: "unique" }>, "columns"> & {
      readonly columns: FieldColumnList<Fields>
    })
  | (Omit<Extract<TableOptionSpec, { readonly kind: "foreignKey" }>, "columns"> & {
      readonly columns: FieldColumnList<Fields>
    })
  | Extract<TableOptionSpec, { readonly kind: "check" }>
interface TableOptionBuilderLike<
  Spec extends TableOptionSpec = TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
> {
  readonly option: Spec
}

type ClassDeclaredTableOptions<Fields extends TableFieldMap> = readonly TableOptionBuilderLike<ClassOptionSpec<Fields>>[]
// Structural inference through the recursive table type can erase metadata
// after generic transforms. Read the authoritative state instead.
type TableNameOf<Table extends TableDefinition<any, any, any, "schema", any>> =
  Table[typeof TypeId]["name"]
type TableFieldsOf<Table extends TableDefinition<any, any, any, "schema", any>> =
  Table[typeof TypeId]["fields"]
type TablePrimaryKeyOf<Table extends TableDefinition<any, any, any, "schema", any>> =
  Table[typeof TypeId]["primaryKey"][number]
type TableSchemaNameOf<Table extends TableDefinition<any, any, any, "schema", any>> =
  Table[typeof TypeId]["schemaName"]
type HasBroadColumns<Columns extends readonly string[]> = string extends Columns[number] ? true : false

export type ConflictArbiterScope = "unconditional" | "partial" | "deferrable"
export type ConflictArbiter<
  Columns extends ColumnList = ColumnList,
  Scope extends ConflictArbiterScope = ConflictArbiterScope,
  Name extends string | undefined = string | undefined,
  Constraint extends boolean = boolean
> = {
  readonly columns: Columns
  readonly scope: Scope
  readonly name?: Name
  readonly constraint: Constraint
}

// PostgreSQL infers every matching unique key. Any deferred candidate
// invalidates column inference, even alongside an immediate unique index.
type ConstraintScope<Spec> = 0 extends (1 & Spec) ? "unconditional" | "deferrable"
  : true extends Spec[keyof Spec & "deferrable"] ? "deferrable" : "unconditional"

type InlineConflictArbiters<Fields extends TableFieldMap> = Extract<{
  [K in keyof Fields]: Fields[K] extends AnyColumnDefinition
    ? Fields[K]["metadata"]["primaryKey"] extends true
      ? ConflictArbiter<readonly [Extract<K, string>], "unconditional", undefined, true>
      : Fields[K]["metadata"]["unique"] extends true
        ? ConflictArbiter<
          readonly [Extract<K, string>],
          ConstraintScope<Fields[K]["metadata"]["uniqueConstraint"]>,
          Fields[K]["metadata"]["uniqueConstraint"] extends { readonly name?: infer Name extends string } ? Name : undefined,
          true
        >
        : never
    : never
}[keyof Fields], ConflictArbiter>

type TableConflictArbitersOf<Table extends TableDefinition<any, any, any, any, any, any>> =
  Table[typeof TypeId]["conflictArbiters"][number]

type NormalizeArbiterColumns<Columns> =
  Columns extends readonly [infer Head extends string, ...infer Tail extends string[]]
    ? readonly [Head, ...Tail]
    : Columns extends string
      ? readonly [Columns]
      : never

type OptionColumns<Spec extends TableOptionSpec> =
  Spec extends { readonly keys: infer Keys extends readonly IndexKeySpec[] }
    ? [Keys] extends [readonly { readonly kind: "column" }[]]
      ? { readonly [I in keyof Keys]: Keys[I] extends { readonly column: infer Column extends string } ? Column : never }
      : never
    : Spec extends { readonly columns?: infer Columns } ? NormalizeArbiterColumns<Columns> : never

type OptionName<Spec extends TableOptionSpec> =
  Spec extends { readonly name: infer Name extends string } ? Name : undefined

// PostgreSQL infers an index from the set of its column keys. Repeated
// keys remain in the DDL, but each conflict column is written only once.
type IndexColumns<Keys extends readonly string[], Seen extends readonly string[] = readonly []> =
  Keys extends readonly [infer K extends string, ...infer Rest extends string[]]
    ? IndexColumns<Rest, K extends Seen[number] ? Seen : readonly [...Seen, K]>
    : Extract<Seen, ColumnList>

type ConflictArbiterFromOption<Spec extends TableOptionSpec> =
  OptionColumns<Spec> extends infer Columns extends ColumnList
    ? Spec extends { readonly kind: "primaryKey" | "unique" }
      // A widened selector cannot prove uniqueness. It can still collide
      // with an immediate index, so keep a possible deferrable key visible.
      ? ConstraintScope<Spec> extends "deferrable"
        ? ConflictArbiter<Columns, "deferrable", OptionName<Spec>, true>
        : HasBroadColumns<Columns> extends true ? never : ConflictArbiter<Columns, "unconditional", OptionName<Spec>, true>
      : HasBroadColumns<Columns> extends true ? never
        : Spec extends { readonly kind: "index"; readonly unique: true }
          ? ConflictArbiter<IndexColumns<Columns>, Spec extends { readonly predicate: DdlExpressionLike } ? "partial" : "unconditional", OptionName<Spec>, false>
          : never
    : never

type BuildPrimaryKey<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Spec extends { readonly kind: "primaryKey"; readonly columns: infer Columns extends readonly string[] }
  ? HasBroadColumns<Columns> extends true
    ? TablePrimaryKeyOf<Table>
    : Columns[number] & keyof TableFieldsOf<Table> & string
  : TablePrimaryKeyOf<Table>

type OptionInputConstraint<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Spec extends { readonly kind: "primaryKey"; readonly columns: infer Columns extends readonly string[] }
  ? ValidatePrimaryKeyColumns<Table[typeof TypeId]["fields"], Columns> extends never ? never
    // An untyped nested option pipe loses the selector before it sees the
    // table. Do not accept a named key whose columns would stay writable.
    : HasBroadColumns<Columns> extends true ? Spec extends { readonly name: string } ? never : unknown
    : unknown
  : Spec extends { readonly kind: "index" }
    ? Spec extends { readonly columns: infer Columns extends readonly string[] }
      ? HasBroadColumns<Columns> extends true ? unknown : ValidateIndexOptionColumns<Table[typeof TypeId]["fields"], Spec> extends never ? never : unknown
      : ValidateIndexOptionColumns<Table[typeof TypeId]["fields"], Spec> extends never ? never : unknown
    : Spec extends { readonly kind: "foreignKey" }
      ? Spec extends { readonly columns: infer Columns extends readonly string[] }
        ? HasBroadColumns<Columns> extends true ? unknown : ValidateForeignKeyOptionColumns<Table[typeof TypeId]["fields"], Spec> extends never ? never : unknown
        : ValidateForeignKeyOptionColumns<Table[typeof TypeId]["fields"], Spec> extends never ? never : unknown
      : Spec extends { readonly kind: "check"; readonly predicate: infer Predicate extends AnyExpression }
        ? string extends Expression.DependenciesOf<Predicate> ? unknown
          : Exclude<Expression.DependenciesOf<Predicate>, TableNameOf<Table>> extends never ? unknown : never
        : Spec extends { readonly columns: infer Columns extends readonly string[] }
          ? HasBroadColumns<Columns> extends true ? unknown : ValidateKnownColumns<Table[typeof TypeId]["fields"], Columns> extends never ? never : unknown
          : unknown

type OptionInputTable<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Table & OptionInputConstraint<Table, Spec>

type OptionValidationArgs<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = OptionInputConstraint<Table, Spec> extends never ? [never] : []

type OptionRequirements<Spec> =
  Spec extends { readonly kind: "check" }
    ? (Spec extends { readonly noInherit: true } ? "postgres" : never) |
      (Spec extends { readonly predicate: infer Predicate extends AnyExpression }
        ? (string extends Predicate[Expression.TypeId]["dialect"] ? never
          : Exclude<Predicate[Expression.TypeId]["dialect"], "standard">)
          | Extract<ExpressionRequirements<Predicate>, SqlFeature>
        : never)
    : Spec extends { readonly kind: "unique" }
      ? (Spec extends { readonly nullsNotDistinct: true } ? "uniqueNullsNotDistinct" : never)
        | (Spec extends { readonly deferrable: true } ? "deferrableUnique" : never)
      : Spec extends { readonly kind: "primaryKey"; readonly deferrable: true } ? "deferrablePrimaryKey"
        : Spec extends { readonly kind: "foreignKey"; readonly deferrable: true } ? "deferrableForeignKey"
          : never

// A broad default must not swallow a requirement introduced by an option.
type KnownCheckDialects<Checks> = string extends Checks ? never : NonNullable<Checks>

type TableCheckDialects<Table extends AnyTable> =
  KnownCheckDialects<Table[typeof TypeId][typeof CheckDialectsTypeId]>

// Distribute over alternatives so each key keeps its own conflict metadata.
type ApplyOption<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Spec extends TableOptionSpec
  ? TableDefinition<
    TableNameOf<Table>,
    TableFieldsOf<Table>,
    BuildPrimaryKey<Table, Spec>,
    "schema",
    TableSchemaNameOf<Table>,
    TableConflictArbitersOf<Table> | ConflictArbiterFromOption<Spec>,
    TableCheckDialects<Table> | OptionRequirements<Spec>
  >
  : never

type SchemaTable<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined,
  ConflictArbiters extends ConflictArbiter,
  CheckDialects extends string
> = TableDefinition<Name, Fields, PrimaryKeyColumns, "schema", SchemaName, ConflictArbiters, CheckDialects>

// A unary signature supplies the table context before TypeScript infers the
// selector. Validate the inferred option on its metadata so inference cannot
// fall back to a generic Effect pipe overload with an unchecked argument.
export type PipeOption<Spec extends TableOptionSpec, Table extends SchemaTableDefinition> = {
  readonly option: Spec & OptionInputConstraint<Table, Spec>
} & ((table: Table) => unknown)

/**
 * `pipe` on a schema table. Effect's generic `Pipeable.pipe` cannot type a
 * table option, which is a generic function needing the table as context, so
 * several options passed to one call would lose the table's columns. These
 * overloads type each option against the table, as one option alone is, and
 * compute the resulting table from all of them at once.
 */
type TableOptionPipe<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  Kind extends TableKind,
  SchemaName extends string | undefined,
  ConflictArbiters extends ConflictArbiter,
  CheckDialects extends string
> = Kind extends "schema"
  ? {
      pipe<Spec extends TableOptionSpec>(
        option: PipeOption<Spec, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyOption<SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>, Spec>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o5: PipeOption<S5, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4, S5]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o5: PipeOption<S5, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o6: PipeOption<S6, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4, S5, S6]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o5: PipeOption<S5, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o6: PipeOption<S6, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o7: PipeOption<S7, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4, S5, S6, S7]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec, S8 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o5: PipeOption<S5, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o6: PipeOption<S6, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o7: PipeOption<S7, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o8: PipeOption<S8, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4, S5, S6, S7, S8]>
      pipe<S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec, S8 extends TableOptionSpec, S9 extends TableOptionSpec>(
        o1: PipeOption<S1, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o2: PipeOption<S2, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o3: PipeOption<S3, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o4: PipeOption<S4, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o5: PipeOption<S5, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o6: PipeOption<S6, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o7: PipeOption<S7, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o8: PipeOption<S8, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>,
        o9: PipeOption<S9, SchemaTable<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects>>
      ): ApplyTableOptions<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters, CheckDialects, [S1, S2, S3, S4, S5, S6, S7, S8, S9]>
    }
  : {}

/**
 * Resolve the multi-option tuple once. The conditional gives declaration
 * emit a public TableDefinition to name without expanding the pipe overloads
 * or distributing over the individual columns of a composite key.
 */
type ApplyTableOptions<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined,
  ConflictArbiters extends ConflictArbiter,
  CheckDialects extends string,
  Specs
> = Specs extends readonly [TableOptionSpec, TableOptionSpec, ...TableOptionSpec[]]
  ? TableDefinition<
      Name,
      Fields,
      PrimaryKeyAfterOptions<Fields, PrimaryKeyColumns, Specs>,
      "schema",
      SchemaName,
      ConflictArbiters | ConflictArbitersFromOptions<Specs>,
      KnownCheckDialects<CheckDialects> | OptionRequirements<Specs[number]>
    >
  : never

/** The primary key after `Specs`: the last primary-key option's columns, or the table's own. */
type PrimaryKeyAfterOptions<
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  Specs extends readonly TableOptionSpec[]
> = Specs extends readonly [...infer Init extends readonly TableOptionSpec[], infer Last extends TableOptionSpec]
  ? Last extends { readonly kind: "primaryKey"; readonly columns: infer Columns extends readonly string[] }
    ? HasBroadColumns<Columns> extends true
      ? PrimaryKeyAfterOptions<Fields, PrimaryKeyColumns, Init>
      : Columns[number] & keyof Fields & string
    : PrimaryKeyAfterOptions<Fields, PrimaryKeyColumns, Init>
  : PrimaryKeyColumns

/** The conflict arbiters every option in `Specs` declares. */
type ConflictArbitersFromOptions<Specs extends readonly TableOptionSpec[]> = {
  readonly [K in keyof Specs]: Specs[K] extends TableOptionSpec ? ConflictArbiterFromOption<Specs[K]> : never
}[number]

// Peel off known options on both sides of a spread. A primary key inside
// the variable part might be absent, so its update shape cannot be inferred.
type VariableOptions<Options extends DeclaredTableOptions> =
  Options extends readonly [unknown, ...infer Tail extends DeclaredTableOptions] ? VariableOptions<Tail>
    : Options extends readonly [...infer Init extends DeclaredTableOptions, unknown] ? VariableOptions<Init>
    : Options[number]

type InvalidOption<Table extends SchemaTableDefinition, Spec> = Spec extends TableOptionSpec
  ? OptionInputConstraint<Table, Spec> extends never ? Spec : never
  : never

type CheckOptions<Table extends SchemaTableDefinition, Options extends DeclaredTableOptions> =
  [InvalidOption<Table, Options[number]["option"]>] extends [never]
    ? number extends Options["length"]
      ? "primaryKey" extends VariableOptions<Options>["option"]["kind"] ? never : unknown
      : unknown
    : never

// Contextualize every selector with the table inferred from the fields.
// Map only the tuple's literal positions so a generic numeric index cannot
// hide that context while TypeScript infers the individual options.
export type DeclaredOptionInputs<
  Table extends SchemaTableDefinition,
  Options extends DeclaredTableOptions
> = PipeOption<TableOptionSpec, NoInfer<Table>>[] & {
  [K in keyof Options & `${number}`]: Options[K]
} & CheckOptions<Table, Options>

export type ApplyDeclaredOptions<
  Table extends SchemaTableDefinition,
  Options extends DeclaredTableOptions
> = Options extends readonly [infer Head extends TableOptionBuilderLike, ...infer Tail extends DeclaredTableOptions]
  ? ApplyDeclaredOptions<ApplyOption<Table, Head["option"]>, Tail>
  : Options extends readonly [...infer Init extends DeclaredTableOptions, infer Last extends TableOptionBuilderLike]
    ? ApplyOption<ApplyDeclaredOptions<Table, Init>, Last["option"]>
    : Table

export type MissingSelfGeneric = "Missing `Self` generic - use `class Self extends Table.Class<Self>(...) {}`"

/** Bound columns keyed by field name for a particular table. */
export type BoundColumns<
  Name extends string,
  Fields extends TableFieldMap,
  SchemaName extends string | undefined = string | undefined,
  BaseName extends string = Name
> = {
  readonly [K in keyof Fields]: BoundColumnFrom<Fields[K], Name, Extract<K, string>, BaseName, SchemaName>
}

/** Derived runtime schemas exposed by a table definition. */
export interface TableSchemas<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
> {
  readonly select: Schema.ConstraintDecoder<SelectRow<Name, Fields>, never>
  readonly insert: Schema.ConstraintDecoder<InsertRow<Name, Fields>, never>
  readonly update: Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns>, never>
}

type AnyTableSchemas = {
  readonly select: Schema.Schema<any>
  readonly insert: Schema.Schema<any>
  readonly update: Schema.Schema<any>
}

type TableSchemaCache<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
> = Partial<TableSchemas<Name, Fields, PrimaryKeyColumns>> & {
  schemas?: TableSchemas<Name, Fields, PrimaryKeyColumns>
}

interface TableState<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  Kind extends TableKind = "schema",
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>,
  CheckDialects extends string = string,
  BaseName extends string = Name
> {
  readonly name: Name
  readonly baseName: BaseName
  readonly schemaName: SchemaName
  readonly fields: Fields
  readonly primaryKey: readonly PrimaryKeyColumns[]
  readonly [CheckDialectsTypeId]?: CheckDialects
  readonly conflictArbiters: readonly ConflictArbiters[]
  readonly kind: Kind
  readonly casing?: Casing.Options
}

export type DeclaredTableOptions = readonly TableOptionBuilderLike[]
export type { DdlExpressionLike, IndexKeySpec, LiteralStringInput, MatchingColumnArityInput, NonEmptyColumnInput, NonEmptyStringInput, NormalizeColumns, ReferentialAction } from "./table-options.js"
export type { NonEmptyFieldMap }
export type NonEmptySchemaNameInput<Value extends string | undefined> =
  Value extends string ? NonEmptyStringInput<Value> : Value

// API members stay accessible even when a table includes a column of the same name.
// Ordinary tables only expose their SQL name directly when no column shadows it.
const tableProperties = ["columns", "schemas", "pipe"] as const
type TableProperty = typeof tableProperties[number]
type DirectColumns<Columns> = Extract<keyof Columns, TableProperty> extends never
  ? Columns : Omit<Columns, TableProperty>

export type TableDefinition<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string = InlinePrimaryKeyKeys<Fields>,
  Kind extends TableKind = "schema",
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>,
  CheckDialects extends string = string,
  BaseName extends string = Name
> = TableOptionPipe<Name, Fields, PrimaryKeyColumns, Kind, SchemaName, ConflictArbiters, CheckDialects> & Pipeable & {
  readonly name: "name" extends keyof Fields ? unknown : Name
  readonly columns: BoundColumns<Name, Fields, SchemaName, BaseName>
  readonly schemas: TableSchemas<Name, Fields, PrimaryKeyColumns> & AnyTableSchemas
  readonly [TypeId]: TableState<Name, Fields, PrimaryKeyColumns, Kind, SchemaName, ConflictArbiters, CheckDialects, BaseName>
  readonly [Plan.TypeId]: Plan.State<
    BoundColumns<Name, Fields, SchemaName, BaseName>,
    never,
    Record<Name, Plan.Source<Name, "required", TrueFormula>>,
    TableDialect<Fields>
  >
  readonly [OptionsSymbol]: readonly TableOptionSpec[]
  readonly [DeclaredOptionsSymbol]: readonly TableOptionSpec[]
} & DirectColumns<BoundColumns<Name, Fields, SchemaName, BaseName>> & Plan.RowSet<
    BoundColumns<Name, Fields, SchemaName, BaseName>,
    never,
    Record<Name, Plan.Source<Name, "required", TrueFormula>>,
    TableDialect<Fields>
  >

// Subclasses own name, length and prototype. Table metadata also has a
// fixed set of static properties. All SQL fields stay available on .columns.
const classProperties = ["name", "length", "prototype", "tableName", ...tableProperties] as const

/**
 * Static class-based table definition.
 *
 * The class object itself acts as the table definition, exposing static bound
 * columns, derived schemas, and plan metadata.
 */
export type TableClassStatic<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string = InlinePrimaryKeyKeys<Fields>,
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>
> = (abstract new (...args: any[]) => any) & Pipeable & {
  readonly columns: BoundColumns<Name, Fields, SchemaName>
  readonly schemas: TableSchemas<Name, Fields, PrimaryKeyColumns>
  readonly [TypeId]: TableState<Name, Fields, PrimaryKeyColumns, "schema", SchemaName, ConflictArbiters>
  readonly [Plan.TypeId]: Plan.State<
    BoundColumns<Name, Fields, SchemaName>,
    never,
    Record<Name, Plan.Source<Name, "required", TrueFormula>>,
    TableDialect<Fields>
  >
  readonly [OptionsSymbol]: readonly TableOptionSpec[]
  readonly [DeclaredOptionsSymbol]?: readonly TableOptionSpec[]
  readonly [options]?: ClassDeclaredTableOptions<Fields>
  readonly tableName: Name
} & Omit<BoundColumns<Name, Fields, SchemaName>, typeof classProperties[number]> & Plan.RowSet<
    BoundColumns<Name, Fields, SchemaName>,
    never,
    Record<Name, Plan.Source<Name, "required", TrueFormula>>,
    TableDialect<Fields>
  >

export type DeclaredConflictArbiters<Table extends AnyTable> =
  Table extends { readonly [options]: infer Options extends DeclaredTableOptions }
    ? { [I in keyof Options]: ConflictArbiterFromOption<Options[I]["option"]> }[number]
    : never

type CheckRequirementsOf<Table extends AnyTable> =
  Table extends { readonly [options]: infer Options extends DeclaredTableOptions }
    ? OptionRequirements<Options[number]["option"]>
    : TableCheckDialects<Table>

/** Checks constrain CREATE TABLE without restricting reads of the table. */
export type CheckDialectsOf<Table extends AnyTable> = Exclude<CheckRequirementsOf<Table>, SqlFeature>
export type CheckFeaturesOf<Table extends AnyTable> = Extract<CheckRequirementsOf<Table>, SqlFeature>

const checkDialectsOf = (options: TableOptionSpec | readonly TableOptionSpec[]): readonly string[] =>
  (Array.isArray(options) ? options : [options]).flatMap((option) => {
    if (option?.kind !== "check") return []
    const dialect = typeof option.predicate === "object" && option.predicate !== null && Expression.TypeId in option.predicate
      ? option.predicate[Expression.TypeId].dialect
      : "standard"
    return [option.noInherit ? "postgres" : "standard", dialect]
  }).filter((dialect) => dialect !== "standard")

export const createTableDialect = (table: AnyTable): string => {
  const dialects = new Set([table[Plan.TypeId].dialect, ...checkDialectsOf(table[OptionsSymbol])])
  dialects.delete("standard")
  if (dialects.size > 1) {
    throw new Error(`Conflicting SQL dialects in CREATE TABLE: ${[...dialects].join(", ")}`)
  }
  return dialects.values().next().value ?? "standard"
}

export const assertWritable = (source: unknown): void => {
  if (typeof source === "object" && source !== null && TypeId in source &&
    (source[TypeId] as { readonly kind?: string }).kind === "view") {
    throw new Error("Cannot mutate a read-only view")
  }
}

/** Minimal structural table-like contract used across helper APIs. */
export interface AnyTable<Dialect extends string = string>
  extends Plan.RowSet<any, any, Record<string, Plan.AnySource>, Dialect> {
  readonly [TypeId]: TableState<string, TableFieldMap, string, TableKind, string | undefined, ConflictArbiter>
  readonly [OptionsSymbol]: readonly TableOptionSpec[]
}

type CheckExpression = Exclude<DdlExpressionLike, AnyExpression> |
  Expression.BooleanExpression<"scalar">

type CheckSubquery<Value, Depth extends readonly unknown[] = []> =
  Depth["length"] extends 12 ? never
    : Value extends { readonly [ExpressionAst.TypeId]: infer Ast }
      ? Ast extends { readonly plan: Plan.Any } ? true
        : Ast extends { readonly kind: "literal" } ? never
          : CheckSubquery<Ast, [...Depth, unknown]>
      : Value extends AnyExpression ? never
        : Value extends readonly (infer Element)[]
          ? CheckSubquery<Element, [...Depth, unknown]>
          : Value extends object ? {
              [K in keyof Value]: CheckSubquery<Value[K], [...Depth, unknown]>
            }[keyof Value]
            : never

export type CheckSubqueryGuard<Value> = true extends CheckSubquery<Value> ? never : unknown

export const containsCheckSubquery = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false
  if (ExpressionAst.TypeId in value) {
    const ast = value[ExpressionAst.TypeId] as ExpressionAst.Any
    if ("plan" in ast) return true
    if (ast.kind === "literal") return false
    return containsCheckSubquery(ast)
  }
  return Object.values(value).some(containsCheckSubquery)
}

type CheckSpec<Name extends string, Predicate extends CheckExpression> = {
  readonly kind: "check"
  readonly name: Name
  readonly predicate: Predicate
}

type SingleTableName<Source extends string, All = Source> =
  Source extends unknown ? [All] extends [Source] ? Source : never : never

type CheckTarget<Spec> = Spec extends { readonly kind: "check"; readonly predicate: infer Predicate extends AnyExpression }
  ? [Expression.DependenciesOf<Predicate>] extends [never] ? unknown
    : { readonly name: SingleTableName<Expression.DependenciesOf<Predicate>> }
  : unknown

/** Public table-option builder type used by `Table.index`, `Table.primaryKey`, and friends. */
export type TableOption<
  Spec extends TableOptionSpec = TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
> = Pipeable & {
  readonly pipe: Pipeable["pipe"]
  readonly option: Spec
  // A modifier cannot infer the selector's table from a generic call constraint alone.
  readonly [OptionContext]?: TableContext
  readonly [ResolveOptionSymbol]?: (table: TableDefinition<any, any, any, "schema", any>) => Spec
} & (Spec extends { readonly kind: "primaryKey" }
  ? {
    <Table extends TableContext>(
      table: OptionInputTable<Table, Spec>
    ): ApplyOption<Table, Spec>
  }
  : {
    <Table extends TableContext & CheckTarget<Spec>>(
      table: Table,
      ...validation: OptionValidationArgs<Table, Spec>
    ): ApplyOption<Table, Spec>
  })

const TableProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  }
}

const attachPipe = <Value extends object>(value: Value): Value => {
  Object.defineProperty(value, "pipe", {
    configurable: true,
    writable: true,
    value: function(this: Value) {
      return pipeArguments(value, arguments)
    }
  })
  return value
}

type BuildArtifacts<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined = DefaultSchemaName
> = {
  readonly columns: BoundColumns<Name, Fields, SchemaName>
  readonly normalizedOptions: readonly TableOptionSpec[]
  readonly primaryKey: readonly PrimaryKeyColumns[]
  readonly conflictArbiters: readonly ConflictArbiter[]
}

const conflictArbitersFromOptions = (
  options: readonly TableOptionSpec[]
): readonly ConflictArbiter[] =>
  options.flatMap((option): readonly ConflictArbiter[] => {
    if (option?.kind === "primaryKey" || option?.kind === "unique") {
      if (!option.columns?.length) return []
      return [{
        columns: option.columns, scope: option.deferrable ? "deferrable" : "unconditional",
        name: option.name, constraint: true
      }]
    }
    if (option?.kind !== "index" || !option.unique) return []
    // PostgreSQL key modifiers replace columns. An expression key cannot
    // participate in the column-only conflict target API.
    const columns = option.keys
      ? option.keys.flatMap(key => key.kind === "column" ? [key.column] : [])
      : option.columns
    if (option.keys && columns?.length !== option.keys.length) return []
    if (!columns?.length) return []
    return [{
      columns: [...new Set(columns)] as unknown as ColumnList,
      scope: option.predicate === undefined ? "unconditional" : "partial",
      name: option.name,
      constraint: false
    }]
  })

const buildArtifacts = <
  Name extends string,
  Fields extends TableFieldMap,
  SchemaName extends string | undefined
>(
  name: Name,
  fields: Fields,
  declaredOptions: readonly TableOptionSpec[],
  schemaName: SchemaName,
  baseName: string,
  casing?: Casing.Options
): BuildArtifacts<Name, Fields, keyof Fields & string, SchemaName> => {
  const normalizedOptions = [...collectInlineOptions(fields), ...declaredOptions]
  validateFieldDialects(name, fields)
  validateOptions(name, fields, normalizedOptions)
  const primaryKey = resolvePrimaryKeyColumns(fields, declaredOptions) as readonly (keyof Fields & string)[]
  const conflictArbiters = conflictArbitersFromOptions(normalizedOptions)
  const columns = Object.fromEntries(
    Object.entries(fields).map(([key, column]) => [key, bindColumn(name, key, column, baseName, schemaName, casing)])
  ) as BoundColumns<Name, Fields, SchemaName>
  return {
    columns,
    normalizedOptions,
    primaryKey,
    conflictArbiters
  }
}

type SchemaSource<Name extends string, Fields extends TableFieldMap, Keys extends keyof Fields & string> = {
  readonly [TypeId]: TableState<Name, Fields, Keys, TableKind, string | undefined, ConflictArbiter, string, string>
}

const getSchemaCache = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): TableSchemaCache<Name, Fields, PrimaryKeyColumns> => {
  const target = table as {
    [SchemaCacheSymbol]?: TableSchemaCache<Name, Fields, PrimaryKeyColumns>
  }
  if (target[SchemaCacheSymbol] !== undefined) {
    return target[SchemaCacheSymbol]
  }
  const cache: TableSchemaCache<Name, Fields, PrimaryKeyColumns> = {}
  Object.defineProperty(table, SchemaCacheSymbol, {
    configurable: true,
    value: cache
  })
  return cache
}

const deriveTableSchema = <
  Variant extends TableSchemaVariant,
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>,
  variant: Variant
): TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant] => {
  const state = table[TypeId]
  switch (variant) {
    case "select":
      return deriveSelectSchema(state.name, state.fields, state.primaryKey) as TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant]
    case "insert":
      return deriveInsertSchema(state.name, state.fields, state.primaryKey) as TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant]
    case "update":
      return deriveUpdateSchema(state.name, state.fields, state.primaryKey) as TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant]
  }
}

const schemaFor = <
  Variant extends TableSchemaVariant,
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>,
  variant: Variant
): TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant] => {
  const cache = getSchemaCache(table)
  const cached = cache[variant]
  if (cached !== undefined) {
    return cached as TableSchemas<Name, Fields, PrimaryKeyColumns>[Variant]
  }
  const schema = deriveTableSchema(table, variant)
  cache[variant] = schema as any
  return schema
}

export function selectSchema<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): Schema.ConstraintDecoder<SelectRow<Name, Fields>, never> {
  return schemaFor(table, "select") as Schema.ConstraintDecoder<SelectRow<Name, Fields>, never>
}

export function insertSchema<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): Schema.ConstraintDecoder<InsertRow<Name, Fields>, never> {
  return schemaFor(table, "insert") as Schema.ConstraintDecoder<InsertRow<Name, Fields>, never>
}

export function updateSchema<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns>, never> {
  return schemaFor(table, "update") as Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns>, never>
}

const schemasFor = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): TableSchemas<Name, Fields, PrimaryKeyColumns> => {
  const cache = getSchemaCache(table)
  if (cache.schemas !== undefined) {
    return cache.schemas
  }
  const schemas = {} as TableSchemas<Name, Fields, PrimaryKeyColumns>
  Object.defineProperties(schemas, {
    select: {
      enumerable: true,
      get: () => selectSchema(table)
    },
    insert: {
      enumerable: true,
      get: () => insertSchema(table)
    },
    update: {
      enumerable: true,
      get: () => updateSchema(table)
    }
  })
  cache.schemas = schemas
  return schemas
}

const defineSchemasGetter = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns>
): void => {
  Object.defineProperty(table, "schemas", {
    configurable: true,
    enumerable: true,
    get() {
      return schemasFor(table)
    }
  })
}

const makeTable = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  Kind extends TableKind = "schema",
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>
>(
  name: Name,
  fields: Fields,
  declaredOptions: readonly TableOptionSpec[],
  baseName: string = name,
  kind: Kind = "schema" as Kind,
  schemaName?: SchemaName,
  schemaMode: "default" | "explicit" = "default",
  casing?: Casing.Options
): TableDefinition<Name, Fields, PrimaryKeyColumns, Kind, SchemaName, ConflictArbiters> => {
  const resolvedSchemaName = schemaMode === "explicit"
    ? schemaName
    : ("public" as SchemaName)
  const artifacts = buildArtifacts(name, fields, declaredOptions, resolvedSchemaName, baseName, casing)
  const dialect = resolveFieldDialect(fields)
  const table = attachPipe(Object.create(TableProto))
  table.name = name
  table.columns = artifacts.columns
  defineSchemasGetter(table)
  table[TypeId] = {
    name,
    baseName,
    schemaName: resolvedSchemaName,
    fields,
    primaryKey: artifacts.primaryKey,
    conflictArbiters: artifacts.conflictArbiters as readonly ConflictArbiters[],
    kind,
    casing
  }
  table[Plan.TypeId] = {
    selection: artifacts.columns,
    required: undefined as never,
    available: {
      [name]: {
        name,
        mode: "required",
        baseName
      }
    },
    dialect
  }
  table[OptionsSymbol] = artifacts.normalizedOptions
  table[DeclaredOptionsSymbol] = declaredOptions
  for (const [key, value] of Object.entries(artifacts.columns)) {
    if (tableProperties.some(property => property === key)) continue
    Object.defineProperty(table, key, {
      enumerable: true,
      value
    })
  }
  return table
}

const applyDeclaredOptions = <
  Table extends TableDefinition<any, any, any, "schema", any>
>(
  table: Table,
  declaredOptions: DeclaredTableOptions | undefined
): Table => {
  if (declaredOptions === undefined || declaredOptions.length === 0) {
    return table
  }
  return declaredOptions.reduce<TableDefinition<any, any, any, "schema", any>>(
    (current, option) =>
      (option as unknown as (
        table: TableDefinition<any, any, any, "schema", any>
      ) => TableDefinition<any, any, any, "schema", any>)(current),
    table
  ) as unknown as Table
}

const resolveFieldDialect = (fields: TableFieldMap): string => {
  const dialects = [...new Set(Object.values(fields).map((field) => field.metadata.dbType.dialect))]
  if (dialects.length === 0) {
    throw new Error("Cannot infer table dialect from an empty field set")
  }
  const concreteDialects = dialects.filter((dialect) => dialect !== "standard")
  const uniqueConcreteDialects = [...new Set(concreteDialects)]
  if (uniqueConcreteDialects.length > 1) {
    throw new Error(`Mixed table dialects are not supported: ${dialects.join(", ")}`)
  }
  return uniqueConcreteDialects[0] ?? "standard"
}

const validateFieldDialects = (tableName: string, fields: TableFieldMap): void => {
  try {
    resolveFieldDialect(fields)
  } catch (error) {
    throw new Error(`Invalid dialects for table '${tableName}': ${(error as Error).message}`)
  }
}

const ensureClassArtifacts = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  self: TableClassStatic<Name, Fields, PrimaryKeyColumns> & {
    readonly [CacheSymbol]?: BuildArtifacts<Name, Fields, PrimaryKeyColumns>
  }
): BuildArtifacts<Name, Fields, PrimaryKeyColumns> => {
  const cached = self[CacheSymbol]
  if (cached) {
    return cached
  }
  const state = self[TypeId]
  const classOptions = self[options]
  const table = applyDeclaredOptions(
    makeTable(
      state.name,
      state.fields,
      [],
      state.name,
      "schema",
      state.schemaName,
      state.schemaName === undefined || state.schemaName === "public" ? "default" : "explicit",
      state.casing
    ) as TableDefinition<Name, Fields, PrimaryKeyColumns, "schema", typeof state.schemaName>,
    classOptions
  )
  const artifacts = {
    columns: table[Plan.TypeId].selection,
    normalizedOptions: table[OptionsSymbol],
    primaryKey: table[TypeId].primaryKey as readonly PrimaryKeyColumns[],
    conflictArbiters: table[TypeId].conflictArbiters
  } satisfies BuildArtifacts<Name, Fields, PrimaryKeyColumns>
  Object.defineProperty(self, CacheSymbol, {
    configurable: true,
    value: artifacts
  })
  return artifacts
}

const appendOption = <
  Table extends TableDefinition<any, any, any, "schema", any>,
  Spec extends TableOptionSpec
>(
  table: Table,
  option: Spec
): ApplyOption<Table, Spec> => {
  const state = table[TypeId]
  if (option?.kind === "check" && typeof option.predicate === "object" && option.predicate !== null && Expression.TypeId in option.predicate) {
    const { dependencies, kind } = option.predicate[Expression.TypeId]
    if (kind !== "scalar" || Object.keys(dependencies).some((source) => source !== state.name) || containsCheckSubquery(option.predicate)) {
      throw new Error(`CHECK '${option.name}' on '${state.name}' requires a row-local predicate`)
    }
  }
  return makeTable(
    state.name,
    state.fields,
    [...table[DeclaredOptionsSymbol], option],
    state.baseName,
    state.kind,
    state.schemaName,
    "explicit",
    state.casing
  ) as unknown as ApplyOption<Table, Spec>
}

const makeOption = <
  Spec extends TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
>(option: Spec): TableOption<Spec, TableContext> => {
  return attachPipe(Object.assign(
    <Table extends TableDefinition<any, any, any, "schema", any>>(
      table: Table,
      ..._validation: OptionValidationArgs<Table, Spec>
    ): ApplyOption<Table, Spec> =>
      appendOption(table, option) as unknown as ApplyOption<Table, Spec>,
    { option }
  )) as unknown as TableOption<Spec, TableContext>
}

const makeResolvedOption = <
  Spec extends TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
>(
  option: Spec,
  resolve: (table: TableDefinition<any, any, any, "schema", any>) => Spec
): TableOption<Spec, TableContext> => {
  return attachPipe(Object.assign(
    <Table extends TableDefinition<any, any, any, "schema", any>>(
      table: Table,
      ..._validation: OptionValidationArgs<Table, Spec>
    ): ApplyOption<Table, Spec> =>
      appendOption(
        table,
        resolve(table)
      ) as unknown as ApplyOption<Table, Spec>,
    {
      option,
      [ResolveOptionSymbol]: resolve
    }
  )) as unknown as TableOption<Spec, TableContext>
}

export const option = <const Spec extends TableOptionSpec>(spec: Spec): TableOption<Spec> =>
  makeOption(spec)

export const optionFromTable = <
  Spec extends TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
>(
  spec: Spec,
  resolve: (table: TableDefinition<any, any, any, "schema", any>) => Spec
): TableOption<Spec, TableContext> =>
  makeResolvedOption(spec, resolve)

export const resolveOption = <
  Spec extends TableOptionSpec,
  TableContext extends SchemaTableDefinition
>(
  option: TableOption<Spec, TableContext>,
  table: TableContext
): Spec => {
  const resolve = option[ResolveOptionSymbol]
  return resolve === undefined ? option.option : resolve(table)
}

export const mapOption = <
  Spec extends TableOptionSpec,
  Next extends TableOptionSpec,
  TableContext extends SchemaTableDefinition
>(
  option: TableOption<Spec, TableContext>,
  map: (spec: Spec) => Next
): TableOption<Next, TableContext> => {
  const resolve = option[ResolveOptionSymbol]
  return resolve === undefined
    ? makeOption<Next, TableContext>(map(option.option))
    : makeResolvedOption<Next, TableContext>(
        map(option.option),
        (table) => map(resolve(table))
      )
}

/** Creates a table definition from a name and field map. */
export function make<
  Name extends string,
  Fields extends TableFieldMap
>(
  name: NonEmptyStringInput<Name>,
  fields: Fields & NonEmptyFieldMap<Fields>
): TableDefinition<Name, Fields, InlinePrimaryKeyKeys<Fields>, "schema", DefaultSchemaName, InlineConflictArbiters<Fields>, never>
export function make<
  Name extends string,
  Fields extends TableFieldMap,
  const SchemaName extends string
>(
  name: NonEmptyStringInput<Name>,
  fields: Fields & NonEmptyFieldMap<Fields>,
  schemaName: NonEmptySchemaNameInput<SchemaName>
): TableDefinition<Name, Fields, InlinePrimaryKeyKeys<Fields>, "schema", SchemaName, InlineConflictArbiters<Fields>, never>
export function make(
  name: string,
  fields: TableFieldMap,
  schemaName?: string
): any {
  const resolvedSchemaName = arguments.length >= 3
    ? schemaName
    : "public"
  return makeTable(
    name,
    fields,
    [],
    name,
    "schema",
    resolvedSchemaName,
    arguments.length >= 3 ? "explicit" : "default"
  )
}

export const withCasing = <
  Table extends TableDefinition<any, any, any, any, any>
>(
  table: Table,
  casing: Casing.Options
): Table => {
  const state = table[TypeId]
  return makeTable(
    state.name,
    state.fields,
    table[DeclaredOptionsSymbol],
    state.baseName,
    state.kind,
    state.schemaName,
    "explicit",
    Casing.merge(state.casing, casing)
  ) as Table
}

export const withSchema = <
  Table extends TableDefinition<any, any, any, any, any>,
  SchemaName extends string
>(
  table: Table,
  schemaName: SchemaName,
  schemaCasing?: Casing.Options
): TableDefinition<
  Table[typeof TypeId]["name"],
  Table[typeof TypeId]["fields"],
  Table[typeof TypeId]["primaryKey"][number],
  Table[typeof TypeId]["kind"],
  SchemaName,
  Table[typeof TypeId]["conflictArbiters"][number],
  TableCheckDialects<Table>,
  Table[typeof TypeId]["baseName"]
> => {
  const state = table[TypeId]
  return makeTable(
    state.name,
    state.fields,
    table[DeclaredOptionsSymbol],
    state.baseName,
    state.kind,
    schemaName,
    "explicit",
    Casing.merge(schemaCasing, state.casing)
  ) as TableDefinition<
    Table[typeof TypeId]["name"],
    Table[typeof TypeId]["fields"],
    Table[typeof TypeId]["primaryKey"][number],
    Table[typeof TypeId]["kind"],
    SchemaName,
    Table[typeof TypeId]["conflictArbiters"][number],
    TableCheckDialects<Table>,
    Table[typeof TypeId]["baseName"]
  >
}

/**
 * Creates an aliased source from an existing table definition.
 *
 * The alias becomes the logical source identity used by the query layer while
 * the original physical table name is retained in bound-column provenance for
 * downstream SQL rendering work.
 */
export const alias = <
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string,
  ConflictArbiters extends ConflictArbiter,
  AliasName extends string,
  BaseName extends string = Name
>(
  table: TableDefinition<Name, Fields, PrimaryKeyColumns, any, SchemaName, ConflictArbiters, string, BaseName> | TableClassStatic<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters>,
  aliasName: LiteralStringInput<AliasName>
): TableDefinition<
  AliasName,
  Fields,
  PrimaryKeyColumns,
  "alias",
  SchemaName,
  ConflictArbiters,
  string,
  BaseName
> => {
  const state = table[TypeId]
  const columns = Object.fromEntries(
    Object.entries(state.fields).map(([key, column]) => [key, bindColumn(aliasName as AliasName, key, column as AnyColumnDefinition, state.baseName, state.schemaName, state.casing)])
  ) as BoundColumns<AliasName, Fields, SchemaName, BaseName>
  const aliased = attachPipe(Object.create(TableProto))
  aliased.name = aliasName as AliasName
  aliased.columns = columns
  defineSchemasGetter(aliased)
  aliased[TypeId] = {
    name: aliasName as AliasName,
    baseName: state.baseName,
    schemaName: state.schemaName,
    fields: state.fields,
    primaryKey: state.primaryKey,
    conflictArbiters: state.conflictArbiters,
    kind: "alias",
    casing: state.casing
  }
  aliased[Plan.TypeId] = {
    selection: columns,
    required: undefined as never,
    available: {
      [aliasName]: {
        name: aliasName as AliasName,
        mode: "required",
        baseName: state.baseName
      }
    },
    dialect: table[Plan.TypeId].dialect
  }
  aliased[OptionsSymbol] = table[OptionsSymbol]
  aliased[DeclaredOptionsSymbol] = table[DeclaredOptionsSymbol]
  for (const [key, value] of Object.entries(columns)) {
    if (tableProperties.some(property => property === key)) continue
    Object.defineProperty(aliased, key, {
      enumerable: true,
      value
    })
  }
  return aliased
}

/**
 * Class-based table constructor mirroring `Schema.Class`.
 *
 * The returned base class can be extended and configured with
 * `static readonly [Table.options]`.
 */
export function Class<Self = never>(
  name: "",
  schemaName?: string | undefined
): never
export function Class<Self = never>(
  name: string,
  schemaName: ""
): never
export function Class<
  Self = never,
  const SchemaName extends string | undefined = DefaultSchemaName,
  const Name extends string = string
>(
  name: NonEmptyStringInput<Name>,
  schemaName?: NonEmptySchemaNameInput<SchemaName>
): <Fields extends TableFieldMap>(fields: Fields & NonEmptyFieldMap<Fields>) => [Self] extends [never]
  ? MissingSelfGeneric
  : TableClassStatic<Name, Fields, InlinePrimaryKeyKeys<Fields>, SchemaName>
export function Class<
  Self = never,
  SchemaName extends string | undefined = DefaultSchemaName,
  Name extends string = string
>(
  name: string,
  schemaName?: SchemaName
): any {
  const resolvedSchemaName = arguments.length >= 2
    ? schemaName
    : ("public" as SchemaName)
  return <Fields extends TableFieldMap>(fields: Fields & NonEmptyFieldMap<Fields>): [Self] extends [never]
    ? MissingSelfGeneric
    : TableClassStatic<Name, Fields, InlinePrimaryKeyKeys<Fields>, SchemaName> => {
      abstract class TableClassBase {
        static readonly tableName = name

        static get columns() {
          return ensureClassArtifacts(this as any).columns
        }

        static get schemas() {
          return schemasFor(this as any)
        }

        static get [TypeId]() {
          const owner = this
          return {
            name,
            baseName: name,
            schemaName: resolvedSchemaName,
            fields,
            primaryKey: resolvePrimaryKeyColumns(fields, collectInlineOptions(fields)),
            // Resolve selectors only once the class has supplied its options.
            get conflictArbiters() { return ensureClassArtifacts(owner as any).conflictArbiters },
            kind: "schema"
          }
        }

        static get [Plan.TypeId]() {
          const artifacts = ensureClassArtifacts(this as any)
          return {
            selection: artifacts.columns,
            required: undefined as never,
            available: {
              [name]: {
                name,
                mode: "required",
                baseName: name
              }
            },
            dialect: resolveFieldDialect(fields)
          }
        }

        static get [OptionsSymbol]() {
          return ensureClassArtifacts(this as any).normalizedOptions
        }

        static pipe(this: Pipeable) {
          return pipeArguments(this, arguments)
        }
      }

      for (const key of Object.keys(fields)) {
        if (classProperties.some(property => property === key)) continue
        Object.defineProperty(TableClassBase, key, {
          enumerable: true,
          configurable: true,
          get() {
            return (ensureClassArtifacts(this as any).columns as unknown as Record<string, AnyColumnDefinition>)[key]
          }
        })
      }

      return TableClassBase as any
    }
}

const selectionArray = (selection: AnyColumnSelection): readonly AnyBoundColumn[] =>
  (Array.isArray(selection) ? selection : [selection]) as readonly AnyBoundColumn[]

export const selectedColumnList = <Selection extends AnyColumnSelection>(
  selection: Selection
): SelectedColumns<Selection> =>
  selectionArray(selection).map((column) => column[BoundColumnTypeId].columnName) as unknown as SelectedColumns<Selection>

const referenceFromSelection = <Selection extends AnyColumnSelection>(selection: Selection) => {
  const columns = selectionArray(selection)
  const first = columns[0]!
  const bound = first[BoundColumnTypeId]
  return {
    tableName: bound.baseTableName,
    schemaName: bound.schemaName,
    casing: bound.casing,
    columns: columns.map((column) => column[BoundColumnTypeId].columnName) as unknown as SelectedColumns<Selection>
  }
}

export type SelectionSpec<Kind extends "primaryKey" | "unique" | "index", Selection extends AnyColumnSelection> = {
  readonly kind: Kind
  readonly columns: SelectedColumns<Selection>
}

// Keep the callable selector nameable when a consumer exports it separately
// from its table. Inlining the intersection exposes private table symbols.
export type SelectedOption<T extends SchemaTableDefinition, Spec extends TableOptionSpec> =
  (Spec extends IndexSpec ? IndexOption<Spec, T> : TableOption<Spec, T>) &
  ((table: T) => ApplyOption<T, Spec>)

// A captured column still belongs to its original table. Only a selector
// whose table is unknown until application can be reused across tables.
type SelectionTable<
  Selection extends AnyColumnSelection,
  Column extends AnyBoundColumn = Selection extends readonly AnyBoundColumn[] ? Selection[number] : Extract<Selection, AnyBoundColumn>,
  Owner extends string = Column[typeof BoundColumnTypeId]["tableName"]
> = string extends Owner ? SchemaTableDefinition
  : TableDefinition<
      SingleTableName<Owner | Column[typeof BoundColumnTypeId]["baseTableName"]>, any, any, "schema",
      SingleTableName<NonNullable<Column[typeof ExpressionAst.TypeId]["schemaName"]>>, any
    > & { readonly columns: Readonly<Record<ColumnNameOfBound<Column>, unknown>> }

type SelectionInput = AnyColumnSelection | ((table: SchemaTableDefinition) => AnyColumnSelection)

export const resolveSelection = (table: SchemaTableDefinition, selection: SelectionInput): AnyColumnSelection => {
  const selected = typeof selection === "function" ? selection(table) : selection
  const owner = table[TypeId]
  for (const column of selectionArray(selected)) {
    const bound = column[BoundColumnTypeId]
    if (bound.tableName !== owner.name || bound.baseTableName !== owner.baseName ||
      bound.schemaName !== owner.schemaName || !Object.hasOwn(owner.fields, bound.columnName) ||
      !Casing.sameColumnNames(bound, owner)) {
      throw new Error(`Column '${bound.tableName}.${bound.columnName}' does not belong to table '${owner.name}'`)
    }
  }
  return selected
}

const selectionOption = (
  kind: "primaryKey" | "unique" | "index",
  columns: SelectionInput
) => makeResolvedOption({
  kind,
  columns: [] as unknown as ColumnList
}, (table) => ({
  kind,
  columns: selectedColumnList(resolveSelection(table, columns))
}))

type KeyColumn<Table extends SchemaTableDefinition> =
  Extract<TableColumn<Table>, { readonly metadata: { readonly nullable: false } }>

type KeySelection<Table extends SchemaTableDefinition> =
  KeyColumn<Table> | readonly [KeyColumn<Table>, ...KeyColumn<Table>[]]

type KeySpec = Extract<TableOptionSpec, { readonly kind: "primaryKey" }>
type KeyOptions = Omit<KeySpec, "kind" | "columns">

/** Retain the options when a modifier is re-exported through a dialect declaration. */
export interface PrimaryKeyModifier<Options extends KeyOptions = KeyOptions> {
  readonly options: Options
  <Spec extends KeySpec, Table extends SchemaTableDefinition>(
    key: TableOption<Spec, Table>
  ): TableOption<Spec & Options, Table>
}

export const primaryKeyModifier = <const Options extends KeyOptions>(options: Options): PrimaryKeyModifier<Options> =>
  Object.assign(
    <Spec extends KeySpec, Table extends SchemaTableDefinition>(key: TableOption<Spec, Table>) =>
      mapOption(key, (spec) => ({ ...spec, ...options })),
    { options }
  )

type KeyName = PrimaryKeyModifier<{ readonly name: string }>
type KeyDeferral = PrimaryKeyModifier<{ readonly deferrable: true }>
type KeyModifiers =
  | readonly [KeyName] | readonly [KeyDeferral]
  | readonly [KeyName, KeyDeferral] | readonly [KeyDeferral, KeyName]

// A tuple union can include a deferred key. Keep that possibility visible
// to both DDL and conflict target checks.
type KeyOptionKeys<Options> = Options extends unknown ? keyof Options : never
type CombinedKeyOptions<Options> = {
  readonly [K in KeyOptionKeys<Options>]: Options extends Record<K, infer Value> ? Value : never
}

/**
 * Declares a table-level primary key. A table pipe infers the selector's input.
 * Pass modifiers after the selector so it keeps the enclosing table's type.
 * For a detached selector or a nested option pipe, annotate its parameter.
 */
export function primaryKey<
  Table extends SchemaTableDefinition,
  const Selection extends KeySelection<Table> = KeySelection<Table>
>(
  columns: ConcreteSelector<Table, Selection>
): SelectedOption<Table, SelectionSpec<"primaryKey", Selection>>
export function primaryKey<
  Table extends SchemaTableDefinition,
  const Selection extends KeySelection<Table>,
  const Modifiers extends KeyModifiers
>(
  columns: ConcreteSelector<Table, Selection>,
  ...modifiers: Modifiers
): SelectedOption<Table, SelectionSpec<"primaryKey", Selection> & CombinedKeyOptions<Modifiers[number]["options"]>>
export function primaryKey<
  const Selection extends AnyColumnSelection
>(
  columns: (table: LooseTableSelection) => Selection
): TableOption<SelectionSpec<"primaryKey", Selection>, SelectionTable<Selection>>
export function primaryKey<
  Table extends SchemaTableDefinition,
  const Selection extends KeySelection<NoInfer<Table>>
>(
  table: Table,
  columns: Selection | ((table: NoInfer<Table>) => Selection)
): ApplyOption<Table, SelectionSpec<"primaryKey", Selection>>
export function primaryKey(
  tableOrColumns: SchemaTableDefinition | ((table: SchemaTableDefinition) => AnyColumnSelection),
  ...args: [SelectionInput] | PrimaryKeyModifier[]
): unknown {
  if (typeof tableOrColumns !== "function") {
    return selectionOption("primaryKey", args[0] as SelectionInput)(tableOrColumns)
  }
  let key = selectionOption("primaryKey", tableOrColumns) as TableOption<KeySpec>
  for (const modifier of args as PrimaryKeyModifier[]) key = modifier(key)
  return key
}

/** Declares a table-level unique constraint. */
export function unique<
  Table extends SchemaTableDefinition,
  const Selection extends TableColumnSelection<Table> = TableColumnSelection<Table>
>(
  columns: ConcreteSelector<Table, Selection>
): SelectedOption<Table, SelectionSpec<"unique", Selection>>
export function unique<
  const Selection extends AnyColumnSelection
>(
  columns: (table: LooseTableSelection) => Selection
): TableOption<SelectionSpec<"unique", Selection>, SelectionTable<Selection>>
export function unique<
  Table extends SchemaTableDefinition,
  const Selection extends TableColumnSelection<NoInfer<Table>>
>(
  table: Table,
  columns: Selection | ((table: NoInfer<Table>) => Selection),
  ...validation: OptionValidationArgs<NoInfer<Table>, SelectionSpec<"unique", Selection>>
): ApplyOption<Table, SelectionSpec<"unique", Selection>>
export function unique(
  tableOrColumns: SchemaTableDefinition | ((table: SchemaTableDefinition) => AnyColumnSelection),
  columns?: SelectionInput,
  ..._validation: readonly unknown[]
): unknown {
  return typeof tableOrColumns === "function"
    ? selectionOption("unique", tableOrColumns)
    : selectionOption("unique", columns!)(tableOrColumns)
}

// Propagate the outer table through the option pipe so a replacement key
// selector sees that table's columns even after another index modifier.
type IndexSpec = Extract<TableOptionSpec, { readonly kind: "index" }>
// Detached selectors contribute their declared input to every modifier.
// Inline selectors get the concrete input from the enclosing table pipe.
type IndexTransform<
  Context extends SchemaTableDefinition, Table extends Context, From extends IndexSpec, To extends IndexSpec,
  Input extends SchemaTableDefinition = SchemaTableDefinition extends Context ? Table : Context
> = (option: TableOption<From, Input>) => TableOption<To, Input>

export type AppliedIndex<Table extends SchemaTableDefinition, Spec extends IndexSpec> =
  TableOption<Spec, Table> & ((table: OptionInputTable<Table, Spec>) => ApplyOption<Table, Spec>)

export type IndexOption<Spec extends IndexSpec, Context extends SchemaTableDefinition> = {
  pipe<Table extends Context, A extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>
  ): AppliedIndex<Table, A>
  pipe<Table extends Context, A extends IndexSpec, B extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>, second: IndexTransform<Context, Table, A, B>
  ): AppliedIndex<Table, B>
  pipe<Table extends Context, A extends IndexSpec, B extends IndexSpec, C extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>, second: IndexTransform<Context, Table, A, B>, third: IndexTransform<Context, Table, B, C>
  ): AppliedIndex<Table, C>
  pipe<Table extends Context, A extends IndexSpec, B extends IndexSpec, C extends IndexSpec, D extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>, second: IndexTransform<Context, Table, A, B>,
    third: IndexTransform<Context, Table, B, C>, fourth: IndexTransform<Context, Table, C, D>
  ): AppliedIndex<Table, D>
  pipe<Table extends Context, A extends IndexSpec, B extends IndexSpec, C extends IndexSpec, D extends IndexSpec, E extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>, second: IndexTransform<Context, Table, A, B>,
    third: IndexTransform<Context, Table, B, C>, fourth: IndexTransform<Context, Table, C, D>, fifth: IndexTransform<Context, Table, D, E>
  ): AppliedIndex<Table, E>
  pipe<Table extends Context, A extends IndexSpec, B extends IndexSpec, C extends IndexSpec, D extends IndexSpec, E extends IndexSpec, F extends IndexSpec>(
    first: IndexTransform<Context, Table, Spec, A>, second: IndexTransform<Context, Table, A, B>,
    third: IndexTransform<Context, Table, B, C>, fourth: IndexTransform<Context, Table, C, D>,
    fifth: IndexTransform<Context, Table, D, E>, sixth: IndexTransform<Context, Table, E, F>
  ): AppliedIndex<Table, F>
} & TableOption<Spec, Context>

/** Declares a table-level index. */
export function index<
  Table extends SchemaTableDefinition,
  const Selection extends TableColumnSelection<Table> = TableColumnSelection<Table>
>(
  columns: ConcreteSelector<Table, Selection>
): SelectedOption<Table, SelectionSpec<"index", Selection>>
export function index<
  const Selection extends AnyColumnSelection
>(
  columns: (table: LooseTableSelection) => Selection
): IndexOption<SelectionSpec<"index", Selection>, SelectionTable<Selection>>
export function index<
  Table extends SchemaTableDefinition,
  const Selection extends TableColumnSelection<NoInfer<Table>>
>(
  table: Table,
  columns: Selection | ((table: NoInfer<Table>) => Selection),
  ...validation: OptionValidationArgs<NoInfer<Table>, SelectionSpec<"index", Selection>>
): ApplyOption<Table, SelectionSpec<"index", Selection>>
export function index(
  tableOrColumns: SchemaTableDefinition | ((table: SchemaTableDefinition) => AnyColumnSelection),
  columns?: SelectionInput,
  ..._validation: readonly unknown[]
): unknown {
  return typeof tableOrColumns === "function"
    ? selectionOption("index", tableOrColumns)
    : selectionOption("index", columns!)(tableOrColumns)
}

type ForeignKeySelectionSpec<LocalSelection extends AnyColumnSelection, TargetSelection extends AnyColumnSelection> = {
  readonly kind: "foreignKey"
  readonly columns: SelectedColumns<LocalSelection>
  readonly references: () => {
    readonly tableName: string
    readonly schemaName?: string
    readonly casing?: Casing.Options
    readonly columns: SelectedColumns<TargetSelection>
  }
}

/** Declares a table-level foreign key. */
export function foreignKey<
  Table extends SchemaTableDefinition,
  const LocalSelection extends TableColumnSelection<Table> = TableColumnSelection<Table>,
  const TargetSelection extends AnyColumnSelection = AnyColumnSelection
>(
  columns: ConcreteSelector<Table, LocalSelection>,
  target: () => TargetSelection & ReferenceSelection<LocalSelection>
): SelectedOption<Table, ForeignKeySelectionSpec<LocalSelection, TargetSelection>>
export function foreignKey<
  const LocalSelection extends AnyColumnSelection,
  const TargetSelection extends AnyColumnSelection
>(
  columns: (table: LooseTableSelection) => LocalSelection,
  target: () => TargetSelection & ReferenceSelection<LocalSelection>
): TableOption<ForeignKeySelectionSpec<LocalSelection, TargetSelection>, SelectionTable<LocalSelection>>
export function foreignKey<
  Table extends SchemaTableDefinition,
  const LocalSelection extends TableColumnSelection<NoInfer<Table>>,
  const TargetSelection extends AnyColumnSelection
>(
  table: Table,
  columns: LocalSelection | ((table: NoInfer<Table>) => LocalSelection),
  target: () => TargetSelection,
  ...validation: NoInfer<MatchingSelectionArityInput<LocalSelection, TargetSelection> extends never ? [never] : []>
): ApplyOption<Table, ForeignKeySelectionSpec<LocalSelection, TargetSelection>>
export function foreignKey(
  tableOrColumns: SchemaTableDefinition | ((table: SchemaTableDefinition) => AnyColumnSelection),
  columnsOrTarget: SelectionInput | (() => AnyColumnSelection),
  target?: () => AnyColumnSelection,
  ..._validation: readonly unknown[]
): unknown {
  const table = typeof tableOrColumns === "function" ? undefined : tableOrColumns
  const columns = typeof tableOrColumns === "function" ? tableOrColumns : columnsOrTarget
  const reference = target ?? (columnsOrTarget as () => AnyColumnSelection)
  const option = makeResolvedOption({
    kind: "foreignKey",
    columns: [] as unknown as ColumnList,
    references: () => referenceFromSelection(reference())
  }, (table) => ({
    kind: "foreignKey",
    columns: selectedColumnList(resolveSelection(table, columns)),
    references: () => referenceFromSelection(reference())
  }))
  return table === undefined ? option : option(table)
}

/** Declares a check constraint expression. */
export function check<const Name extends string, Predicate extends CheckExpression>(
  name: NonEmptyStringInput<Name>,
  predicate: Predicate & CheckSubqueryGuard<Predicate>
): TableOption<CheckSpec<Name, Predicate>>
// The concrete call signature lets pipe supply the table type to the callback.
export function check<
  const Name extends string,
  Table extends SchemaTableDefinition,
  Predicate extends CheckExpression
>(
  name: NonEmptyStringInput<Name>,
  predicate: (table: SchemaTableDefinition extends Table ? unknown : Table) => Predicate & CheckSubqueryGuard<Predicate>
): TableOption<CheckSpec<Name, Predicate>, Table> &
  ((table: Table & CheckTarget<CheckSpec<Name, Predicate>>, ...validation: OptionValidationArgs<Table, CheckSpec<Name, Predicate>>) => ApplyOption<Table, CheckSpec<Name, Predicate>>)
export function check<
  Table extends SchemaTableDefinition,
  const Name extends string,
  Predicate extends CheckExpression
>(
  table: Table,
  name: NonEmptyStringInput<Name>,
  predicate: (table: NoInfer<Table>) => Predicate & CheckSubqueryGuard<Predicate>,
  ...validation: OptionValidationArgs<NoInfer<Table>, CheckSpec<Name, Predicate>>
): ApplyOption<Table, CheckSpec<Name, Predicate>>
export function check(
  tableOrName: SchemaTableDefinition | string,
  nameOrPredicate: string | DdlExpressionLike | ((table: never) => DdlExpressionLike),
  predicate?: (table: SchemaTableDefinition) => DdlExpressionLike,
  ..._validation: readonly unknown[]
): unknown {
  if (typeof tableOrName !== "string") {
    return appendOption(tableOrName, {
      kind: "check",
      name: nameOrPredicate as string,
      predicate: predicate!(tableOrName)
    })
  }
  const spec = {
    kind: "check",
    name: tableOrName,
    predicate: nameOrPredicate as DdlExpressionLike
  } as const
  return typeof nameOrPredicate === "function"
    ? makeResolvedOption(spec, (table) => ({
        ...spec,
        predicate: (nameOrPredicate as (table: SchemaTableDefinition) => DdlExpressionLike)(table)
      }))
    : makeOption(spec)
}

/** Extracts the row type produced by `selectSchema(table)`. */
export type SelectOf<Table extends AnyTable> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly fields: infer Fields extends TableFieldMap
} ? SelectRow<Name, Fields> : never

/** Extracts the payload type produced by `insertSchema(table)`. */
export type InsertOf<Table extends AnyTable> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly fields: infer Fields extends TableFieldMap
} ? InsertRow<Name, Fields> : never

/** Extracts the payload type produced by `updateSchema(table)`. */
export type UpdateOf<Table extends AnyTable> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly fields: infer Fields extends TableFieldMap
  readonly primaryKey: readonly (infer PrimaryKeyColumns)[]
} ? UpdateRow<Name, Fields, Extract<PrimaryKeyColumns, keyof Fields & string>> : never
