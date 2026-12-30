import * as Schema from "effect/Schema"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { qualify, type Qualified } from "./internal/schema-identifier.js"
import { define, type PgType, type Routine } from "./internal/routine.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { type as Pg, type DefinedType } from "./type.js"

type Path<S extends string> = DefinedType<Qualified<S, "ltree">, typeof Schema.String>
type Pattern<S extends string> = DefinedType<Qualified<S, "lquery">, typeof Schema.String>
type Bool = ReturnType<typeof Pg.bool>
type Int = ReturnType<typeof Pg.int4>
type Call<S extends string, Name extends string, Args extends readonly PgType[], Result extends PgType> =
  Routine<Args, Result, "propagate", false, true, Name, S>

export interface Ltree<S extends string> {
  readonly type: () => Path<S>
  readonly column: Path<S>["column"]
  readonly patternType: () => Pattern<S>
  /** Includes the path itself, like PostgreSQL's @> operator. */
  readonly ancestorOf: Call<S, "@>", readonly [Path<S>, Path<S>], Bool>
  /** Includes the path itself, like PostgreSQL's <@ operator. */
  readonly descendantOf: Call<S, "<@", readonly [Path<S>, Path<S>], Bool>
  readonly matches: Call<S, "~", readonly [Path<S>, Pattern<S>], Bool>
  readonly concat: Call<S, "||", readonly [Path<S>, Path<S>], Path<S>>
  readonly depth: Call<S, "nlevel", readonly [Path<S>], Int>
  /** Zero-based offset, optionally followed by a length. Negative values count from the end. */
  readonly subpath: Call<S, "subpath", readonly [Path<S>, Int], Path<S>> &
    Call<S, "subpath", readonly [Path<S>, Int, Int], Path<S>>
}

/** Qualify ltree types, functions and operators with their installation schema. */
export function make(): Ltree<"">
export function make<S extends string>(schema: NonEmptyStringInput<S>): Ltree<S>
export function make<S extends string = "">(schema?: S) {
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "ltree",
    readOnly: true,
    nullability: "propagate"
  } as const
  // Both wire types prefix their text with a binary format version.
  const text = {
    extension: "ltree",
    schema: Schema.String,
    driverValueMapping: { selectSql: projectText }
  }
  const path = Pg.define({ ...text, name: qualify(schema, "ltree") })
  const pattern = Pg.define({ ...text, name: qualify(schema, "lquery") })
  const predicate = { ...common, left: path, right: path, result: Pg.bool() }
  const int = Pg.int4()
  const slice = { ...common, name: "subpath", returns: path } as const
  const tail = define({ ...slice, parameters: [path, int] })
  const segment = define({ ...slice, parameters: [path, int, int] })
  return {
    type: () => path,
    column: () => path.column(),
    patternType: () => pattern,
    ancestorOf: binary({ ...predicate, operator: "@>" }),
    descendantOf: binary({ ...predicate, operator: "<@" }),
    matches: binary({ ...predicate, operator: "~", right: pattern }),
    concat: binary({ ...common, operator: "||", left: path, right: path, result: path }),
    depth: define({ ...common, name: "nlevel", parameters: [path], returns: int }),
    // Each routine checks its arity and SQL types before constructing the expression.
    subpath: (...args: unknown[]): unknown => Reflect.apply(args.length === 2 ? tail : segment, undefined, args)
  }
}

export const { type, column, patternType, ancestorOf, descendantOf, matches, concat, depth, subpath } = make()
