import * as BaseTable from "../internal/table.js"
import type { TableOptionSpec } from "../internal/table-options.js"

type ForeignKeySpec = Extract<TableOptionSpec, { readonly kind: "foreignKey" }>

export type ReferentialAction = BaseTable.ReferentialAction

export const make = BaseTable.foreignKey

export const named = <const Name extends string>(
  name: BaseTable.NonEmptyStringInput<Name>
) =>
  <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
    option: BaseTable.TableOption<Spec, TableContext>
  ): BaseTable.TableOption<Spec & { readonly name: Name }, TableContext> =>
    BaseTable.mapOption(option, (spec) => ({
      ...spec,
      name
    } as Spec & { readonly name: Name }))

export const onDelete = <Action extends BaseTable.ReferentialAction>(action: Action) =>
  <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
    option: BaseTable.TableOption<Spec, TableContext>
  ): BaseTable.TableOption<Spec & { readonly onDelete: Action }, TableContext> =>
    BaseTable.mapOption(option, (spec) => ({
      ...spec,
      onDelete: action
    } as Spec & { readonly onDelete: Action }))

export const onUpdate = <Action extends BaseTable.ReferentialAction>(action: Action) =>
  <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
    option: BaseTable.TableOption<Spec, TableContext>
  ): BaseTable.TableOption<Spec & { readonly onUpdate: Action }, TableContext> =>
    BaseTable.mapOption(option, (spec) => ({
      ...spec,
      onUpdate: action
    } as Spec & { readonly onUpdate: Action }))

/** Check SET NULL and SET DEFAULT against each referencing field. */
export const strictActions = <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
  option: BaseTable.TableOption<Spec, TableContext>
): BaseTable.TableOption<Spec & { readonly strictActions: true }, TableContext> =>
  BaseTable.mapOption(option, spec => ({ ...spec, strictActions: true as const }))
