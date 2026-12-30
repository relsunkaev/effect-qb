import type { BindingPattern, BindingRestElement, ExpressionStatement, ParseResult, Program, StaticImport } from "oxc-parser"
import { isMember, isStandardModule, parseSchemaSource, unwrapChain, walkSource } from "../internal/schema-source.js"
import type { FilterConfig } from "../internal/postgres-config.js"
import type { DomainModel, ViewModel, SequenceModel } from "effect-qb/postgres/metadata"
import { renderDomain } from "../internal/postgres-domain.js"
import { renderSequenceExpression as renderManagedSequence } from "../internal/postgres-sequences.js"
import { sameView, renderView } from "../internal/postgres-view.js"
import { columnType, comparableOptions, tableShapeSignature } from "../internal/postgres-table-signature.js"
import { tableDependencyGraph, cyclicComponents, dependencies, type CatalogModel } from "../internal/postgres-catalog-graph.js"
import { catalogName, countTableReferences, extractSequenceReference, inferTypeNameFromDdl, objectKey as schemaObjectKey } from "../internal/postgres-catalog-refs.js"
import * as Effect from "effect/Effect"
import * as Graph from "effect/Graph"
import * as Option from "effect/Option"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import { Datatypes } from "effect-qb/postgres"
import type { ColumnModel, EnumModel, TableModel, DdlExpressionLike, IndexKeySpec, TableOptionSpec } from "effect-qb/postgres/metadata"
import { defaultConstraintName, indexKeysOf, tryRenderDdlExpressionSql } from "../internal/postgres-schema-sql.js"
import { parseQualifiedIdentifier } from "../internal/postgres-identifier.js"
import { tableKey, renderIdentifier as renderSqlIdentifier, renderDdlExpressionSql, toEnumModel, toTableModel } from "effect-qb/postgres/metadata"
import type { DiscoveredSourceSchema, SourceBinding, SourceDeclaration } from "../internal/postgres-source-discovery.js"
import { canonicalizePostgresTypeName, inferPostgresTypeKind } from "../internal/postgres-type-utils.js"
import { runNodePath, runNodePlatform } from "../internal/node-platform.js"
import { parse, type Expr as PgSqlExpr } from "pgsql-ast-parser"

const standardImports = [
  "Table", "Column", "Cast", "Json", "PrimaryKey", "Unique", "Index", "ForeignKey", "Check"
] as const
const namespaceImports = [
  ["StdRoot", "effect-qb"], ["Pg", "effect-qb/postgres"], ["Schema", "effect/Schema"]
] as const

type StandardImport = typeof standardImports[number]
type ImportNames = Record<StandardImport | typeof namespaceImports[number][0], string>

export interface PullFileUpdate {
  readonly filePath: string
  readonly before: string
  readonly after: string
}

export interface PullPlan {
  readonly updates: readonly PullFileUpdate[]
  /** One concrete foreign-key cycle per cyclic dependency group, not every possible cycle. */
  readonly warnings?: readonly string[]
}

type RenderContext = {
  readonly imports: ImportNames
  readonly extensions: CatalogModel["extensions"]
  readonly useModule: (module: keyof typeof extensionModules) => string
  readonly bindingByKey: ReadonlyMap<string, SourceBinding>
  readonly enumKeys: ReadonlySet<string>
  readonly enumExpressionByKey?: ReadonlyMap<string, string>
  readonly sequenceExpressionByKey?: ReadonlyMap<string, string>
  readonly cyclicTableKeys?: ReadonlySet<string>
  readonly domains: ReadonlyMap<string, DomainModel>
  readonly domainExpressionByKey?: ReadonlyMap<string, string>
}

type ExpressionRenderContext = {
  readonly imports: ImportNames
  readonly columnByName: ReadonlyMap<string, ColumnModel>
  readonly enumKeys: ReadonlySet<string>
  readonly enumExpressionByKey?: ReadonlyMap<string, string>
  readonly sequenceExpressionByKey?: ReadonlyMap<string, string>
}

const isIdentifier = (value: string): boolean =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)

const indent = (value: string, spaces = 2): string =>
  value.split("\n").map((line) => `${" ".repeat(spaces)}${line}`).join("\n")

const renderStringLiteral = (value: string): string =>
  JSON.stringify(value)

const renderQualifiedDdlType = (
  schemaName: string | undefined,
  name: string
): string =>
  schemaName === undefined || schemaName === "public"
    ? renderSqlIdentifier(name)
    : `${renderSqlIdentifier(schemaName)}.${renderSqlIdentifier(name)}`

const renderPropertyKey = (value: string): string =>
  value === "__proto__" ? '["__proto__"]' : isIdentifier(value)
    ? value
    : renderStringLiteral(value)

const renderStringTuple = (values: readonly string[]): string =>
  `[${values.map(renderStringLiteral).join(", ")}]`

const chunk = <Value>(
  values: readonly Value[],
  size: number
): readonly (readonly Value[])[] => {
  if (values.length === 0) {
    return []
  }
  const chunks: Value[][] = []
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size))
  }
  return chunks
}

const renderPipeChain = (
  base: string,
  operations: readonly string[]
): string => {
  if (operations.length === 0) {
    return base
  }
  if (operations.length <= 3 && operations.every((operation) => !operation.includes("\n"))) {
    return `${base}.pipe(${operations.join(", ")})`
  }
  return chunk(operations, 20).reduce(
    (current, group) => `${current}.pipe(\n${indent(group.join(",\n"))}\n)`,
    base
  )
}

const pairUniqueBySignature = <Source, Db>(
  sourceItems: readonly Source[],
  dbItems: readonly Db[],
  sourceSignatureOf: (item: Source) => string,
  dbSignatureOf: (item: Db) => string
): readonly { readonly source: Source; readonly db: Db }[] => {
  const sourceBySignature = new Map<string, Source[]>()
  for (const item of sourceItems) {
    const signature = sourceSignatureOf(item)
    const list = sourceBySignature.get(signature) ?? []
    list.push(item)
    sourceBySignature.set(signature, list)
  }
  const dbBySignature = new Map<string, Db[]>()
  for (const item of dbItems) {
    const signature = dbSignatureOf(item)
    const list = dbBySignature.get(signature) ?? []
    list.push(item)
    dbBySignature.set(signature, list)
  }
  const pairs: Array<{ readonly source: Source; readonly db: Db }> = []
  for (const [signature, source] of sourceBySignature) {
    const db = dbBySignature.get(signature)
    if (source.length === 1 && db?.length === 1) {
      pairs.push({
        source: source[0]!,
        db: db[0]!
      })
    }
  }
  return pairs
}

type RelatedModel = DomainModel | SequenceModel | ViewModel
type PullObject = TableModel | EnumModel | RelatedModel

type PulledAddition = {
  readonly declaration: SourceDeclaration
  readonly kind: SourceBinding["kind"]
  readonly key: string
  readonly value: unknown
  readonly model: PullObject
  readonly sourceIndex: number
}

const sortTableAdditionsByDependency = (
  additions: readonly (PulledAddition & { readonly kind: "table"; readonly model: TableModel })[]
): readonly (PulledAddition & { readonly kind: "table"; readonly model: TableModel })[] => {
  // Self references never constrain declaration ordering.
  const graph = Graph.mutate(tableDependencyGraph(additions.map((addition) => addition.model)), (mutable) => {
    Graph.filterEdges(mutable, (edge) => edge.table !== edge.referencedTable)
  })
  const blocked = new Set(Graph.indices(Graph.dfs(graph, {
    start: cyclicComponents(graph).flat(),
    direction: "incoming"
  })))
  const acyclic = Graph.inducedSubgraph(graph, Array.from(Graph.indices(Graph.nodes(graph))).filter((node) => !blocked.has(node)))
  const dependenciesFirst = Graph.mutate(acyclic, (mutable) => { Graph.reverse(mutable) })
  const wave = new Map<Graph.NodeIndex, number>()
  for (const node of Graph.indices(Graph.topo(dependenciesFirst))) {
    let depth = 0
    for (const dependency of Graph.successors(acyclic, node)) {
      depth = Math.max(depth, wave.get(dependency)! + 1)
    }
    wave.set(node, depth)
  }
  // Preserve the existing ready-wave/source order, then append cycle-blocked tables.
  return additions.map((addition, node) => ({ addition, wave: wave.get(node) ?? Infinity }))
    .sort((left, right) => left.wave - right.wave || left.addition.sourceIndex - right.addition.sourceIndex)
    .map(({ addition }) => addition)
}

const collectCyclicTableKeys = (tables: readonly TableModel[]): ReadonlySet<string> => {
  // Only single-column foreign keys are candidates for inline column rendering.
  const graph = Graph.mutate(tableDependencyGraph(tables), (mutable) => {
    Graph.filterEdges(mutable, (edge) => edge.columns.length === 1 && edge.referencedColumns.length === 1)
  })
  return new Set(cyclicComponents(graph).flat().map((node) => {
    const table = Option.getOrThrow(Graph.getNode(graph, node))
    return schemaObjectKey(table.schemaName, table.name)
  }))
}

const foreignKeyCycleWarnings = (tables: readonly TableModel[]): readonly string[] => {
  const graph = tableDependencyGraph(tables)
  const endpoint = (table: TableModel, columns: readonly string[]) =>
    `${renderSqlIdentifier(table.schemaName ?? "public")}.${renderSqlIdentifier(table.name)}(${columns.map(renderSqlIdentifier).join(", ")})`
  return cyclicComponents(graph)
    .sort((left, right) => Math.min(...left) - Math.min(...right))
    .map((component) => {
      const cycle = Option.getOrThrow(Graph.findCycle(Graph.inducedSubgraph(graph, component)))
      const links = cycle.edges.map((index) => {
        const edge = Option.getOrThrow(Graph.getEdge(graph, index)).data
        return `${endpoint(edge.table, edge.columns)} -> ${endpoint(edge.referencedTable, edge.referencedColumns)}`
      })
      return `foreign-key cycle: ${links.join("; ")}`
    })
}

const normalizeType = (value: string): string =>
  value.trim().replace(/\s+/g, " ").toLowerCase()

const canonicalDdlType = (value: string): string => {
  return canonicalizePostgresTypeName(value)
}

const renderQueryTypeName = (
  typeName: string,
  context: ExpressionRenderContext
): string => {
  const { Pg, StdRoot } = context.imports
  const normalized = normalizeType(typeName)
  const { schemaName, kind } = inferTypeNameFromDdl(typeName)
  const key = schemaObjectKey(schemaName, kind)
  if (context.enumKeys.has(key)) {
    const expression = context.enumExpressionByKey?.get(key)
    if (expression !== undefined) {
      return `${expression}.type()`
    }
    const qualified = renderQualifiedDdlType(schemaName, kind)
    return `${Pg}.Type.enum(${renderStringLiteral(qualified)})`
  }
  if (normalized.endsWith("[]")) {
    const elementType = typeName.trim().slice(0, -2)
    return `${Pg}.Type.array(${renderQueryTypeName(elementType, context)})`
  }
  switch (kind) {
    case "bool":
      return `${Pg}.Type.bool()`
    case "date":
      return `${StdRoot}.Type.date()`
    case "int2":
      return `${Pg}.Type.int2()`
    case "int4":
      return `${Pg}.Type.int4()`
    case "int8":
      return `${Pg}.Type.int8()`
    case "numeric":
      return `${StdRoot}.Type.numeric()`
    case "float4":
      return `${Pg}.Type.float4()`
    case "float8":
      return `${Pg}.Type.float8()`
    case "time":
      return `${StdRoot}.Type.time()`
    case "timetz":
      return `${Pg}.Type.timetz()`
    case "timestamp":
      return `${StdRoot}.Type.timestamp()`
    case "timestamptz":
      return `${Pg}.Type.timestamptz()`
    case "uuid":
      return `${StdRoot}.Type.uuid()`
    case "text":
      return `${StdRoot}.Type.text()`
    case "varchar":
      return `${StdRoot}.Type.varchar()`
    case "char":
    case "bpchar":
      return `${StdRoot}.Type.char()`
    case "name":
      return `${Pg}.Type.name()`
    case "interval":
      return `${Pg}.Type.interval()`
    case "bytea":
      return `${Pg}.Type.bytea()`
    case "json":
      return `${StdRoot}.Type.json()`
    case "jsonb":
      return `${Pg}.Type.jsonb()`
    case "regclass":
      return `${Pg}.Type.regclass()`
    case "oid":
      return `${Pg}.Type.oid()`
    case "bit":
      return `${Pg}.Type.bit()`
    case "varbit":
      return `${Pg}.Type.varbit()`
    case "xml":
      return `${Pg}.Type.xml()`
    case "pg_lsn":
      return `${Pg}.Type.pg_lsn()`
    default:
      return `${Pg}.Type.custom(${renderStringLiteral(typeName)})`
  }
}

const renderCastTarget = (
  target: unknown,
  context: ExpressionRenderContext
): string => {
  const { Pg } = context.imports
  if (typeof target === "string") {
    return renderQueryTypeName(target, context)
  }
  if (target !== null && typeof target === "object") {
    const record = target as {
      readonly kind?: unknown
      readonly schema?: unknown
      readonly name?: unknown
      readonly type?: unknown
      readonly config?: unknown
      readonly arrayOf?: unknown
    }
    if (record.kind === "array" && record.arrayOf !== undefined) {
      return `${Pg}.Type.array(${renderCastTarget(record.arrayOf, context)})`
    }
    if (typeof record.schema === "string" && typeof record.name === "string") {
      const qualified = `${renderSqlIdentifier(catalogName(record.schema))}.${renderSqlIdentifier(catalogName(record.name))}`
      if (Array.isArray(record.config) && record.config.length > 0) {
        return `${Pg}.Type.custom(${renderStringLiteral(`${qualified}(${record.config.join(", ")})`)})`
      }
      return renderQueryTypeName(qualified, context)
    }
    if (typeof record.name === "string") {
      if (Array.isArray(record.config) && record.config.length > 0) {
        return `${Pg}.Type.custom(${renderStringLiteral(`${record.name}(${record.config.join(", ")})`)})`
      }
      return renderQueryTypeName(record.name, context)
    }
    if (typeof record.type === "string") {
      return renderQueryTypeName(record.type, context)
    }
  }
  throw new Error(`Unsupported cast target in pulled schema: ${JSON.stringify(target)}`)
}

