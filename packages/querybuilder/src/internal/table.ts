import { checkSnapshot, readMutationRow, writableValues } from "./query/target-input.js"
import { keyLookup } from "./key-proof.js"
import { assertUniqueValues } from "./query/conflict-keys.js"
import { conflictClause } from "./query/target-conflict.js"
import { unboundedTargets } from "./query/mutation-filter.js"
import { invalidAssignment } from "./query/target-assignment.js"
import { validateDdlExpression, validateDdlFields, type ValidCheckSpec, type ValidDdlExpression, type ValidGeneratedFields } from "./ddl-validation.js"
import { pipeArguments, type Pipeable } from "effect/Pipeable"
import * as Schema from "effect/Schema"

import * as Plan from "./row-set.js"
import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import type { Any as AnyExpression } from "./scalar.js"
import type { ExpressionRequirements } from "./query/plan-types.js"
import type { SqlFeature } from "./query/requirements.js"
import type { TrueFormula } from "./predicate/formula.js"
import type { CompatibleReference } from "./column.js"
import { validateIndex, validateIndexSchema, type ValidInlineIndexFields, type ValidTableIndex } from "./index-validation.js"
import type { BoundColumnFrom, BrandState } from "./column-state.js"
import { bindColumn, BoundColumnTypeId, type AnyBoundColumn, type AnyColumnDefinition } from "./column-state.js"
import {
  checkedReference,
  allowsForeignKey,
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
  type ValidateKnownColumns,
  type ValidKeySpec,
  type ValidActions,
  type ValidInlineActions,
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
declare const DeclaredNamesTypeId: unique symbol
declare const OptionContext: unique symbol

type FieldDialects<Fields extends TableFieldMap> = Fields[keyof Fields][typeof import("./column-state.js").ColumnTypeId]["dbType"]["dialect"]
type ConcreteFieldDialects<Fields extends TableFieldMap> = Exclude<FieldDialects<Fields>, "standard">
type TableDialect<Fields extends TableFieldMap> = [ConcreteFieldDialects<Fields>] extends [never]
  ? "standard"
  : ConcreteFieldDialects<Fields>
type TableKind = "schema" | "alias"
type DefaultSchemaName = "public"
// Classify the union of columns once, independently of the table name.
// Only declarations with inline options need the per-field validation maps.
type Multiple<One, All = One> = One extends unknown ? [All] extends [One] ? never : true : never
type InlineOption<Column> =
  Column extends { readonly metadata:
    | { readonly references: object }
    | { readonly index: unknown }
    | { readonly uniqueConstraint: unknown }
    | { readonly checks: unknown }
  } ? "inline" : "__effect_qb_computed__" extends keyof Column ? "computed" : never
type FieldPolicy<Column extends AnyColumnDefinition> =
  [Multiple<Exclude<Column["metadata"]["dbType"]["dialect"], "standard">>] extends [never]
    ? [InlineOption<Column>] extends [never] ? "simple" : "inline" extends InlineOption<Column> ? "inline" : "computed"
    : "mixed"

// The parameter already infers Fields. Keep validation a guard so inference
// can skip expanding the inline option maps when checking plain tables.
type NonEmptyFieldMap<Fields extends TableFieldMap, Name extends string = string, SchemaName extends string | undefined = string | undefined> =
  [
    string extends keyof Fields ? unknown :
    keyof Fields extends symbol ? never :
    "" extends keyof Fields ? never :
    [Multiple<InlinePrimaryKeyKeys<Fields>>] extends [never]
      ? FieldPolicy<Fields[keyof Fields]> extends "simple" ? unknown
        : FieldPolicy<Fields[keyof Fields]> extends "inline" ? ValidInlineNames<Fields, Name, SchemaName>
        : FieldPolicy<Fields[keyof Fields]> extends "computed" ? ValidGeneratedFields<Fields, Name, SchemaName> : never
      : never
  ] extends [never] ? never : unknown

type LiteralName<Spec> = Spec extends { readonly name: infer Name extends string }
  ? string extends Name ? never : Name
  : never
type CheckName<Check, K extends PropertyKey> =
  Check extends { readonly source: string; readonly name: (columnName: string) => string }
    ? `${Extract<K, string>}_json_schema_check` : LiteralName<Check>
type InlineCheckNames<Fields extends TableFieldMap, K extends keyof Fields> =
  Fields[K]["metadata"] extends { readonly checks: readonly (infer Check)[] } ? CheckName<Check, K> : never
type CheckOwners<Fields extends TableFieldMap> = {
  [K in keyof Fields as InlineCheckNames<Fields, K>]: K
}
type HasInlineChecks<Fields extends TableFieldMap> =
  Extract<Fields[keyof Fields]["metadata"], { readonly checks: readonly unknown[] }>
type InlineNames<Fields extends TableFieldMap> =
  ([HasInlineChecks<Fields>] extends [never] ? never : keyof CheckOwners<Fields> & string) |
  LiteralName<Fields[keyof Fields]["metadata"]["uniqueConstraint"]> |
  LiteralName<Fields[keyof Fields]["metadata"]["references"]>
type InlineIndexNames<Fields extends TableFieldMap> = LiteralName<Fields[keyof Fields]["metadata"]["index"]>

// Invert just the sparse name maps. Comparing every field to every
// sibling would make type checking wide tables quadratic.
type InlineOwners<Fields extends TableFieldMap, Kind extends "uniqueConstraint" | "references" | "index"> = {
  [K in keyof Fields as LiteralName<Fields[K]["metadata"][Kind]>]: K
}
type DuplicateNames<Owners> = {
  [K in keyof Owners]: [SingleTableName<Owners[K] & string>] extends [never] ? K : never
}[keyof Owners]
type RepeatedCheck<Checks extends readonly unknown[], Key extends PropertyKey, I extends 0[] = [], Seen = never> =
  number extends Checks["length"] ? never :
  I["length"] extends Checks["length"] ? never :
  CheckName<Checks[I["length"]], Key> extends infer Name
    ? [Extract<Name, Seen>] extends [never] ? RepeatedCheck<Checks, Key, [...I, 0], Seen | Name> : Key
    : never

type DuplicateChecks<Fields extends TableFieldMap> =
  [HasInlineChecks<Fields>] extends [never] ? never :
    { [K in keyof Fields]: Fields[K]["metadata"] extends { readonly checks: infer Checks extends readonly unknown[] }
      ? RepeatedCheck<Checks, K> : never }[keyof Fields] |
    DuplicateNames<CheckOwners<Fields>> |
    Extract<keyof CheckOwners<Fields>, keyof InlineOwners<Fields, "uniqueConstraint"> | keyof InlineOwners<Fields, "references">>
type DuplicateConstraints<Fields extends TableFieldMap> =
  DuplicateChecks<Fields> |
  DuplicateNames<InlineOwners<Fields, "uniqueConstraint">> |
  DuplicateNames<InlineOwners<Fields, "references">> |
  Extract<keyof InlineOwners<Fields, "uniqueConstraint">, keyof InlineOwners<Fields, "references">>
type ValidInlineNames<Fields extends TableFieldMap, Name extends string, SchemaName extends string | undefined> =
  [InlineNames<Fields>] extends [never] ? ValidInlineIndexes<Fields, Name, SchemaName> :
  [DuplicateConstraints<Fields>] extends [never] ? ValidInlineIndexes<Fields, Name, SchemaName> : never
type ValidInlineIndexes<Fields extends TableFieldMap, Name extends string, SchemaName extends string | undefined> =
  ValidInlineActions<Fields> & ValidGeneratedFields<Fields, Name, SchemaName> & ValidInlineIndexFields<Fields, Name, SchemaName> & (
    [InlineIndexNames<Fields>] extends [never] ? unknown :
    [DuplicateNames<InlineOwners<Fields, "index">>] extends [never] ? unknown : never
  )

type FieldColumnName<Fields extends TableFieldMap> = Extract<keyof Fields, string>
type FieldColumnList<Fields extends TableFieldMap> = readonly [FieldColumnName<Fields>, ...FieldColumnName<Fields>[]]
// A selector needs the table's columns and metadata, not its own overloaded
// pipe methods. Comparing those methods structurally would recurse back
// through every selector whenever an option was used.
export interface SchemaTableDefinition extends AnyTable {
  readonly columns: Readonly<Record<string, AnyBoundColumn>>
  readonly [TypeId]: TableState<any, any, any, "schema", any, any>
  readonly [DeclaredOptionsSymbol]: readonly TableOptionSpec[]
}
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
      readonly include?: readonly FieldColumnName<Fields>[]
    } & (
      | { readonly columns: FieldColumnList<Fields>; readonly keys?: never }
      | { readonly keys: readonly [FieldIndexKeySpec<Fields>, ...FieldIndexKeySpec<Fields>[]]; readonly columns?: never }
    ))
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
type TableNameOf<Table extends AnyTable> =
  Table[typeof TypeId]["name"]
