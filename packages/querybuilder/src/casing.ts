import * as InternalCasing from "./internal/casing.js"
import type { Options, Style } from "./internal/casing.js"
import * as BaseTable from "./internal/table.js"
import type { TableFieldMap } from "./internal/schema-derivation.js"
import * as Table from "./standard/table.js"

export type { Applied, Cased, Options, Style } from "./internal/casing.js"
export type Input = Options | Style
export type Name<C extends InternalCasing.Settings, K extends keyof Options, Logical extends string> =
  InternalCasing.Name<C, K, Logical>

type Normalized<I extends Input> = I extends Style ? { readonly [K in keyof Required<Options>]: I } : I

interface RebindTableFactory extends InternalCasing.Factory {
  readonly result: TableFactory<Extract<this["settings"], Options>>
}

export interface TableFactory<C extends Options = Options> {
  readonly table: <
    Name extends string, Fields extends TableFieldMap, const SchemaName extends string = "public"
  >(
    name: BaseTable.NonEmptyStringInput<Name>,
    fields: Fields & BaseTable.NonEmptyFieldMap<Fields, Name, SchemaName> &
      NoInfer<CheckCasing<ReturnType<typeof BaseTable.make<Name, Fields, SchemaName>>, C>>,
    schemaName?: BaseTable.NonEmptySchemaNameInput<SchemaName>
  ) => InternalCasing.Cased<ReturnType<typeof BaseTable.make<Name, Fields, SchemaName>>, C>
  readonly [InternalCasing.TypeId]: InternalCasing.FactoryState<C, RebindTableFactory>
  readonly withCasing: <const Override extends Input>(options: Override) =>
    TableFactory<InternalCasing.Merged<C, Normalized<Override>>>
}

type TableTarget = BaseTable.TableDefinition<any, any, any, any, any, any>
type CasingTarget = TableTarget | {
  readonly [InternalCasing.TypeId]: InternalCasing.State
  readonly withCasing: (options: Options) => CasingTarget
}

type CheckCasing<Value, Settings extends Options> =
  Value extends TableTarget
    ? InternalCasing.Distinct<Settings, "columns", InternalCasing.FieldNames<Value[typeof BaseTable.TypeId]["fields"]>> &
      InternalCasing.Distinct<Settings, "indexes", BaseTable.KnownIndexNames<Value>> &
      InternalCasing.Distinct<Settings, "constraints", BaseTable.KnownConstraintNames<Value>>
    : unknown

type WithCasing<Value, C extends Options> =
  Value extends TableTarget
    ? InternalCasing.Cased<
        BaseTable.TableDefinition<
          Value[typeof BaseTable.TypeId]["name"],
          Value[typeof BaseTable.TypeId]["fields"],
          Value[typeof BaseTable.TypeId]["primaryKey"][number],
          Value[typeof BaseTable.TypeId]["kind"],
          Value[typeof BaseTable.TypeId]["schemaName"],
          Value[typeof BaseTable.TypeId]["conflictArbiters"][number],
          BaseTable.CheckDialectsOf<Value> | BaseTable.CheckFeaturesOf<Value>,
          Value[typeof BaseTable.TypeId]["baseName"],
          BaseTable.DeclaredNames<Value>,
          BaseTable.ForeignKeyTargetsOf<Value>
        >,
        InternalCasing.Merged<InternalCasing.Of<Value>, C>
      >
    : Value extends { readonly [InternalCasing.TypeId]: infer State }
      ? State extends { readonly factory?: infer F extends InternalCasing.Factory }
        ? (F & { readonly settings: InternalCasing.Merged<InternalCasing.Of<Value>, C> })["result"]
        : Value
      : Value

const isTable = (value: unknown): value is TableTarget =>
  typeof value === "object" && value !== null && BaseTable.TypeId in value

const allCategories = (style: Style): Options => ({
  tables: style,
  columns: style,
  schemas: style,
  indexes: style,
  constraints: style,
  types: style,
  sequences: style
})

const normalize = (input: Input): Options =>
  typeof input === "string" || typeof input === "function" ? allCategories(input) : input

export function withCasing<const I extends Input>(options: I):
  <Value extends CasingTarget>(value: Value & CheckCasing<NoInfer<Value>, Normalized<I>>) => WithCasing<Value, Normalized<I>>
export function withCasing(options: Input): (value: CasingTarget) => unknown {
  const normalized = normalize(options)
  return (value) => isTable(value) ? BaseTable.withCasing(value, normalized) : value.withCasing(normalized)
}

export function make<const I extends Input>(options: I): TableFactory<Normalized<I>>
export function make(options: Input): TableFactory {
  const normalized = normalize(options)
  const withFactoryCasing = withCasing(normalized)
  const table = ((name: string, fields: any, schemaName?: string) =>
    schemaName === undefined
      ? Table.make(name, fields).pipe(withFactoryCasing)
      : Table.make(name, fields, schemaName).pipe(withFactoryCasing)) as TableFactory["table"]
  const factory = {
    table,
    [InternalCasing.TypeId]: {
      casing: normalized
    },
    withCasing: (override: Input) => make(InternalCasing.merge(normalized, normalize(override)) ?? {})
  }
  return factory as TableFactory
}

export const apply = InternalCasing.apply as <const Mode extends Style | undefined, const Logical extends string>(
  style: Mode, name: Logical
) => InternalCasing.Emitted<Mode, Logical>
export const applyCategory = InternalCasing.applyCategory as <
  const C extends InternalCasing.Settings, const K extends keyof Options, const Logical extends string
>(settings: C, category: K, name: Logical) => Name<C, K, Logical>
export const merge = InternalCasing.merge as <const Base extends InternalCasing.Settings, const Override extends InternalCasing.Settings>(
  base: Base, override: Override
) => InternalCasing.Merged<Base, Override>
