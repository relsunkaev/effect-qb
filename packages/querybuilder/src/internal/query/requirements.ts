/** Query capabilities directly modeled by the current plan AST. */
export type QueryCapability = "read" | "write" | "ddl" | "transaction" | "locking" | "opaque"

export const supportedDialects = ["postgres", "mysql", "sqlite"] as const
export type SupportedDialect = typeof supportedDialects[number]

const postgresOnly = { postgres: true, mysql: false, sqlite: false } as const
const exceptPostgres = { postgres: false, mysql: true, sqlite: true } as const
const sqliteOnly = { postgres: false, mysql: false, sqlite: true } as const
const mysqlOnly = { postgres: false, mysql: true, sqlite: false } as const
const servers = { postgres: true, mysql: true, sqlite: false } as const
const exceptMysql = { postgres: true, mysql: false, sqlite: true } as const
const allEngines = { postgres: true, mysql: true, sqlite: true } as const

/** Engine support for SQL syntax, independent of a query's read/write behavior. */
export const sqlFeatures = {
  nonPostgresAssignment: exceptPostgres,
  nonPostgresGrouping: exceptPostgres,
  nonPostgresOrdering: exceptPostgres,
  aggregateFilter: exceptMysql,
  aggregateOrder: exceptMysql,
  orderedSet: postgresOnly,
  windowGroups: exceptMysql,
  sqliteWindowFrame: sqliteOnly,
  returning: exceptMysql,
  rowLocking: servers,
  extendedRowLocking: mysqlOnly,
  fullJoin: exceptMysql,
  rightJoin: allEngines,
  setIntersection: allEngines,
  merge: postgresOnly,
  setAll: servers,
  regex: servers,
  jsonContainment: servers,
  jsonInsertArrayIndex: servers,
  jsonInsertAfter: servers,
  jsonWildcard: servers,
  jsonWideIndex: exceptPostgres,
  jsonLargeIndex: sqliteOnly,
  jsonDescendingSlice: postgresOnly,
  jsonUnboundedDescend: postgresOnly,
  jsonSlice: servers,
  jsonDescend: servers,
  jsonPathMatch: postgresOnly,
  jsonStripNulls: postgresOnly,
  quantifiedComparison: servers,
  lateral: servers,
  modifyingCte: postgresOnly,
  truncate: servers,
  truncateOptions: postgresOnly,
  transactionOptions: servers,
  transactionIsolation: postgresOnly,
  createIndexIfNotExists: exceptMysql,
  dropIndexIfExists: exceptMysql,
  createTableIfNotExists: allEngines,
  mysqlRowDefault: mysqlOnly,
  chainedGenerated: exceptPostgres,
  forwardGenerated: exceptMysql,
  identityColumn: postgresOnly,
  arrayColumn: postgresOnly,
  zeroLengthColumn: exceptPostgres,
  extendedColumnParameters: exceptMysql,
  sqliteColumnParameters: sqliteOnly,
  deferrablePrimaryKey: postgresOnly,
  deferrableUnique: postgresOnly,
  uniqueNullsNotDistinct: postgresOnly,
  deferrableForeignKey: exceptMysql,
  dropTableIfExists: allEngines,
  insertConflict: allEngines,
  conflictWhere: exceptMysql,
  conflictConstraint: postgresOnly,
  joinedUpdate: allEngines,
  joinedDelete: servers,
  multiUpdate: mysqlOnly,
  multiDelete: mysqlOnly,
  mysqlMutationModifier: mysqlOnly,
  mysqlMutationOrder: mysqlOnly,
  mysqlMutationLimit: mysqlOnly,
  distinctOn: postgresOnly,
  generateSeries: postgresOnly
} as const satisfies Record<string, Record<SupportedDialect, boolean>>

export type SqlFeature = keyof typeof sqlFeatures
export type QueryRequirement = QueryCapability | SqlFeature

// MySQL permits ORDER BY and LIMIT only on its single-table UPDATE and DELETE syntax.
const singleTableOnly = ["mysqlMutationOrder", "mysqlMutationLimit"] as const satisfies readonly SqlFeature[]
const multipleTables = ["joinedUpdate", "joinedDelete", "multiUpdate", "multiDelete"] as const satisfies readonly SqlFeature[]

export type MysqlMutationConflicts<Requirements> =
  [Extract<Requirements, typeof multipleTables[number]>] extends [never]
    ? never
    : Extract<Requirements, typeof singleTableOnly[number]>

/** Include the other requirements to account for incompatible clause combinations. */
export const supportsFeature = (
  dialect: SupportedDialect,
  feature: SqlFeature,
  requirements?: readonly SqlFeature[]
): boolean => sqlFeatures[feature][dialect] && !(
  dialect === "mysql" && singleTableOnly.some((entry) => entry === feature) &&
  multipleTables.some((entry) => requirements?.includes(entry))
)

// The reference renderer supports SQL-standard syntax without vendor-specific extensions.
const standardFeatures = ["transactionOptions", "transactionIsolation", "rightJoin", "setIntersection"] as const
export const supportsStandardFeature = (feature: SqlFeature): boolean =>
  (standardFeatures as readonly SqlFeature[]).includes(feature)