type TableFieldsOf<Table extends AnyTable> =
  Table[typeof TypeId]["fields"]
type TablePrimaryKeyOf<Table extends AnyTable> =
  Table[typeof TypeId]["primaryKey"][number]
type TableSchemaNameOf<Table extends AnyTable> =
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
  readonly predicate?: DdlExpressionLike
  readonly nullsNotDistinct?: true
  readonly customEquality?: true
}

// PostgreSQL infers every matching unique key. Any deferred candidate
// invalidates column inference, even alongside an immediate unique index.
type ConstraintScope<Spec> = 0 extends (1 & Spec) ? "unconditional" | "deferrable"
  : true extends Spec[keyof Spec & "deferrable"] ? "deferrable" : "unconditional"

// Derive both views in one traversal, while each key still has its own
// column metadata (including the name and scope of a unique constraint).
type InlineKey<K extends PropertyKey, Column extends AnyColumnDefinition> =
  Column["metadata"]["primaryKey"] extends true
    ? { primary: K; arbiter: ConflictArbiter<readonly [Extract<K, string>], "unconditional", undefined, true> }
    : Column["metadata"]["unique"] extends true
      ? {
          primary: never
          arbiter: ConflictArbiter<
            readonly [Extract<K, string>],
            ConstraintScope<Column["metadata"]["uniqueConstraint"]>,
            Column["metadata"]["uniqueConstraint"] extends { readonly name?: infer Name extends string } ? Name : undefined,
            true
          > & NullsNotDistinct<Column["metadata"]["uniqueConstraint"]>
        }
      : never
