import { IndexCheck, type IndexValidator } from "./index-validation.js"
import * as Scalar from "./scalar.js"
import type { TableFieldMap } from "./schema-derivation.js"
import type { IndexKeySpec } from "./table-options.js"

/** A caller assertion for a class outside pg_catalog, including an installed extension. */
export interface OperatorClass {
  readonly name: string
  readonly method: string
  readonly input: Scalar.DbType.Base<"postgres" | "standard", string>
  readonly collatable?: boolean
}

export interface IndexContract {
  readonly operatorClasses?: readonly OperatorClass[]
}

export type CheckedIndex<Contract extends IndexContract> = {
  readonly [IndexCheck]: IndexValidator & { readonly contract: Contract }
}

// PostgreSQL 16 pg_opclass, grouped by identical naming and default rules.
// Each entry supplies either a literal class name or a suffix on the input type.
const classes = [
  { methods: ["btree", "hash"], inputs: [
    "array", "bool", "bpchar", "bytea", "char", "date", "enum", "float4", "float8", "inet", "int2", "int4", "int8",
    "interval", "jsonb", "macaddr", "macaddr8", "multirange", "name", "numeric", "oid", "oidvector", "pg_lsn",
    "range", "record", "text", "tid", "time", "timestamp", "timestamptz", "timetz", "uuid", "xid8"
  ], suffix: "_ops", default: true },
  { methods: ["btree"], inputs: ["bit", "money", "tsquery", "tsvector", "varbit"], suffix: "_ops", default: true },
  { methods: ["hash"], inputs: ["aclitem", "cid", "xid"], suffix: "_ops", default: true },
  { methods: ["btree", "hash"], inputs: ["bpchar", "text"], suffix: "_pattern_ops" },
  { methods: ["btree", "hash"], inputs: ["text"], names: ["varchar_ops", "varchar_pattern_ops"] },
  { methods: ["btree", "hash"], inputs: ["inet"], names: ["cidr_ops"] },
  { methods: ["btree"], inputs: ["record"], names: ["record_image_ops"] },
  { methods: ["gin"], inputs: ["array", "jsonb", "tsvector"], suffix: "_ops", default: true },
  { methods: ["gin"], inputs: ["jsonb"], names: ["jsonb_path_ops"] },
  { methods: ["gist"], inputs: ["circle", "multirange", "point", "tsquery", "tsvector"], suffix: "_ops", default: true },
  { methods: ["gist"], inputs: ["inet"], names: ["inet_ops"] },
  { methods: ["gist", "spgist"], inputs: ["box", "range"], suffix: "_ops", default: true },
  { methods: ["gist", "spgist"], inputs: ["polygon"], names: ["poly_ops"], default: true },
  { methods: ["spgist"], inputs: ["inet", "text"], suffix: "_ops", default: true },
  { methods: ["spgist"], inputs: ["point"], names: ["kd_point_ops", "quad_point_ops"], default: true },
  { methods: ["brin"], inputs: ["box", "inet", "range"], suffix: "_inclusion_ops", default: true },
  { methods: ["brin"], inputs: [
    "bit", "bpchar", "bytea", "char", "date", "float4", "float8", "int2", "int4", "int8", "interval", "macaddr", "macaddr8",
    "name", "numeric", "oid", "pg_lsn", "text", "tid", "time", "timestamp", "timestamptz", "timetz", "uuid", "varbit"
  ], suffix: "_minmax_ops", default: true },
  { methods: ["brin"], inputs: ["inet"], names: ["inet_minmax_ops"] },
  { methods: ["brin"], inputs: [
    "date", "float4", "float8", "inet", "int2", "int4", "int8", "interval", "macaddr", "macaddr8", "numeric",
    "oid", "pg_lsn", "tid", "time", "timestamp", "timestamptz", "timetz", "uuid"
  ], suffix: "_minmax_multi_ops" },
  { methods: ["brin"], inputs: [
    "bpchar", "bytea", "char", "date", "float4", "float8", "inet", "int2", "int4", "int8", "interval", "macaddr", "macaddr8",
    "name", "numeric", "oid", "pg_lsn", "text", "tid", "time", "timestamp", "timestamptz", "timetz", "uuid"
  ], suffix: "_bloom_ops" }
] as const

