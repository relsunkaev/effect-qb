import * as BaseTable from "../internal/table.js"

export const make = BaseTable.primaryKey

export const named = <const Name extends string>(
  name: BaseTable.NonEmptyStringInput<Name>
) => BaseTable.primaryKeyModifier({ name })
