import type { IntegerInRange } from "../../internal/literal-number.js"
import { isDomain } from "../../internal/datatypes/guards.js"
import * as Numeric from "../../internal/dialect-numeric.js"
import * as Expression from "../../internal/scalar.js"
import { postgresDatatypes, postgresDatatypeFamilies } from "../datatypes/index.js"

type PgNumericDb<
  Kind extends "int2" | "int4" | "int8" | "numeric" | "float4" | "float8",
  Runtime extends "number" | "bigintString" | "decimalString"
> = Expression.DbType.Base<"postgres", Kind> & {
  readonly family: "numeric"
  readonly runtime: Runtime
  readonly compareGroup: "numeric"
  readonly castTargets: typeof postgresDatatypeFamilies.numeric.castTargets
  readonly implicitTargets: readonly []
  readonly traits: { readonly ordered: true }
}

type PgInt2 = PgNumericDb<"int2", "number">
type PgInt4 = PgNumericDb<"int4", "number">
type PgInt8 = PgNumericDb<"int8", "bigintString">
type PgNumeric = PgNumericDb<"numeric", "decimalString">
type PgFloat4 = PgNumericDb<"float4", "number">
type PgFloat8 = PgNumericDb<"float8", "number">

type IsAny<Value> = 0 extends (1 & Value) ? true : false

type BaseDb<Db extends Expression.DbType.Any> =
  Db extends Expression.DbType.Domain<any, infer Base extends Expression.DbType.Any, any>
    ? BaseDb<Base>
    : Db

type PgModuloCategory<Db extends Expression.DbType.Any> =
  BaseDb<Db> extends infer Base extends Expression.DbType.Any
    ? Base["dialect"] extends "standard"
      ? Base["kind"] extends "int" | "integer" ? "int4"
        : Base["kind"] extends "bigint" ? "int8"
          : Base["kind"] extends "numeric" | "decimal" ? "numeric"
            : never
      : Base["dialect"] extends "postgres"
        ? Base["kind"] extends "int2" | "int4" | "int8" | "numeric"
          ? Base["kind"]
          : never
        : never
    : never

type PgRoundCategory<Db extends Expression.DbType.Any> =
  BaseDb<Db> extends infer Base extends Expression.DbType.Any
    ? Base["dialect"] extends "standard"
      ? Base["kind"] extends "numeric" | "decimal" ? "exact"
        : Base["kind"] extends "int" | "integer" | "bigint" ? "integer"
          : Base["kind"] extends "real" ? "approximate"
            : never
      : Base["dialect"] extends "postgres"
        ? Base["kind"] extends "numeric" ? "exact"
          : Base["kind"] extends "int2" | "int4" | "int8" ? "integer"
            : Base["kind"] extends "float4" | "float8" ? "approximate"
              : never
        : never
    : never

type NumericInputError<
  Operation extends "modulo" | "round" | "divide",
  Db extends Expression.DbType.Any,
  Expected extends string
> = {
  readonly __effect_qb_error__: "effect-qb: unsupported postgres numeric input"
  readonly __effect_qb_operation__: Operation
  readonly __effect_qb_db_type__: Db
  readonly __effect_qb_expected__: Expected
  readonly __effect_qb_hint__: "Use Cast.to(...) with a supported Type or Pg.Type witness"
}

type Int4<N extends number> = IntegerInRange<N, -2147483648, 2147483647>

type IntegerLiteralError<Value extends number> = {
  readonly __effect_qb_error__: "effect-qb: postgres modulo number literals must fit a signed int4"
  readonly __effect_qb_value__: Value
  readonly __effect_qb_hint__: "Use Cast.to(value, Type.numeric()) for exact numeric modulo"
}

type PgModuloConstraint<Value extends Numeric.Input, Literal extends number = Extract<Value, number>> =
  IsAny<Value> extends true ? unknown
    : Numeric.DialectConstraint<Value, PgInt4, "postgres"> & (
      number extends Literal ? IntegerLiteralError<Literal>
        : Int4<Literal> extends false ? IntegerLiteralError<Literal>
        : PgModuloCategory<Numeric.DbTypeOfInput<Value, PgInt4, "postgres">> extends never
          ? NumericInputError<
              "modulo",
              Numeric.DbTypeOfInput<Value, PgInt4, "postgres">,
              "smallint, integer, bigint, or numeric"
            >
          : unknown
    )

