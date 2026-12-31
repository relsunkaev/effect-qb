import type { FilterConfig } from "./postgres-config.js"
import type { DiscoveredSourceSchema } from "./postgres-source-discovery.js"
import { dependencies } from "./postgres-catalog-graph.js"
import { identity, type CatalogModel } from "./postgres-catalog-model.js"
import { objectKey } from "./postgres-identifier.js"

type Named = { readonly name: string; readonly schemaName?: string }

/** The same selection applies to discovered declarations and offline catalog snapshots. */
export const filterSchemaModel = (model: CatalogModel, filter?: FilterConfig): CatalogModel => {
  const schemas = new Set(filter?.schemas)
  const names = new Set(filter?.tables)
  if (!schemas.size && !names.size) return model
  const inSchema = (item: Named) => !schemas.size || schemas.has(item.schemaName ?? "public")
  const selected = (item: Named) => inSchema(item) && (!names.size || names.has(item.name))
  const tables = model.tables.filter(selected)
  const views = model.views?.filter(selected)
  const keep = new Set<string>()
  const retain = (item: Named & { readonly kind: "enum" | "domain" | "table" | "sequence" | "view" }) =>
    keep.add(identity({ kind: item.kind, schema: item.schemaName ?? "public", name: item.name }))
  for (const item of [...tables, ...views ?? [], ...(model.sequences ?? []).filter(selected)]) retain(item)
  if (!names.size) {
    for (const item of [...model.enums, ...model.domains ?? []]) if (inSchema(item)) retain(item)
  }
  // Include referenced types and sequences transitively, but never turn an external relation into a managed table.
  const prerequisites = new Map<string, string[]>()
  for (const edge of dependencies(model)) {
    if (edge.kind !== "type" && edge.kind !== "sequence") continue
    const owner = identity(edge.object)
    const next = prerequisites.get(owner) ?? []
    next.push(identity(edge.requires))
    prerequisites.set(owner, next)
  }
  for (const owner of keep) for (const key of prerequisites.get(owner) ?? []) keep.add(key)
  const retained = (item: Named & { readonly kind: "enum" | "domain" | "sequence" }) =>
    keep.has(identity({ kind: item.kind, schema: item.schemaName ?? "public", name: item.name }))
  return {
    dialect: "postgres", tables, enums: model.enums.filter(retained),
    ...(model.textFunctionOverloads ? { textFunctionOverloads: model.textFunctionOverloads } : {}),
    ...(model.visibleOperatorClasses ? { visibleOperatorClasses: model.visibleOperatorClasses } : {}),
    ...(model.extensions ? { extensions: model.extensions } : {}),
    ...(model.schemas && !names.size ? { schemas: model.schemas.filter((schema) => schemas.has(schema)) } : {}),
    ...(views ? { views } : {}),
    ...(model.domains ? { domains: model.domains.filter(retained) } : {}),
    ...(model.sequences ? { sequences: model.sequences.filter(retained) } : {})
  }
}

export const filterDiscoveredSourceSchema = (
  discovered: DiscoveredSourceSchema,
  filter?: FilterConfig
): DiscoveredSourceSchema => {
  const model = filterSchemaModel(discovered.model, filter)
  if (model === discovered.model) return discovered
  const keys = new Set([...model.tables, ...model.enums, ...model.domains ?? [], ...model.views ?? [], ...model.sequences ?? []]
    .map((item) => objectKey(item.schemaName, item.name)))
  const bindings = discovered.bindings.filter((binding) => keys.has(binding.key))
  const declarations = new Set(bindings.map((binding) => binding.declaration))
  return { model, bindings, declarations: discovered.declarations.filter((item) => declarations.has(item)) }
}
