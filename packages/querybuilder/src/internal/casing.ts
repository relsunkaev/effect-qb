export const TypeId: unique symbol = Symbol.for("effect-qb/Casing")

export type Style =
  | "preserve"
  | "snake_case"
  | "camelCase"
  | "PascalCase"
  | "kebab-case"
  | "SCREAMING_SNAKE_CASE"
  | ((name: string) => string)

export interface Options {
  readonly tables?: Style
  readonly columns?: Style
  readonly schemas?: Style
  readonly indexes?: Style
  readonly constraints?: Style
  readonly types?: Style
  readonly sequences?: Style
}

export type Category = keyof Options

export type Settings = Options | undefined
export type Merged<Base extends Settings, Override extends Settings> =
  Override extends undefined ? Base : Base extends undefined ? Override : Omit<Base, keyof Override> & {
    // An optional property may be absent, retaining the previous style.
    [K in keyof Override]: K extends keyof Base
      ? {} extends Pick<Override, K> ? Override[K] | Base[K] : Override[K]
      : Override[K]
  }

export type Applied<C extends Settings> = {
  readonly [TypeId]: { readonly casing: C }
}

/** A public alias keeps inferred declarations portable across the package boundary. */
export type Cased<T, C extends Settings> = T & Applied<C>

export type Of<Value> = Value extends Applied<infer C> ? C : undefined

// A table or schema factory determines its own result when piped through
// withCasing. This keeps the portable casing API independent of dialects.
export interface Factory {
  readonly settings: unknown
  readonly result: unknown
}

export interface FactoryState<C extends Settings, F extends Factory> {
  readonly casing: C
  readonly factory?: F
}

type Lower = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" |
  "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z"
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type BuiltIn = Exclude<Style, "preserve" | ((name: string) => string)>

type Append<Mode extends BuiltIn, Result extends string, Word extends string> =
  Word extends "" ? Result :
  Mode extends "camelCase" | "PascalCase"
    ? Result extends "" ? Mode extends "camelCase" ? Word : Capitalize<Word> : `${Result}${Capitalize<Word>}`
    : `${Result}${Result extends "" ? "" : Mode extends "kebab-case" ? "-" : "_"}${Mode extends "SCREAMING_SNAKE_CASE" ? Uppercase<Word> : Word}`

// Mirror words() below, including the acronym break in "HTTPServer".
// Bound work for very long identifiers and defer their spelling to runtime.
type Block = "................"
type Limit = `${Block}${Block}${Block}${Block}${Block}${Block}${Block}${Block}`
type Format<
  Mode extends BuiltIn, Text extends string, Prev extends string = "", Word extends string = "",
  Result extends string = "", Count extends string = ""
> = Text extends `${infer Char}${infer Tail}`
  ? Count extends Limit ? string
    : Char extends Lower | Digit ? Format<Mode, Tail, Char, `${Word}${Char}`, Result, `${Count}.`>
    : Char extends Uppercase<Lower>
      ? Prev extends Lower | Digit
        ? Format<Mode, Tail, Char, Lowercase<Char>, Append<Mode, Result, Word>, `${Count}.`>
        : Tail extends `${Lower}${string}`
          ? Format<Mode, Tail, Char, Lowercase<Char>, Append<Mode, Result, Word>, `${Count}.`>
          : Format<Mode, Tail, Char, `${Word}${Lowercase<Char>}`, Result, `${Count}.`>
      : Format<Mode, Tail, "", "", Append<Mode, Result, Word>, `${Count}.`>
  : Append<Mode, Result, Word>

export type Emitted<Mode, Logical extends string> =
  Mode extends undefined | "preserve" ? Logical
    : Mode extends BuiltIn ? Logical extends unknown
      ? {} extends Record<Logical, never> ? string : Format<Mode, Logical>
      : never
    : string

type ModeOf<C extends Settings, K extends Category> = C extends Options ? K extends keyof C ? C[K] : undefined : undefined

export type Name<C extends Settings, K extends Category, Logical extends string> = Emitted<ModeOf<C, K>, Logical>