const renderQueryTypeExpression = (
  column: ColumnModel,
  context: ExpressionRenderContext
): string => {
  const { Pg } = context.imports
  const ddlType = column.ddlType.trim()
  if (ddlType.endsWith("[]")) {
    const elementType = ddlType.slice(0, -2)
    const elementColumn = {
      ...column,
      ddlType: elementType,
      dbTypeKind: inferPostgresTypeKind(elementType),
      typeKind: undefined,
      typeSchema: undefined
    }
    return `${Pg}.Type.array(${renderQueryTypeExpression(elementColumn, context)})`
  }
  if (column.typeKind === "e" || context.enumKeys.has(schemaObjectKey(column.typeSchema, column.dbTypeKind))) {
    const typeName = renderQualifiedDdlType(column.typeSchema, column.dbTypeKind)
    return `${Pg}.Type.enum(${renderStringLiteral(typeName)})`
  }
  return renderQueryTypeName(ddlType, context)
}

const renderQueryColumnReference = (
  name: string,
  context: ExpressionRenderContext
): string => {
  const { StdRoot } = context.imports
  const column = context.columnByName.get(name)
  if (column === undefined) {
    throw new Error(`Unsupported PostgreSQL expression: unknown column reference '${name}'`)
  }
  return `${StdRoot}.Query.column(${renderStringLiteral(name)}, ${renderQueryTypeExpression(column, context)}${column.nullable ? ", true" : ""})`
}

type PipeRender = {
  readonly baseExpression: PgSqlExpr
  readonly operations: readonly string[]
}

const isTextCastTarget = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null || !("name" in value)) {
    return false
  }
  const name = String((value as { readonly name: unknown }).name).toLowerCase()
  return name === "text" || name === "varchar" || name === "char" || name === "character varying" || name === "character" || name === "bpchar"
}

const extractStringLiteral = (value: PgSqlExpr): string | undefined => {
  switch (value.type) {
    case "string":
      return value.value
    case "cast":
      return isTextCastTarget(value.to) ? extractStringLiteral(value.operand) : undefined
    default:
      return undefined
  }
}

const extractStringArrayLiterals = (value: PgSqlExpr): readonly string[] | undefined => {
  switch (value.type) {
    case "array": {
      const values = value.expressions.map((item) => extractStringLiteral(item))
      return values.every((item): item is string => item !== undefined) ? values : undefined
    }
    case "cast":
      return extractStringArrayLiterals(value.operand)
    default:
      return undefined
  }
}

const renderJsonPathOperations = (members: readonly string[], Json: string): readonly string[] =>
  members.map((member) => `${Json}.key(${renderStringLiteral(member)})`)

const renderPipeRender = (
  expression: PgSqlExpr,
  context: ExpressionRenderContext
): PipeRender | undefined => {
  const { Cast, Json } = context.imports
  switch (expression.type) {
    case "cast": {
      const inner = renderPipeRender(expression.operand, context)
      const operation = `${Cast}.to(${renderCastTarget(expression.to, context)})`
      return inner === undefined
        ? {
            baseExpression: expression.operand,
            operations: [operation]
          }
        : {
            baseExpression: inner.baseExpression,
            operations: [...inner.operations, operation]
          }
    }
    case "member": {
      const operand = expression.operand.type === "cast" && isTextCastTarget(expression.operand.to)
        ? expression.operand.operand
        : expression.operand
      const member = expression.member as string | number
      const path = typeof member === "number"
        ? `${Json}.index(${member})`
        : `${Json}.key(${renderStringLiteral(member)})`
      const operations = expression.op === "->>"
        ? [path, `${Json}.text`]
        : [path]
      const inner = renderPipeRender(operand, context)
      return inner === undefined
        ? {
            baseExpression: operand,
            operations
          }
        : {
            baseExpression: inner.baseExpression,
            operations: [...inner.operations, ...operations]
          }
    }
    case "binary": {
      const op = expression.op as string
      if (op !== "#>" && op !== "#>>") {
        return undefined
      }
      const members = extractStringArrayLiterals(expression.right)
      if (members === undefined || members.length === 0) {
        return undefined
      }
      const operations = op === "#>>"
        ? [...renderJsonPathOperations(members, Json), `${Json}.text`]
        : renderJsonPathOperations(members, Json)
      const inner = renderPipeRender(expression.left, context)
      return inner === undefined
        ? {
            baseExpression: expression.left,
            operations
          }
        : {
            baseExpression: inner.baseExpression,
            operations: [...inner.operations, ...operations]
          }
    }
    default:
      return undefined
  }
}

