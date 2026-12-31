import type { ExecutableChange, SchemaChange, SchemaPlan } from "./postgres-operation.js"

export const summarizeSelectedPostgresPlan = (
  label: string,
  changes: readonly SchemaChange[]
): readonly string[] =>
  changes.length === 0
    ? [`${label}: none`]
    : [
        `${label}:`,
        ...changes.map((change) => `  - ${change.summary}`)
      ]

export const selectedPostgresSchemaChanges = (
  plan: SchemaPlan,
  allowDestructive: boolean
): readonly ExecutableChange[] =>
  allowDestructive
    ? plan.executableChanges
    : plan.safeChanges

export const skippedPostgresSchemaChanges = (
  plan: SchemaPlan,
  allowDestructive: boolean
): readonly SchemaChange[] =>
  allowDestructive
    ? plan.manualChanges
    : plan.unsafeChanges

export const reviewPlan = (plan: SchemaPlan, allowDestructive: boolean) => ({
  version: 1,
  dialect: "postgres",
  changes: plan.changes,
  selected: selectedPostgresSchemaChanges(plan, allowDestructive).map((change) => change.id),
  skipped: skippedPostgresSchemaChanges(plan, allowDestructive).map((change) => change.id)
})