const aliases = {
  int: "int4", integer: "int4", bigint: "int8", decimal: "numeric", real: "float4", boolean: "bool",
  datetime: "timestamp", blob: "bytea", varchar: "text", char: "bpchar", '"char"': "char", 'pg_catalog."char"': "char", cidr: "inet",
  regclass: "oid", regtype: "oid", regproc: "oid", regprocedure: "oid", regoper: "oid",
  regoperator: "oid", regconfig: "oid", regdictionary: "oid"
} as const

type Db = Scalar.DbType.Any
type Base<Db> = Db extends { readonly base: infer B } ? Base<B> : Db
type Canonical<K> = K extends keyof typeof aliases ? typeof aliases[K] : K
type Input<Db> = Db extends { readonly element: unknown } ? "array"
  : Db extends { readonly fields: unknown } ? "record"
  : Db extends { readonly variant: "enum" } ? "enum"
  : Db extends { readonly family: infer F extends "multirange" | "range" } ? F
  : Db extends { readonly kind: infer K } ? Canonical<K> : never

type Group = typeof classes[number]
type Method = Group["methods"][number]
type Accepts<GroupSpec extends Group, M, K extends string, Class> = GroupSpec extends Group
  ? M extends GroupSpec["methods"][number] ? K extends GroupSpec["inputs"][number]
    ? Class extends undefined ? GroupSpec extends { default: true } ? true : never
    : GroupSpec extends { suffix: infer S extends string } ? Class extends `${K}${S}` ? true : never
    : GroupSpec extends { names: readonly (infer N)[] } ? Class extends N ? true : never : never
    : never : never
  : never

type Identity<Db> = Pick<Db, keyof Db & ("extension" | "extensionSchema" | "extensionVersion")>
type ClassOf<Key> = Key extends { readonly operatorClass: infer C extends string } ? C : undefined
type Declared<Options> = Options extends { readonly operatorClasses: readonly (infer D)[] } ? D : never
type Matching<D, M, C, T extends Db> = D extends OperatorClass
  ? C extends D["name"] ? M extends D["method"]
    ? Canonical<T["kind"]> extends Canonical<D["input"]["kind"]> ? T extends Identity<D["input"]> ? D : never : never
    : never : never
  : never
type Collatable<T> = T extends { readonly element: infer E } ? Collatable<E> :
  Input<T> extends "text" | "name" | "bpchar" | "citext" ? true : false
type InvalidInput<
  T extends Db, M, Key, Options, Class = ClassOf<Key>, K extends string = Input<Base<T>>
> = string extends Class | K | M ? never : M extends string ? Class extends string | undefined
  ? InvalidClass<T, M, Key, Class, K, Matching<Declared<Options>, M, Class, T>>
  : never : never

type InvalidClass<T, M, Key, Class, K extends string, Custom> =
  | ([Custom | Accepts<Group, M, K, Class extends `pg_catalog.${infer C}` ? C : Class>] extends [never] ? true : never)
  | (Key extends { readonly collation: string } ? Collatable<Base<T>> extends true ? never :
      [Extract<Custom, { readonly collatable: true }>] extends [never] ? true : never : never)

type InvalidKey<Fields extends TableFieldMap, M, Key, Options> =
  | (M extends Exclude<Method, "btree">
      ? Key extends { readonly order: string } | { readonly nulls: string } ? true : never : never)
  | (Key extends { readonly column: infer K }
      ? InvalidInput<Fields[[string] extends [K] ? keyof Fields : K & keyof Fields]["metadata"]["dbType"], M, Key, Options>
      : Key extends { readonly expression: infer Expr extends Scalar.Any }
        ? InvalidInput<Scalar.DbTypeOf<Expr>, M, Key, Options> : never)

type Keys<Spec> = Spec extends { readonly keys: infer K extends readonly unknown[] } ? K :
  Spec extends { readonly columns: infer Columns extends readonly string[] }
    ? { [I in keyof Columns]: { readonly column: Columns[I] } } : readonly []
type Included<Spec> = Spec extends { readonly include: infer I extends readonly string[] } ? I : readonly []
type Column<Key> = Key extends { readonly column: infer C extends string } ? string extends C ? never : C : never
type Repeated<Names, Seen> = Names extends readonly [infer H extends string, ...infer Tail]
  ? string extends H ? Repeated<Tail, Seen> : H extends Seen ? true : Repeated<Tail, Seen | H> : never

