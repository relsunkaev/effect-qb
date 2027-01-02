import * as BaseTable from "../internal/table.js"
import type { TableOptionSpec } from "../internal/table-options.js"

type IndexSpec = Extract<TableOptionSpec, { readonly kind: "index" }>

/** Declare index metadata. CREATE TABLE does not emit indexes. Use Query.createIndex for a separate statement. */
export const make = BaseTable.index

export const named = <const Name extends string>(
  name: BaseTable.NonEmptyStringInput<Name>
) =>
  <Spec extends IndexSpec, TableContext extends BaseTable.SchemaTableDefinition>(
    option: BaseTable.TableOption<Spec, TableContext>
  ): BaseTable.TableOption<Spec & { readonly name: Name }, TableContext> =>
    BaseTable.mapOption(option, (spec) => ({
      ...spec,
      name
    } as Spec & { readonly name: Name }))
