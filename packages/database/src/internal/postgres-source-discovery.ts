import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import { glob } from "tinyglobby"
import ts from "typescript"

import {
  enumKey,
  fromDiscoveredValues,
  isEnumDefinition,
  isDomainDefinition,
  isViewDefinition,
  toViewModel,
  isSequenceDefinition,
  isTableDefinition,
  tableKey,
  type SchemaModel
} from "effect-qb/postgres/metadata"
import { runNodePlatform } from "./node-platform.js"

type DiscoveryImportInfo = {
  readonly postgresModules: Set<string>
  readonly postgresNamespaceAliases: Set<string>
  readonly standardModules: Set<string>
  readonly standardNamespaceAliases: Set<string>
  readonly tableAliases: Set<string>
  readonly constructors: Map<string, "domain" | "sequence" | "View">
  readonly schemaAliases: Set<string>
  readonly schemaNamespaceAliases: Set<string>
}

type CatalogConstructor = "domain" | "sequence" | "view"
type CatalogDeclaration = {
  [K in CatalogConstructor]: { readonly kind: `${K}Factory` } | {
    readonly kind: `${K}Schema`
    readonly schemaBuilderIdentifier: string
  }
}[CatalogConstructor]

export type SourceDeclaration =
  | (CatalogDeclaration & {
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
    })
  | {
      readonly kind: "tableFactory"
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: "tableSchema"
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
      readonly schemaBuilderIdentifier: string
    }
  | {
      readonly kind: "tableClass"
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: "enumFactory"
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
    }
  | {
      readonly kind: "enumSchema"
      readonly filePath: string
      readonly identifier: string
      readonly start: number
      readonly end: number
      readonly schemaBuilderIdentifier: string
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

const sourceIdentityKey = (schemaName: string | undefined, name: string): string =>
  JSON.stringify([schemaName ?? "public", name])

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

const isStandardModule = (value: string): boolean =>
  value === "effect-qb" || value === "#standard"

const unwrapPipeRoot = (expression: ts.Expression): ts.Expression => {
  let current = expression
  while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression) && current.expression.name.text === "pipe") {
    current = current.expression.expression
  }
  return current
}

const isSchemaCall = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo
): boolean => {
  const root = unwrapPipeRoot(expression)
  if (!ts.isCallExpression(root)) {
    return false
  }
  if (ts.isIdentifier(root.expression)) {
    return importInfo.schemaAliases.has(root.expression.text)
  }
  if (!ts.isPropertyAccessExpression(root.expression)) {
    return false
  }
  const target = root.expression
  if (target.name.text === "schema") {
    return ts.isIdentifier(target.expression)
      && importInfo.postgresNamespaceAliases.has(target.expression.text)
  }
  if (target.name.text === "make") {
    if (ts.isIdentifier(target.expression)) {
      return importInfo.schemaNamespaceAliases.has(target.expression.text)
    }
    return ts.isPropertyAccessExpression(target.expression)
      && ts.isIdentifier(target.expression.expression)
      && importInfo.postgresNamespaceAliases.has(target.expression.expression.text)
      && target.expression.name.text === "Schema"
  }
  return false
}

const isTableMakeRoot = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo
): boolean => {
  const root = unwrapPipeRoot(expression)
  if (!ts.isCallExpression(root) || !ts.isPropertyAccessExpression(root.expression)) {
    return false
  }
  const target = root.expression
  if (target.name.text === "table") return isSchemaCall(target.expression, importInfo)
  if (target.name.text !== "make") {
    return false
  }
  if (ts.isIdentifier(target.expression)) {
    return importInfo.tableAliases.has(target.expression.text)
  }
  return ts.isPropertyAccessExpression(target.expression)
    && ts.isIdentifier(target.expression.expression)
    && importInfo.standardNamespaceAliases.has(target.expression.expression.text)
    && target.expression.name.text === "Table"
}

const isSchemaTableRoot = (
  expression: ts.Expression,
  schemaBuilders: Set<string>
): string | undefined => {
  const root = unwrapPipeRoot(expression)
  if (!ts.isCallExpression(root) || !ts.isPropertyAccessExpression(root.expression)) {
    return undefined
  }
  const target = root.expression
  if (target.name.text !== "table" || !ts.isIdentifier(target.expression)) {
    return undefined
  }
  return schemaBuilders.has(target.expression.text)
    ? target.expression.text
    : undefined
}