export type InvalidCheckedIndex<
  Fields extends TableFieldMap, Spec, Options,
  M = Spec extends { readonly method: infer Name } ? Name : "btree",
  K extends readonly unknown[] = Keys<Spec>
> = InvalidKey<Fields, M, K[number], Options>
  | (M extends Exclude<Method, "btree"> ? Spec extends { readonly unique: true } ? true : never : never)
  | (M extends "hash" | "spgist" ? K extends readonly [unknown, unknown, ...unknown[]] ? true : never : never)
  | (M extends "hash" | "gin" | "brin" ? Included<Spec> extends readonly [string, ...string[]] ? true : never : never)
  | Repeated<Included<Spec>, Column<K[number]>>

const canonical = (kind: string): string => Object.hasOwn(aliases, kind) ? aliases[kind as keyof typeof aliases] : kind
const input = (db: Db): string => {
  if ("base" in db) return input(db.base as Db)
  if ("element" in db) return "array"
  if ("fields" in db) return "record"
  if ("variant" in db && db.variant === "enum") return "enum"
  if (db.family === "range" || db.family === "multirange") return db.family
  return canonical(db.kind)
}
const collatable = (db: Db): boolean =>
  "base" in db ? collatable(db.base as Db) : "element" in db ? collatable(db.element as Db) :
    ["text", "name", "bpchar", "citext"].includes(input(db))

const matches = (descriptor: OperatorClass, method: string, name: string | undefined, db: Db) =>
  descriptor.method === method && descriptor.name === name && canonical(descriptor.input.kind) === canonical(db.kind) &&
  (["extension", "extensionSchema", "extensionVersion"] as const).every(key =>
    !(key in descriptor.input) || Reflect.get(descriptor.input, key) === Reflect.get(db, key))

const accepts = (method: string, kind: string, name: string | undefined): boolean => {
  const op = name?.replace(/^pg_catalog\./, "")
  return classes.some(group => (group.methods as readonly string[]).includes(method) &&
    (group.inputs as readonly string[]).includes(kind) &&
    (op === undefined ? "default" in group :
      "suffix" in group ? op === kind + group.suffix : (group.names as readonly string[]).includes(op)))
}

export const indexContract = <Options extends IndexContract>(contract: Options): CheckedIndex<Options> => {
  const validate: IndexValidator = (fields, index) => {
    const { method = "btree", include = [] } = index
    const keys: readonly IndexKeySpec[] = index.keys ?? index.columns!.map(column => ({ kind: "column", column }))
    const unordered = ["hash", "gin", "brin", "gist", "spgist"].includes(method)
    if (unordered && index.unique) throw new TypeError(`${method} does not support unique indexes`)
    if (keys.length > 1 && (method === "hash" || method === "spgist")) throw new TypeError(`${method} needs one key`)
    if (include.length && ["hash", "gin", "brin"].includes(method)) throw new TypeError(`${method} does not support INCLUDE`)
    const seen = new Set<string>()
    for (const key of keys) {
      if (unordered && (key.order || key.nulls)) throw new TypeError(`${method} does not support sort options`)
      if (key.kind === "column") seen.add(key.column)
      const db = key.kind === "column" ? fields[key.column]!.metadata.dbType :
        Scalar.TypeId in key.expression ? key.expression[Scalar.TypeId].dbType : undefined
      if (!db) continue // Opaque schema SQL is a caller assertion.
      const custom = contract.operatorClasses?.find(c => matches(c, method, key.operatorClass, db))
      if (!custom && !accepts(method, input(db), key.operatorClass)) {
        throw new TypeError(`No matching ${method} operator class for ${db.kind}`)
      }
      if (key.collation && !custom?.collatable && !collatable(db)) {
        throw new TypeError(`Index collation is not supported by ${db.kind}`)
      }
    }
    for (const name of include) {
      if (seen.has(name)) throw new TypeError(`Repeated index INCLUDE column '${name}'`)
      seen.add(name)
    }
  }
  return { [IndexCheck]: Object.assign(validate, { contract }) }
}