type InlineKeys<Fields extends TableFieldMap> = {
  [K in keyof Fields]: InlineKey<K, Fields[K]>
}[keyof Fields]

type InlinePrimaryKeyKeys<Fields extends TableFieldMap> = InlineKeys<Fields>["primary"] & string
type InlineConflictArbiters<Fields extends TableFieldMap> = InlineKeys<Fields>["arbiter"]

type TableConflictArbitersOf<Table extends AnyTable> =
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

type NullsNotDistinct<Spec> = Spec extends { readonly nullsNotDistinct: true } ? { readonly nullsNotDistinct: true } : {}

// A custom operator class or collation can define a different equality
// relation from a plain column comparison.
type IndexEquality<Spec> = Spec extends { readonly keys: readonly (infer K)[] }
  ? Extract<K, { readonly collation: string } | { readonly operatorClass: string }> extends never
    ? {} : { readonly customEquality: true }
  : {}

type ConflictArbiterFromOption<Spec extends TableOptionSpec> =
  OptionColumns<Spec> extends infer Columns extends ColumnList
    ? Spec extends { readonly kind: "primaryKey" | "unique" }
      // A widened selector cannot prove uniqueness. It can still collide
      // with an immediate index, so keep a possible deferrable key visible.
      ? ConstraintScope<Spec> extends "deferrable"
        ? ConflictArbiter<Columns, "deferrable", OptionName<Spec>, true>
        : HasBroadColumns<Columns> extends true ? never : ConflictArbiter<Columns, "unconditional", OptionName<Spec>, true> & NullsNotDistinct<Spec>
      : HasBroadColumns<Columns> extends true ? never
        : Spec extends { readonly kind: "index"; readonly unique: true }
          ? ConflictArbiter<IndexColumns<Columns>, Spec extends { readonly predicate: DdlExpressionLike } ? "partial" : "unconditional", OptionName<Spec>, false>
            & IndexEquality<Spec>
            & (Spec extends { readonly predicate: infer P } ? { readonly predicate: P } : {})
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

// Indexes and constraints use different identifier namespaces. Keep one
// light-weight name union on the table rather than retaining the option AST.
type OptionLabel<Spec> = Spec extends { readonly kind: "index" }
  ? `index:${LiteralName<Spec>}`
  : `constraint:${LiteralName<Spec>}` | (Spec extends { readonly kind: "primaryKey" } ? "primaryKey" : never)
type NamesIn<Label, Kind extends string> = Label extends `${Kind}:${infer Name}` ? Name : never
export type DeclaredNames<Table extends AnyTable> =
  Table extends { readonly [options]: infer Options extends DeclaredTableOptions }
    ? OptionLabel<Options[number]["option"]>
    : KnownLiterals<keyof NonNullable<Table[typeof TypeId][typeof DeclaredNamesTypeId]> & string>
export type KnownConstraintNames<Table extends AnyTable> =
  InlineNames<Table[typeof TypeId]["fields"]> | NamesIn<DeclaredNames<Table>, "constraint">
export type KnownIndexNames<Table extends AnyTable> =
  InlineIndexNames<Table[typeof TypeId]["fields"]> | NamesIn<DeclaredNames<Table>, "index">

type KnownLabel<Table extends AnyTable> =
  `constraint:${KnownConstraintNames<Table>}` | `index:${KnownIndexNames<Table>}`

type OptionInputConstraint<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec,
  Prior = never
> = ValidKeySpec<Spec> & ValidateOptionColumns<Table, Spec> &
  (Spec extends { readonly kind: "primaryKey" }
    ? [Extract<Prior, { readonly kind: "primaryKey" }>] extends [never] ? unknown : never
    : unknown) &
  ([OptionLabel<Spec>] extends [never] ? unknown
    : [Extract<OptionLabel<Spec>, OptionLabel<Prior> | KnownLabel<Table>>] extends [never]
      ? Casing.Distinct<Casing.Of<Table>, "constraints", NamesIn<OptionLabel<Spec | Prior> | KnownLabel<Table>, "constraint">> &
        Casing.Distinct<Casing.Of<Table>, "indexes", NamesIn<OptionLabel<Spec | Prior> | KnownLabel<Table>, "index">>
      : never)

// A named declaration can supply the SQL constraint name of an anonymous
// inline key. It cannot replace the columns, scope or an earlier name.
type NameInlineKey<Table extends SchemaTableDefinition, Spec, Columns> =
  Spec extends { readonly name: string }
    ? true extends Spec[keyof Spec & "deferrable"] ? never
      : [Columns] extends [readonly [InlinePrimaryKeyKeys<TableFieldsOf<Table>>]] ? unknown : never
    : never

