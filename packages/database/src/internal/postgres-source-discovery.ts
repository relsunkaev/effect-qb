import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import { glob } from "tinyglobby"
import type { CallExpression, Expression, ParseResult, Program, StaticImport } from "oxc-parser"
import { isMember, isStandardModule, parseSchemaSource, unwrapChain, walkSource } from "./schema-source.js"

import {
  fromDiscoveredValues,
  isEnumDefinition,
  isDomainDefinition,
  isViewDefinition,
  toViewModel,
  toTableModel,
  isSequenceDefinition,
  isTableDefinition,
  tableKey,
  type SchemaModel
} from "effect-qb/postgres/metadata"
import { objectKey as sourceIdentityKey } from "./postgres-identifier.js"
import { filterDiscoveredSourceSchema } from "./postgres-source-filter.js"
import type { EffectDbConfig, LoadedPostgresConfig } from "./postgres-config.js"
import { runNodePlatform } from "./node-platform.js"

type DiscoveryImportInfo = {
  readonly postgresNamespaceAliases: Set<string>
  readonly standardNamespaceAliases: Set<string>
  readonly tableAliases: Set<string>
  readonly constructors: Map<string, "domain" | "sequence" | "View">
  readonly schemaAliases: Set<string>
  readonly schemaNamespaceAliases: Set<string>
}

type CatalogConstructor = "domain" | "sequence" | "view"
type DeclarationKind<Kind extends string> = {
  [K in Kind]: { readonly kind: `${K}Factory` } | {
    readonly kind: `${K}Schema`
    readonly schemaBuilderIdentifier: string
  }
}[Kind]

type InferredDeclarationKind = DeclarationKind<CatalogConstructor | "table" | "enum">

export type SourceDeclaration = (InferredDeclarationKind | { readonly kind: "tableClass" }) & {
  readonly filePath: string
  readonly identifier: string
  readonly start: number
  readonly end: number
}

export interface DiscoveredSourceSchema {
  readonly declarations: readonly SourceDeclaration[]
  readonly bindings: readonly SourceBinding[]
  readonly model: SchemaModel
}

export interface SourceBinding {
  readonly declaration: SourceDeclaration
  readonly value: unknown
  readonly key: string
  readonly kind: "table" | "enum" | CatalogConstructor
}

const DEFAULT_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs"
])

const isPostgresModule = (value: string): boolean =>
  value === "effect-qb/postgres" || value === "#postgres" || value.endsWith("/postgres")

const unwrapPipeRoot = (expression: Expression): Expression => {
  let current = unwrapChain(expression)
  while (current.type === "CallExpression" && isMember(current.callee) && current.callee.property.name === "pipe") {
    current = unwrapChain(current.callee.object)
  }
  return current
}

const isNamespaceMember = (owner: Expression, member: string, namespaces: ReadonlySet<string>): boolean =>
  isMember(owner) && owner.property.name === member && owner.object.type === "Identifier" && namespaces.has(owner.object.name)

const isSchemaCall = (expression: Expression, imports: DiscoveryImportInfo): boolean => {
  const root = unwrapPipeRoot(expression)
  if (root.type !== "CallExpression") return false
  const target = root.callee
  if (target.type === "Identifier") return imports.schemaAliases.has(target.name)
  if (!isMember(target)) return false
  if (target.property.name === "schema") return isNamespaceMember(target, "schema", imports.postgresNamespaceAliases)
  return target.property.name === "make" && (
    target.object.type === "Identifier" ? imports.schemaNamespaceAliases.has(target.object.name)
      : isNamespaceMember(target.object, "Schema", imports.postgresNamespaceAliases)
  )
}

const isTable = (owner: Expression, imports: DiscoveryImportInfo): boolean =>
  owner.type === "Identifier" ? imports.tableAliases.has(owner.name)
    : isNamespaceMember(owner, "Table", imports.standardNamespaceAliases)

