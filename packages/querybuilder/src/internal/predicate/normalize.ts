import type * as Expression from "../scalar.js"
import type * as ExpressionAst from "../expression-ast.js"
import type { PredicateKeyOfExpression, ValueKey } from "./key.js"
import type { AllFormula, AnyFormula, AtomFormula, FalseFormula, Not, PredicateFormula, TrueFormula } from "./formula.js"
import type { EqColumnAtom, EqLiteralAtom, LiteralSetAtom, NonNullAtom, NullAtom, StrictComparisonAtom, UnknownAtom } from "./atom.js"

// Read the tagged node directly once the expression has been narrowed. An
// untyped operand carries no more information than the full node union.
type AstOf<Value extends Expression.Any> = Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.Any }
  ? 0 extends (1 & Value) ? ExpressionAst.Any : Value[typeof ExpressionAst.TypeId]
  : never

type LiteralValueOfExpression<Value extends Expression.Any> = AstOf<Value> extends ExpressionAst.LiteralNode<infer Literal>
  ? Literal
  : never

type IsUnion<Value, Candidate = Value> =
  [Value] extends [never]
    ? false
    : Value extends unknown
      ? [Candidate] extends [Value] ? false : true
      : false

// A runtime choice between two columns proves nothing about either one individually.
type KnownKey<Value extends Expression.Any, Key extends string = PredicateKeyOfExpression<Value>> =
  IsUnion<Key> extends true ? never : Key

type True = TrueFormula
type False = FalseFormula

type UnknownTag<Tag extends string> = AtomFormula<UnknownAtom<Tag>>

// Knowing both operands are present is necessary, but not sufficient, for
// a comparison to hold. Negation preserves that requirement.
type StrictComparison<
  Left extends Expression.Any,
  Right extends Expression.Any,
  Keys extends string = KnownKey<Left> | KnownKey<Right>
> = [Keys] extends [never] ? UnknownTag<"comparison"> : AtomFormula<StrictComparisonAtom<Keys>>

// A union or a pattern such as `order-${number}` is a set of possible inputs.
// Only singleton keys require a property in the mapped record.
type IsKnownLiteral<Value> =
  [Value] extends [never] ? false :
  IsUnion<Value> extends true ? false :
  Value extends string | number ? {} extends Record<Value, unknown> ? false : true :
  Value extends boolean | null ? true : false

type LiteralEquality<Left, Right, NullSafe extends boolean> =
  false extends IsKnownLiteral<Left> | IsKnownLiteral<Right> ? UnknownTag<"eq:unknown"> :
  [NullSafe, null] extends [false, Left | Right] ? UnknownTag<"eq:null"> :
  [Left] extends [Right] ? True : [Left, Right] extends [string, string] ? UnknownTag<"eq:collation"> : False

type OrdinaryEquality<Key extends string, Value> =
  IsKnownLiteral<Value> extends false ? AtomFormula<StrictComparisonAtom<Key>> :
  Value extends null ? UnknownTag<"eq:null"> : AtomFormula<EqLiteralAtom<Key, ValueKey<Value>>>

// Unknown collations may equate several spellings. Only a known exact
// comparison justifies a literal fact about the stored string.
type EqualitySource<Source extends Expression.Any> =
  AstOf<Source> extends ExpressionAst.CollateNode ? never
  : AstOf<Source> extends ExpressionAst.JsonAccessNode<any, infer Base> ? Base
  : AstOf<Source> extends ExpressionAst.CastNode<infer Base> ? Base
  : Source

type ComparisonLiteral<Source extends Expression.Any, Value> = Value extends string
  ? [EqualitySource<Source>] extends [never] ? string
    : Expression.DbTypeOf<EqualitySource<Source>> extends { readonly exactStringEquality: true } ? Value : string
  : Value

// IS DISTINCT FROM also accepts SQL NULL. Keep this branch visible when
// negating a null-safe comparison against a non-null value.
type KeyEquality<Key extends string, Value, NullSafe extends boolean> =
  NullSafe extends false ? OrdinaryEquality<Key, Value> :
  [Value] extends [never] ? UnknownTag<"distinct:unknown"> :
  [Value] extends [null] ? AtomFormula<NullAtom<Key>> :
  null extends Value ? UnknownTag<"distinct:unknown"> :
  AllFormula<[AtomFormula<NonNullAtom<Key>>, OrdinaryEquality<Key, Value>]>