type ValidateOptionColumns<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Spec extends { readonly kind: "primaryKey"; readonly columns: infer Columns extends readonly string[] }
  ? "primaryKey" extends DeclaredNames<Table> ? never
    : [TablePrimaryKeyOf<Table>] extends [never] ? ValidatePrimaryKeyColumns<Table[typeof TypeId]["fields"], Columns> extends never ? never
    // An untyped nested option pipe loses the selector before it sees the
    // table. Do not accept a named key whose columns would stay writable.
    : HasBroadColumns<Columns> extends true ? Spec extends { readonly name: string } ? never : unknown
    : unknown
    : string extends TablePrimaryKeyOf<Table> ? unknown : NameInlineKey<Table, Spec, Columns>
  : Spec extends { readonly kind: "index" }
    ? ValidTableIndex<Table[typeof TypeId]["fields"], TableNameOf<Table>, Spec, TableSchemaNameOf<Table>>
    : Spec extends { readonly kind: "foreignKey"; readonly columns: infer Columns extends readonly string[] }
      ? ValidateReference<TableFieldsOf<Table>, Spec> & ValidActions<TableFieldsOf<Table>, Spec> &
        (HasBroadColumns<Columns> extends true ? unknown : ValidateForeignKeyOptionColumns<TableFieldsOf<Table>, Spec> extends never ? never : unknown)
      : Spec extends { readonly kind: "check" }
        ? ValidCheckSpec<Spec, TableFieldsOf<Table>, TableNameOf<Table>, TableSchemaNameOf<Table>>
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
type KnownLiterals<Values> = string extends Values ? never : NonNullable<Values>

type TableCheckDialects<Table extends AnyTable> =
  KnownLiterals<Table[typeof TypeId][typeof CheckDialectsTypeId]>

// Carry opt-in key identities positionally. Most constraints do not need
// a mapped type over the fields, including ordinary unbranded foreign keys.
type ReferencedBrands<Spec> = Spec extends {
  readonly kind: "foreignKey"
  readonly columns: infer Keys extends ColumnList
  readonly references: () => { readonly targetColumns?: infer Targets extends readonly AnyBoundColumn[] }
} ? {
    [K in keyof Keys & keyof Targets & `${number}`]:
      Targets[K] extends { readonly metadata: { readonly keyBrand?: infer Id extends string | symbol } }
        ? { readonly key: Keys[K]; readonly id: Id } : never
  }[keyof Keys & keyof Targets & `${number}`] : never

type FieldsWithReferences<Fields extends TableFieldMap, Spec, Pairs = ReferencedBrands<Spec>> =
  [Pairs] extends [never] ? Fields : {
    [K in keyof Fields]: Fields[K] & BrandState<Extract<Pairs, { readonly key: K }> extends infer Pair
      ? Pair extends { readonly id: infer Id } ? Id : never : never>
  }

// Naming an inline primary key replaces its anonymous witness as well.
type ExistingArbiters<Table extends SchemaTableDefinition, Spec> =
  [Extract<Spec, { readonly kind: "primaryKey"; readonly name: string }>] extends [never] ? TableConflictArbitersOf<Table>
  : Exclude<TableConflictArbitersOf<Table>, ConflictArbiter<readonly [TablePrimaryKeyOf<Table>], "unconditional", undefined, true>>

// Distribute over alternatives so each key keeps its own conflict metadata.
type ApplyOption<
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
> = Spec extends TableOptionSpec
  ? CarryCasing<Table, TableDefinition<
    TableNameOf<Table>,
    FieldsWithReferences<TableFieldsOf<Table>, Spec>,
    BuildPrimaryKey<Table, Spec>,
    "schema",
    TableSchemaNameOf<Table>,
    ExistingArbiters<Table, Spec> | ConflictArbiterFromOption<Spec>,
    TableCheckDialects<Table> | OptionRequirements<Spec>,
    TableNameOf<Table>,
    DeclaredNames<Table> | OptionLabel<Spec>
  >>
  : never

export type CarryCasing<Self, Result> = Self extends Casing.Applied<infer C> ? Casing.Cased<Result, C> : Result
// A unary signature supplies the table context before TypeScript infers the
// selector. Validate the inferred option on its metadata so inference cannot
// fall back to a generic Effect pipe overload with an unchecked argument.
export type PipeOption<Spec extends TableOptionSpec, Table extends SchemaTableDefinition, Prior = never> = {
  readonly option: Spec & OptionInputConstraint<Table, Spec, NoInfer<Prior>>
} & ((table: Table) => unknown)

/**
 * `pipe` on a schema table. Effect's generic `Pipeable.pipe` cannot type a
 * table option, which is a generic function needing the table as context, so
 * several options passed to one call would lose the table's columns. These
 * overloads type each option against the table, as one option alone is, and
 * compute the resulting table from all of them at once.
 */
