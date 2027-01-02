import * as Casing from "./casing.js"
import * as Table from "./table.js"
import { allowsForeignKey } from "./table-options.js"

const identity = (schema: string | undefined, name: string, casing?: Casing.Options) =>
  JSON.stringify([Casing.applyCategory(casing, "schemas", schema ?? "public"), Casing.applyCategory(casing, "tables", name)])

export const closeTables = <DB extends Readonly<Record<keyof DB, Table.AnyTable>>>(tables: DB): DB => {
  const closed = Object.create(Object.getPrototypeOf(tables))
  const declared = new Map<string, Table.AnyTable>()
  for (const name of Reflect.ownKeys(tables)) {
    const table = tables[name as keyof DB]
    const state = table[Table.TypeId]
    if (state?.kind !== "schema") throw new Error("A closed schema requires table declarations")
    const key = identity(state.schemaName, state.baseName, state.casing)
    if (declared.has(key)) throw new Error(`Duplicate table in closed schema: ${state.baseName}`)
    const snapshot = Table.snapshotReferences(table)
    declared.set(key, snapshot)
    Object.defineProperty(closed, name, { value: snapshot, enumerable: true })
  }
  for (const table of declared.values()) {
    const owner = table[Table.TypeId]
    for (const key of table[Table.OptionsSymbol]) {
      if (key.kind !== "foreignKey") continue
      const ref = key.references()
      const target = declared.get(identity(ref.schemaName, ref.tableName, ref.casing))
      const label = `${owner.baseName}(${key.columns.join(", ")}) references ${ref.schemaName ?? "public"}.${ref.tableName}(${ref.columns.join(", ")})`
      if (!target) throw new Error(`Missing table in closed schema: ${label}`)
      if (!Table.hasReferenceKey(target, ref.columns)) throw new Error(`Missing immediate primary or unique key: ${label}`)
      const state = target[Table.TypeId]
      for (const [i, columnName] of ref.columns.entries()) {
        const column = state.fields[columnName]
        const local = owner.fields[key.columns[i]!]
        if (!column || !local || !Casing.sameColumnNames({ ...ref, baseTableName: ref.tableName, columnName }, state) ||
          !allowsForeignKey(local.metadata.dbType, column.metadata.dbType)) {
          throw new Error(`Incompatible foreign key: ${label}`)
        }
      }
    }
  }
  return closed
}
