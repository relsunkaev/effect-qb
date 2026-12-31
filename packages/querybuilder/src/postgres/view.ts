import { pipeArguments, type Pipeable } from "effect/Pipeable"
import * as Casing from "../internal/casing.js"
import { reboundedColumns } from "../internal/derived-table.js"
import { projectionColumns } from "../internal/projection-model.js"
import { analyze } from "../internal/query/analysis.js"
import * as Query from "../internal/query/plan.js"
import * as RowSet from "../internal/row-set.js"
import type * as Scalar from "../internal/scalar.js"
import * as Table from "../internal/table-state.js"
import { renderPostgresView } from "./internal/renderer.js"
import { type IdentifierInput, type LogicalIdentifier, validateIdentifier } from "./internal/schema-identifier.js"
import { ViewTypeId, type ViewModel } from "./internal/view-model.js"

export { ViewTypeId, fromSql, isViewDefinition, toViewModel, type ViewDefinition, type ViewModel } from "./internal/view-model.js"

// Public declarations need only the persisted column shape. Capturing the plan
// here would leak private predicate formulas, source symbols and the SQL AST.
type ViewShape<Selection, Row> = Selection extends Scalar.Any
  ? readonly [db: Scalar.DbTypeOf<Selection>, runtime: Scalar.RuntimeOf<Selection>, result: Row]
  : { readonly [K in keyof Selection & keyof Row & string]: ViewShape<Selection[K], Row[K]> }

type ShapeOf<Plan extends Query.Plan.Any> = ViewShape<Query.SelectionOfPlan<Plan>, Query.ProjectionRow<Plan>>

type ViewColumns<Name extends string, Shape, Path extends string[] = []> =
  Shape extends readonly [infer Db extends Scalar.DbType.Any, infer Runtime, infer Output]
    ? Query.DerivedSelectionOf<Scalar.Scalar<Runtime, Db>, Name, Path, Output, "postgres">
    : { readonly [K in keyof Shape & string]: ViewColumns<Name, Shape[K], [...Path, K]> }

/** A read source. The distinct table kind excludes it from mutation and table DDL APIs. */
export type View<
  Name extends string, Shape, S extends string = string, Materialized extends boolean = boolean,
  PhysicalName extends string = string
> =
  ViewColumns<Name, Shape> & RowSet.RowSet<ViewColumns<Name, Shape>, never, {}, "postgres"> & {
    readonly [ViewTypeId]: ViewModel & {
      readonly name: PhysicalName
      readonly schemaName: S
      readonly materialized: Materialized
    }
    readonly [Table.TypeId]: {
      readonly kind: "view"
      readonly name: Name
      readonly baseName: PhysicalName
      readonly schemaName: S
    }
  }

type ReadPlan<Plan extends Query.Plan.Any> =
  (keyof Query.SelectionOfPlan<Plan> extends never ? never : unknown) &
  Query.DerivedTableCompatiblePlan<Plan> & Query.DialectCompatiblePlan<Plan, "postgres"> &
  (Exclude<Query.CapabilitiesOfPlan<Plan>, "read"> extends never ? unknown : never) &
  (Extract<Query.RequirementsOf<Plan>, "rowLocking" | "modifyingCte"> extends never ? unknown : never) &
  ("pipe" extends keyof Query.SelectionOfPlan<Plan> ? never : unknown)

export interface ViewOptions {
  readonly materialized?: boolean
  readonly schemaName?: string
}

type ScopedView<Name extends string, Plan extends Query.Plan.Any, S extends string, M extends boolean, C extends Casing.Settings> =
  View<Name, ShapeOf<Plan>, Casing.Name<C, "schemas", S>, M, Casing.Name<C, "tables", Name>>

