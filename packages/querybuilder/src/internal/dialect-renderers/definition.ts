import * as Casing from "../casing.js"
import type { RenderState, SqlDialect } from "../dialect.js"
import type { DdlClause, FromClause } from "../query/ast.js"
import { renderReferentialAction, validateOptions, type DdlExpressionLike, type TableOptionSpec } from "../table-options.js"
import * as Table from "../table-state.js"
import { casingForTable, quoteColumn, quoteReferenceColumn, renderReferenceTable } from "./source-context.js"

type ColumnSql = (
  dialect: SqlDialect,
  state: RenderState,
  name: string,
  column: Table.AnyTable[typeof Table.TypeId]["fields"][string],
  tableName: string,
  casing: Casing.Options | undefined
) => string

type CheckSql = (predicate: DdlExpressionLike, state: RenderState, dialect: SqlDialect) => string

type Definition = {
  [Kind in DdlClause["kind"]]: {
    readonly kind: Kind
    readonly target: FromClause
    readonly ddl: Extract<DdlClause, { kind: Kind }>
  }
}[DdlClause["kind"]]

/** The outer statement determines the operation. Its payload only supplies the options. */
export const renderDefinition = (
  ast: Parameters<SqlDialect["renderQueryAst"]>[0],
  state: RenderState,
  dialect: SqlDialect,
  columnSql: ColumnSql,
  checkSql: CheckSql
): string => {
  const { kind, target, ddl } = ast as Definition
  const engine = dialect.name
  const postgres = engine === "postgres"
  const source = () => dialect.renderSourceReference(target.source, target.tableName, target.baseTableName, state, dialect)
  const table = target.source as Table.AnyTable
  const columns = (keys: readonly string[]) =>
    keys.map(key => quoteColumn(key, state, dialect, target.tableName)).join(", ")

  if (kind === "dropTable") {
    if (engine === "standard" && ddl.ifExists) throw new Error("Unsupported standard drop table options")
    return `drop table${ddl.ifExists ? " if exists" : ""} ${source()}`
  }

  if (kind === "createIndex" || kind === "dropIndex") {
    const create = kind === "createIndex"
    const conditional = create ? ddl.ifNotExists : ddl.ifExists
    if (conditional && (engine === "standard" || engine === "mysql")) {
      throw new Error(`Unsupported ${engine} ${create ? "create" : "drop"} index options`)
    }
    const qualified = postgres && !create
    const hasTable = !qualified || (typeof table === "object" && table !== null && Table.TypeId in table)
    const casing = hasTable ? casingForTable(table, state) : state.casing
    const schema = qualified && hasTable ? table[Table.TypeId].schemaName : undefined
    const schemaName = schema === undefined ? undefined : Casing.applyCategory(casing, "schemas", schema)
    const index = Casing.applyCategory(casing, "indexes", ddl.name)
    const prefix = schemaName === undefined || schema === "public" ? "" : dialect.quoteIdentifier(schemaName) + "."
    const name = dialect.quoteIdentifier(index)
    if (create) {
      return `create${ddl.unique ? " unique" : ""} index${conditional ? " if not exists" : ""} ${name} on ${source()} (${columns(ddl.columns)})`
    }
    const suffix = postgres || engine === "sqlite" ? "" : ` on ${source()}`
    return `drop index${conditional ? " if exists" : ""} ${prefix}${name}${suffix}`
  }

  const { ifNotExists } = ddl
  if (engine === "standard" && ifNotExists) throw new Error("Unsupported standard create table options")
  const metadata = table[Table.TypeId]
  const casing = casingForTable(table, state)
  const fields = metadata.fields
  const definitions = Object.entries(fields).map(([name, column]) =>
    columnSql(dialect, state, name, column, target.tableName, casing)
  )
  const options = table[Table.OptionsSymbol]
  const specs: readonly TableOptionSpec[] = Array.isArray(options) ? options : [options]
  validateOptions(metadata.name, fields, specs, casing)
  for (const option of specs) {
    if (typeof option !== "object" || option === null || !("kind" in option)) continue
    switch (option.kind) {
      case "primaryKey":
      case "unique":
      case "foreignKey": {
        const kind = { primaryKey: "primary key", unique: "unique", foreignKey: "foreign key" }[option.kind]
        const nullsNotDistinct = option.kind === "unique" && option.nullsNotDistinct
        const deferred = option.deferrable || option.initiallyDeferred
        const sqliteForeignKey = engine === "sqlite" && option.kind === "foreignKey"
        if (!postgres && (nullsNotDistinct || (deferred && !sqliteForeignKey))) {
          throw new Error(`Unsupported ${engine} ${kind} constraint options`)
        }
        const foreignKey = option.kind === "foreignKey" ? {
          reference: typeof option.references === "function" ? option.references() : option.references,
          actions: option
        } : undefined
        const name = option.name
          ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(casing, "constraints", option.name))} `
          : ""
        let constraint = `${name}${kind}${nullsNotDistinct ? " nulls not distinct" : ""} (${columns(option.columns)})`
        if (foreignKey) {
          const { reference, actions } = foreignKey
          const tableName = renderReferenceTable(reference, state, dialect)
          const targets = reference.columns.map(key => quoteReferenceColumn(key, reference, state, dialect))
          constraint += ` references ${tableName} (${targets.join(", ")})`
          if (actions.onDelete !== undefined) constraint += ` on delete ${renderReferentialAction(actions.onDelete)}`
          if (actions.onUpdate !== undefined) constraint += ` on update ${renderReferentialAction(actions.onUpdate)}`
        }
        if (option.deferrable) constraint += option.initiallyDeferred ? " deferrable initially deferred" : " deferrable"
        definitions.push(constraint)
        break
      }
      case "check": {
        if (!postgres && option.noInherit) throw new Error(`Unsupported ${engine} check constraint options`)
        const name = dialect.quoteIdentifier(Casing.applyCategory(casing, "constraints", option.name))
        const sql = checkSql(option.predicate, { ...state, casing, rowLocalColumns: true }, dialect)
        definitions.push(`constraint ${name} check (${sql})${option.noInherit ? " no inherit" : ""}`)
        break
      }
      case "index":
        break
      default:
        throw new Error("Unsupported table option kind")
    }
  }
  return `create table${ifNotExists ? " if not exists" : ""} ${source()} (${definitions.join(", ")})`
}