const isTableClass = (expression: Expression, imports: DiscoveryImportInfo): boolean => {
  const root = unwrapChain(expression)
  if (root.type !== "CallExpression" || root.callee.type !== "CallExpression") return false
  const target = root.callee.callee
  return isMember(target) && target.property.name === "Class" && isTable(target.object, imports)
}

const declarationKind = (
  expression: CallExpression,
  imports: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): InferredDeclarationKind | undefined => {
  const root = unwrapPipeRoot(expression)
  if (root.type !== "CallExpression") return undefined
  const target = root.callee
  if (target.type === "Identifier") {
    const kind = imports.constructors.get(target.name)
    return kind === "domain" || kind === "sequence" ? { kind: `${kind}Factory` } : undefined
  }
  if (!isMember(target)) return undefined
  const { object: owner, property: { name: member } } = target
  // A piped enum can build another declaration. Visit its arguments before deciding.
  if (member === "enum" && root !== expression) return undefined
  if (member === "make" && isTable(owner, imports)) return { kind: "tableFactory" }
  if (member === "make" || member === "fromSql") {
    if (owner.type === "Identifier" ? imports.constructors.get(owner.name) === "View"
      : isNamespaceMember(owner, "View", imports.postgresNamespaceAliases)) {
      return { kind: "viewFactory" }
    }
  }
  if (member !== "table" && member !== "enum" && member !== "domain" && member !== "sequence" && member !== "view") {
    return undefined
  }
  if (owner.type === "Identifier" && schemaBuilders.has(owner.name)) {
    return { kind: `${member}Schema`, schemaBuilderIdentifier: owner.name }
  }
  if (isSchemaCall(owner, imports) ||
      (member !== "table" && owner.type === "Identifier" && imports.postgresNamespaceAliases.has(owner.name))) {
    return { kind: `${member}Factory` }
  }
}

const inferWrappedDeclarationKind = (
  expression: Expression,
  imports: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): InferredDeclarationKind | undefined => {
  const matches: InferredDeclarationKind[] = []
  walkSource(expression, (node) => {
    if (node.type !== "CallExpression") return
    const match = declarationKind(node, imports, schemaBuilders)
    if (match) {
      matches.push(match)
      return false
    }
  })
  return matches.length === 1 ? matches[0] : undefined
}

const validateNestedDiscoveryStatements = (
  program: Program,
  filePath: string,
  imports: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): void => {
  const check = (expression: Expression) => {
    walkSource(expression, (node) => {
      if (node.type === "CallExpression" && (
        declarationKind(node, imports, schemaBuilders) || isSchemaCall(node, imports) || isTableClass(node, imports)
      )) {
        throw new Error(`Nested schema declarations are not supported in '${filePath}'`)
      }
    })
  }
  for (const statement of program.body) {
    const root = unwrapExport(statement)
    if (!root) continue
    walkSource(root, (node) => {
      if (node === root) return
      if (node.type === "VariableDeclaration") {
        for (const declaration of node.declarations) if (declaration.init) check(declaration.init)
      } else if (node.type === "ClassDeclaration" && node.superClass) {
        check(node.superClass)
      }
    })
  }
}

const collectImportInfo = (statements: readonly StaticImport[]): DiscoveryImportInfo | undefined => {
  const imports: DiscoveryImportInfo = {
    postgresNamespaceAliases: new Set(),
    standardNamespaceAliases: new Set(),
    tableAliases: new Set(),
    constructors: new Map(),
    schemaAliases: new Set(),
    schemaNamespaceAliases: new Set()
  }
  let found = false
  for (const { moduleRequest, entries } of statements) {
    const module = moduleRequest.value
    const postgres = isPostgresModule(module)
    if (!postgres && !isStandardModule(module)) continue
    found = true
    for (const { importName, localName } of entries) {
      const local = localName.value
      if (importName.kind === "NamespaceObject") {
        if (postgres) imports.postgresNamespaceAliases.add(local)
        else imports.standardNamespaceAliases.add(local)
      }
      const imported = importName.name
      if (postgres && (imported === "domain" || imported === "sequence" || imported === "View")) {
        imports.constructors.set(local, imported)
      } else if (!postgres && imported === "Table") {
        imports.tableAliases.add(local)
      } else if (postgres && imported === "schema") {
        imports.schemaAliases.add(local)
      } else if (postgres && imported === "Schema") {
        imports.schemaNamespaceAliases.add(local)
      }
    }
  }
  return found ? imports : undefined
}

