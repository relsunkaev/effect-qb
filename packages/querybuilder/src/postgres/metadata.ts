export { renderIdentifier } from "./internal/schema-identifier.js"

export {
  fromDiscoveredValues,
  isTableDefinition,
  tableKey,
  enumKey,
  toEnumModel,
  toDomainModel,
  type DomainModel,
  toTableModel,
  type ColumnModel,
  type EnumModel,
  type SchemaModel,
  type TableModel
} from "./internal/schema-model.js"

export {
  EnumTypeId,
  isEnumDefinition,
  type AnyDefinition,
  type EnumDefinition
} from "./schema-management.js"

export type {
  DdlExpressionLike,
  IndexKeySpec,
  ReferentialAction,
  TableOptionSpec
} from "../internal/table-options.js"

export {
  normalizeDdlExpressionSql,
  renderDdlExpressionSql
} from "./internal/schema-ddl.js"

export { isDomainDefinition, type DomainDefinition } from "./domain.js"
export { isViewDefinition, toViewModel, type ViewDefinition, type ViewModel } from "./internal/view-model.js"
export {
  isSequenceDefinition, toSequenceModel, normalizeSequenceOptions,
  type SequenceDefinition, type SequenceModel, type SequenceOptions
} from "./sequence.js"