const isEnumFactoryRoot = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo
): boolean => {
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) {
    return false
  }
  const target = expression.expression
  if (target.name.text !== "enum") {
    return false
  }
  if (isSchemaCall(target.expression, importInfo)) {
    return true
  }
  return ts.isIdentifier(target.expression)
    && importInfo.postgresNamespaceAliases.has(target.expression.text)
}

const isSchemaEnumRoot = (
  expression: ts.Expression,
  schemaBuilders: Set<string>
): string | undefined => {
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) {
    return undefined
  }
  const target = expression.expression
  if (target.name.text !== "enum" || !ts.isIdentifier(target.expression)) {
    return undefined
  }
  return schemaBuilders.has(target.expression.text)
    ? target.expression.text
    : undefined
}

const isTableClass = (
  declaration: ts.ClassDeclaration,
  importInfo: DiscoveryImportInfo
): boolean => {
  const heritage = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
  const type = heritage?.types[0]
  if (type === undefined) {
    return false
  }
  let expression: ts.Expression = type.expression
  if (ts.isCallExpression(expression)) {
    expression = expression.expression
  }
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) {
    return false
  }
  const target = expression.expression
  if (target.name.text !== "Class") {
    return false
  }
  if (ts.isIdentifier(target.expression)) {
    return importInfo.tableAliases.has(target.expression.text)
  }
  return ts.isPropertyAccessExpression(target.expression)
    && ts.isIdentifier(target.expression.expression)
    && importInfo.standardNamespaceAliases.has(target.expression.expression.text)
    && target.expression.name.text === "Table"
}

const isTableClassReference = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo
): boolean => {
  let current: ts.Expression = expression
  if (ts.isCallExpression(current)) {
    current = current.expression
  }
  if (!ts.isCallExpression(current) || !ts.isPropertyAccessExpression(current.expression)) {
    return false
  }
  const target = current.expression
  if (target.name.text !== "Class") {
    return false
  }
  if (ts.isIdentifier(target.expression)) {
    return importInfo.tableAliases.has(target.expression.text)
  }
  return ts.isPropertyAccessExpression(target.expression)
    && ts.isIdentifier(target.expression.expression)
    && importInfo.standardNamespaceAliases.has(target.expression.expression.text)
    && target.expression.name.text === "Table"
}

const catalogDeclaration = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): CatalogDeclaration | undefined => {
  const root = unwrapPipeRoot(expression)
  if (!ts.isCallExpression(root)) return undefined
  const target = root.expression
  if (ts.isIdentifier(target)) {
    const kind = importInfo.constructors.get(target.text)
    return kind === "domain" || kind === "sequence" ? { kind: `${kind}Factory` } : undefined
  }
  if (!ts.isPropertyAccessExpression(target)) return undefined
  const owner = target.expression
  const member = target.name.text
  if (member === "make" || member === "fromSql") {
    if (ts.isIdentifier(owner) && importInfo.constructors.get(owner.text) === "View") {
      return { kind: "viewFactory" }
    }
    if (ts.isPropertyAccessExpression(owner) && owner.name.text === "View" &&
      ts.isIdentifier(owner.expression) && importInfo.postgresNamespaceAliases.has(owner.expression.text)) {
      return { kind: "viewFactory" }
    }
  }
  if (member !== "domain" && member !== "sequence" && member !== "view") return undefined
  if (ts.isIdentifier(owner) && schemaBuilders.has(owner.text)) {
    return { kind: `${member}Schema`, schemaBuilderIdentifier: owner.text }
  }
  return isSchemaCall(owner, importInfo) ||
    (ts.isIdentifier(owner) && importInfo.postgresNamespaceAliases.has(owner.text))
    ? { kind: `${member}Factory` } : undefined
}