const unwrapExport = (statement: Program["body"][number]) =>
  statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
    ? statement.declaration : statement

const discoverInFile = (filePath: string, file: ParseResult): readonly SourceDeclaration[] => {
  // Skip the tree walk for unrelated modules.
  const imports = collectImportInfo(file.module.staticImports)
  if (!imports) return []
  const program = file.program
  const schemaBuilders = new Set<string>()
  const declarations: SourceDeclaration[] = []
  for (const statement of program.body) {
    const node = unwrapExport(statement)
    // Keep the outer statement's span so pull also replaces the export prefix.
    const { start, end } = statement
    if (node?.type === "VariableDeclaration" && node.declarations.length === 1) {
      const { id, init } = node.declarations[0]!
      if (id.type !== "Identifier" || !init) continue
      if (isSchemaCall(init, imports)) {
        schemaBuilders.add(id.name)
        continue
      }
      const inferred = inferWrappedDeclarationKind(init, imports, schemaBuilders)
      if (inferred) declarations.push({ ...inferred, filePath, identifier: id.name, start, end })
    } else if (node?.type === "ClassDeclaration" && node.id && node.superClass && isTableClass(node.superClass, imports)) {
      declarations.push({ kind: "tableClass", filePath, identifier: node.id.name, start, end })
    }
  }
  validateNestedDiscoveryStatements(program, filePath, imports, schemaBuilders)
  return declarations
}

const createTemporaryExportModuleEffect = (
  filePath: string,
  names: readonly string[]
): Effect.Effect<{ path: string; exportName: string }, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const extension = paths.extname(filePath) || ".ts"
    const uuid = globalThis.crypto.randomUUID()
    const tempPath = paths.join(
      paths.dirname(filePath),
      `.__effect_qb_discovery_${paths.basename(filePath, extension)}_${uuid}${extension}`
    )
    const contents = yield* fs.readFileString(filePath)
    // Leave existing default exports untouched. A tuple also permits keys like __proto__.
    const exportName = `__effect_qb_${uuid.replaceAll("-", "")}`
    yield* fs.writeFileString(tempPath, `${contents}\nexport const ${exportName} = [${names.join(", ")}]\n`)
    return { path: tempPath, exportName }
  })

const importDiscoveredValuesEffect = (
  declarations: readonly SourceDeclaration[]
): Effect.Effect<ReadonlyArray<unknown>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const byFile = new Map<string, string[]>()
    for (const declaration of declarations) {
      const names = byFile.get(declaration.filePath) ?? []
      names.push(declaration.identifier)
      byFile.set(declaration.filePath, names)
    }
    const values: unknown[] = []
    for (const [filePath, names] of byFile) {
      const { path: tempPath, exportName } = yield* createTemporaryExportModuleEffect(filePath, names)
      const imported = yield* Effect.flatMap(paths.toFileUrl(tempPath), (url) =>
        Effect.tryPromise({
          try: () => import(url.href),
          catch: (cause) => cause instanceof Error ? cause : new Error(String(cause))
        })).pipe(
          Effect.ensuring(Effect.ignore(fs.remove(tempPath, { force: true })))
        )
      const exportedValues: unknown = imported[exportName]
      if (!Array.isArray(exportedValues) || exportedValues.length !== names.length) {
        return yield* Effect.fail(new Error(`Cannot read schema declarations in '${filePath}'`))
      }
      values.push(...exportedValues)
    }
    return values
  })