type PgRoundConstraint<Value extends Numeric.Input, Operation extends "round" | "divide" = "round"> =
  IsAny<Value> extends true ? unknown
    : Numeric.DialectConstraint<Value, PgFloat8, "postgres"> & (
      PgRoundCategory<Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">> extends never
        ? NumericInputError<
            Operation,
            Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">,
            "smallint, integer, bigint, numeric, real, or double precision"
          >
        : unknown
    )

type PgScaledRoundConstraint<Value extends Numeric.Input> =
  PgRoundConstraint<Value> &
    (PgRoundCategory<Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">> extends "approximate"
      ? NumericInputError<
          "round",
          Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">,
          "numeric or integer when a scale is provided"
        >
      : unknown)

type PgModuloResultCategory<
  Left extends Numeric.Input,
  Right extends Numeric.Input
> =
  PgModuloCategory<Numeric.DbTypeOfInput<Left, PgInt4, "postgres">> extends infer LeftCategory
    ? PgModuloCategory<Numeric.DbTypeOfInput<Right, PgInt4, "postgres">> extends infer RightCategory
      ? "numeric" extends LeftCategory | RightCategory ? "numeric"
        : "int8" extends LeftCategory | RightCategory ? "int8"
          : "int4" extends LeftCategory | RightCategory ? "int4"
            : "int2"
      : never
    : never

type PgModuloResultDb<
  Left extends Numeric.Input,
  Right extends Numeric.Input
> = PgModuloResultCategory<Left, Right> extends "numeric" ? PgNumeric
  : PgModuloResultCategory<Left, Right> extends "int8" ? PgInt8
    : PgModuloResultCategory<Left, Right> extends "int4" ? PgInt4
      : PgInt2

type PgRoundResultDb<Value extends Numeric.Input> =
  PgRoundCategory<Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">> extends "exact"
    ? PgNumeric
    : PgFloat8

type PgModuloResult<
  Left extends Numeric.Input,
  Right extends Numeric.Input
> = Numeric.BinaryResult<
  Left,
  Right,
  PgInt4,
  PgModuloResultDb<Left, Right>,
  Numeric.BinaryNullability<Left, Right, PgInt4, "postgres">,
  "postgres"
>

type PgRoundResult<
  Value extends Numeric.Input,
  ResultDb extends Expression.DbType.Any,
  WithScale extends boolean
> = Numeric.RoundResult<
  Value,
  PgFloat8,
  ResultDb,
  Value extends Expression.Any ? Expression.NullabilityOf<Value> : "never",
  "postgres",
  WithScale
>

const baseDb = (db: Expression.DbType.Any): Expression.DbType.Any =>
  isDomain(db) ? baseDb(db.base) : db

const moduloCategory = (value: Numeric.Input): "int2" | "int4" | "int8" | "numeric" => {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < -2_147_483_648 || value > 2_147_483_647) {
      throw new Error("postgres modulo number literals must fit a signed int4")
    }
    return "int4"
  }
  const db = baseDb(value[Expression.TypeId].dbType)
  if (db.dialect === "standard") {
    if (db.kind === "bigint") return "int8"
    if (db.kind === "numeric" || db.kind === "decimal") return "numeric"
    return "int4"
  }
  return db.kind as "int2" | "int4" | "int8" | "numeric"
}

const moduloResultDb = (left: Numeric.Input, right: Numeric.Input) => {
  const categories = [moduloCategory(left), moduloCategory(right)]
  if (categories.includes("numeric")) return postgresDatatypes.numeric()
  if (categories.includes("int8")) return postgresDatatypes.int8()
  if (categories.includes("int4")) return postgresDatatypes.int4()
  return postgresDatatypes.int2()
}

const roundCategory = (value: Numeric.Input): "exact" | "integer" | "approximate" => {
  if (typeof value === "number") return "approximate"
  const db = baseDb(value[Expression.TypeId].dbType)
  if (db.kind === "numeric" || db.kind === "decimal") return "exact"
  if (db.kind === "int" || db.kind === "integer" || db.kind === "bigint" ||
    db.kind === "int2" || db.kind === "int4" || db.kind === "int8") {
    return "integer"
  }
  return "approximate"
}

export const modulo = <
  Left extends Numeric.Input,
  Right extends Numeric.Input
