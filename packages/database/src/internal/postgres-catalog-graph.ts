import * as Graph from "effect/Graph"
import * as Option from "effect/Option"
import { defaultConstraintName, defaultIndexName } from "./postgres-schema-sql.js"
import type { SchemaModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"
import { collectExpressionReferences, countTableReferences, inferTypeNameFromDdl, objectKey, parseQualifiedNameLiteral } from "./postgres-catalog-refs.js"

type ForeignKey = Extract<TableOptionSpec, { readonly kind: "foreignKey" }>

type ForeignKeyDependency = {
  readonly option: ForeignKey
  readonly table: TableModel
  readonly columns: readonly string[]
  readonly referencedTable: TableModel
  readonly referencedColumns: readonly string[]
}

export const tableDependencyGraph = (tables: readonly TableModel[]) =>
  Graph.directed<TableModel, ForeignKeyDependency>((graph) => {
    const nodes = new Map(tables.map((table) => [
      objectKey(table.schemaName, table.name), Graph.addNode(graph, table)
    ]))
    for (const table of tables) {
      const from = nodes.get(objectKey(table.schemaName, table.name))!
      for (const option of table.options) {
        if (option?.kind !== "foreignKey") continue
        const reference = option.references()
        const to = nodes.get(objectKey(reference.schemaName, reference.tableName))
        if (to === undefined) continue
        Graph.addEdge(graph, from, to, {
          option,
          table,
          columns: option.columns,
          referencedTable: Option.getOrThrow(Graph.getNode(graph, to)),
          referencedColumns: reference.columns
        })
      }
    }
  })

export const cyclicComponents = (graph: ReturnType<typeof tableDependencyGraph>) =>
  Graph.stronglyConnectedComponents(graph).filter((component) =>
    component.length > 1 || Graph.successors(graph, component[0]!).includes(component[0]!)
  )

/** Cyclic references between different tables must be installed after both tables exist. */
export const cyclicForeignKeys = (tables: readonly TableModel[]): ReadonlySet<ForeignKey> => {
  const graph = tableDependencyGraph(tables)
  const groups = new Map<Graph.NodeIndex, number>()
  cyclicComponents(graph).forEach((component, index) => {
    for (const node of component) groups.set(node, index)
  })
  const deferred = new Set<ForeignKey>()
  for (const { source, target, data } of Graph.values(Graph.edges(graph))) {
    if (source !== target && groups.has(source) && groups.get(source) === groups.get(target)) {
      deferred.add(data.option)
    }
  }
  return deferred
}

export interface ObjectId {
  readonly kind: "schema" | "extension" | "enum" | "domain" | "sequence" | "table" | "view" | "external"
  /** An extension has a database-wide name. Its schema is empty until introspection resolves it. */
  readonly schema: string
  readonly name: string
  readonly externalKind?: "relation" | "type" | "sequence"
}

export interface Dependency {
  readonly object: ObjectId
  readonly requires: ObjectId
  readonly kind: "schema" | "extension" | "foreignKey" | "type" | "sequence" | "relation"
}

/** Installed extensions are externally managed. Never generate CREATE, ALTER or DROP EXTENSION. */
export interface Extension {
  readonly kind: "extension"
  readonly name: string
  readonly schemaName: string
  readonly version: string
  /** Base types owned by this extension in its installation schema. */
  readonly types?: readonly string[]
}

export type CatalogModel = SchemaModel & {
  readonly schemas?: readonly string[]
  /** Visible user functions that can change how PostgreSQL resolves a text argument. */
  readonly textFunctionOverloads?: readonly string[]
  /** Non-default operator classes used by indexes and visible without qualification. */
  readonly visibleOperatorClasses?: readonly { readonly method: string; readonly schemaName: string; readonly name: string }[]
  /** Absent on declarations and older snapshots where installed extensions are unknown. */
  readonly extensions?: readonly Extension[]
}

type Named = { readonly schemaName?: string; readonly name: string }

const id = (kind: ObjectId["kind"], item: Named): ObjectId =>
  ({ kind, schema: item.schemaName ?? "public", name: item.name })

const schemaId = (name: string): ObjectId => ({ kind: "schema", schema: name, name })

export const schemasOf = (model: CatalogModel): readonly string[] =>
  [...new Set([
    ...(model.schemas ?? []),
    ...[...model.tables, ...model.enums, ...model.domains ?? [], ...model.views ?? [], ...model.sequences ?? []]
      .map((item) => item.schemaName ?? "public")
  ])].sort()

const missing = (key: string, externalKind: ObjectId["externalKind"]): ObjectId => {
  const [schema, name] = JSON.parse(key) as [string, string]
  return { kind: "external", schema, name, externalKind }
}

/** Edges point from a dependent object to its prerequisite. External prerequisites are never managed. */
export const dependencies = (model: CatalogModel): readonly Dependency[] => {
  const edges = new Map<string, Dependency>()
  const add = (object: ObjectId, requires: ObjectId, kind: Dependency["kind"]) => {
    const edge = { object, requires, kind }
    edges.set(JSON.stringify(edge), edge)
  }
  const index = (entries: readonly (Named & { readonly kind: ObjectId["kind"] })[]) =>
    new Map(entries.map((item) => {
      const object = id(item.kind, item)
      add(object, schemaId(object.schema), "schema")
      return [objectKey(item.schemaName, item.name), object]
    }))
  const types = index([...model.enums, ...model.domains ?? []])
  const relations = index([...model.tables, ...model.views ?? []])
  const sequences = index(model.sequences ?? [])
  const installed = new Map((model.extensions ?? []).map(extension => {
    const object = id("extension", extension)
    add(object, schemaId(object.schema), "schema")
    return [extension.name, object]
  }))
  for (const item of [...model.tables, ...model.domains ?? [], ...model.views ?? []]) {
    for (const name of item.extensions ?? []) {
      add(id(item.kind, item), installed.get(name) ?? { kind: "extension", schema: "", name }, "extension")
    }
  }
  const typeKeys = new Set(types.keys())
  const addReferences = (object: ObjectId, refs: {
    readonly enumUsageByKey: ReadonlyMap<string, number>
    readonly sequenceUsageByKey: ReadonlyMap<string, number>
  }) => {
    for (const key of refs.enumUsageByKey.keys()) add(object, types.get(key)!, "type")
    for (const key of refs.sequenceUsageByKey.keys()) {
      add(object, sequences.get(key) ?? missing(key, "sequence"), "sequence")
    }
  }
  for (const table of model.tables) {
    const source = id("table", table)
    addReferences(source, countTableReferences(table, typeKeys, "public"))
    for (const column of table.columns) {
      const type = inferTypeNameFromDdl(column.ddlType)
      const schema = type.schemaName ?? column.typeSchema
      if (column.typeKind !== "e" && column.typeKind !== "d" && (!schema || schema === "pg_catalog")) continue
      const key = objectKey(schema, type.schemaName || column.ddlType.endsWith("[]") ? type.kind : column.dbTypeKind)
      if (!types.has(key)) add(source, missing(key, "type"), "type")
    }
    for (const option of table.options) {
      if (option.kind !== "foreignKey") continue
      const ref = option.references()
      const key = objectKey(ref.schemaName, ref.tableName)
      add(source, relations.get(key) ?? missing(key, "relation"), "foreignKey")
    }
  }
  for (const domain of model.domains ?? []) {
    const source = id("domain", domain)
    const base = parseQualifiedNameLiteral(domain.baseType.replace(/(?:\[\])+$/, ""))
    if (base) {
      const key = objectKey(base.schemaName, base.name)
      const target = types.get(key)
      if (target) add(source, target, "type")
      else if (base.schemaName && base.schemaName !== "pg_catalog") add(source, missing(key, "type"), "type")
    }
    const refs = { enumUsageByKey: new Map<string, number>(), sequenceUsageByKey: new Map<string, number>() }
    if (domain.defaultSql) collectExpressionReferences(domain.defaultSql, typeKeys, refs)
    for (const check of domain.checks) collectExpressionReferences(check.sql, typeKeys, refs)
    addReferences(source, refs)
  }
  for (const view of model.views ?? []) {
    const source = id("view", view)
    const refs = { enumUsageByKey: new Map<string, number>(), sequenceUsageByKey: new Map<string, number>() }
    collectExpressionReferences(view.sql, typeKeys, refs, "public", "query")
    addReferences(source, refs)
    for (const dep of view.dependencies) {
      const key = objectKey(dep.schemaName, dep.name)
      const sequence = sequences.get(key)
      if (sequence) add(source, sequence, "sequence")
      else if (!refs.sequenceUsageByKey.has(key)) add(source, relations.get(key) ?? missing(key, "relation"), "relation")
    }
  }
  return [...edges.values()]
}

export type CatalogId = ObjectId | {
  readonly kind: "index" | "constraint"
  readonly schema: string
  readonly name: string
  readonly table: string
} | {
  readonly kind: "constraint"
  readonly schema: string
  readonly name: string
  readonly domain: string
}

/** Identity is structural. Quoted names containing periods must never be joined into a dotted key. */
export const identity = (object: CatalogId): string =>
  JSON.stringify([object.kind, object.kind === "extension" ? null : object.schema, object.name,
    "table" in object ? ["table", object.table] : "domain" in object ? ["domain", object.domain] : object.externalKind])

export type EdgeKind = Dependency["kind"] | "owner"

export const optionName = (table: TableModel, option: TableOptionSpec): string =>
  option.name ?? (option.kind === "index"
    ? defaultIndexName(table.name, option.keys?.map((key) => key.kind === "column" ? key.column : "expr") ?? option.columns ?? [], option.unique ?? false)
    : defaultConstraintName(table, option))

export const graph = (model: CatalogModel): Graph.DirectedGraph<CatalogId, EdgeKind> =>
  Graph.directed<CatalogId, EdgeKind>((result) => {
    const nodes = new Map<string, Graph.NodeIndex>()
    const node = (object: CatalogId): Graph.NodeIndex => {
      const key = identity(object)
      const existing = nodes.get(key)
      if (existing !== undefined) return existing
      const index = Graph.addNode(result, object)
      nodes.set(key, index)
      return index
    }
    for (const schema of schemasOf(model)) node(schemaId(schema))
    for (const { object, requires, kind } of dependencies(model)) {
      Graph.addEdge(result, node(object), node(requires), kind)
    }
    for (const domain of model.domains ?? []) {
      const owner = id("domain", domain)
      for (const { name } of domain.checks) {
        const child = node({ kind: "constraint", schema: owner.schema, domain: domain.name, name })
        Graph.addEdge(result, child, node(owner), "owner")
      }
    }
    const relations = new Map([...model.tables, ...model.views ?? []].map((item) => [
      objectKey(item.schemaName, item.name), id(item.kind, item)
    ]))
    for (const table of model.tables) {
      const owner = id("table", table)
      for (const option of table.options) {
        const child = node({
          kind: option.kind === "index" ? "index" : "constraint",
          schema: owner.schema,
          table: table.name,
          name: optionName(table, option)
        })
        Graph.addEdge(result, child, node(owner), "owner")
        if (option.kind === "foreignKey") {
          const reference = option.references()
          const key = objectKey(reference.schemaName, reference.tableName)
          Graph.addEdge(result, child, node(relations.get(key) ?? missing(key, "relation")), "foreignKey")
        }
      }
    }
  })
