/** Serializable PostgreSQL schema snapshots and dependency inspection. */
export {
  fromModel, toModel, decode, encode,
  toColumnSnapshot, toTableSnapshot, toOptionSnapshot,
  type Catalog, type ColumnSnapshot, type TableSnapshot, type OptionSnapshot
} from "../internal/postgres-catalog-snapshot.js"
export {
  dependencies, graph, cyclicForeignKeys, identity, schemasOf,
  type CatalogModel, type Extension, type ObjectId, type CatalogId, type Dependency, type EdgeKind
} from "../internal/postgres-catalog-graph.js"
export { objectKey } from "../internal/postgres-catalog-refs.js"
export { decodeEffect } from "../internal/postgres-catalog-sql.js"