type InferredDeclarationKind =
  | CatalogDeclaration
  | Pick<Extract<SourceDeclaration, { readonly kind: "tableFactory" }>, "kind">
  | Pick<Extract<SourceDeclaration, { readonly kind: "tableSchema" }>, "kind" | "schemaBuilderIdentifier">
  | Pick<Extract<SourceDeclaration, { readonly kind: "enumFactory" }>, "kind">
  | Pick<Extract<SourceDeclaration, { readonly kind: "enumSchema" }>, "kind" | "schemaBuilderIdentifier">

const inferWrappedDeclarationKind = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): InferredDeclarationKind | undefined => {
  const matches: InferredDeclarationKind[] = []
  const visit = (node: ts.Node): void => {
    if (!ts.isExpression(node)) {
      ts.forEachChild(node, visit)
      return
    }
    const catalog = catalogDeclaration(node, importInfo, schemaBuilders)
    if (catalog !== undefined) {
      matches.push(catalog)
      return
    }
    if (isTableMakeRoot(node, importInfo)) {
      matches.push({ kind: "tableFactory" })
      return
    }
    const tableSchemaBuilderIdentifier = isSchemaTableRoot(node, new Set(schemaBuilders))
    if (tableSchemaBuilderIdentifier !== undefined) {
      matches.push({
        kind: "tableSchema",
        schemaBuilderIdentifier: tableSchemaBuilderIdentifier
      })
      return
    }
    if (isEnumFactoryRoot(node, importInfo)) {
      matches.push({ kind: "enumFactory" })
      return
    }
    const enumSchemaBuilderIdentifier = isSchemaEnumRoot(node, new Set(schemaBuilders))
    if (enumSchemaBuilderIdentifier !== undefined) {
      matches.push({
        kind: "enumSchema",
        schemaBuilderIdentifier: enumSchemaBuilderIdentifier
      })
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return matches.length === 1
    ? matches[0]
    : undefined
}

const expressionContainsDiscoveryConstruct = (
  expression: ts.Expression,
  importInfo: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): boolean => {
  let found = false
  const knownSchemaBuilders = new Set(schemaBuilders)
  const visit = (node: ts.Node): void => {
    if (found) {
      return
    }
    if (ts.isExpression(node) && (
      catalogDeclaration(node, importInfo, schemaBuilders) !== undefined ||
      isSchemaCall(node, importInfo) ||
      isTableMakeRoot(node, importInfo) ||
      isEnumFactoryRoot(node, importInfo) ||
      isTableClassReference(node, importInfo) ||
      isSchemaTableRoot(node, knownSchemaBuilders) !== undefined ||
      isSchemaEnumRoot(node, knownSchemaBuilders) !== undefined
    )) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return found
}

const statementContainsDiscoveryConstruct = (
  statement: ts.Statement,
  importInfo: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): boolean => {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.some((declaration) =>
      declaration.initializer !== undefined
      && expressionContainsDiscoveryConstruct(declaration.initializer, importInfo, schemaBuilders)
    )
  }
  if (ts.isClassDeclaration(statement)) {
    return statement.heritageClauses?.some((clause) =>
      clause.types.some((type) => expressionContainsDiscoveryConstruct(type.expression, importInfo, schemaBuilders))
    ) ?? false
  }
  return false
}

const validateNestedDiscoveryStatements = (
  sourceFile: ts.SourceFile,
  filePath: string,
  importInfo: DiscoveryImportInfo,
  schemaBuilders: ReadonlySet<string>
): void => {
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableStatement(node) || ts.isClassDeclaration(node))
      && statementContainsDiscoveryConstruct(node, importInfo, schemaBuilders)
    ) {
      throw new Error(`Nested schema declarations are not supported in '${filePath}'`)
    }
    ts.forEachChild(node, visit)
  }
  for (const statement of sourceFile.statements) {
    ts.forEachChild(statement, visit)
  }
}

