/** Query capabilities directly modeled by the current plan AST. */
export type QueryCapability = "read" | "write" | "ddl" | "transaction" | "locking" | "opaque"

export const supportedDialects = ["postgres", "mysql", "sqlite"] as const
export type SupportedDialect = typeof supportedDialects[number]

const postgresOnly = { postgres: true, mysql: false, sqlite: false } as const
const mysqlOnly = { postgres: false, mysql: true, sqlite: false } as const
const servers = { postgres: true, mysql: true, sqlite: false } as const
const exceptMysql = { postgres: true, mysql: false, sqlite: true } as const
const allEngines = { postgres: true, mysql: true, sqlite: true } as const

/** Engine support for SQL syntax, independent of a query's read/write behavior. */
export const sqlFeatures = {
  aggregateFilter: exceptMysql,
  aggregateOrder: exceptMysql,
  orderedSet: postgresOnly,
  returning: exceptMysql,
  rowLocking: servers,
  extendedRowLocking: mysqlOnly,
  fullJoin: exceptMysql,
  rightJoin: allEngines,
  setIntersection: allEngines,
  merge: postgresOnly,
  setAll: servers,
  regex: servers,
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
  identityColumn: postgresOnly,
  arrayColumn: postgresOnly,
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

const labels: Record<SqlFeature, string> = {
  aggregateFilter: "aggregate FILTER",
  aggregateOrder: "aggregate ORDER BY",
  orderedSet: "ordered-set aggregate",
  returning: "returning",
  rowLocking: "row locking",
  extendedRowLocking: "row locking on this SELECT or set operand",
  fullJoin: "full join",
  rightJoin: "right join",
  setIntersection: "set operator",
  merge: "merge statement",
  setAll: "set operator all variant",
  regex: "regex operator",
  quantifiedComparison: "quantified comparison",
  lateral: "lateral source",
  modifyingCte: "data-modifying cte",
  truncate: "truncate statement",
  truncateOptions: "truncate options",
  transactionOptions: "transaction options",
  transactionIsolation: "transaction isolation",
  createIndexIfNotExists: "create index options",
  dropIndexIfExists: "drop index options",
  createTableIfNotExists: "create table options",
  identityColumn: "identity column options",
  arrayColumn: "array column options",
  deferrablePrimaryKey: "primary key constraint options",
  deferrableUnique: "unique constraint options",
  uniqueNullsNotDistinct: "unique constraint options",
  deferrableForeignKey: "foreign key constraint options",
  dropTableIfExists: "drop table options",
  insertConflict: "insert conflict",
  conflictWhere: "conflict predicate",
  conflictConstraint: "named conflict target",
  joinedUpdate: "joined update",
  joinedDelete: "joined delete",
  multiUpdate: "multi-table update",
  multiDelete: "multi-table delete",
  mysqlMutationModifier: "mutation modifier",
  mysqlMutationOrder: "mutation order",
  mysqlMutationLimit: "mutation limit",
  distinctOn: "distinct on",
  generateSeries: "generate_series"
}

export class UnsupportedCapabilityError extends Error {
  readonly _tag = "UnsupportedCapabilityError"
  constructor(readonly dialect: string, readonly feature: SqlFeature | "dialect") {
    super(feature === "merge" ? `Unsupported merge statement for ${dialect}`
      : feature === "generateSeries" ? "Unsupported table function source for SQL rendering"
      : feature === "dialect" ? `Query is incompatible with the ${dialect} dialect`
      : dialect === "standard" && feature === "regex" ? "Unsupported standard regular-expression predicates"
      : dialect === "standard" && (feature === "joinedUpdate" || feature === "joinedDelete") ? "Unsupported standard joined mutation"
      : `Unsupported ${dialect} ${labels[feature]}`)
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
