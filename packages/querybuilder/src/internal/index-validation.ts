import { validateDdlExpression, type ValidDdlExpression } from "./ddl-validation.js"
import type { InvalidCheckedIndex } from "./postgres-index.js"
import type { TableFieldMap } from "./schema-derivation.js"
import type { ColumnList, IndexKeySpec, TableOptionSpec } from "./table-options.js"

type IndexSpec = Extract<TableOptionSpec, { readonly kind: "index" }>

// A catalog DTO may have lost the distinction between the two forms.
// Its keys are checked at resolution, just like dynamic column names.
export type ValidIndexShape<Spec> =
  IndexSpec extends Spec ? keyof IndexSpec extends keyof Spec ? unknown : never :
  Spec extends
    | { readonly columns: ColumnList; readonly keys?: undefined }
    | { readonly keys: readonly [IndexKeySpec, ...IndexKeySpec[]]; readonly columns?: undefined }
    ? Spec extends { readonly predicate: unknown } | { readonly keys: readonly unknown[] }
      ? ValidTableIndex<TableFieldMap, string, Spec> : unknown
    : never

type UnknownColumn<Fields, Column> = [string] extends [Column] ? never : Exclude<Column, keyof Fields>

type InvalidKey<Fields, Name, SchemaName, Key> =
  Key extends { readonly kind: "column"; readonly column: infer Column extends string } ? UnknownColumn<Fields, Column> :
  Key extends { readonly expression: infer Expr }
    ? ValidDdlExpression<Expr, Fields, Name, "index", SchemaName> extends never ? true : never
    : never

type InvalidIndex<Fields extends TableFieldMap, Name, SchemaName, Spec> =
  | (Spec extends { readonly [IndexCheck]: { readonly contract: infer C } } ? InvalidCheckedIndex<Fields, Spec, C> : never)
  | (Spec extends { readonly columns: readonly (infer Column extends string)[] } ? UnknownColumn<Fields, Column> : never)
  | (Spec extends { readonly keys: readonly (infer Key)[] } ? InvalidKey<Fields, Name, SchemaName, Key> : never)
  | (Spec extends { readonly include: readonly (infer Include extends string)[] } ? UnknownColumn<Fields, Include> : never)
  | (Spec extends { readonly predicate: infer Expr }
      ? ValidDdlExpression<Expr, Fields, Name, "predicate", SchemaName> extends never ? true : never
      : never)

export type ValidTableIndex<Fields extends TableFieldMap, Name extends string, Spec, SchemaName = string | undefined> =
  [InvalidIndex<Fields, Name, SchemaName, Spec>] extends [never] ? unknown : never

// Avoid a per-column pass for tables without inline indexes.
export type ValidInlineIndexFields<Fields extends TableFieldMap, Name extends string, SchemaName = string | undefined> =
  [Extract<Fields[keyof Fields]["metadata"], { readonly index: unknown }>] extends [never] ? unknown :
  [{
    [Key in keyof Fields]: Fields[Key]["metadata"] extends { readonly index: infer Options }
      ? InvalidIndex<Fields, Name, SchemaName, Options & { readonly keys: readonly [Options & { readonly kind: "column"; readonly column: Key }] }>
      : never
  }[keyof Fields]] extends [never] ? unknown : never

// A dialect can opt an index into extra checks without pulling its catalog
// into the shared table builder. Run them on the final, resolved keys.
export const IndexCheck: unique symbol = Symbol.for("effect-qb/Index/check")
export type IndexValidator = (fields: TableFieldMap, index: IndexSpec) => void

// Check provenance when an option is attached. Moving the entire table to
// another schema later must not invalidate references to its original row.
export const validateIndexSchema = (
  index: IndexSpec, fields: TableFieldMap, tableName: string, schemaName?: string
): void => {
  if (Array.isArray(index.keys)) for (const key of index.keys) {
    if (key?.kind === "expression" && key.expression !== undefined) {
      validateDdlExpression(key.expression, fields, tableName, "index", schemaName)
    }
  }
  if (index.predicate !== undefined) validateDdlExpression(index.predicate, fields, tableName, "predicate", schemaName)
}

export const validateIndex = (
  fields: TableFieldMap,
  tableName: string,
  index: IndexSpec & { readonly [IndexCheck]?: IndexValidator }
): void => {
  const { columns, keys, include } = index
  const column = (name: string) => {
    if (typeof name !== "string" || !Object.hasOwn(fields, name)) {
      throw new TypeError(`Unknown index column '${tableName}.${name}'`)
    }
  }
  const selected = columns ?? keys
  if ((columns !== undefined) === (keys !== undefined) || !Array.isArray(selected) || !selected.length) {
    throw new TypeError("An index needs exactly one nonempty list of columns or keys")
  }
  if (columns) for (const name of columns) column(name)
  if (keys) for (const key of keys) {
    if (key?.kind === "column" && key.expression === undefined) column(key.column)
    else if (key?.kind !== "expression" || key.column !== undefined || key.expression === undefined) {
      throw new TypeError("An index key needs exactly one column or expression")
    }
  }
  if (include !== undefined) {
    if (!Array.isArray(include)) throw new TypeError("Index INCLUDE needs a list of columns")
    for (const name of include) column(name)
  }
  index[IndexCheck]?.(fields, index)
}