interface TableOptionPipe {
  pipe<Table extends SchemaTableDefinition, Spec extends TableOptionSpec>(
    this: Table,
    option: PipeOption<Spec, Table>
  ): ApplyOption<Table, Spec>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>
  ): ApplyTableOptions<Table, [S1, S2]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>
  ): ApplyTableOptions<Table, [S1, S2, S3]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>,
    o5: PipeOption<S5, Table, S1 | S2 | S3 | S4>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4, S5]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>,
    o5: PipeOption<S5, Table, S1 | S2 | S3 | S4>,
    o6: PipeOption<S6, Table, S1 | S2 | S3 | S4 | S5>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4, S5, S6]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>,
    o5: PipeOption<S5, Table, S1 | S2 | S3 | S4>,
    o6: PipeOption<S6, Table, S1 | S2 | S3 | S4 | S5>,
    o7: PipeOption<S7, Table, S1 | S2 | S3 | S4 | S5 | S6>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4, S5, S6, S7]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec, S8 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>,
    o5: PipeOption<S5, Table, S1 | S2 | S3 | S4>,
    o6: PipeOption<S6, Table, S1 | S2 | S3 | S4 | S5>,
    o7: PipeOption<S7, Table, S1 | S2 | S3 | S4 | S5 | S6>,
    o8: PipeOption<S8, Table, S1 | S2 | S3 | S4 | S5 | S6 | S7>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4, S5, S6, S7, S8]>
  pipe<Table extends SchemaTableDefinition, S1 extends TableOptionSpec, S2 extends TableOptionSpec, S3 extends TableOptionSpec, S4 extends TableOptionSpec, S5 extends TableOptionSpec, S6 extends TableOptionSpec, S7 extends TableOptionSpec, S8 extends TableOptionSpec, S9 extends TableOptionSpec>(
    this: Table,
    o1: PipeOption<S1, Table>,
    o2: PipeOption<S2, Table, S1>,
    o3: PipeOption<S3, Table, S1 | S2>,
    o4: PipeOption<S4, Table, S1 | S2 | S3>,
    o5: PipeOption<S5, Table, S1 | S2 | S3 | S4>,
    o6: PipeOption<S6, Table, S1 | S2 | S3 | S4 | S5>,
    o7: PipeOption<S7, Table, S1 | S2 | S3 | S4 | S5 | S6>,
    o8: PipeOption<S8, Table, S1 | S2 | S3 | S4 | S5 | S6 | S7>,
    o9: PipeOption<S9, Table, S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8>
  ): ApplyTableOptions<Table, [S1, S2, S3, S4, S5, S6, S7, S8, S9]>
}

/**
 * Resolve the multi-option tuple once. The conditional gives declaration
 * emit a public TableDefinition to name without expanding the pipe overloads
 * or distributing over the individual columns of a composite key.
 */
type ApplyTableOptions<
  Table extends SchemaTableDefinition,
  Specs
> = Specs extends readonly [TableOptionSpec, TableOptionSpec, ...TableOptionSpec[]]
  ? CarryCasing<Table, TableDefinition<
      TableNameOf<Table>,
      FieldsWithReferences<TableFieldsOf<Table>, Specs[number]>,
      PrimaryKeyAfterOptions<TableFieldsOf<Table>, TablePrimaryKeyOf<Table>, Specs>,
      "schema",
      TableSchemaNameOf<Table>,
      ExistingArbiters<Table, Specs[number]> | ConflictArbitersFromOptions<Specs>,
      TableCheckDialects<Table> | OptionRequirements<Specs[number]>,
      TableNameOf<Table>,
      DeclaredNames<Table> | OptionLabel<Specs[number]>
    >>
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

type SiblingOptions<
  Table extends SchemaTableDefinition,
  Options extends DeclaredTableOptions,
  Prior = never
> = Options extends readonly [infer Head extends TableOptionBuilderLike, ...infer Tail extends DeclaredTableOptions]
  ? OptionInputConstraint<Table, Head["option"], Prior> extends never ? never
    : SiblingOptions<Table, Tail, Prior | Head["option"]>
  : Options extends readonly [...infer Init extends DeclaredTableOptions, infer Last extends TableOptionBuilderLike]
    ? OptionInputConstraint<Table, Last["option"], Prior> extends never ? never
      : SiblingOptions<Table, Init, Prior | Last["option"]>
    : unknown

type CheckOptions<Table extends SchemaTableDefinition, Options extends DeclaredTableOptions> =
  [InvalidOption<Table, Options[number]["option"]>] extends [never]
    ? number extends Options["length"]
      ? "primaryKey" extends VariableOptions<Options>["option"]["kind"] ? never : unknown
      : unknown
    : never

// Contextualize every selector with the table inferred from the fields.
// Map only the tuple's literal positions so a generic numeric index cannot
// hide that context while TypeScript infers the individual options.
// Check siblings once after inference, outside that per-position mapping.
export type DeclaredOptionInputs<
  Table extends SchemaTableDefinition,
  Options extends DeclaredTableOptions
> = PipeOption<TableOptionSpec, NoInfer<Table>>[] & {
  [K in keyof Options & `${number}`]: Options[K]
} & CheckOptions<Table, Options> &
  (Options["length"] extends 0 | 1 ? unknown : SiblingOptions<Table, NoInfer<Options>>)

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
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined = "public",
  BaseName extends string = Name