const renderSqlExpressionCode = (
  expression: PgSqlExpr,
  context: ExpressionRenderContext,
  allowPipe = true
): string => {
  const { Cast, Json, Pg, StdRoot } = context.imports
  const collectBooleanOperands = (
    value: PgSqlExpr,
    operator: "AND" | "OR"
  ): Array<PgSqlExpr> => {
    if (value.type === "binary") {
      const op = String(value.op).toUpperCase()
      if (op === operator) {
        return [
          ...collectBooleanOperands(value.left, operator),
          ...collectBooleanOperands(value.right, operator)
        ]
      }
    }
    return [value]
  }

  const renderBooleanChain = (
    operator: "and" | "or",
    value: PgSqlExpr
  ): string => {
    const operands = collectBooleanOperands(value, operator.toUpperCase() as "AND" | "OR")
      .map((item) => renderSqlExpressionCode(item, context))
    return `${StdRoot}.Query.${operator}(${operands.join(", ")})`
  }

  if (allowPipe) {
    const pipeRender = renderPipeRender(expression, context)
    if (pipeRender !== undefined) {
      return renderPipeChain(
        renderSqlExpressionCode(pipeRender.baseExpression, context, false),
        pipeRender.operations
      )
    }
  }

  switch (expression.type) {
    case "ref":
      return renderQueryColumnReference(expression.name, context)
    case "string":
      return `${StdRoot}.Query.literal(${renderStringLiteral(expression.value)})`
    case "integer":
      if (!Number.isSafeInteger(expression.value)) throw new Error("Preserve PostgreSQL integer precision")
      return `${StdRoot}.Query.literal(${String(expression.value)})`
    case "numeric":
      throw new Error("Preserve PostgreSQL decimal precision and scale")
    case "boolean":
      return `${StdRoot}.Query.literal(${String(expression.value)})`
    case "null":
      return `${StdRoot}.Query.literal(null)`
    case "keyword": {
      const keyword = (expression.keyword as string).toLowerCase()
      switch (keyword) {
        case "current_date":
          return `${Pg}.Function.currentDate()`
        case "current_time":
          return `${Pg}.Function.currentTime()`
        case "current_timestamp":
          return `${Pg}.Function.currentTimestamp()`
        case "localtime":
          return `${Pg}.Function.localTime()`
        case "localtimestamp":
          return `${Pg}.Function.localTimestamp()`
        case "current_schema":
        case "current_catalog":
        case "current_role":
        case "current_user":
        case "session_user":
        case "user":
          throw new Error("Preserve PostgreSQL session keywords as SQL")
        case "distinct":
          throw new Error("Unsupported PostgreSQL keyword in pulled schema: distinct")
      }
      throw new Error("Preserve PostgreSQL keywords as SQL")
    }
    case "cast":
      return `${Cast}.to(${renderSqlExpressionCode(expression.operand, context, false)}, ${renderCastTarget(expression.to, context)})`
    case "member": {
      const base = expression.operand.type === "cast" && isTextCastTarget(expression.operand.to)
        ? renderSqlExpressionCode(expression.operand.operand, context, false)
        : renderSqlExpressionCode(expression.operand, context, false)
      const member = expression.member as string | number
      const path = typeof member === "number"
        ? `${Json}.index(${member})`
        : `${Json}.key(${renderStringLiteral(member)})`
     return expression.op === "->>"
        ? `${Json}.text(${base}, ${path})`
        : `${Json}.get(${base}, ${path})`
    }
    case "call": {
      if (expression.function.schema && expression.function.schema !== "pg_catalog") {
        throw new Error("Preserve schema-qualified PostgreSQL functions as SQL")
      }
      const name = ((expression.function as { readonly name?: string }).name ?? "").toLowerCase()
      const args = Array.isArray(expression.args) ? expression.args : []
      switch (name) {
        case "json_matches_schema":
        case "jsonb_matches_schema":
          throw new Error("Preserve the pg_jsonschema call as SQL to retain its extension schema and document")
        case "lower":
          return `${Pg}.Function.lower(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "upper":
          return `${Pg}.Function.upper(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "coalesce":
          return `${StdRoot}.Function.coalesce(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "now":
          return `${Pg}.Function.now()`
        case "current_timestamp":
          return `${Pg}.Function.currentTimestamp()`
        case "current_date":
          return `${Pg}.Function.currentDate()`
        case "current_time":
          return `${Pg}.Function.currentTime()`
        case "localtime":
          return `${Pg}.Function.localTime()`
        case "localtimestamp":
          return `${Pg}.Function.localTimestamp()`
        case "uuid_generate_v4":
          return `${Pg}.Function.uuidGenerateV4()`
        case "gen_random_uuid":
          throw new Error("Preserve PostgreSQL gen_random_uuid")
        case "nextval": {
          const sequenceReference = args.length === 1
            ? extractSequenceReference(args[0]!)
            : undefined
          if (sequenceReference !== undefined) {
            const expression = context.sequenceExpressionByKey?.get(schemaObjectKey(sequenceReference.schemaName, sequenceReference.name))
            if (expression !== undefined) {
              return `${Pg}.Function.nextVal(${expression})`
            }
          }
          return `${Pg}.Function.nextVal(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        }
        case "jsonb_build_object": {
          if (args.length % 2 !== 0) {
            throw new Error("Unsupported PostgreSQL expression: jsonb_build_object requires key/value pairs")
          }
          const entries: string[] = []
          for (let index = 0; index < args.length; index += 2) {
            const key = args[index]
            const value = args[index + 1]
            if (key === undefined || value === undefined || key.type !== "string") {
              throw new Error("Unsupported PostgreSQL expression: jsonb_build_object requires literal string keys")
            }
            entries.push(`${renderStringLiteral(key.value)}: ${renderSqlExpressionCode(value, context)}`)
          }
          return `${Pg}.Jsonb.buildObject({ ${entries.join(", ")} })`
        }
        case "jsonb_build_array":
          return `${Pg}.Jsonb.buildArray(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "to_json":
          return `${Json}.toJson(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "to_jsonb":
          return `${Pg}.Jsonb.toJsonb(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "jsonb_strip_nulls":
          return `${Pg}.Jsonb.stripNulls(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
        case "jsonb_typeof":
          return `${Pg}.Jsonb.typeOf(${args.map((arg) => renderSqlExpressionCode(arg, context)).join(", ")})`
      }
      throw new Error("Preserve custom PostgreSQL functions as SQL")
    }
    case "binary": {
      const op = expression.op as string
      if (op === "=" && expression.right.type === "call" && ((expression.right.function as { readonly name?: string }).name ?? "").toLowerCase() === "any") {
        const anyArgs = Array.isArray(expression.right.args) ? expression.right.args : []
        if (anyArgs.length === 1 && anyArgs[0]?.type === "array") {
          const arrayValues = anyArgs[0].expressions.map((item: PgSqlExpr) => renderSqlExpressionCode(item, context))
          return `${StdRoot}.Query.in(${renderSqlExpressionCode(expression.left, context)}, ${arrayValues.join(", ")})`
        }
      }
      if (op === "#>" || op === "#>>") {
        const members = extractStringArrayLiterals(expression.right)
        if (members === undefined || members.length === 0) {
          throw new Error("Unsupported PostgreSQL expression: json path operators require a literal text array")
        }
        return renderPipeChain(
          renderSqlExpressionCode(expression.left, context, false),
          op === "#>>"
            ? [...renderJsonPathOperations(members, Json), `${Json}.text`]
            : renderJsonPathOperations(members, Json)
        )
      }
      const left = renderSqlExpressionCode(expression.left, context)
      const right = renderSqlExpressionCode(expression.right, context)
      switch (op) {
        case "=":
          return `${StdRoot}.Query.eq(${left}, ${right})`
        case "!=":
        case "<>":
          return `${StdRoot}.Query.neq(${left}, ${right})`
        case "<":
          return `${StdRoot}.Query.lt(${left}, ${right})`
        case "<=":
          return `${StdRoot}.Query.lte(${left}, ${right})`
        case ">":
          return `${StdRoot}.Query.gt(${left}, ${right})`
        case ">=":
          return `${StdRoot}.Query.gte(${left}, ${right})`
        case "AND":
        case "and":
          return renderBooleanChain("and", expression)
        case "OR":
        case "or":
          return renderBooleanChain("or", expression)
        case "LIKE":
        case "like":
          return `${StdRoot}.Query.like(${left}, ${right})`
        case "ILIKE":
        case "ilike":
          return `${StdRoot}.Query.ilike(${left}, ${right})`
        case "~":
          return `${StdRoot}.Query.regexMatch(${left}, ${right})`
        case "~*":
          return `${StdRoot}.Query.regexIMatch(${left}, ${right})`
        case "!~":
          return `${StdRoot}.Query.regexNotMatch(${left}, ${right})`
        case "!~*":
          return `${StdRoot}.Query.regexNotIMatch(${left}, ${right})`
        case "?": {
          const key = extractStringLiteral(expression.right)
          if (key === undefined) {
            throw new Error("Unsupported PostgreSQL expression: jsonb key predicate requires a literal string key")
          }
          return `${Pg}.Jsonb.hasKey(${left}, ${renderStringLiteral(key)})`
        }
        case "?|": {
          const keys = extractStringArrayLiterals(expression.right)
          if (keys === undefined || keys.length === 0) {
            throw new Error("Unsupported PostgreSQL expression: jsonb any-key predicate requires a literal text array")
          }
          return `${Pg}.Jsonb.hasAnyKeys(${left}, ${keys.map((key) => renderStringLiteral(key)).join(", ")})`
        }
        case "?&": {
          const keys = extractStringArrayLiterals(expression.right)
          if (keys === undefined || keys.length === 0) {
            throw new Error("Unsupported PostgreSQL expression: jsonb all-keys predicate requires a literal text array")
          }
          return `${Pg}.Jsonb.hasAllKeys(${left}, ${keys.map((key) => renderStringLiteral(key)).join(", ")})`
        }
        case "@?":
          return `${Pg}.Jsonb.pathExists(${left}, ${right})`
        case "@@":
          return `${Pg}.Jsonb.pathMatch(${left}, ${right})`
        case "IS DISTINCT FROM":
          return `${StdRoot}.Query.isDistinctFrom(${left}, ${right})`
        case "IS NOT DISTINCT FROM":
          return `${StdRoot}.Query.isNotDistinctFrom(${left}, ${right})`
        case "@>":
          return `${StdRoot}.Query.contains(${left}, ${right})`
        case "<@":
          return `${StdRoot}.Query.containedBy(${left}, ${right})`
        case "&&":
          return `${StdRoot}.Query.overlaps(${left}, ${right})`
      }
      throw new Error(`Unsupported PostgreSQL binary operator in pulled schema: ${expression.op}`)
    }
    case "unary": {
      const operand = renderSqlExpressionCode(expression.operand, context)
      switch (expression.op.toUpperCase()) {
        case "IS NULL":
          return `${StdRoot}.Query.isNull(${operand})`
        case "IS NOT NULL":
          return `${StdRoot}.Query.isNotNull(${operand})`
        case "IS TRUE":
          return `${StdRoot}.Query.and(${StdRoot}.Query.isNotNull(${operand}), ${StdRoot}.Query.eq(${operand}, ${StdRoot}.Query.literal(true)))`
        case "IS FALSE":
          return `${StdRoot}.Query.and(${StdRoot}.Query.isNotNull(${operand}), ${StdRoot}.Query.eq(${operand}, ${StdRoot}.Query.literal(false)))`
        case "IS NOT TRUE":
          return `${StdRoot}.Query.or(${StdRoot}.Query.isNull(${operand}), ${StdRoot}.Query.eq(${operand}, ${StdRoot}.Query.literal(false)))`
        case "IS NOT FALSE":
          return `${StdRoot}.Query.or(${StdRoot}.Query.isNull(${operand}), ${StdRoot}.Query.eq(${operand}, ${StdRoot}.Query.literal(true)))`
        case "IS UNKNOWN":
          return `${StdRoot}.Query.isNull(${operand})`
        case "IS NOT UNKNOWN":
          return `${StdRoot}.Query.isNotNull(${operand})`
        case "NOT":
          return `${StdRoot}.Query.not(${operand})`
      }
      throw new Error(`Unsupported PostgreSQL unary operator in pulled schema: ${expression.op}`)
    }
    case "array":
      {
        const values = Array.isArray(expression.expressions) ? expression.expressions : []
        return values.length === 0
          ? `${StdRoot}.Function.call("array")`
          : `${StdRoot}.Function.call("array", ${values.map((item: PgSqlExpr) => renderSqlExpressionCode(item, context)).join(", ")})`
      }
    case "case": {
      const whens = Array.isArray(expression.whens) ? expression.whens : []
      if (whens.length === 0) {
        throw new Error("Unsupported PostgreSQL case expression in pulled schema")
      }
      const base = expression.value === null
        ? `${StdRoot}.Query.case()`
        : expression.value === undefined
          ? `${StdRoot}.Query.case()`
          : `${StdRoot}.Query.match(${renderSqlExpressionCode(expression.value, context)})`
      const chained = whens.reduce(
        (acc, branch) => `${acc}.when(${renderSqlExpressionCode(branch.when, context)}, ${renderSqlExpressionCode(branch.value, context)})`,
        base
      )
      return expression.else == null
        ? `${chained}.else(${StdRoot}.Query.literal(null))`
        : `${chained}.else(${renderSqlExpressionCode(expression.else, context)})`
    }
    case "extract":
      return `${StdRoot}.Function.call("extract", ${renderStringLiteral((expression.field as { readonly name: string }).name)}, ${renderSqlExpressionCode(expression.from, context)})`
    default:
      throw new Error(`Unsupported PostgreSQL expression in pulled schema: ${expression.type}`)
  }
}

const trimEnclosingParentheses = (value: string): string => {
  let current = value.trim()
  while (current.startsWith("(") && current.endsWith(")")) {
    let depth = 0
    let inSingleQuote = false
    let inDoubleQuote = false
    let enclosesWholeValue = true
    for (let index = 0; index < current.length; index += 1) {
      const char = current[index]!
      const next = current[index + 1]
      if (inSingleQuote) {
        if (char === "'" && next === "'") {
          index += 1
          continue
        }
        if (char === "'") {
          inSingleQuote = false
        }
        continue
      }
      if (inDoubleQuote) {
        if (char === "\"" && next === "\"") {
          index += 1
          continue
        }
        if (char === "\"") {
          inDoubleQuote = false
        }
        continue
      }
      if (char === "'") {
        inSingleQuote = true
        continue
      }
      if (char === "\"") {
        inDoubleQuote = true
        continue
      }
      if (char === "(") {
        depth += 1
        continue
      }
      if (char === ")") {
        depth -= 1
        if (depth === 0 && index < current.length - 1) {
          enclosesWholeValue = false
          break
        }
      }
    }
    if (!enclosesWholeValue || depth !== 0) {
      break
    }
    current = current.slice(1, -1).trim()
  }
  return current
}

const scanTopLevelExpression = <Value>(
  sql: string,
  onMatch: (sql: string, index: number) => Value | undefined
): Value | undefined => {
  let depth = 0
  let inSingleQuote = false
  let inDoubleQuote = false
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!
    const next = sql[index + 1]
    if (inSingleQuote) {
      if (char === "'" && next === "'") {
        index += 1
        continue
      }
      if (char === "'") {
        inSingleQuote = false
      }
      continue
    }
    if (inDoubleQuote) {
      if (char === "\"" && next === "\"") {
        index += 1
        continue
      }
      if (char === "\"") {
        inDoubleQuote = false
      }
      continue
    }
    if (char === "'") {
      inSingleQuote = true
      continue
    }
    if (char === "\"") {
      inDoubleQuote = true
      continue
    }
    if (char === "(") {
      depth += 1
      continue
    }
    if (char === ")") {
      depth -= 1
      continue
    }
    if (depth === 0) {
      const matched = onMatch(sql, index)
      if (matched !== undefined) {
        return matched
      }
    }
  }
  return undefined
}

const isIdentifierBoundary = (value: string | undefined): boolean =>
  value === undefined || !/[A-Za-z0-9_$]/.test(value)

const tryRenderCollateExpressionCode = (
  sql: string,
  context: ExpressionRenderContext
): string | undefined => {
  const { StdRoot } = context.imports
  const trimmed = trimEnclosingParentheses(sql)

  const binary = scanTopLevelExpression(trimmed, (value, index) => {
    const operator = ["<=", ">=", "<>", "!=", "=", "<", ">"].find((candidate) => value.startsWith(candidate, index))
    if (operator === undefined) {
      return undefined
    }
    const left = value.slice(0, index).trim()
    const right = value.slice(index + operator.length).trim()
    if (left.length === 0 || right.length === 0) {
      return undefined
    }
    const method = operator === "="
      ? "eq"
      : operator === "<>" || operator === "!="
        ? "neq"
        : operator === "<"
          ? "lt"
          : operator === "<="
            ? "lte"
            : operator === ">"
              ? "gt"
              : "gte"
    const a = tryRenderDdlExpressionCode(left, context)
    const b = tryRenderDdlExpressionCode(right, context)
    return a && b ? `${StdRoot}.Query.${method}(${a}, ${b})` : undefined
  })
  if (binary !== undefined) {
    return binary
  }

  const collate = scanTopLevelExpression(trimmed, (value, index) => {
    if (!value.slice(index, index + 7).match(/^collate$/i)) {
      return undefined
    }
    const previous = value[index - 1]
    const next = value[index + 7]
    if (!isIdentifierBoundary(previous) || !isIdentifierBoundary(next)) {
      return undefined
    }
    const expressionSql = value.slice(0, index).trim()
    const collationParts = parseQualifiedIdentifier(value.slice(index + 7).trim())
    if (expressionSql.length === 0 || collationParts === undefined) {
      return undefined
    }
    const renderedCollation = collationParts.length === 1
      ? renderStringLiteral(collationParts[0]!)
      : `[${collationParts.map((part) => renderStringLiteral(part)).join(", ")}]`
    const expression = tryRenderDdlExpressionCode(expressionSql, context)
    return expression && `${StdRoot}.Query.collate(${expression}, ${renderedCollation})`
  })
  if (collate !== undefined) {
    return collate
  }

  return undefined
}

const tryRenderDdlExpressionCode = (sql: string, context: ExpressionRenderContext): string | undefined => {
  try {
    return renderSqlExpressionCode(parse(sql, "expr") as PgSqlExpr, context)
  } catch {
    return /\bcollate\b/i.test(sql) ? tryRenderCollateExpressionCode(sql, context) : undefined
  }
}

// A raw schema expression is valid at the DDL boundary only. Nested Query
// helpers would treat it as a literal, changing the meaning of the predicate.
const renderDdlExpressionCode = (sql: string, context: ExpressionRenderContext): string =>
  tryRenderDdlExpressionCode(sql, context) ?? `${context.imports.Pg}.SchemaExpression.fromSql(${renderStringLiteral(sql)})`

const isKnownTableOption = (option: unknown): option is TableOptionSpec => {
  if (typeof option !== "object" || option === null || !("kind" in option)) {
    return false
  }
  const candidate = option as { readonly kind?: unknown }
  switch (candidate.kind) {
    case "index":
      return true
    case "check":
      return typeof (option as { readonly name?: unknown }).name === "string" &&
        tryRenderDdlExpressionSql((option as { readonly predicate?: unknown }).predicate) !== null
    case "primaryKey":
    case "unique":
      return Array.isArray((option as { readonly columns?: unknown }).columns)
    case "foreignKey": {
      if (!Array.isArray((option as { readonly columns?: unknown }).columns)) {
        return false
      }
      const references = (option as { readonly references?: unknown }).references
      if (typeof references !== "function") {
        return false
      }
      try {
        const reference = references()
        return typeof reference === "object" &&
          reference !== null &&
          typeof (reference as { readonly tableName?: unknown }).tableName === "string" &&
          Array.isArray((reference as { readonly columns?: unknown }).columns)
      } catch {
        return false
      }
    }
    default:
      return false
  }
}

const normalizedTableOptions = (table: TableModel): readonly TableOptionSpec[] =>
  (table.options as readonly unknown[]).filter(isKnownTableOption)

const normalizedIndexInclude = (
  option: Extract<TableOptionSpec, { readonly kind: "index" }>
): readonly string[] =>
  Array.isArray(option.include)
    ? option.include.filter((column): column is string => typeof column === "string")
    : []

const enumShapeSignature = (enumType: EnumModel): string =>
  JSON.stringify({
    schemaName: enumType.schemaName ?? "public",
    values: enumType.values
  })

const schemaNameOfTable = (table: TableModel): string =>
  table.schemaName ?? "public"

const runtimeTagOfColumn = (column: ColumnModel): string | undefined => {
  if (normalizeType(column.ddlType).endsWith("[]")) {
    return "array"
  }
  if (column.typeKind === "e") {
    return "string"
  }
  return Datatypes.postgresDatatypeKinds[column.dbTypeKind as keyof typeof Datatypes.postgresDatatypeKinds]?.runtime
}

const schemaExpressionForRuntimeTag = (runtimeTag: string | undefined, Schema: string): string => {
  switch (runtimeTag) {
    case "string":
    case "bigintString":
    case "localDate":
    case "localTime":
    case "offsetTime":
    case "localDateTime":
    case "instant":
    case "decimalString":
    case "year":
      return `${Schema}.String`
    case "number":
      return `${Schema}.Number`
    case "boolean":
      return `${Schema}.Boolean`
    default:
      return `${Schema}.Unknown`
  }
}

const makeDerivedColumn = (
  column: ColumnModel,
  context: RenderContext,
  ddlType: string
): ColumnModel => {
  const schemaName = inferTypeNameFromDdl(ddlType).schemaName ?? column.typeSchema
  const dbTypeKind = inferPostgresTypeKind(ddlType)
  return {
    ...column,
    ddlType,
    dbTypeKind,
    typeSchema: schemaName,
    typeKind: context.enumKeys.has(schemaObjectKey(schemaName, dbTypeKind)) ? "e" : undefined
  }
}

const renderDbTypeDescriptor = (
  column: ColumnModel,
  context: RenderContext
): string => {
  const normalizedDdl = normalizeType(column.ddlType)
  if (normalizedDdl.endsWith("[]")) {
    const elementDdl = column.ddlType.trim().slice(0, -2)
    return `{
  dialect: "postgres",
  kind: ${renderStringLiteral(normalizedDdl)},
  element: ${renderDbTypeDescriptor(makeDerivedColumn(column, context, elementDdl), context)}
}`
  }
  if (column.typeKind === "e" || context.enumKeys.has(schemaObjectKey(column.typeSchema, column.dbTypeKind))) {
    return `{
  dialect: "postgres",
  kind: ${renderStringLiteral(column.dbTypeKind)},
  variant: "enum"
}`
  }
  return `{
  dialect: "postgres",
  kind: ${renderStringLiteral(column.dbTypeKind)}
}`
}

const extensionModules = {
  "full-text": "FullText", vector: "Vector", postgis: "Postgis", ltree: "Ltree", hstore: "Hstore", citext: "Citext"
} as const

// Emit references to optional modules in the consumer's file. The CLI itself
// never imports them. A name alone is not evidence of extension membership.
const renderExtensionColumn = (column: ColumnModel, { extensions, useModule }: RenderContext) => {
  const { dbTypeKind: kind, typeSchema: schema } = column
  if (column.typeKind && column.typeKind !== "b") return
  if (schema === "pg_catalog" || !schema) {
    if (kind !== "tsvector" && kind !== "tsquery") return
    const search = useModule("full-text")
    return { code: `${search}.${kind === "tsvector" ? "vectorColumn" : "queryColumn"}()`, defaultDdlType: kind }
  }
  const owner = extensions?.find(ext => ext.schemaName === schema && ext.types?.includes(kind))?.name
  const make = (path: keyof typeof extensionModules) => `${useModule(path)}.make(${renderStringLiteral(schema)})`
  const defaultDdlType = `${renderSqlIdentifier(schema)}.${kind}`
  if (owner === "vector" && kind === "vector") {
    const size = /\((\d+)\)$/.exec(column.ddlType)?.[1]
    return {
      code: `${make("vector")}.column(${size ?? ""})`,
      defaultDdlType: size ? `${defaultDdlType}(${size})` : defaultDdlType
    }
  }
  if (owner === "postgis" && (kind === "geometry" || kind === "geography")) {
    return { code: `${make("postgis")}.${kind}.column()`, defaultDdlType }
  }
  if (owner === "ltree" && (kind === "ltree" || kind === "lquery")) {
    const suffix = kind === "lquery" ? "patternType().column()" : "column()"
    return { code: `${make("ltree")}.${suffix}`, defaultDdlType }
  }
  if ((owner === "hstore" || owner === "citext") && kind === owner) {
    return { code: `${make(owner)}.column()`, defaultDdlType }
  }
}

const renderColumnBase = (
  column: ColumnModel,
  context: RenderContext
): {
  readonly code: string
  readonly defaultDdlType?: string
  readonly arrayDepth?: number
  readonly nullableElements?: boolean
} => {
  const { Column, Pg, Schema } = context.imports
  const normalizeArrayType = (value: string): {
    readonly baseType: string
    readonly arrayDepth: number
  } => {
    let current = value.trim()
    let arrayDepth = 0
    while (current.endsWith("[]")) {
      current = current.slice(0, -2).trim()
      arrayDepth += 1
    }
    return { baseType: current, arrayDepth }
  }
  const effectiveDdlType = column.ddlType ?? column.dbTypeKind
  const { baseType, arrayDepth } = normalizeArrayType(effectiveDdlType)
  if (arrayDepth > 0) {
    const typeName = inferTypeNameFromDdl(baseType)
    const baseColumn = {
      ...column,
      ddlType: baseType,
      dbTypeKind: typeName.kind,
      typeSchema: typeName.schemaName ?? column.typeSchema,
      typeKind: context.enumKeys.has(schemaObjectKey(typeName.schemaName ?? column.typeSchema, typeName.kind))
        ? "e"
        : context.domains.has(schemaObjectKey(typeName.schemaName ?? column.typeSchema, typeName.kind))
        ? "d"
        : column.typeKind
    }
    const base = renderColumnBase(baseColumn, context)
    return {
      code: base.code,
      defaultDdlType: base.defaultDdlType === undefined
        ? `${baseType}${"[]".repeat(arrayDepth)}`
        : `${base.defaultDdlType}${"[]".repeat(arrayDepth)}`,
      arrayDepth,
      nullableElements: base.nullableElements
    }
  }
  const typeKey = schemaObjectKey(column.typeSchema, column.dbTypeKind)
  const domain = context.domains.get(typeKey)
  if (domain && column.typeKind === "d") {
    const definition = context.domainExpressionByKey?.get(typeKey) ?? renderDomainExpression(domain, undefined, context)
    return { code: `${definition}.column()`, defaultDdlType: renderQualifiedDdlType(column.typeSchema, column.dbTypeKind) }
  }
  const extension = renderExtensionColumn(column, context)
  // Even a NOT NULL PostgreSQL array can contain null scalar elements.
  if (extension) return { ...extension, nullableElements: true }
  const sizedTextLength = (
    kind: "char" | "varchar"
  ): number | undefined => {
    const match = new RegExp(`^${kind}\\((\\d+)\\)$`).exec(baseType)
    if (match !== null) {
      return Number(match[1])
    }
    if (kind === "char" && (baseType === "char" || baseType === "character" || baseType === "bpchar")) {
      return 1
    }
    return undefined
  }
  const numericConfig = (): {
    readonly precision: number
    readonly scale?: number
  } | undefined => {
    const match = /^numeric\((\d+)(?:,\s*(\d+))?\)$/.exec(baseType)
    if (match === null) {
      return undefined
    }
    return {
      precision: Number(match[1]),
      scale: match[2] === undefined ? undefined : Number(match[2])
    }
  }
  if (baseType === "jsonb" || normalizeType(column.dbTypeKind) === "jsonb") {
    return {
      code: `${Pg}.Column.jsonb(${Schema}.Unknown)`,
      defaultDdlType: "jsonb"
    }
  }
  if (column.typeKind === "e") {
    const expression = context.enumExpressionByKey?.get(schemaObjectKey(column.typeSchema, column.dbTypeKind))
    const qualified = renderQualifiedDdlType(column.typeSchema, column.dbTypeKind)
    return {
      code: expression === undefined
        ? `${Column}.custom(${Schema}.String, ${renderDbTypeDescriptor(column, context)})`
        : `${expression}.column()`,
      defaultDdlType: qualified
    }
  }
  switch (column.dbTypeKind) {
    case "uuid":
      return { code: `${Column}.uuid()`, defaultDdlType: "uuid" }
    case "text":
      return { code: `${Column}.text()`, defaultDdlType: "text" }
    case "varchar":
      {
        const length = sizedTextLength("varchar")
        return length === undefined
          ? { code: `${Column}.varchar()`, defaultDdlType: "varchar" }
          : { code: `${Column}.varchar(${length})`, defaultDdlType: `varchar(${length})` }
      }
    case "char":
      {
        const length = sizedTextLength("char") ?? 1
        return { code: `${Column}.char(${length})`, defaultDdlType: `char(${length})` }
      }
    case "int2":
      return { code: `${Pg}.Column.int2()`, defaultDdlType: "int2" }
    case "int4":
      return { code: `${Column}.int()`, defaultDdlType: "int4" }
    case "int8":
      return { code: `${Pg}.Column.int8()`, defaultDdlType: "int8" }
    case "numeric":
      {
        const config = numericConfig()
        return config === undefined
          ? { code: `${Column}.number()`, defaultDdlType: "numeric" }
          : {
            code: config.scale === undefined
              ? `${Column}.number({ precision: ${config.precision} })`
              : `${Column}.number({ precision: ${config.precision}, scale: ${config.scale} })`,
            defaultDdlType: config.scale === undefined
              ? `numeric(${config.precision})`
              : `numeric(${config.precision},${config.scale})`
          }
      }
    case "float4":
      return { code: `${Pg}.Column.float4()`, defaultDdlType: "float4" }
    case "float8":
      return { code: `${Pg}.Column.float8()`, defaultDdlType: "float8" }
    case "bool":
      return { code: `${Column}.boolean()`, defaultDdlType: "bool" }
    case "date":
      return { code: `${Column}.date()`, defaultDdlType: "date" }
    case "time":
      return { code: `${Column}.time()`, defaultDdlType: "time" }
    case "timetz":
      return { code: `${Pg}.Column.timetz()`, defaultDdlType: "timetz" }
    case "timestamp":
      return { code: `${Column}.timestamp()`, defaultDdlType: "timestamp" }
    case "timestamptz":
      return { code: `${Pg}.Column.timestamptz()`, defaultDdlType: "timestamptz" }
    case "interval":
      return { code: `${Pg}.Column.interval()`, defaultDdlType: "interval" }
    case "bytea":
      return { code: `${Pg}.Column.bytea()`, defaultDdlType: "bytea" }
    case "json":
      return { code: `${Column}.json(${Schema}.Unknown)`, defaultDdlType: "json" }
    case "name":
      return { code: `${Pg}.Column.name()`, defaultDdlType: "name" }
    case "oid":
      return { code: `${Pg}.Column.oid()`, defaultDdlType: "oid" }
    case "regclass":
      return { code: `${Pg}.Column.regclass()`, defaultDdlType: "regclass" }
    case "bit":
      return { code: `${Pg}.Column.bit()`, defaultDdlType: "bit" }
    case "varbit":
      return { code: `${Pg}.Column.varbit()`, defaultDdlType: "varbit" }
    case "xml":
      return { code: `${Pg}.Column.xml()`, defaultDdlType: "xml" }
    case "pg_lsn":
      return { code: `${Pg}.Column.pg_lsn()`, defaultDdlType: "pg_lsn" }
    default:
      return {
        code: `${Column}.custom(${schemaExpressionForRuntimeTag(runtimeTagOfColumn(column), Schema)}, ${renderDbTypeDescriptor(column, context)})`
      }
  }
}

const renderExpressionContext = (
  table: TableModel,
  context: RenderContext
): ExpressionRenderContext => ({
  imports: context.imports,
  columnByName: new Map(table.columns.map((column) => [column.name, column])),
  enumKeys: context.enumKeys,
  enumExpressionByKey: context.enumExpressionByKey,
  sequenceExpressionByKey: context.sequenceExpressionByKey
})

const renderColumnDefinition = (
  table: TableModel,
  column: ColumnModel,
  context: RenderContext,
  inlinePrimaryKey: boolean
): string => {
  const { Column, Pg } = context.imports
  const base = renderColumnBase(column, context)
  const expressionContext = renderExpressionContext(table, context)
  const pipes: string[] = base.arrayDepth === undefined
    ? []
    : Array.from({ length: base.arrayDepth }, (_, i) =>
      `${Pg}.Column.array(${i === 0 && base.nullableElements ? "{ nullableElements: true }" : ""})`)
  const ddlType = column.typeKind === "b" && column.typeSchema && column.typeSchema !== "pg_catalog"
    ? columnType(column) : column.ddlType
  if (base.defaultDdlType === undefined || canonicalDdlType(ddlType) !== canonicalDdlType(base.defaultDdlType)) {
    pipes.push(`${Pg}.Column.ddlType(${renderStringLiteral(ddlType)})`)
  }
  if (column.nullable) {
    pipes.push(`${Column}.nullable`)
  }
  pipes.push(
    ...normalizedTableOptions(table)
      .map((option) => renderInlineColumnOption(table, column.name, option, context))
      .filter((value): value is string => value !== undefined)
  )
  if (inlinePrimaryKey) {
    pipes.push(`${Column}.primaryKey`)
  }
  if (column.identity) {
    pipes.push(column.identity.generation === "always"
      ? `${Pg}.Column.identityAlways`
      : `${Pg}.Column.identityByDefault`)
  } else if (column.generatedSql) {
    pipes.push(`${Column}.generated(${renderDdlExpressionCode(column.generatedSql, expressionContext)})`)
  } else if (column.defaultSql) {
    pipes.push(`${Column}.default(${renderDdlExpressionCode(column.defaultSql, expressionContext)})`)
  }
  return renderPipeChain(base.code, pipes)
}

const renderIndexKey = (
  key: IndexKeySpec,
  table: TableModel,
  context: RenderContext,
  parameter: string
): string | undefined => {
  if (key.kind === "column") {
    return `{ column: ${renderColumnAccess(parameter, key.column)}${key.order ? `, order: ${renderStringLiteral(key.order)}` : ""}${key.nulls ? `, nulls: ${renderStringLiteral(key.nulls)}` : ""}${key.operatorClass ? `, operatorClass: ${renderStringLiteral(key.operatorClass)}` : ""}${key.collation ? `, collation: ${renderStringLiteral(key.collation)}` : ""} }`
  }
  const expressionSql = tryRenderDdlExpressionSql(key.expression)
  if (expressionSql === null) {
    return undefined
  }
  return `{ expression: ${renderDdlExpressionCode(expressionSql, renderExpressionContext(table, context))}${key.order ? `, order: ${renderStringLiteral(key.order)}` : ""}${key.nulls ? `, nulls: ${renderStringLiteral(key.nulls)}` : ""}${key.operatorClass ? `, operatorClass: ${renderStringLiteral(key.operatorClass)}` : ""}${key.collation ? `, collation: ${renderStringLiteral(key.collation)}` : ""} }`
}

const renderColumnSelector = (columns: readonly string[]): string =>
  columns.length === 1
    ? `(table) => ${renderColumnAccess("table", columns[0]!)}`
    : `(table) => [${columns.map((column) => renderColumnAccess("table", column)).join(", ")}]`

const renderExternalColumnSelector = (identifier: string, columns: readonly string[]): string =>
  columns.length === 1
    ? `() => ${renderColumnAccess(identifier, columns[0]!)}`
    : `() => [${columns.map((column) => renderColumnAccess(identifier, column)).join(", ")}]`

const renderIndexKeyOptions = (key: IndexKeySpec): string => {
  const parts: string[] = []
  if (key.order !== undefined) {
    parts.push(`order: ${renderStringLiteral(key.order)}`)
  }
  if (key.nulls !== undefined) {
    parts.push(`nulls: ${renderStringLiteral(key.nulls)}`)
  }
  if (key.operatorClass !== undefined) {
    parts.push(`operatorClass: ${renderStringLiteral(key.operatorClass)}`)
  }
  if (key.collation !== undefined) {
    parts.push(`collation: ${renderStringLiteral(key.collation)}`)
  }
  return parts.length === 0 ? "" : `, { ${parts.join(", ")} }`
}

const renderIndexOption = (
  table: TableModel,
  option: Extract<TableOptionSpec, { readonly kind: "index" }>,
  context: RenderContext
): string => {
  const { Index, Pg } = context.imports
  // Mixed keys reference both the table parameter and imported expression helpers.
  const parameter = uniqueIdentifier("table", new Set(Object.values(context.imports)))
  const normalizedKeys = indexKeysOf(option)
  const includeColumns = normalizedIndexInclude(option)
  const renderedKeys = normalizedKeys
    .map((key) => renderIndexKey(key, table, context, parameter))
    .filter((key): key is string => key !== undefined)
  const baseColumns = Array.isArray(option.columns) && option.columns.length > 0
    ? option.columns
    : normalizedKeys.length > 0 && normalizedKeys[0]?.kind === "column"
      ? [normalizedKeys[0].column]
      : [table.columns[0]?.name ?? "__expression__"]
  const base = `${Index}.make(${renderColumnSelector(baseColumns)})`
  const pipes: string[] = []
  if (option.name) {
    pipes.push(`${Index}.named(${renderStringLiteral(option.name)})`)
  }
  if (option.unique === true) {
    pipes.push(`${Pg}.Index.uniqueIndex`)
  }
  if (option.method) {
    pipes.push(`${Pg}.Index.using(${renderStringLiteral(option.method)})`)
  }
  if (includeColumns.length > 0) {
    pipes.push(`${Pg}.Index.include(${renderColumnSelector(includeColumns)})`)
  }
  if (renderedKeys.length === 1) {
    const key = normalizedKeys[0]
    pipes.push(key?.kind === "column"
      ? `${Pg}.Index.key((table) => ${renderColumnAccess("table", key.column)}${renderIndexKeyOptions(key)})`
      : `${Pg}.Index.keys(() => [${renderedKeys[0]}])`)
  } else if (renderedKeys.length > 1) {
    pipes.push(`${Pg}.Index.keys((${parameter}) => [${renderedKeys.join(", ")}])`)
  }
  const predicateSql = tryRenderDdlExpressionSql(option.predicate)
  if (predicateSql !== null) {
    pipes.push(`${Pg}.Index.where(${renderDdlExpressionCode(predicateSql, renderExpressionContext(table, context))})`)
  }
  return renderPipeChain(base, pipes)
}

const renderColumnAccess = (
  identifier: string,
  columnName: string
): string =>
  isIdentifier(columnName)
    ? `${identifier}.${columnName}`
    : `${identifier}[${renderStringLiteral(columnName)}]`

const inlineForeignKeyColumn = (
  table: TableModel,
  option: Extract<TableOptionSpec, { readonly kind: "foreignKey" }>,
  cyclicTableKeys?: ReadonlySet<string>
): string | undefined => {
  if (option.columns.length !== 1) {
    return undefined
  }
  const reference = option.references()
  if (reference.columns.length !== 1) {
    return undefined
  }
  if (cyclicTableKeys?.has(schemaObjectKey(table.schemaName, table.name))) {
    return undefined
  }
  return schemaObjectKey(reference.schemaName, reference.tableName) === schemaObjectKey(table.schemaName, table.name)
    ? undefined
    : option.columns[0]
}

const inlineIndexColumn = (
  option: Extract<TableOptionSpec, { readonly kind: "index" }>
): {
  readonly column: string
  readonly order?: "asc" | "desc"
  readonly nulls?: "first" | "last"
  readonly operatorClass?: string
  readonly collation?: string
} | undefined => {
  const keys = indexKeysOf(option)
  if (keys.length !== 1) {
    return undefined
  }
  const key = keys[0]!
  return key.kind === "column"
    ? {
        column: key.column,
        order: key.order,
        nulls: key.nulls,
        operatorClass: key.operatorClass,
        collation: key.collation
      }
    : undefined
}

const renderInlineColumnOption = (
  table: TableModel,
  columnName: string,
  option: TableOptionSpec,
  context: RenderContext
): string | undefined => {
  const { Column, Pg } = context.imports
  switch (option.kind) {
    case "unique": {
      if (option.columns.length !== 1 || option.columns[0] !== columnName) {
        return undefined
      }
      const parts: string[] = []
      if (option.name !== undefined) {
        parts.push(`name: ${renderStringLiteral(option.name)}`)
      }
      if (option.nullsNotDistinct !== undefined) {
        parts.push(`nullsNotDistinct: ${String(option.nullsNotDistinct)}`)
      }
      if (option.deferrable !== undefined) {
        parts.push(`deferrable: ${String(option.deferrable)}`)
      }
      if (option.initiallyDeferred !== undefined) {
        parts.push(`initiallyDeferred: ${String(option.initiallyDeferred)}`)
      }
      return parts.length === 0
        ? `${Column}.unique`
        : `${Pg}.Column.unique.options({ ${parts.join(", ")} })`
    }
    case "foreignKey": {
      const inlineColumn = inlineForeignKeyColumn(table, option, context.cyclicTableKeys)
      if (inlineColumn === undefined || inlineColumn !== columnName) {
        return undefined
      }
      const reference = option.references()
      const targetKey = schemaObjectKey(reference.schemaName, reference.tableName)
      const target = context.bindingByKey.get(targetKey)
      const displayTargetKey = tableKey(reference.schemaName, reference.tableName)
      if (target === undefined || target.kind !== "table") {
        throw new Error(`Cannot render foreign key from ${tableKey(table.schemaName, table.name)} to missing source table '${displayTargetKey}'`)
      }
      const targetColumn = reference.columns[0]!
      const targetExpression = `() => ${renderColumnAccess(target.declaration.identifier, targetColumn)}`
      const simple =
        option.name === undefined &&
        option.onUpdate === undefined &&
        option.onDelete === undefined &&
        option.deferrable === undefined &&
        option.initiallyDeferred === undefined
      if (simple) {
        return `${Pg}.Column.foreignKey(${targetExpression})`
      }
      const parts: string[] = [`target: ${targetExpression}`]
      if (option.name !== undefined) {
        parts.push(`name: ${renderStringLiteral(option.name)}`)
      }
      if (option.onUpdate !== undefined) {
        parts.push(`onUpdate: ${renderStringLiteral(option.onUpdate)}`)
      }
      if (option.onDelete !== undefined) {
        parts.push(`onDelete: ${renderStringLiteral(option.onDelete)}`)
      }
      if (option.deferrable !== undefined) {
        parts.push(`deferrable: ${String(option.deferrable)}`)
      }
      if (option.initiallyDeferred !== undefined) {
        parts.push(`initiallyDeferred: ${String(option.initiallyDeferred)}`)
      }
      return `${Pg}.Column.foreignKey({ ${parts.join(", ")} })`
    }
    case "index": {
      if (option.unique === true) {
        return undefined
      }
      if (option.predicate !== undefined) {
        return undefined
      }
      const inlineColumn = inlineIndexColumn(option)
      if (inlineColumn === undefined || inlineColumn.column !== columnName) {
        return undefined
      }
      const simple =
        option.name === undefined &&
        option.method === undefined &&
        normalizedIndexInclude(option).length === 0 &&
        option.predicate === undefined &&
        inlineColumn.order === undefined &&
        inlineColumn.nulls === undefined &&
        inlineColumn.operatorClass === undefined &&
        inlineColumn.collation === undefined
      if (simple) {
        return `${Pg}.Column.index`
      }
      const parts: string[] = []
      if (option.name !== undefined) {
        parts.push(`name: ${renderStringLiteral(option.name)}`)
      }
      if (option.method !== undefined) {
        parts.push(`method: ${renderStringLiteral(option.method)}`)
      }
      const includeColumns = normalizedIndexInclude(option)
      if (includeColumns.length > 0) {
        parts.push(`include: [${includeColumns.map(renderStringLiteral).join(", ")}]`)
      }
      if (inlineColumn.order !== undefined) {
        parts.push(`order: ${renderStringLiteral(inlineColumn.order)}`)
      }
      if (inlineColumn.nulls !== undefined) {
        parts.push(`nulls: ${renderStringLiteral(inlineColumn.nulls)}`)
      }
      if (inlineColumn.operatorClass !== undefined) {
        parts.push(`operatorClass: ${renderStringLiteral(inlineColumn.operatorClass)}`)
      }
      if (inlineColumn.collation !== undefined) {
        parts.push(`collation: ${renderStringLiteral(inlineColumn.collation)}`)
      }
      return `${Pg}.Column.index({ ${parts.join(", ")} })`
    }
    default:
      return undefined
  }
}

const isInlineColumnOption = (option: TableOptionSpec): boolean => {
  switch (option.kind) {
    case "unique":
      return option.columns.length === 1
    case "foreignKey":
      return false
    case "index":
      return option.unique !== true && option.predicate === undefined && inlineIndexColumn(option) !== undefined
    default:
      return false
  }
}

const isInlineForeignKeyOption = (
  table: TableModel,
  option: Extract<TableOptionSpec, { readonly kind: "foreignKey" }>,
  cyclicTableKeys?: ReadonlySet<string>
): boolean => {
  if (option.columns.length !== 1) {
    return false
  }
  const reference = option.references()
  return reference.columns.length === 1 &&
    !cyclicTableKeys?.has(schemaObjectKey(table.schemaName, table.name)) &&
    schemaObjectKey(reference.schemaName, reference.tableName) !== schemaObjectKey(table.schemaName, table.name)
}

const renderTableOption = (
  table: TableModel,
  option: TableOptionSpec,
  context: RenderContext
): string => {
  const { Check, ForeignKey, Pg, PrimaryKey, Unique } = context.imports
  switch (option.kind) {
    case "primaryKey": {
      const pipes: string[] = []
      // Keep the selector directly in the table pipe for contextual typing of nullable tables.
      if (option.name && (option.name !== defaultConstraintName(table, option) || option.deferrable || option.initiallyDeferred)) {
        pipes.push(`${PrimaryKey}.named(${renderStringLiteral(option.name)})`)
      }
      if (option.deferrable === true) {
        pipes.push(`${Pg}.PrimaryKey.deferrable`)
      }
      if (option.initiallyDeferred === true) {
        pipes.push(`${Pg}.PrimaryKey.initiallyDeferred`)
      }
      return renderPipeChain(`${PrimaryKey}.make(${renderColumnSelector(option.columns)})`, pipes)
    }
    case "unique": {
      const pipes: string[] = []
      if (option.name) {
        pipes.push(`${Unique}.named(${renderStringLiteral(option.name)})`)
      }
      if (option.nullsNotDistinct === true) {
        pipes.push(`${Pg}.Unique.nullsNotDistinct`)
      }
      if (option.deferrable === true) {
        pipes.push(`${Pg}.Unique.deferrable`)
      }
      if (option.initiallyDeferred === true) {
        pipes.push(`${Pg}.Unique.initiallyDeferred`)
      }
      return renderPipeChain(`${Unique}.make(${renderColumnSelector(option.columns)})`, pipes)
    }
    case "index":
      return renderIndexOption(table, option, context)
    case "foreignKey": {
      const reference = option.references()
      const targetKey = schemaObjectKey(reference.schemaName, reference.tableName)
      const target = context.bindingByKey.get(targetKey)
      const displayTargetKey = tableKey(reference.schemaName, reference.tableName)
      if (target === undefined || target.kind !== "table") {
        throw new Error(`Cannot render foreign key from ${tableKey(table.schemaName, table.name)} to missing source table '${displayTargetKey}'`)
      }
      const pipes: string[] = []
      if (option.name) {
        pipes.push(`${ForeignKey}.named(${renderStringLiteral(option.name)})`)
      }
      if (option.onUpdate) {
        pipes.push(`${ForeignKey}.onUpdate(${renderStringLiteral(option.onUpdate)})`)
      }
      if (option.onDelete) {
        pipes.push(`${ForeignKey}.onDelete(${renderStringLiteral(option.onDelete)})`)
      }
      if (option.deferrable === true) {
        pipes.push(`${Pg}.ForeignKey.deferrable`)
      }
      if (option.initiallyDeferred === true) {
        pipes.push(`${Pg}.ForeignKey.initiallyDeferred`)
      }
      return renderPipeChain(
        `${ForeignKey}.make(${renderColumnSelector(option.columns)}, ${renderExternalColumnSelector(target.declaration.identifier, reference.columns)})`,
        pipes
      )
    }
    case "check":
      return renderPipeChain(
        `${Check}.make(${renderStringLiteral(option.name)}, ${renderDdlExpressionCode(renderDdlExpressionSql(option.predicate), renderExpressionContext(table, context))})`,
        option.noInherit === true ? [`${Pg}.Check.noInherit`] : []
      )
  }
}

const inlinePrimaryKeyColumn = (
  declaration: SourceDeclaration,
  table: TableModel
): string | undefined => {
  if (declaration.kind !== "tableClass") {
    return undefined
  }
  const primaryKeys = normalizedTableOptions(table)
    .filter((option): option is Extract<TableOptionSpec, { readonly kind: "primaryKey" }> => option.kind === "primaryKey")
  if (primaryKeys.length === 0) {
    return undefined
  }
  if (primaryKeys.length > 1) {
    throw new Error(`Class table '${tableKey(table.schemaName, table.name)}' has multiple primary-key declarations`)
  }
  const primaryKey = primaryKeys[0]!
  const defaultName = defaultConstraintName(table, primaryKey)
  if (
    primaryKey.columns.length !== 1 ||
    (primaryKey.name !== undefined && primaryKey.name !== defaultName) ||
    primaryKey.deferrable ||
    primaryKey.initiallyDeferred
  ) {
    throw new Error(`Class table '${tableKey(table.schemaName, table.name)}' cannot represent its primary key inline`)
  }
  return primaryKey.columns[0]
}

const renderFieldBlock = (
  declaration: SourceDeclaration,
  table: TableModel,
  context: RenderContext
): string => {
  const inlinePrimaryKey = inlinePrimaryKeyColumn(declaration, table)
  return `{
${table.columns.map((column) => `  ${renderPropertyKey(column.name)}: ${renderColumnDefinition(table, column, context, inlinePrimaryKey === column.name)}`).join(",\n")}
}`
}

const renderTableDeclaration = (
  declaration: SourceDeclaration,
  table: TableModel,
  context: RenderContext
): string => {
  const { Table } = context.imports
  const inlinePrimaryKey = inlinePrimaryKeyColumn(declaration, table)
  const normalizedOptions = normalizedTableOptions(table)
  const hasForeignKeys = normalizedOptions.some((option) => option.kind === "foreignKey" && !isInlineForeignKeyOption(table, option, context.cyclicTableKeys))
  const tableOptions = normalizedOptions.filter((option) =>
    !(declaration.kind === "tableClass" && option.kind === "primaryKey" && inlinePrimaryKey !== undefined) &&
    (option.kind !== "foreignKey" || (declaration.kind === "tableClass" && !isInlineForeignKeyOption(table, option, context.cyclicTableKeys))) &&
    !(option.kind !== "primaryKey" && isInlineColumnOption(option))
  )
  const renderedOptions = tableOptions.map((option) => renderTableOption(table, option, context))
  const fields = renderFieldBlock(declaration, table, context)
  const nameLiteral = renderStringLiteral(table.name)
  const schemaLiteral = table.schemaName && table.schemaName !== "public"
    ? `, ${renderStringLiteral(table.schemaName)}`
    : ""

  switch (declaration.kind) {
    case "tableFactory":
    case "tableSchema": {
      const make = declaration.kind === "tableFactory"
        ? `${Table}.make(${nameLiteral}, ${fields}${schemaLiteral})`
        : `${declaration.schemaBuilderIdentifier}.table(${nameLiteral}, ${fields})`
      return `${hasForeignKeys ? "let" : "const"} ${declaration.identifier} = ${renderPipeChain(make, renderedOptions)}`
    }
    case "tableClass": {
      const head = `class ${declaration.identifier} extends ${Table}.Class<${declaration.identifier}>(${nameLiteral}${schemaLiteral})(${fields})`
      if (renderedOptions.length === 0) {
        return `${head} {}`
      }
      return `${head} {\n${indent(`static override readonly [${Table}.options] = [\n${indent(renderedOptions.join(",\n"))}\n]`)}\n}`
    }
    default:
      throw new Error(`Cannot render table declaration for kind '${declaration.kind}'`)
  }
}

const renderTableForeignKeyUpdate = (
  declaration: SourceDeclaration,
  table: TableModel,
  context: RenderContext
): string | undefined => {
  if (declaration.kind === "tableClass") return undefined
  const foreignKeys = normalizedTableOptions(table).filter((option): option is Extract<TableOptionSpec, { readonly kind: "foreignKey" }> =>
    option.kind === "foreignKey" && !isInlineForeignKeyOption(table, option, context.cyclicTableKeys))
  if (foreignKeys.length === 0) {
    return undefined
  }
  return `${declaration.identifier} = ${renderPipeChain(
    declaration.identifier,
    foreignKeys.map((option) => renderTableOption(table, option, context))
  )}`
}

const renderSchemaFactoryExpression = (schemaName: string, Pg: string): string =>
  `${Pg}.Schema.make(${renderStringLiteral(schemaName)})`

const renderEnumDeclaration = (
  declaration: SourceDeclaration,
  enumType: EnumModel,
  Pg: string
): string => {
  const values = renderStringTuple(enumType.values)
  switch (declaration.kind) {
    case "enumFactory":
      return enumType.schemaName === undefined || enumType.schemaName === "public"
        ? `const ${declaration.identifier} = ${Pg}.enum(${renderStringLiteral(enumType.name)}, ${values})`
        : `const ${declaration.identifier} = ${renderSchemaFactoryExpression(enumType.schemaName, Pg)}.enum(${renderStringLiteral(enumType.name)}, ${values})`
    case "enumSchema":
      return `const ${declaration.identifier} = ${declaration.schemaBuilderIdentifier}.enum(${renderStringLiteral(enumType.name)}, ${values})`
    default:
      throw new Error(`Cannot render enum declaration for kind '${declaration.kind}'`)
  }
}

const renderDomainExpression = (domain: DomainModel, builder: string | undefined, context: RenderContext) =>
  renderDomain(domain, builder, (column) => {
    const key = schemaObjectKey(column.typeSchema, column.dbTypeKind)
    const typeKind = context.domains.has(key) ? "d" : context.enumKeys.has(key) ? "e" : undefined
    return renderColumnDefinition(
      { kind: "table", name: domain.name, schemaName: domain.schemaName, columns: [], options: [] },
      { ...column, typeKind },
      context, false
    )
  }, context.imports.Pg)

const renderRelated = (declaration: SourceDeclaration, model: RelatedModel, context: RenderContext): string => {
  const builder = "schemaBuilderIdentifier" in declaration ? declaration.schemaBuilderIdentifier : undefined
  const expression = model.kind === "domain" ? renderDomainExpression(model, builder, context)
    : model.kind === "sequence" ? renderManagedSequence(model, builder, context.imports.Pg)
    : renderView(model, context.imports.Pg)
  return `const ${declaration.identifier} = ${expression}`
}

const relatedAdditions = (additions: readonly PulledAddition[]) => {
  const related = additions.filter((addition): addition is PulledAddition & { readonly model: RelatedModel } =>
    addition.model.kind === "sequence" || addition.model.kind === "domain" || addition.model.kind === "view")
  // Domain bases and defaults can evaluate another declaration at module initialization.
  const edges = dependencies({
    dialect: "postgres", tables: [], enums: [],
    domains: related.flatMap(({ model }) => model.kind === "domain" ? [model] : []),
    sequences: related.flatMap(({ model }) => model.kind === "sequence" ? [model] : [])
  })
  const pending = new Map(related.map((addition) => [addition.key, addition]))
  const prerequisites = new Map<string, string[]>()
  for (const { object, requires } of edges) {
    if (requires.kind !== "sequence" && requires.kind !== "domain") continue
    const key = schemaObjectKey(object.schema, object.name)
    const before = prerequisites.get(key) ?? []
    before.push(schemaObjectKey(requires.schema, requires.name))
    prerequisites.set(key, before)
  }
  const ordered: typeof related = []
  const visiting = new Set<string>()
  const emit = (key: string): void => {
    const item = pending.get(key)
    if (item === undefined) return
    if (visiting.has(key)) throw new Error(`Domain dependency cycle at ${key}`)
    visiting.add(key)
    for (const parent of prerequisites.get(key) ?? []) emit(parent)
    visiting.delete(key)
    pending.delete(key)
    ordered.push(item)
  }
  for (const key of pending.keys()) emit(key)
  return ordered
}

type SequenceReference = {
  readonly schemaName?: string
  readonly name: string
}

type CanonicalSequence = SequenceReference & {
  readonly identifier: string
  readonly usageCount: number
}

const renderSequenceExpression = (
  sequence: SequenceReference,
  Pg: string,
  schemaBuilderIdentifier?: string,
  hoisted = false
): string => {
  const owner = sequence.schemaName === undefined || sequence.schemaName === "public"
    ? Pg
    : schemaBuilderIdentifier ?? renderSchemaFactoryExpression(sequence.schemaName, Pg)
  return `${owner}.sequence(${renderStringLiteral(sequence.name)}${hoisted ? ", { managed: false }" : ""})`
}

const renderSequenceDeclaration = (
  sequence: CanonicalSequence,
  Pg: string,
  schemaBuilderIdentifier?: string
): string =>
  `const ${sequence.identifier} = ${renderSequenceExpression(sequence, Pg, schemaBuilderIdentifier, true)}`

const referencedOutsideImports = (file: Program): Set<string> => {
  const names = new Set<string>()
  walkSource(file, (node) => {
    if (node.type === "ImportDeclaration") return false
    if (node.type === "Identifier" || node.type === "JSXIdentifier") names.add(node.name)
  })
  return names
}

// Resolve imports before allocating schema objects. Only a runtime import of the
// same export can satisfy an occupied name, including aliases from an earlier pull.
const planImports = (file: ParseResult, used: Set<string>) => {
  const namespaces = new Map<string, string>()
  const named = new Map<string, string>()
  const foreignKeys = new Set<string>()
  for (const { moduleRequest, entries } of file.module.staticImports) {
    const path = moduleRequest.value
    for (const { importName, localName, isType } of entries) {
      if (isType) continue
      const local = localName.value
      if (importName.kind === "NamespaceObject") {
        if (!namespaces.has(path) || namespaceImports.some(([name, module]) => module === path && name === local)) {
          namespaces.set(path, local)
        }
      } else if (isStandardModule(path) && importName.kind === "Name" && importName.name !== null) {
        const name = importName.name
        if (!named.has(name) || local === name) named.set(name, local)
        if (name === "ForeignKey") foreignKeys.add(local)
      }
    }
  }

  const imports = {} as ImportNames
  const missing: string[] = []
  const required = new Set<StandardImport>()
  for (const [name, path] of namespaceImports) {
    const existing = namespaces.get(path)
    if (existing && used.has(name)) imports[name] = existing
    else {
      imports[name] = uniqueIdentifier(name, used)
      missing.push(`import * as ${imports[name]} from "${path}"`)
    }
  }
  for (const name of standardImports) {
    const existing = named.get(name)
    if (existing && used.has(name)) imports[name] = existing
    else {
      imports[name] = uniqueIdentifier(name, used)
      required.add(name)
    }
  }
  return { imports, namespaces, foreignKeys, missing, required }
}

// Preserve user aliases and mixed imports that may serve declarations outside the pull filter.
const ensureImports = (file: ParseResult, contents: string, previous: Program, plan: ReturnType<typeof planImports>): string => {
  let currentReferences: Set<string> | undefined
  let previousReferences: Set<string> | undefined
  const { imports, required } = plan
  const canonical: Array<{ statement: StaticImport; names: readonly StandardImport[] }> = []
  let cleaned = contents
  for (const item of [...file.module.staticImports].reverse()) {
    const names: StandardImport[] = []
    for (const { importName, localName, isType } of item.entries) {
      if (isType) continue
      const name = localName.value
      if (importName.kind === "NamespaceObject") {
        const path = item.moduleRequest.value
        // Prune only a standalone generated namespace whose last use this pull removed.
        const generated = item.entries.length === 1 && Object.entries(extensionModules).some(
          ([module, alias]) => path === `effect-qb/postgres/${module}` && name.replace(/_\d+$/, "") === alias
        )
        if (generated && !(currentReferences ??= referencedOutsideImports(file.program)).has(name) &&
            (previousReferences ??= referencedOutsideImports(previous)).has(name)) {
          canonical.push({ statement: item, names: [] })
        }
      } else if (item.moduleRequest.value === "effect-qb" && importName.kind === "Name" &&
          importName.start === localName.start) {
        const standard = standardImports.find(key => key === name)
        if (standard) names.push(standard)
      }
    }
    if (names.length && names.length === item.entries.length) canonical.push({ statement: item, names })
  }
  const lines = plan.missing
  // Consolidate only when adding missing imports. Moving an already complete set
  // of partial imports on every pull would change ordering and leave blank lines.
  for (const { statement, names } of canonical) {
    if (names.length && !required.size) continue
    const rest = cleaned.slice(statement.end)
    cleaned = cleaned.slice(0, statement.start) + (names.length ? rest : rest.replace(/^\r?\n/, ""))
    for (const name of names) required.add(name)
  }
  if (required.size) {
    const specifiers = standardImports.filter(name => required.has(name))
      .map(name => name === imports[name] ? name : `${name} as ${imports[name]}`)
    lines.push(`import { ${specifiers.join(", ")} } from "effect-qb"`)
  }
  if (!lines.length) return cleaned
  return [lines.join("\n"), cleaned.trimStart()].join(previous.body.length ? "\n" : "\n\n")
}

// Reserved words in strict ES modules, plus names unsafe to shadow in generated code.
const reservedBindings = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete",
  "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public",
  "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var", "void",
  "while", "with", "yield"
])