export type UnsupportedFeatures<Dialect extends string> =
  Dialect extends SupportedDialect
    ? { [Feature in SqlFeature]: typeof sqlFeatures[Feature][Dialect] extends false ? Feature : never }[SqlFeature]
    : Dialect extends "standard" ? Exclude<SqlFeature, typeof standardFeatures[number]> : never

// Most diagnostics name a feature verbatim. Keep exceptions for SQL terms
// and cases where the feature name alone would be ambiguous.
const labels: Partial<Record<SqlFeature, string>> = {
  nonPostgresGrouping: "grouping or deduplication without a PostgreSQL equality operator",
  nonPostgresOrdering: "ordering without a PostgreSQL sort operator",
  jsonWildcard: "wildcard",
  jsonWideIndex: "JSON index outside the signed 32-bit range",
  jsonLargeIndex: "JSON index outside the 32-bit offset range",
  jsonSlice: "slice",
  jsonDescend: "recursive descent",
  aggregateFilter: "aggregate FILTER",
  aggregateOrder: "aggregate ORDER BY",
  orderedSet: "ordered-set aggregate",
  windowGroups: "GROUPS window frame",
  sqliteWindowFrame: "SQLite window frame",
  extendedRowLocking: "row locking on this SELECT or set operand",
  setIntersection: "set operator",
  setAll: "set operator all variant",
  regex: "regex operator",
  lateral: "lateral source",
  modifyingCte: "data-modifying cte",
  truncate: "truncate statement",
  createIndexIfNotExists: "create index options",
  dropIndexIfExists: "drop index options",
  createTableIfNotExists: "create table options",
  mysqlRowDefault: "column references in default expressions",
  chainedGenerated: "generated columns referencing generated columns",
  forwardGenerated: "forward references to computed columns",
  identityColumn: "identity column options",
  arrayColumn: "array column options",
  zeroLengthColumn: "zero-length character column",
  extendedColumnParameters: "column parameters outside MySQL limits",
  sqliteColumnParameters: "column parameters outside PostgreSQL and MySQL limits",
  deferrablePrimaryKey: "primary key constraint options",
  deferrableUnique: "unique constraint options",
  uniqueNullsNotDistinct: "unique constraint options",
  deferrableForeignKey: "foreign key constraint options",
  dropTableIfExists: "drop table options",
  nonPostgresAssignment: "assignment without an explicit cast",
  conflictWhere: "conflict predicate",
  conflictConstraint: "named conflict target",
  multiUpdate: "multi-table update",
  multiDelete: "multi-table delete",
}

const featureLabel = (feature: SqlFeature) =>
  labels[feature] ?? feature.replace(/^mysql/, "").replace(/[A-Z]/g, letter => " " + letter.toLowerCase()).trim()

export class UnsupportedCapabilityError extends Error {
  readonly _tag = "UnsupportedCapabilityError"
  constructor(readonly dialect: string, readonly feature: SqlFeature | "dialect") {
    super(feature === "merge" ? `Unsupported merge statement for ${dialect}`
      : feature === "generateSeries" ? "Unsupported table function source for SQL rendering"
      : feature === "dialect" ? `Query is incompatible with the ${dialect} dialect`
      : feature === "jsonContainment" ? "Unsupported container operator for SQL rendering"
      : dialect === "sqlite" && (feature === "jsonWildcard" || feature === "jsonSlice" || feature === "jsonDescend")
        ? `SQLite JSON paths do not support ${labels[feature]} segments`
      : feature === "jsonWideIndex" || feature === "jsonLargeIndex" ? `Unsupported ${dialect} ${labels[feature]}`
      : feature.startsWith("json") ? `Unsupported JSON feature for ${dialect}: ${feature}`
      : dialect === "standard" && feature === "regex" ? "Unsupported standard regular-expression predicates"
      : dialect === "standard" && (feature === "joinedUpdate" || feature === "joinedDelete") ? "Unsupported standard joined mutation"
      : `Unsupported ${dialect} ${featureLabel(feature)}`)
  }
}

export const isUnsupportedCapabilityError = (error: unknown): error is UnsupportedCapabilityError =>
  error instanceof UnsupportedCapabilityError

/** Runtime capability list for the current read-only query plans. */
export const read_query_capabilities = ["read"] as const

/** Type-level union of two capability sets. */
export type MergeCapabilities<
  Left extends QueryCapability,
  Right extends QueryCapability
> = Left | Right

/** Type-level union of capability sets across a readonly tuple. */
export type MergeCapabilityTuple<
  Values extends readonly QueryCapability[],
  Current extends QueryCapability = never
> = Current | Values[number]

/** Dedupes and normalizes capability lists at runtime. */
export const union_query_capabilities = (
  ...values: ReadonlyArray<ReadonlyArray<QueryCapability>>
): ReadonlyArray<QueryCapability> =>
  [...new Set(values.flatMap((value) => value))]