type FormulaOfEq<
  Left extends Expression.Any,
  Right extends Expression.Any,
  NullSafe extends boolean = false,
  LeftKey extends string = KnownKey<Left>,
  RightKey extends string = KnownKey<Right>
> = [LeftKey] extends [never]
  ? [RightKey] extends [never]
    ? LiteralEquality<LiteralValueOfExpression<Left>, LiteralValueOfExpression<Right>, NullSafe>
    : KeyEquality<RightKey, ComparisonLiteral<Right, LiteralValueOfExpression<Left>>, NullSafe>
  : [RightKey] extends [never]
    ? KeyEquality<LeftKey, ComparisonLiteral<Left, LiteralValueOfExpression<Right>>, NullSafe>
    : NullSafe extends true
      ? UnknownTag<"distinct:columns">
      : AtomFormula<EqColumnAtom<LeftKey, RightKey>>

type OrFormulas<
  Items extends readonly PredicateFormula[]
> = import("./formula.js").NormalizeBooleanConstants<AnyFormula<Items>>

type FormulaTupleOf<
  Values extends readonly Expression.Any[]
> = Values extends readonly [
  infer Head extends Expression.Any,
  ...infer Tail extends readonly Expression.Any[]
]
  ? readonly [FormulaOfExpression<Head>, ...FormulaTupleOf<Tail>]
  : readonly []

type AllFormulaOfValues<
  Values extends readonly Expression.Any[]
> = import("./formula.js").NormalizeBooleanConstants<AllFormula<FormulaTupleOf<Values>>>

type AnyFormulaOfValues<
  Values extends readonly Expression.Any[]
> = FormulaTupleOf<Values> extends infer Formulas extends readonly PredicateFormula[]
  ? [CompactOrLiteralSet<Formulas>] extends [infer Compact extends PredicateFormula]
    ? [Compact] extends [never]
      ? import("./formula.js").NormalizeBooleanConstants<AnyFormula<Formulas>>
      : Compact
    : import("./formula.js").NormalizeBooleanConstants<AnyFormula<Formulas>>
  : import("./formula.js").NormalizeBooleanConstants<AnyFormula<FormulaTupleOf<Values>>>

type LiteralSetDetails<Formula extends PredicateFormula> =
  Formula extends AtomFormula<EqLiteralAtom<infer Key extends string, infer Value extends string>>
    ? readonly [Key, Value]
    : Formula extends AtomFormula<LiteralSetAtom<infer Key extends string, infer Values extends string>>
      ? readonly [Key, Values]
      : never

type CompactOrLiteralSet<
  Items extends readonly PredicateFormula[],
  Key extends string = never,
  Values extends string = never,
  Seen extends readonly unknown[] = []
> = Seen["length"] extends 20
  ? never
  : Items extends readonly [
    infer Head extends PredicateFormula,
    ...infer Tail extends readonly PredicateFormula[]
  ]
    ? [LiteralSetDetails<Head>] extends [never] ? never
      : LiteralSetDetails<Head> extends readonly [infer HeadKey extends string, infer HeadValues extends string]
        ? IsUnion<HeadKey> extends true ? never
          : [Key] extends [never] ? CompactOrLiteralSet<Tail, HeadKey, HeadValues, readonly [...Seen, unknown]>
          : [HeadKey, Key] extends [Key, HeadKey]
            ? CompactOrLiteralSet<Tail, Key, Values | HeadValues, readonly [...Seen, unknown]>
            : never
        : never
    : [Key] extends [never]
      ? never
      : AtomFormula<LiteralSetAtom<Key, Values>>

type FormulaOfInValues<
  Left extends Expression.Any,
  Values extends readonly Expression.Any[],
  Current extends readonly PredicateFormula[] = []
> = Values extends readonly [
  infer Head extends Expression.Any,
  ...infer Tail extends readonly Expression.Any[]
]
  ? FormulaOfInValues<Left, Tail, [...Current, FormulaOfEq<Left, Head>]>
  : Current

type LiteralSetValuesOf<
  Values extends readonly Expression.Any[],
  Current extends string = never,
  Seen extends readonly unknown[] = []
> = Seen["length"] extends 20
  ? string
  : Values extends readonly [
  infer Head extends Expression.Any,
  ...infer Tail extends readonly Expression.Any[]
]
  ? LiteralValueOfExpression<Head> extends infer Literal
    ? IsKnownLiteral<Literal> extends true
      ? [Literal] extends [null] ? never : LiteralSetValuesOf<Tail, Current | ValueKey<Literal>, readonly [...Seen, unknown]>
      : never
    : never
  : Current