type LogicalNames<Mode, Keys extends string> = {
  [Key in Keys as string extends Emitted<Mode, Key> ? never : Emitted<Mode, Key>]: Key
}
type IsUnion<T, All = T> = T extends unknown ? [All] extends [T] ? false : true : never
type HasCollision<Names> = { [K in keyof Names]: IsUnion<Names[K]> }[keyof Names]

// JavaScript also renders numeric property keys as strings.
export type FieldNames<Fields> = `${Extract<keyof Fields, string | number>}`

/** Keys are logical names in one SQL namespace. Dynamic names need a runtime check. */
export type Distinct<C extends Settings, K extends Category, Keys extends string> =
  [C] extends [undefined] ? unknown :
  [ModeOf<C, K>] extends [BuiltIn]
    ? string extends Keys ? unknown
      : LogicalNames<ModeOf<C, K>, Keys> extends infer Names
        ? "" extends keyof Names ? never : true extends HasCollision<Names> ? never : unknown
        : unknown
    : unknown

export interface State {
  readonly casing?: Options | undefined
}

export const merge = (
  base: Options | undefined,
  override: Options | undefined
): Options | undefined => {
  if (base === undefined) {
    return override
  }
  if (override === undefined) {
    return base
  }
  return { ...base, ...override }
}

const words = (name: string): readonly string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)

const capitalize = (value: string): string =>
  value.length === 0 ? value : `${value[0]!.toUpperCase()}${value.slice(1)}`

const lowerWords = (name: string): readonly string[] =>
  words(name).map((part) => part.toLowerCase())

const applyNamedStyle = (style: Exclude<Style, (name: string) => string>, name: string): string => {
  switch (style) {
    case "preserve":
      return name
    case "snake_case":
      return lowerWords(name).join("_")
    case "camelCase": {
      const parts = lowerWords(name)
      const [head, ...tail] = parts
      return head === undefined ? "" : `${head}${tail.map(capitalize).join("")}`
    }
    case "PascalCase":
      return lowerWords(name).map(capitalize).join("")
    case "kebab-case":
      return lowerWords(name).join("-")
    case "SCREAMING_SNAKE_CASE":
      return lowerWords(name).join("_").toUpperCase()
  }
}

export const apply = (
  style: Style | undefined,
  name: string
): string => {
  if (style === undefined) {
    return name
  }
  return typeof style === "function" ? style(name) : applyNamedStyle(style, name)
}

export const applyCategory = (
  options: Options | undefined,
  category: Category,
  name: string
): string => apply(options?.[category], name)

/** Validate one namespace at a time. A column and an index can share a name. */
export const assertDistinct = (settings: Settings, category: Category, names: Iterable<string>): void => {
  const style = settings?.[category]
  if (style === undefined || style === "preserve") return
  assertEmitted(category, names, style)
}

export const assertEmitted = (category: Category, names: Iterable<string>, style?: Style): void => {
  const seen = new Set<string>()
  for (const original of names) {
    const name = style === undefined ? original : apply(style, original)
    if (typeof name !== "string" || !name.length || name.includes("\0")) {
      throw new TypeError(`Invalid physical name in ${category}`)
    }
    if (seen.has(name)) throw new TypeError(`Duplicate physical name in ${category}: '${name}'`)
    seen.add(name)
  }
}

// A logical table can describe different SQL objects under different casing
// policies. Compare the emitted identifiers, including custom naming functions.
export const sameColumnNames = (
  column: State & { readonly baseTableName?: string; readonly schemaName?: string; readonly columnName: string },
  owner: State,
  defaults?: Options
): boolean => {
  if (column.casing === owner.casing) return true
  const matches = (category: Category, name: string | undefined) =>
    name === undefined || apply(column.casing?.[category] ?? defaults?.[category], name) ===
      apply(owner.casing?.[category] ?? defaults?.[category], name)
  return matches("tables", column.baseTableName) && matches("schemas", column.schemaName) &&
    matches("columns", column.columnName)
}