const define = <Name extends string, Plan extends Query.Plan.Any, S extends string, M extends boolean, C extends Casing.Settings>(
  name: Name,
  plan: Plan,
  options: ViewOptions,
  casing: C
): ScopedView<Name, Plan, S, M, C> => {
  const physicalName = Casing.applyCategory(casing, "tables", name)
  const schemaName = Casing.applyCategory(casing, "schemas", options.schemaName ?? "public")
  validateIdentifier(physicalName)
  validateIdentifier(schemaName)
  const analysis = analyze(plan)
  if ((analysis.statement !== "select" && analysis.statement !== "set") ||
    !analysis.dialects.includes("postgres") ||
    analysis.capabilities.some((capability) => capability !== "read") ||
    Query.currentRequiredList(plan[RowSet.TypeId].required).length > 0) {
    throw new Error("A view requires a complete read-only SELECT")
  }

  const { sql } = renderPostgresView(plan)
  const columns = projectionColumns(plan)
  if (columns.length === 0) throw new Error("A view requires at least one projected column")
  for (const column of columns) {
    validateIdentifier(column.alias)
    if (column.path[0] === "pipe") throw new Error("View column name 'pipe' is reserved")
  }
  // SELECT aliases already are the physical names of view columns.
  const preserve = { tables: "preserve", columns: "preserve", schemas: "preserve" } as const
  const selection = reboundedColumns(plan, name, "postgres", { baseTableName: physicalName, schemaName, casing: preserve })
  const fields = Object.fromEntries(columns.map(column => [column.alias, column]))

  const dependencies = new Map<string, ViewModel["dependencies"][number]>()
  for (const source of analysis.tables) {
    const dependency = { name: source.physicalName, schemaName: source.physicalSchemaName }
    dependencies.set(JSON.stringify(dependency), dependency)
  }

  return {
    ...selection,
    pipe(this: Pipeable) {
      return pipeArguments(this, arguments)
    },
    [Table.TypeId]: {
      name, baseName: physicalName, schemaName, fields, kind: "view",
      casing: preserve
    },
    [RowSet.TypeId]: { selection, required: undefined, available: {}, dialect: "postgres" },
    [ViewTypeId]: {
      kind: "view", name: physicalName, schemaName, sql,
      ...(analysis.extensions.length ? { extensions: [...analysis.extensions].sort() } : {}),
      dependencies: [...dependencies.values()], materialized: options.materialized ?? false
    } satisfies ViewModel
  } as unknown as ScopedView<Name, Plan, S, M, C>
}

// An optional key can be absent. Keep its runtime default among the possible
// values, including when the entire options object is supplied conditionally.
type OptionValue<O, K extends PropertyKey, Default> = O extends unknown
  ? K extends keyof O ? Exclude<O[K], undefined> | (undefined extends O[K] ? Default : never) : Default
  : never
type SchemaOf<O> = Extract<OptionValue<O, "schemaName", "public">, string>
type Materialized<O> = Extract<OptionValue<O, "materialized", false>, boolean>
type ViewArgs = [options?: ViewOptions]

/** Project a complete SELECT into a named, read-only PostgreSQL source. */
export const make = <
  const Name extends string, Plan extends Query.Plan.Any, const Args extends ViewArgs = ViewArgs
>(
  name: IdentifierInput<Name>,
  plan: Plan & ReadPlan<NoInfer<Plan>>,
  ...args: Args & [options?: ViewOptions & { readonly schemaName?: IdentifierInput<SchemaOf<NoInfer<Args[0]>>> }]
): View<Name, ShapeOf<Plan>, SchemaOf<Args[0]>, Materialized<Args[0]>, Name> =>
  define<Name, Plan, SchemaOf<Args[0]>, Materialized<Args[0]>, undefined>(name, plan, args[0] ?? {}, undefined)

type ScopedArgs = [options?: Omit<ViewOptions, "schemaName">]

export const forSchema = <S extends string, C extends Casing.Settings = undefined>(schemaName: S, casing?: C) =>
  <const Name extends string, Plan extends Query.Plan.Any, const Args extends ScopedArgs = ScopedArgs>(
    name: LogicalIdentifier<C, "tables", Name>,
    plan: Plan & ReadPlan<NoInfer<Plan>>,
    ...args: Args
  ): View<Name, ShapeOf<Plan>, Casing.Name<C, "schemas", S>, Materialized<Args[0]>, Casing.Name<C, "tables", Name>> =>
    define<Name, Plan, S, Materialized<Args[0]>, C>(name, plan, { ...args[0], schemaName }, casing as C)
