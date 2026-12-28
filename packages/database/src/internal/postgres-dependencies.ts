import * as Graph from "effect/Graph"
import type { SchemaModel, TableOptionSpec } from "effect-qb/postgres/metadata"
import {
  dependencies, identity, objectKey, type ObjectId, type OptionSnapshot
} from "../postgres/catalog.js"
import { optionName } from "./postgres-catalog-graph.js"
import { countTableReferences, generatedColumnInputs } from "./postgres-catalog-refs.js"
import {
  assessChange, operationId, type PendingChange, type ScheduledChange
} from "./postgres-operation.js"

const compare = (a: PendingChange, b: PendingChange) => {
  const left = operationId(a)
  const right = operationId(b)
  return left < right ? -1 : left > right ? 1 : 0
}

const isColumnDefinition = (change: PendingChange) =>
  change.kind === "addColumn" || change.kind === "renameColumn" ||
  change.kind === "alterColumnType" || (change.kind === "manual" && change.object.kind === "table")

const columnName = (change: PendingChange) =>
  change.kind === "renameColumn" ? change.after?.name : change.member

/** SQL expressions can depend on any field, so order them conservatively. */
const usesColumn = (option: OptionSnapshot, name: string) => {
  if (option.kind === "check") return true
  if (option.kind !== "index") return option.columns.includes(name)
  return option.predicate !== undefined || option.include?.includes(name) ||
    option.columns?.includes(name) || option.keys?.some(k => k.kind === "expression" || k.column === name)
}

const supportsForeignKey = (option: OptionSnapshot | TableOptionSpec, columns: readonly string[]) => {
  const same = (keys: readonly string[]) =>
    keys.length === columns.length && keys.every(key => columns.includes(key))
  if (option.kind === "primaryKey" || option.kind === "unique") return !option.deferrable && same(option.columns)
  if (option.kind !== "index" || !option.unique || option.predicate) return false
  if (!option.keys) return same(option.columns ?? [])
  return option.keys.length === columns.length &&
    option.keys.every(key => key.kind === "column" && columns.includes(key.column))
}

const usesObject = (change: PendingChange, requires: ObjectId) => {
  if (change.object.kind !== "table" || requires.kind === "schema" || requires.kind === "extension") return true
  switch (change.kind) {
    case "createTable":
    case "manual": return true
    case "addConstraint":
    case "createIndex": return change.after?.kind === "check" || change.after?.kind === "index"
    case "alterColumnType":
    case "addColumn":
    case "setDefault": {
      if (!change.after) return false
      const key = objectKey(requires.schema, requires.name)
      const refs = countTableReferences({
        kind: "table", name: change.object.name, schemaName: change.object.schema,
        columns: [change.after], options: []
      }, new Set([key]), "public")
      return refs.enumUsageByKey.has(key) || refs.sequenceUsageByKey.has(key)
    }
    default: return false
  }
}

// Catalog edges describe objects. Each object can have several operations that
// need different prerequisites, lock estimates and safety decisions.
class Ordering {
  readonly incoming = new Map<PendingChange, Set<PendingChange>>()
  readonly groups = new Map<string, PendingChange[]>()
  readonly original = new Map<string, PendingChange[]>()
  readonly manual = new Map<PendingChange, string>()
  readonly companions = new Map<PendingChange, PendingChange[]>()

  constructor(readonly changes: readonly PendingChange[]) {
    for (const change of changes) {
      const group = this.operations(change.object)
      group.push(change)
      this.groups.set(identity(change.object), group)
      this.incoming.set(change, new Set())
      if (change.kind === "renameTable" || change.kind === "renameEnum") {
        this.original.set(identity({ ...change.object, name: change.before.name }), group)
      }
    }
  }

  operations(object: ObjectId) {
    return this.groups.get(identity(object)) ?? []
  }

  previous(object: ObjectId) {
    return this.original.get(identity(object)) ?? this.operations(object)
  }

  after(change: PendingChange, prerequisite: PendingChange) {
    if (change !== prerequisite) this.incoming.get(change)!.add(prerequisite)
  }

  /** Do not execute a preparatory DROP when its matching operation is impossible. */
  prepare(change: PendingChange, prerequisite: PendingChange) {
    this.after(change, prerequisite)
    const companions = this.companions.get(change) ?? []
    companions.push(prerequisite)
    this.companions.set(change, companions)
  }
}