const sanitizeIdentifier = (value: string): string => {
  const normalized = value.trim().replace(/[^A-Za-z0-9_$]+/g, "_").replace(/^_+|_+$/g, "")
  if (normalized.length === 0) {
    return "item"
  }
  return !/^[A-Za-z_$]/.test(normalized) || reservedBindings.has(normalized)
    ? `_${normalized}`
    : normalized
}

const uniqueIdentifier = (
  preferred: string,
  used: Set<string>
): string => {
  const base = sanitizeIdentifier(preferred)
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let index = 2
  while (used.has(`${base}_${index}`)) {
    index += 1
  }
  const identifier = `${base}_${index}`
  used.add(identifier)
  return identifier
}

const renderInlineEnumExpression = (
  enumType: EnumModel,
  Pg: string,
  schemaBuilderIdentifier?: string
): string => {
  const values = renderStringTuple(enumType.values)
  return enumType.schemaName === undefined || enumType.schemaName === "public"
    ? `${Pg}.enum(${renderStringLiteral(enumType.name)}, ${values})`
    : `${schemaBuilderIdentifier ?? renderSchemaFactoryExpression(enumType.schemaName, Pg)}.enum(${renderStringLiteral(enumType.name)}, ${values})`
}

const sequenceReferenceOfKey = (key: string): SequenceReference => {
  const [resolvedSchemaName, name] = JSON.parse(key) as [string, string]
  return {
    schemaName: resolvedSchemaName === "public" ? undefined : resolvedSchemaName,
    name
  }
}