>(
  left: Left & NoInfer<PgModuloConstraint<Left>>,
  right: Right & NoInfer<PgModuloConstraint<Right>>,
  options?: Numeric.DivisorPolicy<NoInfer<Right>>
): PgModuloResult<Left, Right> =>
  (Numeric.binary as any)("modulo", left, right, {
    dialect: "postgres",
    checked: options?.checked,
    literalDb: postgresDatatypes.int4(),
    resultDb: moduloResultDb(left, right) as PgModuloResultDb<Left, Right>,
    nullability: Numeric.binaryInputNullability(left, right) as Numeric.BinaryNullability<Left, Right, PgInt4, "postgres">
  }) as PgModuloResult<Left, Right>

const roundRuntime = (
  value: Numeric.Input,
  scale?: number
): Expression.Any => {
  if (scale !== undefined && (scale < -2147483648 || scale > 2147483647)) {
    throw new RangeError("postgres round scale must fit a signed int4")
  }
  const category = roundCategory(value)
  if (scale !== undefined && category === "approximate") {
    throw new Error("postgres round with a scale requires a numeric or integer input")
  }
  const resultDb = scale !== undefined || category === "exact"
    ? postgresDatatypes.numeric()
    : postgresDatatypes.float8()
  return Numeric.round(value, scale, {
    dialect: "postgres",
    literalDb: postgresDatatypes.float8(),
    scaleDb: postgresDatatypes.int4(),
    resultDb,
    nullability: typeof value === "number" ? "never" : value[Expression.TypeId].nullability
  }) as Expression.Any
}

export const round: {
  <Value extends Numeric.Input>(
    value: Value & PgRoundConstraint<NoInfer<Value>>
  ): PgRoundResult<Value, PgRoundResultDb<Value>, false>
  <Value extends Numeric.Input, const Scale extends number = number>(
    value: Value & PgScaledRoundConstraint<NoInfer<Value>>,
    scale: Scale & (Int4<NoInfer<Scale>> extends true ? unknown : never)
  ): PgRoundResult<Value, PgNumeric, true>
} = roundRuntime as any

type PgDivideCategory<Value extends Numeric.Input> =
  BaseDb<Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">>["kind"] extends "float4" | "real"
    ? "float4"
    : PgRoundCategory<Numeric.DbTypeOfInput<Value, PgFloat8, "postgres">>

type PgDivideDb<Left extends Numeric.Input, Right extends Numeric.Input> =
  [PgDivideCategory<Left>, PgDivideCategory<Right>] extends ["float4", "float4"] ? PgFloat4
    : Extract<PgDivideCategory<Left> | PgDivideCategory<Right>, "float4" | "approximate"> extends never
      ? PgModuloResultDb<Left, Right>
      : PgFloat8

type PgDivideResult<Left extends Numeric.Input, Right extends Numeric.Input> =
  Numeric.BinaryResult<Left, Right, PgFloat8, PgDivideDb<Left, Right>,
    Numeric.BinaryNullability<Left, Right, PgFloat8, "postgres">, "postgres", "divide">

const divideResultDb = (left: Numeric.Input, right: Numeric.Input) => {
  const kind = (value: Numeric.Input) =>
    typeof value === "number" ? "float8" : baseDb(value[Expression.TypeId].dbType).kind
  const kinds = [kind(left), kind(right)]
  if (kinds.every((value) => value === "float4" || value === "real")) {
    return postgresDatatypes.float4()
  }
  if (kinds.some((value) => value === "float4" || value === "float8" || value === "real")) {
    return postgresDatatypes.float8()
  }
  return moduloResultDb(left, right)
}

/** Native division; integer operands truncate and zero denominators fail. */
export const divide = <Left extends Numeric.Input, Right extends Numeric.Input>(
  left: Left & PgRoundConstraint<NoInfer<Left>, "divide">,
  right: Right & PgRoundConstraint<NoInfer<Right>, "divide">,
  options?: Numeric.DivisorPolicy<NoInfer<Right>>
): PgDivideResult<Left, Right> =>
  (Numeric.binary as any)("divide", left, right, {
    dialect: "postgres",
    checked: options?.checked,
    literalDb: postgresDatatypes.float8(),
    resultDb: divideResultDb(left, right),
    nullability: Numeric.binaryInputNullability(left, right)
  }) as PgDivideResult<Left, Right>