const scanPatternEffect = (
  cwd: string,
  pattern: string
): Effect.Effect<ReadonlyArray<string>, unknown, Path.Path> =>
  Effect.gen(function*() {
    const paths = yield* Path.Path
    const matches: string[] = []
    for (const match of yield* Effect.tryPromise({
      try: () => glob(pattern, {
        cwd,
        absolute: true,
        dot: true,
        followSymbolicLinks: true
      }),
      catch: (cause) => cause instanceof Error ? cause : new Error(String(cause))
    })) {
      if (!paths.basename(match).startsWith(".__effect_qb_discovery_") && DEFAULT_SOURCE_EXTENSIONS.has(paths.extname(match))) {
        matches.push(paths.resolve(match))
      }
    }
    return matches
  })

export const discoverSourceSchemaEffect = (
  cwd: string,
  source: {
    readonly include: readonly string[]
    readonly exclude?: readonly string[]
  }
): Effect.Effect<DiscoveredSourceSchema, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const included = new Set<string>()
    for (const pattern of source.include) {
      for (const match of yield* scanPatternEffect(cwd, pattern)) {
        included.add(match)
      }
    }
    const excluded = new Set<string>()
    for (const pattern of source.exclude ?? []) {
      for (const match of yield* scanPatternEffect(cwd, pattern)) {
        excluded.add(match)
      }
    }
    const declarations: SourceDeclaration[] = []
    for (const filePath of [...included].filter((file) => !excluded.has(file)).sort()) {
      const contents = yield* fs.readFileString(filePath)
      const file = yield* parseSchemaSource(filePath, contents)
      declarations.push(...discoverInFile(filePath, file))
    }
    const duplicateKeys = new Set<string>()
    for (const declaration of declarations) {
      const key = `${declaration.filePath}:${declaration.identifier}`
      if (duplicateKeys.has(key)) {
        return yield* Effect.fail(new Error(
          `Duplicate discovered declaration '${declaration.identifier}' in '${paths.relative(cwd, declaration.filePath)}'`
        ))
      }
      duplicateKeys.add(key)
    }
    const values = yield* importDiscoveredValuesEffect(declarations)
    const bindings: SourceBinding[] = []
    const seenKeys = new Map<string, SourceDeclaration>()
    for (const [index, value] of values.entries()) {
      const declaration = declarations[index]
      if (declaration === undefined) {
        continue
      }
      const object = isTableDefinition(value) ? toTableModel(value)
        : isViewDefinition(value) ? toViewModel(value)
        : isDomainDefinition(value) ? { kind: "domain" as const, ...value }
        : isSequenceDefinition(value) ? { kind: "sequence" as const, ...value }
        : isEnumDefinition(value) ? { kind: "enum" as const, ...value }
        : undefined
      if (object !== undefined) {
        const key = sourceIdentityKey(object.schemaName, object.name)
        const existing = seenKeys.get(key)
        if (existing) {
          return yield* Effect.fail(new Error(
            `Duplicate discovered ${object.kind} identity '${tableKey(object.schemaName, object.name)}' in '${paths.relative(cwd, existing.filePath)}' and '${paths.relative(cwd, declaration.filePath)}'. Rename one object or manage it outside schema discovery.`
          ))
        }
        seenKeys.set(key, declaration)
        bindings.push({
          declaration,
          value,
          key,
          kind: object.kind
        })
      }
    }
    return {
      declarations,
      bindings,
      model: fromDiscoveredValues(values)
    }
  })

export const discoverSourceSchema = (
  cwd: string,
  source: {
    readonly include: readonly string[]
    readonly exclude?: readonly string[]
  }
): Promise<DiscoveredSourceSchema> =>
  runNodePlatform(discoverSourceSchemaEffect(cwd, source))

export const discoverConfiguredSource = (cwd: string, config: EffectDbConfig) =>
  Effect.map(discoverSourceSchemaEffect(cwd, config.source), (discovered) =>
    filterDiscoveredSourceSchema(discovered, config.filter))

export const sourceModel = ({ cwd, config }: LoadedPostgresConfig) =>
  Effect.map(discoverConfiguredSource(cwd, config), (discovered) => discovered.model)