const countRenderedTableUsages = (
  tables: readonly TableModel[],
  enumKeys: ReadonlySet<string>
): {
  readonly enumUsageByKey: ReadonlyMap<string, number>
  readonly sequenceUsageByKey: ReadonlyMap<string, number>
} => {
  const enumUsageByKey = new Map<string, number>()
  const sequenceUsageByKey = new Map<string, number>()
  for (const table of tables) {
    const usage = countTableReferences({ ...table, options: normalizedTableOptions(table) }, enumKeys, "public")
    for (const [key, count] of usage.enumUsageByKey) {
      enumUsageByKey.set(key, (enumUsageByKey.get(key) ?? 0) + count)
    }
    for (const [key, count] of usage.sequenceUsageByKey) {
      sequenceUsageByKey.set(key, (sequenceUsageByKey.get(key) ?? 0) + count)
    }
  }
  return {
    enumUsageByKey,
    sequenceUsageByKey
  }
}

const renderCanonicalNewModule = (
  additions: readonly PulledAddition[],
  baseContext: RenderContext,
  usedIdentifiers: Set<string>
): string => {
  const { Pg } = baseContext.imports
  const tables = additions.filter((addition): addition is PulledAddition & { readonly kind: "table"; readonly model: TableModel } => addition.kind === "table")
  const enums = additions.filter((addition): addition is PulledAddition & { readonly kind: "enum"; readonly model: EnumModel } => addition.kind === "enum")
  const related = relatedAdditions(additions)
  const schemaName = additions[0]?.model.schemaName
  const schemaBuilderIdentifier = schemaName !== undefined && schemaName !== "public"
    ? uniqueIdentifier(schemaName, usedIdentifiers)
    : undefined
  const normalizeDeclaration = <Declaration extends SourceDeclaration>(declaration: Declaration): Declaration =>
    (schemaBuilderIdentifier === undefined || !("schemaBuilderIdentifier" in declaration)
      ? declaration
      : {
          ...declaration,
          schemaBuilderIdentifier
        }) as Declaration

  const {
    enumUsageByKey,
    sequenceUsageByKey
  } = countRenderedTableUsages(
    tables.map((addition) => addition.model),
    baseContext.enumKeys
  )

  const enumExpressionByKey = new Map<string, string>()
  const hoistedEnumDeclarations: string[] = []
  const hoistedEnumExports: string[] = []
  for (const addition of enums) {
    const key = schemaObjectKey(addition.model.schemaName, addition.model.name)
    const usageCount = enumUsageByKey.get(key) ?? 0
    const hoist = usageCount !== 1
    enumExpressionByKey.set(
      key,
      hoist
        ? addition.declaration.identifier
        : renderInlineEnumExpression(addition.model, Pg, schemaBuilderIdentifier)
    )
    if (hoist) {
      hoistedEnumDeclarations.push(renderEnumDeclaration(normalizeDeclaration(addition.declaration), addition.model, Pg))
      hoistedEnumExports.push(addition.declaration.identifier)
    }
  }

  const hoistedSequences: CanonicalSequence[] = []
  const sequenceExpressionByKey = new Map<string, string>()
  const domainExpressionByKey = new Map<string, string>()
  for (const item of related) {
    if (item.kind === "sequence") sequenceExpressionByKey.set(item.key, item.declaration.identifier)
    if (item.kind === "domain") domainExpressionByKey.set(item.key, item.declaration.identifier)
  }
  for (const [key, usageCount] of sequenceUsageByKey) {
    if (sequenceExpressionByKey.has(key)) continue
    const sequenceReference = sequenceReferenceOfKey(key)
    if (usageCount === 1) {
      sequenceExpressionByKey.set(key, renderSequenceExpression(sequenceReference, Pg, sequenceReference.schemaName === schemaName ? schemaBuilderIdentifier : undefined))
      continue
    }
    const identifier = uniqueIdentifier(sequenceReference.name, usedIdentifiers)
    const sequence = {
      schemaName: sequenceReference.schemaName,
      name: sequenceReference.name,
      identifier,
      usageCount
    } satisfies CanonicalSequence
    hoistedSequences.push(sequence)
    sequenceExpressionByKey.set(key, identifier)
  }

  const fileContext: RenderContext = {
    ...baseContext,
    domainExpressionByKey,
    enumExpressionByKey,
    sequenceExpressionByKey,
    cyclicTableKeys: collectCyclicTableKeys(tables.map((addition) => addition.model))
  }
  const orderedTables = sortTableAdditionsByDependency(tables)

  const body: string[] = []
  if (schemaBuilderIdentifier !== undefined) {
    body.push(`const ${schemaBuilderIdentifier} = ${renderSchemaFactoryExpression(schemaName!, Pg)}`)
  }
  body.push(...hoistedSequences.map((sequence) => renderSequenceDeclaration(sequence, Pg, sequence.schemaName === schemaName ? schemaBuilderIdentifier : undefined)))
  body.push(...hoistedEnumDeclarations)
  body.push(...related.map(({ declaration, model }) => renderRelated(normalizeDeclaration(declaration), model, fileContext)))
  body.push(...orderedTables.map((addition) => renderTableDeclaration(normalizeDeclaration(addition.declaration), addition.model, fileContext)))
  body.push(...orderedTables.flatMap((addition) => {
    const update = renderTableForeignKeyUpdate(normalizeDeclaration(addition.declaration), addition.model, fileContext)
    return update === undefined ? [] : [update]
  }))
  const exportNames = [
    ...orderedTables.map((addition) => addition.declaration.identifier),
    ...hoistedEnumExports,
    ...related.map(({ declaration }) => declaration.identifier)
  ]
  const exportBlock = exportNames.length === 0
    ? ""
    : `export { ${exportNames.join(", ")} }`
  return `${[...body, exportBlock].filter((value) => value.length > 0).join("\n\n")}\n`
}