const orderMembers = (order: Ordering) => {
  for (const group of order.groups.values()) {
    let previousLabel: PendingChange | undefined
    const previousAlter = new Map<string, PendingChange>()
    for (const change of group) {
      // Preserve declaration order for labels and the before/after chain for ALTER COLUMN.
      if (change.kind === "alterEnumAddValue") {
        if (previousLabel) order.after(change, previousLabel)
        previousLabel = change
      }
      if (change.kind === "alterColumnType" || change.kind === "setDefault" || change.kind === "dropDefault" ||
        change.kind === "setNotNull" || change.kind === "dropNotNull") {
        const prior = previousAlter.get(change.member!)
        if (prior) order.after(change, prior)
        previousAlter.set(change.member!, change)
      }
      const inputs = change.kind === "addColumn" && change.after.generatedSql
        ? generatedColumnInputs(change.after.generatedSql) : undefined
      for (const other of group) {
        if (other.kind === "createTable" || other.kind === "renameTable") order.after(change, other)
        if (change.kind === "validateConstraint" && (other.kind === "alterDomain" ||
          (other.kind === "renameConstraint" && other.after.name === change.member))) order.after(change, other)
        if (other.kind === "dropIndex" || other.kind === "dropConstraint") {
          if (change.kind === "dropTable" ||
            (change.kind === "dropColumn" && usesColumn(other.before, change.member!)) ||
            (change.kind === "createIndex" && other.kind === "dropIndex" && change.member === other.member) ||
            (change.kind === "addConstraint" && other.kind === "dropConstraint" &&
              (change.member === other.member ||
                // A table can only have one primary key, regardless of its name.
                (change.after.kind === "primaryKey" && other.before.kind === "primaryKey")))) {
            order.prepare(change, other)
          }
          if (other.before.kind === "primaryKey" && change.kind === "dropNotNull" &&
            other.before.columns.includes(change.member!)) order.after(change, other)
        }
        if ((change.kind === "addConstraint" || change.kind === "createIndex") &&
          (isColumnDefinition(other) || (change.after.kind === "primaryKey" && other.kind === "setNotNull")) &&
          usesColumn(change.after, columnName(other)!)) order.after(change, other)
        // Only generation expressions read other columns. An always-generated
        // identity is a possible input, just like an ordinary column.
        if (change.kind === "addColumn" && change.after.generatedSql && isColumnDefinition(other) &&
          !(other.kind === "addColumn" && other.after.generatedSql) &&
          (!inputs || inputs.has(columnName(other)!))) order.after(change, other)
      }
    }
  }
}

// PostgreSQL rejects even a varchar widening while a generation expression
// references the input. Only an explicit drop can release this dependency.
const orderGeneratedColumns = (order: Ordering, database: SchemaModel) => {
  for (const table of database.tables) {
    const group = order.previous({ kind: "table", schema: table.schemaName ?? "public", name: table.name })
    const affected = group.filter(c =>
      (c.kind === "alterColumnType" || c.kind === "dropColumn") && !c.before.generatedSql)
    if (!affected.length) continue
    for (const column of table.columns) {
      if (!column.generatedSql) continue
      const inputs = generatedColumnInputs(column.generatedSql)
      const release = group.find(c => c.kind === "dropColumn" && c.member === column.name)
      for (const change of affected) {
        if (inputs && !inputs.has(change.member!)) continue
        if (release) order.prepare(change, release)
        else order.manual.set(change, `review dependent generated column ${column.name} first`)
      }
    }
  }
}

// Follow the actual inline or deferred FK, not just its table. This lets both
// tables in a cycle exist before we install either constraint.
const orderForeignKeys = (order: Ordering, source: SchemaModel, database: SchemaModel) => {
  const tables = new Map(source.tables.map(table => [objectKey(table.schemaName, table.name), table]))
  for (const change of order.changes) {
    const options = change.kind === "createTable" ? change.after.options
      : change.kind === "addConstraint" ? [change.after] : []
    for (const option of options) {
      if (option.kind !== "foreignKey") continue
      const { schemaName: schema, tableName: name, columns } = option.references
      const parent = tables.get(objectKey(schema, name))
      if (parent && !parent.options.some(key => supportsForeignKey(key, columns))) {
        order.manual.set(change, `no immediate unique key on ${schema}.${name} (${columns.join(", ")})`)
      }
      for (const target of order.operations({ kind: "table", schema, name })) {
        // Bind only to a surviving key. Otherwise PostgreSQL can select the
        // retiring index and then reject its DROP, even with a replacement.
        if ((target.kind === "dropConstraint" || target.kind === "dropIndex") &&
          supportsForeignKey(target.before, columns)) order.prepare(change, target)
        if (target.kind === "createTable" || target.kind === "renameTable" ||
          (isColumnDefinition(target) && columns.includes(columnName(target)!)) ||
          ((target.kind === "addConstraint" || target.kind === "createIndex") &&
            supportsForeignKey(target.after, columns))) order.after(change, target)
      }
    }
  }
  // For removals we must also inspect *unchanged* FKs. PostgreSQL will not
  // drop a referenced key even when a different unique key could replace it.
  for (const table of database.tables) {
    const local = order.previous({ kind: "table", schema: table.schemaName ?? "public", name: table.name })
    for (const option of table.options) {
      if (option.kind !== "foreignKey") continue
      const { schemaName = "public", tableName, columns } = option.references()
      const name = optionName(table, option)
      const release = local.find(c => c.kind === "dropConstraint" && c.member === name) ??
        local.find(c => c.kind === "dropTable")
      for (const target of order.previous({ kind: "table", schema: schemaName, name: tableName })) {
        if (target.kind === "dropTable" ||
          (target.kind === "dropColumn" && columns.includes(target.member!)) ||
          ((target.kind === "dropConstraint" || target.kind === "dropIndex") &&
            supportsForeignKey(target.before, columns))) {
          if (release) order.after(target, release)
          else order.manual.set(target, `still referenced by foreign key ${name} on ${table.name}`)
        }
      }
    }
  }
}

