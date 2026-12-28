import type { DomainModel, EnumModel, SequenceModel, ViewModel } from "effect-qb/postgres/metadata"
import type { ColumnSnapshot, ObjectId, OptionSnapshot, TableSnapshot } from "../postgres/catalog.js"

type SchemaSnapshot = { readonly name: string }
type IndexSnapshot = Extract<OptionSnapshot, { readonly kind: "index" }>
type ConstraintSnapshot = Exclude<OptionSnapshot, IndexSnapshot>

type Operation<Kind extends string, State> =
  Kind extends `create${string}` | `add${string}` ? { readonly kind: Kind; readonly before?: never; readonly after: State } :
  Kind extends "dropDefault" | "dropNotNull" ? { readonly kind: Kind; readonly before: State; readonly after: State } :
  Kind extends `drop${string}` ? { readonly kind: Kind; readonly before: State; readonly after?: never } :
  Kind extends "manual" ? { readonly kind: Kind; readonly before?: State; readonly after: State } :
  { readonly kind: Kind; readonly before: State; readonly after: State }

/** Detached snapshots keep plans serializable even when source definitions contain closures. */
export type PendingChange = {
  readonly object: ObjectId
  readonly member?: string
  readonly key: string
  readonly summary: string
  readonly sql?: string
  readonly rollbackSql?: string
  readonly safe: boolean
  readonly destructive: boolean
} & (
  | Operation<"createSchema", SchemaSnapshot>
  | Operation<"createEnum" | "alterEnumAddValue" | "renameEnum" | "dropEnum", EnumModel>
  | Operation<"createDomain" | "alterDomain" | "dropDomain", DomainModel>
  | Operation<"createView" | "replaceView" | "dropView", ViewModel>
  | Operation<"createSequence" | "alterSequence" | "dropSequence", SequenceModel>
  | Operation<"createTable" | "renameTable" | "dropTable", TableSnapshot>
  | Operation<"addColumn" | "renameColumn" | "dropColumn" | "setDefault" | "dropDefault"
    | "dropNotNull" | "setNotNull" | "alterColumnType", ColumnSnapshot>
  | Operation<"addConstraint" | "renameConstraint" | "dropConstraint", ConstraintSnapshot>
  | Operation<"createIndex" | "renameIndex" | "dropIndex", IndexSnapshot>
  | Operation<"manual", EnumModel | DomainModel | ViewModel | SequenceModel | ColumnSnapshot>
)

export type ChangeRisk =
  | "dataLoss"
  | "rewrite"
  | "scan"
  | "validation"
  | "manual"
  | "strongLock"
  | "irreversible"
  | "transactionBoundary"

export type LockEstimate = "none" | "share" | "shareRowExclusive" | "accessExclusive" | "unknown"

type Assessment = {
  readonly id: string
  readonly dependencies: readonly string[]
  /** Direct prerequisites excluded from the default plan. */
  readonly blockedBy: readonly string[]
  readonly risks: readonly ChangeRisk[]
  /** Conservative estimate for existing relations, not a guarantee about lock acquisition. */
  readonly lock: LockEstimate
}

export type ExecutableChange = Exclude<PendingChange, { readonly kind: "manual" }> & Assessment & {
  readonly transaction: "allowed" | "separate"
  readonly sql: string
  readonly reversible: boolean
}

type ManualChange = PendingChange & Assessment & {
  readonly transaction: "manual"
  readonly sql?: never
  readonly rollbackSql?: never
  readonly reversible: false
  readonly safe: false
}

export type SchemaChange = ExecutableChange | ManualChange

export interface SchemaPlan {
  readonly changes: readonly SchemaChange[]
  readonly safeChanges: readonly (ExecutableChange & { readonly safe: true })[]
  readonly unsafeChanges: readonly (SchemaChange & { readonly safe: false })[]
  readonly executableChanges: readonly ExecutableChange[]
  readonly manualChanges: readonly ManualChange[]
}

export const operationId = ({ object, kind, member }: PendingChange) =>
  JSON.stringify([object.kind, object.schema, object.name, kind, member])

const estimateLock = (change: PendingChange): LockEstimate => {
  switch (change.kind) {
    case "manual": return "unknown"
    case "createIndex": return "share"
    case "addConstraint": return change.after.kind === "foreignKey" ? "shareRowExclusive" : "accessExclusive"
    case "createTable": return change.after.options.some(o => o.kind === "foreignKey") ? "shareRowExclusive" : "none"
    case "createSchema":
    case "createEnum":
    case "createDomain":
    case "createView":
    case "createSequence": return "none"
    default: return change.object.kind === "table" ? "accessExclusive" : "unknown"
  }
}

export const assessChange = (
  change: PendingChange,
  prerequisites: readonly SchemaChange[],
  reason?: string
): SchemaChange => {
  const boundary = change.kind === "alterEnumAddValue"
  const blocked = prerequisites.filter(c =>
    !c.safe || (c.transaction === "separate" && !boundary))
  // PostgreSQL forbids using a new enum label before the adding transaction commits.
  const lock = estimateLock(change)
  const risks: ChangeRisk[] = []
  if (lock === "accessExclusive" || lock === "shareRowExclusive") risks.push("strongLock")
  if (change.kind === "dropTable" || change.kind === "dropColumn" || change.kind === "dropSequence") {
    risks.push("dataLoss")
  }
  if (change.kind === "setNotNull" || change.kind === "addConstraint" || change.kind === "alterDomain") {
    risks.push("scan", "validation")
  }
  if (change.kind === "createIndex") {
    risks.push("scan")
    if (change.after.unique) risks.push("validation")
  }
  if (change.kind === "alterColumnType" || (change.kind === "addColumn" &&
    (change.after.generated || change.after.identity || change.after.defaultSql !== undefined))) {
    risks.push("rewrite")
  }
  if (boundary) risks.push("transactionBoundary")
  const assessment = {
    id: operationId(change),
    dependencies: prerequisites.map(operationId),
    blockedBy: blocked.map(operationId),
    risks, lock
  }
  if (reason !== undefined || change.kind === "manual" || change.sql === undefined ||
    blocked.some(c => c.transaction !== "allowed")) {
    risks.push("manual", "irreversible")
    const { sql: _sql, rollbackSql: _rollback, ...pending } = change
    return {
      ...pending, ...assessment,
      summary: reason ? `${change.summary} (${reason})` : change.summary,
      transaction: "manual", safe: false, reversible: false
    }
  }
  const reversible = change.rollbackSql !== undefined
  if (!reversible) risks.push("irreversible")
  return {
    ...change, ...assessment, reversible, sql: change.sql,
    transaction: boundary ? "separate" : "allowed",
    safe: change.safe && blocked.length === 0
  }
}