const collectImportInfo = (sourceFile: ts.SourceFile): DiscoveryImportInfo => {
  const postgresModules = new Set<string>()
  const postgresNamespaceAliases = new Set<string>()
  const standardModules = new Set<string>()
  const standardNamespaceAliases = new Set<string>()
  const tableAliases = new Set<string>()
  const constructors = new Map<string, "domain" | "sequence" | "View">()
  const schemaAliases = new Set<string>()
  const schemaNamespaceAliases = new Set<string>()
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause === undefined) {
      continue
    }
    const moduleSpecifier = ts.isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : undefined
    if (moduleSpecifier === undefined || (!isPostgresModule(moduleSpecifier) && !isStandardModule(moduleSpecifier))) {
      continue
    }
    const postgresModule = isPostgresModule(moduleSpecifier)
    if (postgresModule) {
      postgresModules.add(moduleSpecifier)
    } else {
      standardModules.add(moduleSpecifier)
    }
    const bindings = statement.importClause.namedBindings
    if (bindings === undefined) {
      continue
    }
    if (ts.isNamespaceImport(bindings)) {
      if (postgresModule) {
        postgresNamespaceAliases.add(bindings.name.text)
      } else {
        standardNamespaceAliases.add(bindings.name.text)
      }
      continue
    }
    for (const element of bindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text
      if (postgresModule && (imported === "domain" || imported === "sequence" || imported === "View")) {
        constructors.set(element.name.text, imported)
      } else if (!postgresModule && imported === "Table") {
        tableAliases.add(element.name.text)
      } else if (postgresModule && imported === "schema") {
        schemaAliases.add(element.name.text)
      } else if (postgresModule && imported === "Schema") {
        schemaNamespaceAliases.add(element.name.text)
      }
    }
  }
  return {
    postgresModules,
    postgresNamespaceAliases,
    standardModules,
    standardNamespaceAliases,
    tableAliases,
    constructors,
    schemaAliases,
    schemaNamespaceAliases
  }
}

const discoverInFile = (
  filePath: string,
  contents: string
): readonly SourceDeclaration[] => {
  const sourceFile = ts.createSourceFile(filePath, contents, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const importInfo = collectImportInfo(sourceFile)
  if (
    importInfo.postgresModules.size === 0
    && importInfo.postgresNamespaceAliases.size === 0
    && importInfo.standardModules.size === 0
    && importInfo.standardNamespaceAliases.size === 0
    && importInfo.tableAliases.size === 0
    && importInfo.schemaAliases.size === 0
    && importInfo.schemaNamespaceAliases.size === 0
  ) {
    return []
  }
  const schemaBuilders = new Set<string>()
  const declarations: SourceDeclaration[] = []
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      if (statement.declarationList.declarations.length !== 1) {
        continue
      }
      const declaration = statement.declarationList.declarations[0]!
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) {
        continue
      }
      const identifier = declaration.name.text
      if (isSchemaCall(declaration.initializer, importInfo)) {
        schemaBuilders.add(identifier)
        continue
      }
      if (isTableMakeRoot(declaration.initializer, importInfo)) {
        declarations.push({
          kind: "tableFactory",
          filePath,
          identifier,
          start: statement.getStart(sourceFile),
          end: statement.getEnd(),
        })
        continue
      }
      const schemaBuilderIdentifier = isSchemaTableRoot(declaration.initializer, schemaBuilders)
      if (schemaBuilderIdentifier !== undefined) {
        declarations.push({
          kind: "tableSchema",
          filePath,
          identifier,
          start: statement.getStart(sourceFile),
          end: statement.getEnd(),
          schemaBuilderIdentifier
        })
        continue
      }
      if (isEnumFactoryRoot(declaration.initializer, importInfo)) {
        declarations.push({
          kind: "enumFactory",
          filePath,
          identifier,
          start: statement.getStart(sourceFile),
          end: statement.getEnd()
        })
        continue
      }
      const enumSchemaBuilderIdentifier = isSchemaEnumRoot(declaration.initializer, schemaBuilders)
      if (enumSchemaBuilderIdentifier !== undefined) {
        declarations.push({
          kind: "enumSchema",
          filePath,
          identifier,
          start: statement.getStart(sourceFile),
          end: statement.getEnd(),
          schemaBuilderIdentifier: enumSchemaBuilderIdentifier
        })
        continue
      }
      if (expressionContainsDiscoveryConstruct(declaration.initializer, importInfo, schemaBuilders)) {
        const inferred = inferWrappedDeclarationKind(declaration.initializer, importInfo, schemaBuilders)
        if (inferred !== undefined) {
          declarations.push({
            ...inferred,
            filePath,
            identifier,
            start: statement.getStart(sourceFile),
            end: statement.getEnd()
          } as SourceDeclaration)
        }
      }
      continue
    }
    if (ts.isClassDeclaration(statement)) {
      if (statement.name && isTableClass(statement, importInfo)) {
        declarations.push({
          kind: "tableClass",
          filePath,
          identifier: statement.name.text,
          start: statement.getStart(sourceFile),
          end: statement.getEnd()
        })
        continue
      }
    }
  }
  validateNestedDiscoveryStatements(sourceFile, filePath, importInfo, schemaBuilders)
  return declarations
}

