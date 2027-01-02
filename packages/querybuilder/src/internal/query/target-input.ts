import * as Table from "../table.js"

type MutationRow = Record<string, unknown>

// A destination column can share a name with an inherited JavaScript
// property. Only the original object member is evidence of omission.
const inheritedMember = (record: MutationRow, name: string, value: unknown) =>
  Object.hasOwn(Object.prototype, name) && !Object.hasOwn(record, name) &&
  (value === Reflect.get(Object.prototype, name, record) ||
    (name === "constructor" && typeof value === "function" && value.prototype &&
      Object.prototype.isPrototypeOf.call(value.prototype, record)))

// Read each field once. Getters and proxies can supply declared values even
// when neither Object.keys nor the "in" operator reports the property.
export const readMutationRow = (
  record: MutationRow, fields: readonly string[], omitUndefined = false, columns?: string[]
) => {
  const result: MutationRow = Object.create(null)
  const keys = Object.keys(record)
  // Sparse updates usually supply only a few of the declared fields.
  let names: Iterable<string> = keys
  if (fields.length + keys.length <= 16) {
    for (const field of fields) if (!keys.includes(field)) keys.push(field)
  } else if (fields.length !== keys.length || !keys.every((key, i) => key === fields[i])) {
    names = new Set([...keys, ...fields])
  }
  for (const name of names) {
    const value = record[name]
    if (value === undefined && (omitUndefined || !(name in record))) continue
    if (inheritedMember(record, name, value)) continue
    result[name] = value
    columns?.push(name)
  }
  return result
}

export const writableValues = (target: Table.AnyTable, record: MutationRow, action: "insert" | "update") => {
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`${action} values must be a record`)
  }
  const { fields } = target[Table.TypeId]
  const supplied: string[] = []
  const values = readMutationRow(record, Object.keys(fields), false, supplied)
  // Hidden integer keys can precede enumerated names in the snapshot.
  const columns = supplied.length > 1 && supplied.some(name => String(Number(name)) === name)
    ? Object.keys(values) : supplied
  for (const name of columns) {
    if (!Object.hasOwn(fields, name)) throw new Error(`unknown ${action} column '${name}'`)
    if (fields[name]!.metadata.generated) throw new Error(`cannot write to generated column '${name}'`)
  }
  return { columns, values }
}

export const checkSnapshot = (
  target: Table.AnyTable, snapshot: object, inputs: readonly MutationRow[]
) => {
  // Never replace a field concealed by a proxy with a database default.
  // Fields added normally after the source was captured stay out of it.
  for (const key of Object.keys(target[Table.TypeId].fields)) {
    if (Object.hasOwn(snapshot, key)) continue
    for (const row of inputs) {
      // The target is known only now. A revoked proxy cannot establish
      // whether this column is omitted or would silently lose a value.
      let hidden: boolean
      try {
        const value = row[key]
        hidden = (value !== undefined || key in row || Object.hasOwn(row, key)) &&
          !inheritedMember(row, key, value) && !Object.getOwnPropertyNames(row).includes(key)
      } catch (cause) {
        throw new TypeError(`Insert source must remain readable until column '${key}' is checked`, { cause })
      }
      if (hidden) throw new TypeError(`Insert source must expose column '${key}'`)
    }
  }
}
