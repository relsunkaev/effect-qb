import { selectedPostgresSchemaChanges, type ChangeRisk, type LockEstimate, type SchemaChange, type SchemaPlan } from "../../../packages/database/src/postgres/push.js"

declare const change: SchemaChange
const risk: readonly ChangeRisk[] = change.risks
const lock: LockEstimate = change.lock
const blocked: readonly string[] = change.blockedBy
void [risk, lock, blocked]

if (change.kind === "createTable") {
  const name: string = change.after.name
  const before: undefined = change.before
  void [name, before]
  // @ts-expect-error A detached catalog snapshot must not expose live table definitions.
  change.after.table
}
if (change.kind === "dropColumn") {
  const type: string = change.before.ddlType
  const after: undefined = change.after
  void [type, after]
}
if (change.kind === "dropNotNull" || change.kind === "setNotNull") {
  const previous: boolean = change.before.nullable
  const next: boolean = change.after.nullable
  void [previous, next]
  // @ts-expect-error A column alteration has no enum labels.
  change.after.values
}
if (change.kind === "addConstraint" && change.after.kind === "foreignKey") {
  const reference: string = change.after.references.tableName
  void reference
  // @ts-expect-error References are detached records, not runtime callbacks.
  change.after.references()
}
if (change.kind === "validateConstraint") {
  const pending: false = change.before.validated
  const validated: true = change.after.validated
  const name: string = change.after.name
  const kind: "check" | "domainCheck" | "foreignKey" = change.after.kind
  void [pending, validated, name, kind]
  // @ts-expect-error PostgreSQL cannot stage a primary key or unique constraint as NOT VALID.
  const primary = change.before.kind === "primaryKey"
}

if (change.kind === "createIndex") {
  const unique: boolean | undefined = change.after.unique
  void unique
}
declare const plan: SchemaPlan
const sql: readonly string[] = selectedPostgresSchemaChanges(plan, false).map(item => item.sql)
void sql

if (change.transaction === "manual") {
  const unavailable: undefined = change.sql
  const inverse: undefined = change.rollbackSql
  const reversible: false = change.reversible
  void [unavailable, inverse, reversible]
} else {
  const executable: string = change.sql
  // @ts-expect-error Manual operations never enter an executable transaction.
  const manual = change.kind === "manual"
  void [executable, manual]
}
const safe: true = plan.safeChanges[0]!.safe
const unsafe: false = plan.unsafeChanges[0]!.safe
const manual: "manual" = plan.manualChanges[0]!.transaction
void [safe, unsafe, manual]