> {
  readonly select: Schema.ConstraintDecoder<SelectRow<Name, Fields, SchemaName, BaseName>, never>
  readonly insert: Schema.ConstraintDecoder<InsertRow<Name, Fields, SchemaName, BaseName>, never>
  readonly update: Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>, never>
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

// Table-dependent checks need column and key metadata. Keep their implementation
// with the source so plans without tables do not pull it into the query builder.
const makeChecks = () => Object.freeze({
  validateDdlFields, invalidAssignment, unboundedTargets, keyLookup, assertUniqueValues, conflictClause,
  checkSnapshot, readMutationRow, writableValues
})
let sharedChecks: ReturnType<typeof makeChecks> | undefined
const tableChecks = () => sharedChecks ??= makeChecks()

interface TableState<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  Kind extends TableKind = "schema",
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>,
  CheckDialects extends string = string,
  BaseName extends string = Name,
  Names extends string = string
> {
  readonly name: Name
  readonly baseName: BaseName
  readonly schemaName: SchemaName
  readonly fields: Fields
  readonly primaryKey: readonly PrimaryKeyColumns[]
  readonly [CheckDialectsTypeId]?: CheckDialects
  // A table with extra named options remains assignable to its earlier
  // shape, as required when a self-reference is installed in a second step.
  readonly [DeclaredNamesTypeId]?: { readonly [Name in KnownLiterals<Names>]: true }
  readonly conflictArbiters: readonly ConflictArbiters[]
  readonly checks: ReturnType<typeof tableChecks>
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
type DirectColumns<Name extends string, Fields extends TableFieldMap, SchemaName extends string | undefined, BaseName extends string> = {
  readonly [K in keyof Fields as K extends TableProperty ? never : K]:
    BoundColumnFrom<Fields[K], Name, K & string, BaseName, SchemaName>
}

export type TableDefinition<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string = InlinePrimaryKeyKeys<Fields>,
  Kind extends TableKind = "schema",
  SchemaName extends string | undefined = DefaultSchemaName,
  ConflictArbiters extends ConflictArbiter = InlineConflictArbiters<Fields>,
  CheckDialects extends string = string,
  BaseName extends string = Name,
  Names extends string = string
> = (Kind extends "schema" ? TableOptionPipe : {}) & {
  readonly name: "name" extends keyof Fields ? unknown : Name
  readonly columns: BoundColumns<Name, Fields, SchemaName, BaseName>
  readonly schemas: TableSchemas<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName> & AnyTableSchemas
  readonly [TypeId]: TableState<Name, Fields, PrimaryKeyColumns, Kind, SchemaName, ConflictArbiters, CheckDialects, BaseName, Names>
  readonly [OptionsSymbol]: readonly TableOptionSpec[]
  readonly [DeclaredOptionsSymbol]: readonly TableOptionSpec[]
} & DirectColumns<Name, Fields, SchemaName, BaseName> & Plan.RowSet<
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
> = (abstract new (...args: any[]) => any) & {
  readonly columns: BoundColumns<Name, Fields, SchemaName>
  readonly schemas: TableSchemas<Name, Fields, PrimaryKeyColumns, SchemaName>
  readonly [TypeId]: TableState<Name, Fields, PrimaryKeyColumns, "schema", SchemaName, ConflictArbiters>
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

// Views expose table-shaped read metadata, but never own write checks.
export const writableChecks = (table: AnyTable) => {
  assertWritable(table)
  return table[TypeId].checks
}

/** Minimal structural table-like contract used across helper APIs. */
export interface AnyTable<Dialect extends string = string>
  extends Plan.RowSet<any, any, Record<string, Plan.AnySource>, Dialect> {
  readonly [TypeId]: TableState<string, TableFieldMap, string, TableKind, string | undefined, ConflictArbiter>
  readonly [OptionsSymbol]: readonly TableOptionSpec[]
}

type CheckExpression = Extract<TableOptionSpec, { readonly kind: "check" }>["predicate"]

export type CheckSubqueryGuard<Value> = ValidDdlExpression<Value, TableFieldMap, string, "check">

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
  readonly [ResolveOptionSymbol]?: (table: SchemaTableDefinition) => Spec
  <Table extends TableContext & CheckTarget<Spec>>(table: OptionInputTable<Table, Spec>): ApplyOption<Table, Spec>
}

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
        name: option.name, constraint: true,
        ...(option.kind === "unique" && option.nullsNotDistinct && { nullsNotDistinct: true })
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
      ...(option.predicate && { predicate: option.predicate }),
      ...(option.keys?.some(key => key.collation !== undefined || key.operatorClass !== undefined) &&
        { customEquality: true }),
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
  const inline = collectInlineOptions(fields)
  const named = declaredOptions.find(option => option?.kind === "primaryKey")
  const options = named?.name && !named.deferrable && named.columns?.length === 1
    ? inline.filter(option => option.kind !== "primaryKey" || option.columns[0] !== named.columns[0])
    : inline
  const normalizedOptions = [...options, ...declaredOptions].map(checkedReference)
  validateFieldDialects(name, fields)
  for (const option of normalizedOptions) {
    if (option?.kind === "check") validateDdlExpression(option.predicate, fields, baseName, "check", undefined, option.name)
    // Only declarations need valid keys. Discovery also reads incomplete catalog metadata.
    if (option?.kind === "index") validateIndex(fields, baseName, option)
  }
  validateOptions(baseName, fields, normalizedOptions, casing)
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

type SchemaSource<
  Name extends string, Fields extends TableFieldMap, Keys extends keyof Fields & string,
  SchemaName extends string | undefined = string | undefined, BaseName extends string = string
> = {
  readonly [TypeId]: TableState<Name, Fields, Keys, TableKind, SchemaName, ConflictArbiter, string, BaseName>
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
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined,
  BaseName extends string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>
): Schema.ConstraintDecoder<SelectRow<Name, Fields, SchemaName, BaseName>, never> {
  return schemaFor(table, "select") as Schema.ConstraintDecoder<SelectRow<Name, Fields, SchemaName, BaseName>, never>
}

export function insertSchema<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined,
  BaseName extends string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>
): Schema.ConstraintDecoder<InsertRow<Name, Fields, SchemaName, BaseName>, never> {
  return schemaFor(table, "insert") as Schema.ConstraintDecoder<InsertRow<Name, Fields, SchemaName, BaseName>, never>
}

export function updateSchema<
  Name extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string,
  SchemaName extends string | undefined,
  BaseName extends string
>(
  table: SchemaSource<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>
): Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>, never> {
  return schemaFor(table, "update") as Schema.ConstraintDecoder<UpdateRow<Name, Fields, PrimaryKeyColumns, SchemaName, BaseName>, never>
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
    get checks() { return tableChecks() },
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
  if (casing) table[Casing.TypeId] = { casing }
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
  Table extends SchemaTableDefinition
>(
  table: Table,
  declaredOptions: DeclaredTableOptions | undefined
): Table => {
  if (declaredOptions === undefined || declaredOptions.length === 0) {
    return table
  }
  return declaredOptions.reduce<SchemaTableDefinition>(
    (current, option) =>
      (option as unknown as (
        table: SchemaTableDefinition
      ) => SchemaTableDefinition)(current),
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
  Table extends SchemaTableDefinition,
  Spec extends TableOptionSpec
>(
  table: Table,
  option: Spec
): ApplyOption<Table, Spec> => {
  const state = table[TypeId]
  if (option?.kind === "check") validateDdlExpression(option.predicate, state.fields, state.baseName, "check", state.schemaName, option.name)
  if (option?.kind === "index") validateIndexSchema(option, state.fields, state.baseName, state.schemaName)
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
    <Table extends SchemaTableDefinition>(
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
  resolve: (table: SchemaTableDefinition) => Spec
): TableOption<Spec, TableContext> => {
  return attachPipe(Object.assign(
    <Table extends SchemaTableDefinition>(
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

export const option = <const Spec extends TableOptionSpec>(spec: Spec & ValidKeySpec<NoInfer<Spec>> & ValidCheckSpec<NoInfer<Spec>>): TableOption<Spec> =>
  makeOption<Spec>(spec)

export const optionFromTable = <
  Spec extends TableOptionSpec,
  TableContext extends SchemaTableDefinition = SchemaTableDefinition
>(
  spec: Spec,
  resolve: (table: SchemaTableDefinition) => Spec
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
  fields: Fields & NonEmptyFieldMap<Fields, Name, "public">
): TableDefinition<Name, Fields, InlinePrimaryKeyKeys<Fields>, "schema", DefaultSchemaName, InlineConflictArbiters<Fields>, never>
export function make<
  Name extends string,
  Fields extends TableFieldMap,
  const SchemaName extends string
>(
  name: NonEmptyStringInput<Name>,
  fields: Fields & NonEmptyFieldMap<Fields, Name, SchemaName>,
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
  validateDdlFields(name, fields, undefined, resolvedSchemaName)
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
  Table extends TableDefinition<any, any, any, any, any, any>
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
  Table extends TableDefinition<any, any, any, any, any, any>,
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
  Table[typeof TypeId]["baseName"],
  DeclaredNames<Table>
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
    Table[typeof TypeId]["baseName"],
    DeclaredNames<Table>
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
  if (state.casing) aliased[Casing.TypeId] = { casing: state.casing }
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
    get checks() { return tableChecks() },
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
): <Fields extends TableFieldMap>(fields: Fields & NonEmptyFieldMap<Fields, Name, SchemaName>) => [Self] extends [never]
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
  return <Fields extends TableFieldMap>(fields: Fields & NonEmptyFieldMap<Fields, Name, SchemaName>): [Self] extends [never]
    ? MissingSelfGeneric
    : TableClassStatic<Name, Fields, InlinePrimaryKeyKeys<Fields>, SchemaName> => {
      validateDdlFields(name, fields, undefined, resolvedSchemaName)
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
            get checks() { return tableChecks() },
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

const referenceFromSelection = <Selection extends AnyColumnSelection>(
  selection: Selection,
  local?: AnyColumnSelection
) => {
  const columns = selectionArray(selection)
  const bound = columns[0]![BoundColumnTypeId]
  const fields = local && selectionArray(local)
  for (const [index, column] of columns.entries()) {
    const target = column[BoundColumnTypeId]
    if (target.baseTableName !== bound.baseTableName || target.schemaName !== bound.schemaName ||
      !Casing.sameColumnNames(target, bound)) {
      throw new Error("All referenced columns must belong to one physical table")
    }
    const field = fields?.[index]
    if (field && !allowsForeignKey(field.metadata.dbType, column.metadata.dbType)) {
      throw new Error(`Incompatible foreign key column '${field[BoundColumnTypeId].columnName}' and target '${target.columnName}'`)
    }
  }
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
  ((table: T, ...validation: OptionValidationArgs<T, Spec>) => ApplyOption<T, Spec>)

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
  columns: Selection | ((table: NoInfer<Table>) => Selection),
  ...validation: OptionValidationArgs<NoInfer<Table>, SelectionSpec<"primaryKey", Selection>>
): ApplyOption<Table, SelectionSpec<"primaryKey", Selection>>
export function primaryKey(
  tableOrColumns: SchemaTableDefinition | ((table: SchemaTableDefinition) => AnyColumnSelection),
  ...args: [SelectionInput, ...never[]] | PrimaryKeyModifier[]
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

// Compare physical owners. A table alias can supply columns of the same
// referenced key, but cannot make a different table part of that key.
type BoundList<S extends AnyColumnSelection> = S extends AnyBoundColumn ? readonly [S] :
  S extends readonly AnyBoundColumn[] ? S : never

type OneOwner<Columns extends readonly AnyBoundColumn[],
  Owner = Columns[number][typeof BoundColumnTypeId]> =
  [Owner] extends [{ readonly baseTableName: infer Base extends string; readonly schemaName?: infer Schema extends string }]
    ? [SingleTableName<Base>] extends [never] ? never :
      [SingleTableName<Schema>] extends [never] ? never : unknown
    : unknown

type CompatiblePairs<Fields extends TableFieldMap, Columns extends readonly string[], Targets extends readonly AnyBoundColumn[]> =
  Columns extends readonly [infer Name extends string, ...infer Rest extends string[]]
    ? Targets extends readonly [infer Target extends AnyBoundColumn, ...infer Tail extends AnyBoundColumn[]]
      ? CompatibleReference<Fields[Name], Target> extends never ? never : CompatiblePairs<Fields, Rest, Tail>
      : unknown
    : unknown

type ValidateReference<Fields extends TableFieldMap, Spec> =
  Spec extends { readonly columns: infer Local extends ColumnList; readonly references: () => {
    readonly targetColumns?: infer Targets extends readonly AnyBoundColumn[]
  } } ? OneOwner<Targets> & (string extends Local[number] ? unknown : CompatiblePairs<Fields, Local, Targets>)
    : unknown

type ForeignKeySelectionSpec<LocalSelection extends AnyColumnSelection, TargetSelection extends AnyColumnSelection> = {
  readonly kind: "foreignKey"
  readonly columns: SelectedColumns<LocalSelection>
  readonly references: () => {
    readonly tableName: string
    readonly schemaName?: string
    readonly casing?: Casing.Options
    readonly columns: SelectedColumns<TargetSelection>
    readonly targetColumns?: BoundList<TargetSelection>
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
  target: () => TargetSelection & NoInfer<OptionInputConstraint<Table, ForeignKeySelectionSpec<LocalSelection, TargetSelection>>>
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
  }, (table) => {
    const local = resolveSelection(table, columns)
    return {
      kind: "foreignKey",
      columns: selectedColumnList(local),
      references: () => referenceFromSelection(reference(), local)
    }
  })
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
  nameOrPredicate: string | CheckExpression | ((table: never) => CheckExpression),
  predicate?: (table: SchemaTableDefinition) => CheckExpression,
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
    predicate: nameOrPredicate as CheckExpression
  } as const
  return typeof nameOrPredicate === "function"
    ? makeResolvedOption(spec, (table) => ({
        ...spec,
        predicate: (nameOrPredicate as (table: SchemaTableDefinition) => CheckExpression)(table)
      }))
    : makeOption(spec)
}

// Inferring a payload reads only the table metadata. Checking the full
// row set here would instantiate every pipe overload for every table.
export type RowSource = Pick<AnyTable, typeof TypeId>

/** Extracts the row type produced by `selectSchema(table)`. */
export type SelectOf<Table extends RowSource> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly schemaName: infer SchemaName extends string | undefined
  readonly baseName: infer BaseName extends string
  readonly fields: infer Fields extends TableFieldMap
} ? SelectRow<Name, Fields, SchemaName, BaseName> : never

/** Extracts the payload type produced by `insertSchema(table)`. */
export type InsertOf<Table extends RowSource, Omitted extends undefined = never> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly schemaName: infer SchemaName extends string | undefined
  readonly baseName: infer BaseName extends string
  readonly fields: infer Fields extends TableFieldMap
} ? InsertRow<Name, Fields, SchemaName, BaseName, Omitted> : never

/** Extracts the payload type produced by `updateSchema(table)`. */
export type UpdateOf<Table extends RowSource> = Table[typeof TypeId] extends {
  readonly name: infer Name extends string
  readonly schemaName: infer SchemaName extends string | undefined
  readonly baseName: infer BaseName extends string
  readonly fields: infer Fields extends TableFieldMap
  readonly primaryKey: readonly (infer PrimaryKeyColumns)[]
} ? UpdateRow<Name, Fields, Extract<PrimaryKeyColumns, keyof Fields & string>, SchemaName, BaseName> : never
