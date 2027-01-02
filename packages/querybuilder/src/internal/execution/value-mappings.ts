import type { DatatypeKindSpec, RuntimeOfTag, RuntimeTag } from "../datatypes/shape.js"
import type { DriverMode } from "../row-decoder.js"
import type { IsUnion } from "../query/dsl-source-types.js"
import type { DbType, DriverValueMapping, DriverValueMappingsFor } from "../scalar.js"

type Kinds = Readonly<Record<string, DatatypeKindSpec>>

// A key can simultaneously be a type name and a family fallback. A mapping
// for PostgreSQL numeric, for example, can also receive int4 and int8 values.
type Matching<K extends Kinds, Key> = {
  [Name in keyof K]: Key extends Name | K[Name]["family"] | K[Name]["runtime"] ? K[Name]["runtime"] : never
}[keyof K]

type Tag<K extends Kinds, Key> =
  Matching<K, Key> | Extract<Key, RuntimeTag> | (Key extends "uuid" ? "string" : never)

type Mapping<Runtime extends RuntimeTag, Mode extends DriverMode, Stored = RuntimeOfTag<Runtime>> =
  Pick<DriverValueMapping, "selectSql" | "jsonSelectSql"> & {
    // A kind-specific decoder must not also run on another representation
    // through the family fallback. Use individual keys for mixed families.
    readonly fromDriver?: "normalized" extends Mode ? never
      : true extends IsUnion<Runtime> ? never : (input: unknown, dbType: DbType.Any) => Stored
    readonly toDriver?: (value: Stored, dbType: DbType.Any) => unknown
  }

export type CheckedMappings<K extends Kinds, Mode extends DriverMode = "raw"> = {
  readonly [Key in keyof K | K[keyof K]["family"] | RuntimeTag | "uuid"]?: Mapping<Tag<K, Key>, Mode>
}

const ModeId: unique symbol = Symbol.for("effect-qb/DriverMappings")
type Checked<D extends string, Mode extends DriverMode> = {
  readonly [ModeId]: { readonly dialect: D; readonly mode: Mode }
}

export type ValidatedMappings<M, D extends string, Mode extends DriverMode> = M & Checked<D, Mode>

export type MappingOptions<D extends string, M> =
  | { readonly driverMode?: DriverMode; readonly valueMappings?: M & { readonly [ModeId]?: never } }
  | { readonly driverMode?: "raw"; readonly valueMappings?: ValidatedMappings<M, D, "raw"> }
  | { readonly driverMode: "normalized"; readonly valueMappings?: ValidatedMappings<M, D, "normalized"> }

/** A compiled statement may carry mappings from a different renderer. */
export const checkDriverMode = (mappings: object | undefined, dialect: string, mode: DriverMode = "raw") => {
  const checked = (mappings as Partial<Checked<string, DriverMode>> | undefined)?.[ModeId]
  if (checked && (checked.mode !== mode || checked.dialect !== dialect)) {
    throw new TypeError(`Expected ${dialect} mappings for a ${mode} driver`)
  }
}

/** Check a mapping at the boundary where the SQL descriptor is known.
 * The renderer stores heterogeneous callbacks and dispatches by key. */
export const checkedMappings = <K extends Kinds, D extends string, Mode extends DriverMode>(
  dialect: D,
  mappings: CheckedMappings<K, NoInfer<Mode>>,
  mode?: Mode
): ValidatedMappings<DriverValueMappingsFor<keyof K & string, K[keyof K]["family"] | "uuid">, D, Mode> => {
  if (mode === "normalized" && Object.values(mappings).some(mapping => mapping?.fromDriver !== undefined)) {
    throw new TypeError("Normalized driver rows bypass fromDriver mappings")
  }
  return {
    ...mappings as DriverValueMappingsFor<keyof K & string, K[keyof K]["family"] | "uuid">,
    [ModeId]: { dialect, mode: mode ?? "raw" as Mode }
  }
}