const orderNames = (order: Ordering, database: SchemaModel) => {
  // Tables and views claim both a relation and a composite type name. Each
  // primary or unique constraint also claims the name of its backing index.
  const namespace = () => ({
    occupied: new Map<string, PendingChange | undefined>(),
    claimed: new Map<string, PendingChange>()
  })
  const relations = namespace()
  const types = namespace()
  for (const item of [...database.tables, ...database.views ?? [], ...database.sequences ?? [],
    ...database.domains ?? [], ...database.enums]) {
    const key = objectKey(item.schemaName, item.name)
    const group = order.previous({ kind: item.kind, schema: item.schemaName ?? "public", name: item.name })
    const release = group.find(c => c.kind === "renameTable" || c.kind === "renameEnum" ||
      c.kind === "dropTable" || c.kind === "dropView" || c.kind === "dropSequence" ||
      c.kind === "dropEnum" || c.kind === "dropDomain")
    if (item.kind !== "enum" && item.kind !== "domain") relations.occupied.set(key, release)
    if (item.kind !== "sequence") types.occupied.set(key, release)
    if (item.kind !== "table") continue
    for (const option of item.options) {
      if (option.kind !== "index" && option.kind !== "primaryKey" && option.kind !== "unique") continue
      const name = optionName(item, option)
      const drop = group.find(c => c.member === name && (option.kind === "index"
        ? c.kind === "dropIndex" || c.kind === "renameIndex"
        : c.kind === "dropConstraint" || c.kind === "renameConstraint"))
      relations.occupied.set(objectKey(item.schemaName, name), drop ?? (release?.kind === "dropTable" ? release : undefined))
    }
  }

  const claim = (change: PendingChange, { occupied, claimed }: typeof relations, name: string) => {
    const { schema } = change.object
    const key = objectKey(schema, name)
    const claimant = claimed.get(key)
    if (claimant) {
      const reason = `conflicting claims for ${schema}.${name}`
      order.manual.set(change, reason)
      order.manual.set(claimant, reason)
    } else claimed.set(key, change)
    const release = occupied.get(key)
    if (release) order.prepare(change, release)
    else if (occupied.has(key)) order.manual.set(change, `name already occupied: ${schema}.${name}`)
  }
  for (const change of order.changes) {
    const { name } = change.object
    switch (change.kind) {
      case "createTable":
      case "createView":
      case "renameTable":
        claim(change, relations, name)
        claim(change, types, name)
        if (change.kind === "createTable") {
          for (const option of change.after.options) {
            if (option.kind === "primaryKey" || option.kind === "unique") {
              const suffix = option.kind === "primaryKey" ? "pkey" : `${option.columns.join("_")}_key`
              claim(change, relations, option.name ?? `${name}_${suffix}`)
            }
          }
        }
        break
      case "createSequence":
        claim(change, relations, name)
        break
      case "createDomain":
      case "createEnum":
      case "renameEnum":
        claim(change, types, name)
        break
      case "createIndex":
      case "renameIndex":
      case "renameConstraint":
      case "addConstraint":
        if (change.after.kind === "index" || change.after.kind === "primaryKey" || change.after.kind === "unique") {
          claim(change, relations, change.after.name ?? change.member!)
        }
    }
  }
}

