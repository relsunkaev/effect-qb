import * as BaseTable from "../internal/table.js"
import type { MatchingConflictArbiter } from "../internal/query/dsl-source-types.js"
import type { TableOptionSpec, ValidKeySpec } from "../internal/table-options.js"

type ForeignKeySpec = Extract<TableOptionSpec, { readonly kind: "foreignKey" }>

type External = { readonly key: "external" }

/**
 * Build a lazy reference backed by a declared immediate key or unique index.
 * A key maintained outside the table declaration needs an explicit assertion.
 */
export function references<
  Table extends BaseTable.SchemaTableDefinition,
  const Target extends BaseTable.TableColumnSelection<Table>
>(
  table: Table,
  select: (table: Table) => Target & (true extends MatchingConflictArbiter<
    BaseTable.AnyTable, Table, BaseTable.SelectedColumns<NoInfer<Target>>, false
  > ? unknown : never)
): () => Target
export function references<
  Table extends BaseTable.SchemaTableDefinition,
  const Target extends BaseTable.TableColumnSelection<Table>
>(
  table: Table,
  select: (table: Table) => Target & ValidKeySpec<{ readonly kind: "unique"; readonly columns: BaseTable.SelectedColumns<NoInfer<Target>> }>,
  options: External
): () => Target
export function references<Table extends BaseTable.SchemaTableDefinition, Target extends BaseTable.AnyColumnSelection>(
  table: Table, select: (table: Table) => Target, options?: External
): () => Target {
  return () => {
    const target = select(table)
    BaseTable.resolveSelection(table, target)
    const columns: readonly string[] = BaseTable.selectedColumnList(target)
    if (new Set(columns).size !== columns.length) throw new Error("Key columns must be distinct")
    if (options?.key !== "external" && !table[BaseTable.TypeId].conflictArbiters.some(
      (key: BaseTable.ConflictArbiter) => key.scope === "unconditional" &&
        key.columns.length === columns.length && key.columns.every(name => columns.includes(name))
    )) {
      throw new Error("A referenced key must be an immediate primary key, unique constraint, or full unique index")
    }
    return target
  }
}

export const deferrable = <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
  option: BaseTable.TableOption<Spec, TableContext>
): BaseTable.TableOption<Spec & { readonly deferrable: true }, TableContext> =>
  BaseTable.mapOption(option, (spec) => ({
    ...spec,
    deferrable: true
  } as Spec & { readonly deferrable: true }))

export const initiallyDeferred = <Spec extends ForeignKeySpec, TableContext extends BaseTable.SchemaTableDefinition>(
  option: BaseTable.TableOption<Spec, TableContext>
): BaseTable.TableOption<Spec & {
  readonly deferrable: true
  readonly initiallyDeferred: true
}, TableContext> =>
  BaseTable.mapOption(option, (spec) => ({
    ...spec,
    deferrable: true,
    initiallyDeferred: true
  } as Spec & { readonly deferrable: true; readonly initiallyDeferred: true }))