const createTemporaryExportModuleEffect = (
  filePath: string,
  names: readonly string[]
): Effect.Effect<string, unknown, FileSystem.FileSystem | Path.Path> =>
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
    yield* fs.writeFileString(
      tempPath,
      `${contents}\nconst __effect_qb_discovery_exports = { ${names.join(", ")} }\nexport default __effect_qb_discovery_exports\n`
    )
    return tempPath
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
      const tempPath = yield* createTemporaryExportModuleEffect(filePath, [...new Set(names)])
      const imported = yield* Effect.flatMap(paths.toFileUrl(tempPath), (url) =>
        Effect.tryPromise({
          try: () => import(url.href),
          catch: (cause) => cause instanceof Error ? cause : new Error(String(cause))
        })).pipe(
          Effect.ensuring(Effect.ignore(fs.remove(tempPath, { force: true })))
        )
      const exportedValues = imported.default as Record<string, unknown> | undefined
      for (const name of names) {
        values.push(exportedValues?.[name])
      }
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
      if (DEFAULT_SOURCE_EXTENSIONS.has(paths.extname(match))) {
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
      declarations.push(...discoverInFile(filePath, contents))
    }
    const duplicateKeys = new Map<string, string>()
    for (const declaration of declarations) {
      const key = `${declaration.filePath}:${declaration.identifier}`
      if (duplicateKeys.has(key)) {
        return yield* Effect.fail(new Error(
          `Duplicate discovered declaration '${declaration.identifier}' in '${paths.relative(cwd, declaration.filePath)}'`
        ))
      }
      duplicateKeys.set(key, key)
    }
    const values = yield* importDiscoveredValuesEffect(declarations)
    const model = fromDiscoveredValues(values)
    let tableIndex = 0
    const bindings: SourceBinding[] = []
    const seenKeys = new Map<string, SourceDeclaration>()
    for (const [index, value] of values.entries()) {
      const declaration = declarations[index]
      if (declaration === undefined) {
        continue
      }
      if (isTableDefinition(value)) {
        // Bind pull edits by the same physical name used for catalog comparisons.
        const table = model.tables[tableIndex++]!
        const key = sourceIdentityKey(table.schemaName, table.name)
        const existing = seenKeys.get(key)
        if (existing) {
          return yield* Effect.fail(new Error(
            `Duplicate discovered table identity '${tableKey(table.schemaName, table.name)}' in '${paths.relative(cwd, existing.filePath)}' and '${paths.relative(cwd, declaration.filePath)}'`
          ))
        }
        seenKeys.set(key, declaration)
        bindings.push({
          declaration,
          value,
          key,
          kind: "table"
        })
        continue
      }
      const object = isViewDefinition(value)
        ? toViewModel(value)
        : isDomainDefinition(value) ? { kind: "domain" as const, ...value }
        : isSequenceDefinition(value) ? { kind: "sequence" as const, ...value }
        : isEnumDefinition(value) ? { kind: "enum" as const, ...value }
        : undefined
      if (object !== undefined) {
        const key = sourceIdentityKey(object.schemaName, object.name)
        const existing = seenKeys.get(key)
        if (existing) {
          return yield* Effect.fail(new Error(
            `Duplicate discovered ${object.kind} identity '${enumKey(object.schemaName, object.name)}' in '${paths.relative(cwd, existing.filePath)}' and '${paths.relative(cwd, declaration.filePath)}'`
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
      model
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