const inferSourceRoot = (
  cwd: string,
  includes: readonly string[],
  paths: Path.Path
): string => {
  const first = includes[0] ?? "src/**/*.ts"
  const wildcard = first.search(/[*?{\[]/)
  const prefix = wildcard === -1 ? first : first.slice(0, wildcard)
  if (prefix.length === 0) {
    return cwd
  }
  if (prefix.endsWith("/")) {
    return paths.resolve(cwd, prefix)
  }
  if (paths.extname(prefix).length > 0) {
    return paths.resolve(cwd, paths.dirname(prefix))
  }
  return paths.resolve(cwd, prefix)
}

// Reserve all existing bindings, including declarations outside the pull filter.
const moduleBindings = (file: Program): Set<string> => {
  const names = new Set<string>()
  const reserve = (binding: BindingPattern | BindingRestElement): void => {
    switch (binding.type) {
      case "Identifier":
        names.add(binding.name)
        break
      case "AssignmentPattern":
        reserve(binding.left)
        break
      case "RestElement":
        reserve(binding.argument)
        break
      case "ObjectPattern":
        for (const item of binding.properties) reserve(item.type === "Property" ? item.value : item)
        break
      case "ArrayPattern":
        for (const item of binding.elements) if (item) reserve(item)
        break
    }
  }
  walkSource(file, (node) => {
    // A var inside a module-level block still competes with imports.
    if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" ||
        node.type === "ClassExpression") return false
    if (node.type === "VariableDeclarator") reserve(node.id)
    if (node.type === "FunctionDeclaration" || node.type === "TSDeclareFunction" ||
        node.type === "ClassDeclaration" || node.type === "TSEnumDeclaration" ||
        node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration" ||
        node.type === "TSModuleDeclaration" || node.type === "TSImportEqualsDeclaration") {
      if (node.id?.type === "Identifier") names.add(node.id.name)
      return false
    }
    if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers) names.add(specifier.local.name)
    }
    if (node.type === "ExportSpecifier" && node.exported.type === "Identifier") names.add(node.exported.name)
  })
  return names
}

