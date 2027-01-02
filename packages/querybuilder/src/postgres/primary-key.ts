import * as BaseTable from "../internal/table.js"

export const deferrable = BaseTable.primaryKeyModifier({ deferrable: true })

export const initiallyDeferred = BaseTable.primaryKeyModifier({ deferrable: true, initiallyDeferred: true })
