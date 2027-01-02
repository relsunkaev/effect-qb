import { index, type IndexedColumn, type NonEmptyIndexMetadataInput } from "../internal/column.js"
import type { AnyColumnDefinition, ColumnIndexOptions } from "../internal/column-state.js"
import { indexContract, type CheckedIndex, type IndexContract } from "../internal/postgres-index.js"
import { mapOption, type SchemaTableDefinition, type TableOption } from "../internal/table.js"
import type { TableOptionSpec } from "../internal/table-options.js"

/** Postgres index DDL options, not query-plan filters. */
export { include, key, keys, uniqueIndex, using, indexPredicate as where } from "./table.js"
export type { CheckedIndex, IndexedColumn }
export type { IndexContract, OperatorClass } from "../internal/postgres-index.js"

type IndexSpec = Extract<TableOptionSpec, { readonly kind: "index" }>

/** A reusable modifier retaining the registered operator classes in exported declarations. */
export type Checker<Contract extends IndexContract> =
  <Spec extends IndexSpec, Table extends SchemaTableDefinition>(
    option: TableOption<Spec, Table>
  ) => TableOption<Spec & CheckedIndex<Contract>, Table>

export type ColumnChecker<Options extends ColumnIndexOptions, Contract extends IndexContract> =
  <Column extends AnyColumnDefinition>(column: Column) => IndexedColumn<Column, Options & CheckedIndex<Contract>>

/** Validate final keys against PostgreSQL 16 classes and reject redundant INCLUDE entries.
 * Register extensions with checked({ operatorClasses: [descriptor] }). */
export const checked = <const Contract extends IndexContract = {}>(contract?: Contract): Checker<Contract> =>
  option => mapOption(option, spec => ({ ...spec, ...indexContract(contract ?? {} as Contract) }))

/** Inline form of checked(), for example Column.text().pipe(Pg.Index.checkedColumn({ method: "hash" })). */
export const checkedColumn = <const Options extends ColumnIndexOptions, const Contract extends IndexContract = {}>(
  options: Options & NonEmptyIndexMetadataInput<Options>,
  contract?: Contract
): ColumnChecker<Options, Contract> =>
  index<Options>({ ...options, ...indexContract(contract ?? {} as Contract) }) as ColumnChecker<Options, Contract>