// Multi-column and cyclic foreign keys are emitted as a separate assignment.
// Reuse that exact statement on subsequent pulls, preserving unrelated code.
const foreignKeyAssignments = (file: Program, contents: string, aliases: ReadonlySet<string>) => {
  const assignments = new Map<string, ExpressionStatement[]>()
  const factories = Array.from(aliases, name => `${name}.make(`)
  for (const stmt of file.body) {
    if (stmt.type !== "ExpressionStatement" || stmt.expression.type !== "AssignmentExpression") continue
    const { left, operator, right } = stmt.expression
    if (left.type !== "Identifier" || operator !== "=") continue
    const value = unwrapChain(right)
    let base = value
    while (base.type === "CallExpression" && isMember(base.callee) &&
           base.callee.property.name === "pipe" && base.arguments.length &&
           base.arguments.every(argument => factories.some(factory => contents.startsWith(factory, argument.start)))) {
      base = unwrapChain(base.callee.object)
    }
    if (base === value || base.type !== "Identifier" || base.name !== left.name) continue
    const entries = assignments.get(left.name) ?? []
    entries.push(stmt)
    assignments.set(left.name, entries)
  }
  return assignments
}

const renderDeclaredModule = (
  file: ParseResult,
  original: string,
  declarations: readonly string[],
  exportNames: readonly string[]
): string => {
  const last = file.program.body.at(-1)
  if (last?.type === "ExportNamedDeclaration" && last.exportKind !== "type" &&
      !last.source && !last.declaration && exportNames.length) {
    // Merge into a terminal local export list while preserving aliases, comments
    // and any trailing comma. Never replace intervening application statements.
    const previous = last.specifiers.at(-1)
    const start = last.start
    let end = previous?.end
    if (end === undefined) {
      // Oxc gives an empty list no span of its own. Skip braces inside comments.
      let open = original.indexOf("{", start)
      for (const comment of file.comments) {
        if (comment.start > open) break
        if (comment.end > open) open = original.indexOf("{", comment.end)
      }
      end = open + 1
    }
    const exports = original.slice(start, end) + (previous ? ", " : " ") + exportNames.join(", ") + original.slice(end)
    return [original.slice(0, start).trimEnd(), ...declarations, exports].filter(Boolean).join("\n\n")
  }
  const block = [...declarations, exportNames.length ? `export { ${exportNames.join(", ")} }` : ""]
  return [original.trimEnd(), ...block].filter(Boolean).join("\n\n") + "\n"
}