type FormulaOfIn<
  Left extends Expression.Any,
  Values extends readonly Expression.Any[]
> = [KnownKey<Left>] extends [never]
  ? OrFormulas<FormulaOfInValues<Left, Values>>
  : LiteralSetValuesOf<Values> extends infer ValueSet extends string
    ? [ValueSet] extends [never]
      ? OrFormulas<FormulaOfInValues<Left, Values>>
      : string extends ComparisonLiteral<Left, Extract<ValueSet, `string:${string}`>>
        ? AtomFormula<StrictComparisonAtom<KnownKey<Left>>>
        : AtomFormula<LiteralSetAtom<KnownKey<Left>, ValueSet>>
    : OrFormulas<FormulaOfInValues<Left, Values>>

type FormulaOfVariadic<
  Kind extends ExpressionAst.VariadicKind,
  Values extends readonly Expression.Any[]
> = Kind extends "and" ? AllFormulaOfValues<Values>
  : Kind extends "or" ? AnyFormulaOfValues<Values>
  : Kind extends "in" | "notIn"
    ? Values extends readonly [infer Left extends Expression.Any, ...infer Tail extends readonly Expression.Any[]]
      ? Kind extends "in" ? FormulaOfIn<Left, Tail> : Not<OrFormulas<FormulaOfInValues<Left, Tail>>>
      : Kind extends "in" ? False : True
  : Kind extends "between"
    ? Values extends readonly [infer Value extends Expression.Any, infer Lower extends Expression.Any, infer Upper extends Expression.Any]
      ? AllFormula<[StrictComparison<Value, Lower>, StrictComparison<Value, Upper>]>
      : UnknownTag<"variadic:between">
  : UnknownTag<`variadic:${Kind}`>

type FormulaOfUnary<
  Kind extends ExpressionAst.UnaryKind,
  Inner extends Expression.Any
> = Kind extends "isNull"
  ? [KnownKey<Inner>] extends [never]
    ? UnknownTag<"isNull:unsupported">
    : AtomFormula<NullAtom<KnownKey<Inner>>>
  : Kind extends "isNotNull"
    ? [KnownKey<Inner>] extends [never]
      ? UnknownTag<"isNotNull:unsupported">
      : AtomFormula<NonNullAtom<KnownKey<Inner>>>
    : Kind extends "not"
      ? Not<FormulaOfExpression<Inner>>
      : UnknownTag<`unary:${Kind}`>

type FormulaOfBinary<
  Kind extends ExpressionAst.BinaryKind,
  Left extends Expression.Any,
  Right extends Expression.Any
> = Kind extends "eq"
  ? FormulaOfEq<Left, Right>
  : Kind extends "neq"
    ? Not<FormulaOfEq<Left, Right>>
    : Kind extends "isNotDistinctFrom"
      ? FormulaOfEq<Left, Right, true>
      : Kind extends "isDistinctFrom"
        ? Not<FormulaOfEq<Left, Right, true>>
        : StrictComparison<Left, Right>

// Check the tag before asking the compiler to infer a literal from a join.
type FormulaOfAst<
  Ast extends ExpressionAst.Any
> = [Ast["kind"]] extends ["literal"]
  ? [Ast] extends [ExpressionAst.LiteralNode<infer Literal>]
    ? Literal extends true ? True : Literal extends false ? False : UnknownTag<"literal:non-boolean">
    : FormulaOfOperation<Ast>
  : FormulaOfOperation<Ast>

type FormulaOfOperation<Ast extends ExpressionAst.Any> =
  [Ast] extends [ExpressionAst.BinaryNode]
    ? FormulaOfBinary<Ast["kind"], Ast["left"], Ast["right"]>
    : [Ast] extends [ExpressionAst.UnaryNode<infer Kind extends ExpressionAst.UnaryKind, infer Inner extends Expression.Any>]
      ? FormulaOfUnary<Kind, Inner>
      : [Ast] extends [ExpressionAst.VariadicNode<infer Kind extends ExpressionAst.VariadicKind, infer Values extends readonly Expression.Any[]>]
        ? FormulaOfVariadic<Kind, Values>
        : UnknownTag<`expr:${Ast["kind"]}`>

export type FormulaOfExpression<Value extends Expression.Any> = FormulaOfAst<AstOf<Value>>

export type FormulaOfPredicate<Value> =
  Value extends true ? True :
    Value extends false ? False :
      Value extends Expression.Any ? FormulaOfExpression<Value> :
        UnknownTag<"predicate:unsupported">
