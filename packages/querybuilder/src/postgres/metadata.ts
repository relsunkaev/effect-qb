export { renderIdentifier } from "./internal/schema-identifier.js"
export { tableKey, enumKey } from "./internal/schema-keys.js"

export {
  fromDiscoveredValues,
  isTableDefinition,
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

export { renderDdlExpressionSql } from "./internal/schema-ddl.js"
export { normalizeDdlExpressionSql } from "./internal/schema-ddl-normalize.js"

export { isDomainDefinition, type DomainDefinition } from "./domain.js"
export { isViewDefinition, toViewModel, type ViewDefinition, type ViewModel } from "./internal/view-model.js"
export {
  isSequenceDefinition, toSequenceModel, normalizeSequenceOptions,
  type SequenceDefinition, type SequenceModel, type SequenceOptions
} from "./sequence.js"