const orderObjects = (order: Ordering, source: SchemaModel, database: SchemaModel) => {
  // Retain the names of types scheduled for removal while resolving casts in
  // desired SQL. A reference in the new model can still require an object
  // that is no longer declared, even when the reference itself is new.
  const types = {
    ...source,
    enums: [...source.enums, ...order.changes.flatMap(c => c.kind === "dropEnum" ? [c.before] : [])],
    domains: [...source.domains ?? [], ...order.changes.flatMap(c => c.kind === "dropDomain" ? [c.before] : [])],
    sequences: [...source.sequences ?? [], ...order.changes.flatMap(c => c.kind === "dropSequence" ? [c.before] : [])]
  }
  for (const { object, requires, kind } of dependencies(types)) {
    if (order.operations(object).some(c => c.kind === "dropDomain")) continue
    const referenced = requires.kind === "external" && requires.externalKind === "relation"
      ? { kind: "table" as const, schema: requires.schema, name: requires.name }
      : requires
    for (const target of order.operations(referenced)) {
      if (target.kind === "dropTable" || target.kind === "dropDomain" || target.kind === "dropEnum" ||
        target.kind === "dropSequence") {
        order.manual.set(target, `still referenced by ${object.kind} ${object.schema}.${object.name}`)
      }
    }
    if (kind === "foreignKey") continue
    for (const target of order.operations(requires)) {
      if (target.after === undefined) continue
      for (const change of order.operations(object)) {
        if (change === target) order.manual.set(change, "cyclic migration dependency")
        else if (change.after && usesObject(change, requires)) order.after(change, target)
      }
    }
  }

  for (const { object, requires, kind } of dependencies(database)) {
    if (kind === "foreignKey" || kind === "schema") continue
    const dependents = order.previous(object)
    for (const target of order.previous(requires)) {
      if (target.kind === "dropDomain" || target.kind === "dropEnum" || target.kind === "dropSequence") {
        if (!dependents.length) {
          order.manual.set(target, `still referenced by ${object.kind} ${object.schema}.${object.name}`)
        }
        for (const change of dependents) order.after(target, change)
      }
      if (kind === "relation" && (target.kind === "dropTable" || target.kind === "dropColumn" ||
        target.kind === "alterColumnType")) {
        const replacement = dependents.find(c => c.kind === "replaceView" || c.kind === "dropView")
        if (replacement) order.after(target, replacement)
        else order.manual.set(target, `dependent view ${object.schema}.${object.name} must be reviewed first`)
      }
    }
  }
}

const review = (order: Ordering): readonly ScheduledChange[] => {
  // Stable insertion order keeps serialized reviews deterministic.
  const sorted = [...order.changes].sort(compare)
  const graph = Graph.directed<PendingChange, void>(graph => {
    const nodes = new Map(sorted.map(change => [change, Graph.addNode(graph, change)]))
    for (const change of sorted) {
      for (const prerequisite of [...order.incoming.get(change)!].sort(compare)) {
        Graph.addEdge(graph, nodes.get(prerequisite)!, nodes.get(change)!, undefined)
      }
    }
  })

  // Non-FK cycles need review. Exclude the component without suppressing
  // independent work, retaining all original edges on the review records.
  const cycles = Graph.stronglyConnectedComponents(graph).filter(component => component.length > 1)
  const dag = cycles.length === 0 ? graph : Graph.mutate(graph, mutable => {
    for (const component of cycles) {
      const members = new Set(component)
      for (const index of component) order.manual.set(sorted[index]!, "cyclic migration dependency")
      for (const [index, edge] of Graph.edges(graph)) {
        if (members.has(edge.source) && members.has(edge.target)) Graph.removeEdge(mutable, index)
      }
    }
  })

  // A failed replacement cannot leave just the first DROP in the selected
  // plan. Propagate through ordinary edges and back to preparatory operations.
  const blocked = new Set(sorted.filter(c => order.manual.has(c) || c.kind === "manual"))
  const indexes = new Map(sorted.map((change, index) => [change, index]))
  for (const change of sorted) {
    if (change.kind !== "alterEnumAddValue") continue
    for (const index of Graph.successors(graph, indexes.get(change)!)) {
      if (sorted[index]!.kind !== "alterEnumAddValue") blocked.add(sorted[index]!)
    }
  }
  for (const change of blocked) {
    for (const index of Graph.successors(graph, indexes.get(change)!)) blocked.add(sorted[index]!)
    for (const prerequisite of order.companions.get(change) ?? []) {
      if (!blocked.has(prerequisite)) {
        order.manual.set(prerequisite, `requires completion of ${change.summary}`)
        blocked.add(prerequisite)
      }
    }
  }

  const reviewed = new Map<PendingChange, ScheduledChange>()
  for (const change of Graph.values(Graph.topo(dag))) {
    const prerequisites = [...order.incoming.get(change)!].sort(compare)
    const reason = order.manual.get(change)
    const scheduled = assessChange(change, prerequisites.flatMap(p => reviewed.get(p) ?? []), reason)
    reviewed.set(change, reason
      ? { ...scheduled, dependencies: prerequisites.map(operationId) }
      : scheduled)
  }
  return [...reviewed.values()]
}

export const scheduleChanges = (
  changes: readonly PendingChange[],
  source: SchemaModel,
  database: SchemaModel
): readonly ScheduledChange[] => {
  const order = new Ordering(changes)
  orderMembers(order)
  orderGeneratedColumns(order, database)
  orderForeignKeys(order, source, database)
  orderNames(order, database)
  orderObjects(order, source, database)
  return review(order)
}
