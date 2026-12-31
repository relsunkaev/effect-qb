import * as Schema from "effect/Schema"
import { type IdentifierInput, qualify, type Qualified } from "./internal/schema-identifier.js"
import { define, type PgType, type Routine } from "./internal/routine.js"
import { literal, type Literal } from "./internal/extension-expression.js"
import { projectText } from "./internal/text-projection.js"
import { binary } from "./operator.js"
import { define as defineType, type DefinedType } from "./type.js"
import { postgresDatatypes as Pg } from "./datatypes/index.js"

// Consumers can export inferred calls from this entry point alone.
export type { DbType } from "../internal/scalar.js"
export type { RoutineExpression } from "./internal/routine.js"
export type { DefinedTypeBase } from "./type.js"

type Path<S extends string> = DefinedType<Qualified<S, "ltree">, typeof Schema.String, "ltree">
type Pattern<S extends string> = DefinedType<Qualified<S, "lquery">, typeof Schema.String, "ltree">
export type PathLiteral<S extends string> = Literal<Path<S>, string>
export type PatternLiteral<S extends string> = Literal<Pattern<S>, string>
type Bool = ReturnType<typeof Pg.bool>
type Int = ReturnType<typeof Pg.int4>
type Call<S extends string, Name extends string, Args extends readonly PgType[], Result extends PgType> =
  Routine<Args, Result, "propagate", false, true, Name, S, "ltree", string, "immutable">

// Only reject unambiguous syntax errors. PostgreSQL owns locale-specific
// labels, repetition limits and the complete lquery grammar.
type InvalidSeparator = `.${string}` | `${string}.` | `${string}..${string}`
type InvalidText = InvalidSeparator | `${string}${" " | "\t" | "\n" | "\r" | "\0" | "?" | "'" | "/"}${string}`
type InvalidPath = InvalidText | `${string}${"*" | "!" | "@" | "%" | "|" | "{" | "}" | ","}${string}`
type InvalidPattern = InvalidText | "" | `|${string}` | `${string}|` | `${string}||${string}`
type Checked<Text extends string, Invalid> = Text & ([Extract<NoInfer<Text>, Invalid>] extends [never] ? unknown : never)

const checkedText = (value: string, pattern: boolean) => {
  if (typeof value !== "string" || !value.isWellFormed() ||
      /^\.|\.$|\.\.|[ \t\n\r\0?'\/]/.test(value) ||
      (pattern ? !value || /^\||\|$|\|\|/.test(value) : /[*!@%|{},]/.test(value))) {
    throw new TypeError(pattern ? "Invalid lquery pattern" : "Invalid ltree path")
  }
  return value
}

export interface Ltree<S extends string> {
  readonly type: () => Path<S>
  readonly column: Path<S>["column"]
  readonly patternType: () => Pattern<S>
  /** Bind a path as ltree. The empty string represents the root. */
  readonly path: <const Text extends string>(value: Checked<Text, InvalidPath>) => PathLiteral<S>
  /** Bind a search pattern as lquery, distinct from a path even for plain labels. */
  readonly pattern: <const Text extends string>(value: Checked<Text, InvalidPattern>) => PatternLiteral<S>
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

const witnesses = <S extends string = "">(schema?: IdentifierInput<S>) => {
  // Both wire types prefix their text with a binary format version.
  const text = {
    extension: "ltree" as const,
    schema: Schema.String,
    driverValueMapping: { selectSql: projectText }
  }
  const path = defineType({ ...text, name: qualify(schema, "ltree") })
  const pattern = defineType({ ...text, name: qualify(schema, "lquery") })
  return { path, pattern }
}

const operators = <S extends string>({ path, pattern }: ReturnType<typeof witnesses<S>>, schema?: IdentifierInput<S>) => {
  const common = {
    ...(schema === undefined ? {} : { schema }),
    extension: "ltree",
    readOnly: true,
    volatility: "immutable",
    nullability: "propagate"
  } as const
  const predicate = { ...common, left: path, right: path, result: Pg.bool() }
  const int = Pg.int4()
  return {
    ancestorOf: () => binary({ ...predicate, operator: "@>" }),
    descendantOf: () => binary({ ...predicate, operator: "<@" }),
    matches: () => binary({ ...predicate, operator: "~", right: pattern }),
    concat: () => binary({ ...common, operator: "||", left: path, right: path, result: path }),
    depth: () => define({ ...common, name: "nlevel", parameters: [path], returns: int }),
    subpath: () => {
        const slice = { ...common, name: "subpath", returns: path } as const
        const tail = define({ ...slice, parameters: [path, int] })
        const segment = define({ ...slice, parameters: [path, int, int] })
      // Each routine checks its arity and SQL types before constructing the expression.
      return (...args: readonly unknown[]) => Reflect.apply(args.length === 2 ? tail : segment, undefined, args)
    }
  }
}

/** Qualify ltree types, functions and operators with their installation schema. */
export function make(): Ltree<"">
export function make<S extends string>(schema: IdentifierInput<S>): Ltree<S>
export function make<S extends string = "">(schema?: IdentifierInput<S>) {
  const types = witnesses<S>(schema)
  const { path, pattern } = types
  const ops = operators<S>(types, schema)
  return {
    type: () => path,
    column: () => path.column(),
    patternType: () => pattern,
    path: (value: string) => literal(path, checkedText(value, false)),
    pattern: (value: string) => literal(pattern, checkedText(value, true)),
    ancestorOf: ops.ancestorOf(),
    descendantOf: ops.descendantOf(),
    matches: ops.matches(),
    concat: ops.concat(),
    depth: ops.depth(),
    subpath: ops.subpath()
  }
}

const types = /*#__PURE__*/ witnesses()
const ops = /*#__PURE__*/ operators<"">(types)

export const type: Ltree<"">["type"] = () => types.path
export const column: Ltree<"">["column"] = () => types.path.column()
export const patternType: Ltree<"">["patternType"] = () => types.pattern
export const path: Ltree<"">["path"] = value => literal(types.path, checkedText(value, false))
export const pattern: Ltree<"">["pattern"] = value => literal(types.pattern, checkedText(value, true))
export const ancestorOf: Ltree<"">["ancestorOf"] = /*#__PURE__*/ ops.ancestorOf()
export const descendantOf: Ltree<"">["descendantOf"] = /*#__PURE__*/ ops.descendantOf()
export const matches: Ltree<"">["matches"] = /*#__PURE__*/ ops.matches()
export const concat: Ltree<"">["concat"] = /*#__PURE__*/ ops.concat()
export const depth: Ltree<"">["depth"] = /*#__PURE__*/ ops.depth()
export const subpath: Ltree<"">["subpath"] = /*#__PURE__*/ ops.subpath()