export const planPostgresPullEffect = (
  cwd: string,
  source: {
    readonly include: readonly string[]
    readonly exclude?: readonly string[]
  },
  discovered: DiscoveredSourceSchema,
  database: CatalogModel,
  filter?: FilterConfig
): Effect.Effect<PullPlan, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const bindingByKey = new Map(discovered.bindings.map((binding) => [binding.key, binding]))
  const databaseTablesByKey = new Map(database.tables.map((table) => [schemaObjectKey(table.schemaName, table.name), table]))
  const databaseEnumsByKey = new Map(database.enums.map((enumType) => [schemaObjectKey(enumType.schemaName, enumType.name), enumType]))
  const warnings = [...foreignKeyCycleWarnings(database.tables)]
  for (const owner of [...database.tables, ...database.domains ?? []]) {
    const constraints = owner.kind === "table" ? owner.options : owner.checks
    for (const constraint of constraints) {
      if (typeof constraint !== "object" || !constraint || !("validated" in constraint) || constraint.validated !== false) continue
      const name = [owner.schemaName ?? "public", owner.name, constraint.name ?? "(unnamed)"].map(renderSqlIdentifier).join(".")
      warnings.push(`${name} is NOT VALID. Generated declarations request validation. Use a snapshot to preserve the pending state.`)
    }
  }
  const context = {
    extensions: database.extensions,
    domains: new Map((database.domains ?? []).map((domain) => [schemaObjectKey(domain.schemaName, domain.name), domain])),
    enumKeys: new Set(databaseEnumsByKey.keys())
  }
  const sourceRoot = inferSourceRoot(cwd, source.include, paths)

  const schemaFilePathByName = new Map<string, string>()
  const builders = new Map<string, { identifier: string; firstUse: number }>()
  const builderFor = (filePath: string, schema?: string, before = Infinity) => {
    const builder = builders.get(JSON.stringify([filePath, schema ?? "public"]))
    return builder && builder.firstUse <= before ? builder.identifier : undefined
  }
  const schemaFile = (name: string) =>
    schemaFilePathByName.get(name) ?? paths.resolve(sourceRoot, `${encodeURIComponent(name)}.schema.ts`)
  for (const binding of discovered.bindings) {
    const schemaName = binding.kind === "table"
      ? schemaNameOfTable(toTableModel(binding.value as Parameters<typeof toTableModel>[0]))
      : (JSON.parse(binding.key) as [string, string])[0]
    if ("schemaBuilderIdentifier" in binding.declaration) {
      const key = JSON.stringify([binding.declaration.filePath, schemaName])
      if (!builders.has(key)) {
        builders.set(key, { identifier: binding.declaration.schemaBuilderIdentifier, firstUse: binding.declaration.start })
      }
    }
    if (!schemaFilePathByName.has(schemaName)) {
      schemaFilePathByName.set(schemaName, binding.declaration.filePath)
    }
  }

  const matchedSourceBindings = new Set<SourceBinding>()
  const matchedDbTableKeys = new Set<string>()
  const matchedDbEnumKeys = new Set<string>()
  const replacementModels = new Map<SourceBinding, PullObject>()
  type FilePlan = {
    readonly original: string
    readonly replacements: SourceBinding[]
    readonly additions: PullObject[]
  }
  const filePlans = new Map<string, FilePlan>()

  const ensureFilePlan = (filePath: string): Effect.Effect<FilePlan, unknown> => Effect.gen(function*() {
    const existing = filePlans.get(filePath)
    if (existing !== undefined) {
      return existing
    }
    const original = yield* fs.readFileString(filePath).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeed("")
      )
    )
    const created: FilePlan = { original, replacements: [], additions: [] }
    filePlans.set(filePath, created)
    return created
  })

  const scheduleReplacement = (
    binding: SourceBinding,
    model: PullObject
  ): Effect.Effect<void, unknown> => Effect.gen(function*() {
    const plan = yield* ensureFilePlan(binding.declaration.filePath)
    plan.replacements.push(binding)
    bindingByKey.set(schemaObjectKey(model.schemaName, model.name), binding)
    replacementModels.set(binding, model)
  })

  for (const [key, table] of databaseTablesByKey) {
    const binding = bindingByKey.get(key)
    if (binding !== undefined && binding.kind === "table") {
      matchedSourceBindings.add(binding)
      matchedDbTableKeys.add(key)
      yield* scheduleReplacement(binding, table)
    }
  }

  for (const [key, enumType] of databaseEnumsByKey) {
    const binding = bindingByKey.get(key)
    if (binding !== undefined && binding.kind === "enum") {
      matchedSourceBindings.add(binding)
      matchedDbEnumKeys.add(key)
      yield* scheduleReplacement(binding, enumType)
    }
  }

  const overloads = new Set(database.textFunctionOverloads)
  const tableShape = (table: TableModel) =>
    tableShapeSignature({ ...table, options: comparableOptions(table) }, overloads)
  const renameTablePairs = pairUniqueBySignature(
    discovered.bindings.filter((binding) => binding.kind === "table" && !matchedSourceBindings.has(binding)),
    database.tables.filter((table) => !matchedDbTableKeys.has(schemaObjectKey(table.schemaName, table.name))),
    (binding) => tableShape(toTableModel(binding.value as any)),
    tableShape
  )
  for (const { source: binding, db: table } of renameTablePairs) {
    matchedSourceBindings.add(binding)
    matchedDbTableKeys.add(schemaObjectKey(table.schemaName, table.name))
    yield* scheduleReplacement(binding, table)
  }

  const renameEnumPairs = pairUniqueBySignature(
    discovered.bindings.filter((binding) => binding.kind === "enum" && !matchedSourceBindings.has(binding)),
    database.enums.filter((enumType) => !matchedDbEnumKeys.has(schemaObjectKey(enumType.schemaName, enumType.name))),
    (binding) => enumShapeSignature(toEnumModel(binding.value as any)),
    (enumType) => enumShapeSignature(enumType)
  )
  for (const { source: binding, db: enumType } of renameEnumPairs) {
    matchedSourceBindings.add(binding)
    matchedDbEnumKeys.add(schemaObjectKey(enumType.schemaName, enumType.name))
    yield* scheduleReplacement(binding, enumType)
  }

  const additions: PullObject[] = [
    ...database.tables.filter(table => !matchedDbTableKeys.has(schemaObjectKey(table.schemaName, table.name))),
    ...database.enums.filter(item => !matchedDbEnumKeys.has(schemaObjectKey(item.schemaName, item.name)))
  ]

  const existingViews = new Map((discovered.model.views ?? []).map((view) => [schemaObjectKey(view.schemaName, view.name), view]))
  const unmanagedDomains = new Set((discovered.model.domains ?? []).filter((item) => !item.managed)
    .map((item) => schemaObjectKey(item.schemaName, item.name)))
  const managedSequences = new Set((discovered.model.sequences ?? []).filter((item) => item.managed)
    .map((item) => schemaObjectKey(item.schemaName, item.name)))
  for (const model of [...database.domains ?? [], ...database.sequences ?? [], ...database.views ?? []]) {
    const schemaName = model.schemaName ?? "public"
    const key = schemaObjectKey(schemaName, model.name)
    const binding = bindingByKey.get(key)
    if (binding?.kind === model.kind) {
      if (model.kind === "view") {
        const current = existingViews.get(key)
        if (!current || !sameView(current, model)) {
          warnings.push(`view ${schemaName}.${model.name} differs from its declaration, preserving the source query and codecs`)
        }
      } else if (model.kind === "domain") {
        if (!unmanagedDomains.has(key)) yield* scheduleReplacement(binding, { ...model, managed: true })
      } else if (managedSequences.has(key)) {
        yield* scheduleReplacement(binding, { ...model, managed: true })
      }
      continue
    }
    const named = filter?.tables?.includes(model.name)
    if (model.kind === "view" && !named) continue
    if (model.kind === "sequence" && !model.managed && !named) continue
    additions.push(model)
  }

  for (const model of additions) {
    const plan = yield* ensureFilePlan(schemaFile(model.schemaName ?? "public"))
    plan.additions.push(model)
  }

  const updates: PullFileUpdate[] = []
  for (const [filePath, plan] of filePlans) {
    const original = yield* parseSchemaSource(filePath, plan.original)
    const sourceFile = original.program
    const usedIdentifiers = moduleBindings(sourceFile)
    const importPlan = planImports(original, usedIdentifiers)
    const { imports } = importPlan
    const newFile = plan.original.trim().length === 0
    const syntheticAdditions = plan.additions.map((model, sourceIndex): PulledAddition => {
      const identifier = uniqueIdentifier(model.name, usedIdentifiers)
      const schema = model.schemaName ?? "public"
      // Discovery sees an inline Schema.make(...).table(...) as a table factory.
      // Use that form from the start unless the file has its own named builder.
      const builder = schema === "public" || model.kind === "view" ? undefined
        : newFile ? sanitizeIdentifier(schema) : builderFor(filePath, schema)
      const declaration: SourceDeclaration = {
        filePath, identifier, start: 0, end: 0,
        ...(builder === undefined
          ? { kind: `${model.kind}Factory` as const }
          : { kind: `${model.kind}Schema` as const, schemaBuilderIdentifier: builder })
      }
      return { declaration, kind: model.kind, key: schemaObjectKey(schema, model.name), value: model, model, sourceIndex }
    })
    const combinedBindingByKey = new Map(bindingByKey)
    for (const binding of syntheticAdditions) combinedBindingByKey.set(binding.key, binding)
    const tableModelsToRender = [
      ...plan.replacements
        .filter((binding): binding is SourceBinding & { readonly kind: "table" } => binding.kind === "table")
        .map((binding) => replacementModels.get(binding) as TableModel),
      ...syntheticAdditions
        .filter((binding): binding is PulledAddition & { readonly kind: "table"; readonly model: TableModel } => binding.kind === "table")
        .map((binding) => binding.model)
    ]
    const fileUsage = countRenderedTableUsages(tableModelsToRender, context.enumKeys)
    const firstUse = plan.replacements.reduce((start, binding) => Math.min(start, binding.declaration.start), Infinity)
    const domainExpressionByKey = new Map<string, string>()
    const enumExpressionByKey = new Map<string, string>()
    const sequenceExpressionByKey = new Map<string, string>()
    for (const [key, model] of databaseEnumsByKey) {
      enumExpressionByKey.set(key, renderInlineEnumExpression(model, imports.Pg, builderFor(filePath, model.schemaName, firstUse)))
    }
    for (const key of fileUsage.sequenceUsageByKey.keys()) {
      const reference = sequenceReferenceOfKey(key)
      sequenceExpressionByKey.set(key, renderSequenceExpression(reference, imports.Pg, builderFor(filePath, reference.schemaName, firstUse)))
    }
    const extensionImports = new Map<string, string>()
    const fileContext: RenderContext = {
      ...context,
      imports,
      useModule(path) {
        const specifier = `effect-qb/postgres/${path}`
        const existing = importPlan.namespaces.get(specifier) ?? extensionImports.get(specifier)
        if (existing) return existing
        const alias = uniqueIdentifier(extensionModules[path], usedIdentifiers)
        extensionImports.set(specifier, alias)
        return alias
      },
      domainExpressionByKey,
      bindingByKey: combinedBindingByKey,
      enumExpressionByKey,
      sequenceExpressionByKey,
      cyclicTableKeys: collectCyclicTableKeys(tableModelsToRender)
    }

    const assignments = foreignKeyAssignments(sourceFile, plan.original, importPlan.foreignKeys)
    const edits: Array<{ start: number; end: number; text: string }> = []
    // Evaluate eager references in source order. Inline any prerequisite whose
    // declaration occurs later. Foreign key callbacks are lazy and may look ahead.
    for (const binding of discovered.bindings) {
      const { declaration } = binding
      if (declaration.filePath !== filePath) continue
      const model = replacementModels.get(binding)
      if (model) {
        const { start, end, identifier } = declaration
        const original = plan.original.slice(start, end)
        const rendered = model.kind === "table"
          ? renderTableDeclaration(declaration, model, fileContext)
          : model.kind === "enum" ? renderEnumDeclaration(declaration, model, imports.Pg)
          : renderRelated(declaration, model, fileContext)
        const prefix = original.startsWith("export default ") ? "export default " : original.startsWith("export ") ? "export " : ""
        let text = prefix + rendered
        if (model.kind === "table") {
          const update = renderTableForeignKeyUpdate(declaration, model, fileContext)
          const previous = assignments.get(identifier) ?? []
          if (update && !previous.length) text += "\n" + update
          for (const [index, stmt] of previous.entries()) {
            edits.push({ start: stmt.start, end: stmt.end,
              text: index === 0 && update ? update + (plan.original[stmt.end - 1] === ";" ? ";" : "") : "" })
          }
        }
        edits.push({ start, end, text: text + (original.endsWith(";") ? ";" : "") })
      }
      const key = model ? schemaObjectKey(model.schemaName, model.name) : binding.key
      if (binding.kind === "domain") domainExpressionByKey.set(key, declaration.identifier)
      if (binding.kind === "sequence") sequenceExpressionByKey.set(key, declaration.identifier)
      if (binding.kind === "enum") enumExpressionByKey.set(key, declaration.identifier)
    }
    let next = plan.original
    for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
      next = next.slice(0, start) + text + next.slice(end)
    }

    if (plan.additions.length > 0) {
      if (newFile) {
        next = renderCanonicalNewModule(syntheticAdditions, fileContext, usedIdentifiers)
      } else {
        const orderedTables = sortTableAdditionsByDependency(
          syntheticAdditions.filter((binding): binding is PulledAddition & { readonly kind: "table"; readonly model: TableModel } =>
            binding.kind === "table")
        )
        const renderedEnumAdditions = syntheticAdditions.filter((binding): binding is PulledAddition & { readonly kind: "enum"; readonly model: EnumModel } =>
          binding.kind === "enum" && (fileUsage.enumUsageByKey.get(binding.key) ?? 0) === 0
        )
        const related = relatedAdditions(syntheticAdditions)
        for (const item of renderedEnumAdditions) enumExpressionByKey.set(item.key, item.declaration.identifier)
        for (const item of related) {
          if (item.kind === "domain") domainExpressionByKey.set(item.key, item.declaration.identifier)
          if (item.kind === "sequence") sequenceExpressionByKey.set(item.key, item.declaration.identifier)
        }
        const renderedAdditions = [
          ...renderedEnumAdditions.map((binding) => renderEnumDeclaration(binding.declaration, binding.model, imports.Pg)),
          ...related.map((item) => renderRelated(item.declaration, item.model, fileContext)),
          ...orderedTables.map((binding) => renderTableDeclaration(
            binding.declaration,
            binding.model as TableModel,
            fileContext
          )),
          ...orderedTables.flatMap((binding) => {
            const update = renderTableForeignKeyUpdate(
              binding.declaration,
              binding.model as TableModel,
              fileContext
            )
            return update === undefined ? [] : [update]
          })
        ]
        next = renderDeclaredModule(
          yield* parseSchemaSource(filePath, next),
          next,
          renderedAdditions,
          [
            ...orderedTables
              .map((binding) => binding.declaration.identifier),
            ...renderedEnumAdditions.map((binding) => binding.declaration.identifier),
            ...related.map((item) => item.declaration.identifier)
          ]
        )
      }
    }

    const rendered = newFile ? original : yield* parseSchemaSource(filePath, next)
    next = ensureImports(rendered, next, sourceFile, importPlan)
    if (extensionImports.size) {
      const lines = Array.from(extensionImports, ([path, alias]) => `import * as ${alias} from "${path}"`)
      next = lines.join("\n") + "\n" + next
    }
    if (next !== plan.original) {
      updates.push({
        filePath,
        before: plan.original,
        after: next
      })
    }
  }

  return {
    updates,
    ...(warnings.length === 0 ? {} : { warnings })
  }
})

export const planPostgresPull = (
  cwd: string,
  source: {
    readonly include: readonly string[]
    readonly exclude?: readonly string[]
  },
  discovered: DiscoveredSourceSchema,
  database: CatalogModel,
  filter?: FilterConfig
): Promise<PullPlan> =>
  runNodePlatform(planPostgresPullEffect(cwd, source, discovered, database, filter))

export const applyPullPlanEffect = (
  plan: PullPlan
): Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    for (const update of plan.updates) {
      yield* fs.makeDirectory(paths.dirname(update.filePath), { recursive: true })
      yield* fs.writeFileString(update.filePath, update.after)
    }
  })

export const applyPullPlan = (plan: PullPlan): Promise<void> =>
  runNodePlatform(applyPullPlanEffect(plan))

export const summarizePullPlanEffect = (
  cwd: string,
  plan: PullPlan
): Effect.Effect<readonly string[], never, Path.Path> =>
  Effect.map(Path.Path, (paths) =>
    [
      ...plan.updates.map((update) =>
        `${update.before.length === 0 ? "create" : "update"} ${paths.relative(cwd, update.filePath)}`
      ),
      ...(plan.warnings ?? []).map((warning) => `warning: ${warning}`)
    ])

export const summarizePullPlan = (cwd: string, plan: PullPlan): readonly string[] =>
  runNodePath(summarizePullPlanEffect(cwd, plan))
