import { Column as PgColumn, Function as PgFunction } from "effect-qb/postgres"
import * as Std from "effect-qb"
import * as Schema from "effect/Schema"

import { Function as F, Query as Q } from "effect-qb"
import { Type } from "effect-qb/postgres"
import type { EmptyFacts, FactsOfFormula, GuaranteedLiteralSetInFacts, GuaranteedNeqLiteralInFacts } from "#internal/predicate/analysis.js"
import type { EqColumnAtom } from "#internal/predicate/atom.js"
import type { AssumeFactsTrue, Context, JoinFacts, PredicateContext } from "#internal/predicate/context.js"
import type { AtomFormula, TrueFormula } from "#internal/predicate/formula.js"
import type { PredicateKeyOfExpression } from "#internal/predicate/key.js"
import type { FormulaOfPredicate } from "#internal/predicate/normalize.js"
import type { RuntimeOf } from "#internal/scalar.js"
import type { AssumptionsOfPlan, AvailableOfPlan, ExpressionOutput, FactsOfPlan, OutputOfSelection, SelectionOfPlan } from "#internal/query/plan.js"

const posts = Std.Table.make("predicate_invariant_posts", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  title: Std.Column.text().pipe(Std.Column.nullable, Std.Column.exactStringEquality),
  status: PgColumn.custom(Schema.Literals(["draft", "published", "archived"]), Std.Type.text()).pipe(Std.Column.exactStringEquality),
  category: PgColumn.custom(Schema.Literals(["news", "ops", "meta"]), Std.Type.text())
})

type BaseStatusRuntime = RuntimeOf<typeof posts.status>
type StatusPredicateKey = PredicateKeyOfExpression<typeof posts.status>
const baseStatusRuntime: BaseStatusRuntime = "archived"
const statusPredicateKey: StatusPredicateKey = "predicate_invariant_posts.status"
// @ts-expect-error status column should have one exact predicate key
const badStatusPredicateKey: StatusPredicateKey = "predicate_invariant_posts.category"
void baseStatusRuntime
void statusPredicateKey
void badStatusPredicateKey

const basePlan = Q.select({
  status: posts.status,
  category: posts.category
}).pipe(
  Q.from(posts)
)

type BaseRow = Q.ResultRow<typeof basePlan>
const baseStatus: BaseRow["status"] = "archived"
const baseCategory: BaseRow["category"] = "ops"
void baseStatus
void baseCategory

// Column equality still has to notice a known NULL when there are no literal facts.
const missingTitle = basePlan.pipe(Q.where(Q.isNull(posts.title)))
const impossibleLeft = missingTitle.pipe(Q.where(Q.eq(posts.title, posts.status)))
const impossibleRight = missingTitle.pipe(Q.where(Q.eq(posts.status, posts.title)))
const leftContradiction: FactsOfPlan<typeof impossibleLeft>["contradiction"] = true
const rightContradiction: FactsOfPlan<typeof impossibleRight>["contradiction"] = true
// @ts-expect-error neither comparison can be true when title is NULL
const possible: FactsOfPlan<typeof impossibleLeft | typeof impossibleRight>["contradiction"] = false
void leftContradiction
void rightContradiction
void possible

const directLiteralPlan = Q.select({
  title: posts.title,
  upperTitle: PgFunction.upper(posts.title)
}).pipe(
  Q.from(posts),
  Q.where(Q.eq(posts.title, "draft"))
)

type DirectLiteralRow = Q.ResultRow<typeof directLiteralPlan>
type DirectLiteralRuntimeRow = Q.RuntimeResultRow<typeof directLiteralPlan>

declare const directLiteralRow: DirectLiteralRow
const directTitle: "draft" = directLiteralRow.title
const transformedTitle: string = directLiteralRow.upperTitle
// @ts-expect-error literal facts for title must not be applied to upper(title)
const badTransformedTitle: "draft" = directLiteralRow.upperTitle
// @ts-expect-error direct equality should remove other scalar literal values
const badDirectTitle: DirectLiteralRow["title"] = "published"
const runtimeTitle: DirectLiteralRuntimeRow["title"] = null
const runtimeTitleString: DirectLiteralRuntimeRow["title"] = "outside"
void directTitle
void transformedTitle
void badTransformedTitle
void badDirectTitle
void runtimeTitle
void runtimeTitleString

const mixedOrPredicate = Q.or(
  Q.eq(posts.status, "draft"),
  Q.eq(posts.category, "news")
)

type MixedOrFacts = FactsOfFormula<FormulaOfPredicate<typeof mixedOrPredicate>>
// @ts-expect-error mixed-key OR must not record branch-local status literals as guaranteed
const badMixedOrStatusFact: GuaranteedLiteralSetInFacts<MixedOrFacts, "predicate_invariant_posts.status"> = "string:draft"
// @ts-expect-error mixed-key OR must not record branch-local category literals as guaranteed
const badMixedOrCategoryFact: GuaranteedLiteralSetInFacts<MixedOrFacts, "predicate_invariant_posts.category"> = "string:news"
void badMixedOrStatusFact
void badMixedOrCategoryFact

const mixedOrPlan = Q.select({
  status: posts.status,
  category: posts.category
}).pipe(
  Q.from(posts),
  Q.where(mixedOrPredicate)
)

type MixedOrRow = Q.ResultRow<typeof mixedOrPlan>
type MixedOrPlanFacts = FactsOfPlan<typeof mixedOrPlan>
type MixedStatusKey = PredicateKeyOfExpression<typeof posts.status>
declare const mixedOrPlanStatusFact: GuaranteedLiteralSetInFacts<MixedOrPlanFacts, "predicate_invariant_posts.status">
const mixedOrPlanStatusFactMustBeNever: never = mixedOrPlanStatusFact
declare const mixedOrPlanStatusExclusionFact: GuaranteedNeqLiteralInFacts<MixedOrPlanFacts, "predicate_invariant_posts.status">
const mixedOrPlanStatusExclusionFactMustBeNever: never = mixedOrPlanStatusExclusionFact
type MixedOrStatusOutput = ExpressionOutput<
  typeof posts.status,
  AvailableOfPlan<typeof mixedOrPlan>,
  AssumptionsOfPlan<typeof mixedOrPlan>,
  MixedOrPlanFacts
>
type MixedOrStatusOutputEmptyFacts = ExpressionOutput<
  typeof posts.status,
  AvailableOfPlan<typeof mixedOrPlan>,
  AssumptionsOfPlan<typeof mixedOrPlan>,
  EmptyFacts
>
type MixedOrStatusOutputTrue = ExpressionOutput<
  typeof posts.status,
  AvailableOfPlan<typeof mixedOrPlan>,
  TrueFormula,
  EmptyFacts
>
type MixedOrSelectionOutput = OutputOfSelection<
  SelectionOfPlan<typeof mixedOrPlan>,
  AvailableOfPlan<typeof mixedOrPlan>,
  AssumptionsOfPlan<typeof mixedOrPlan>,
  MixedOrPlanFacts
>
// @ts-expect-error where(...) must preserve the mixed-key OR fact intersection
const badMixedOrPlanStatusFact: GuaranteedLiteralSetInFacts<MixedOrPlanFacts, "predicate_invariant_posts.status"> = "string:draft"
// @ts-expect-error selected status key must not see a mixed-key OR branch fact
const badMixedOrPlanStatusFactViaKey: GuaranteedLiteralSetInFacts<MixedOrPlanFacts, MixedStatusKey> = "string:draft"
// @ts-expect-error where(...) must preserve the mixed-key OR fact intersection
const badMixedOrPlanCategoryFact: GuaranteedLiteralSetInFacts<MixedOrPlanFacts, "predicate_invariant_posts.category"> = "string:news"
const mixedOrStatusOutput: MixedOrStatusOutput = "archived"
const mixedOrStatusOutputEmptyFacts: MixedOrStatusOutputEmptyFacts = "archived"
const mixedOrStatusOutputTrue: MixedOrStatusOutputTrue = "archived"
const mixedOrSelectionStatus: MixedOrSelectionOutput["status"] = "archived"
const mixedOrStatus: MixedOrRow["status"] = "archived"
const mixedOrCategory: MixedOrRow["category"] = "ops"
void badMixedOrPlanStatusFact
void badMixedOrPlanStatusFactViaKey
void badMixedOrPlanCategoryFact
void mixedOrPlanStatusFactMustBeNever
void mixedOrPlanStatusExclusionFactMustBeNever
void mixedOrStatusOutput
void mixedOrStatusOutputEmptyFacts
void mixedOrStatusOutputTrue
void mixedOrSelectionStatus
void mixedOrStatus
void mixedOrCategory

const wideInPlan = Q.select({
  title: posts.title
}).pipe(
  Q.from(posts),
  Q.where(Q.in(
    posts.title,
    "v00",
    "v01",
    "v02",
    "v03",
    "v04",
    "v05",
    "v06",
    "v07",
    "v08",
    "v09",
    "v10",
    "v11",
    "v12",
    "v13",
    "v14",
    "v15",
    "v16",
    "v17",
    "v18",
    "v19",
    "v20"
  ))
)

type WideInRow = Q.ResultRow<typeof wideInPlan>
declare const wideInRow: WideInRow
const wideInTitle: string = wideInRow.title
const outsideWideInTitle: WideInRow["title"] = "outside"
// @ts-expect-error capped IN should keep the safe SQL non-null fact
const badWideInNullTitle: WideInRow["title"] = null
void wideInTitle
void outsideWideInTitle
void badWideInNullTitle

// Equality implies both operands are present. An unknown key must not
// hide a contradiction on the other side of the comparison.
type Same<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
type First = EqColumnAtom<"a.id", "b.a">
type Second = EqColumnAtom<"b.id", "c.b">
type Missing = Context<never, "a.id">
type Conflicting = Context<never, never, { "a.id": "1"; "b.a": "2" }>
type Pair<Atom extends EqColumnAtom<string, string>, C extends PredicateContext = EmptyFacts> =
  AssumeFactsTrue<C, AtomFormula<Atom>>
type PairChecks = [
  Assert<Same<Pair<First>["sourceNames"], "a" | "b">>,
  Assert<Same<Pair<First>["nonNullKeys"], "a.id" | "b.a">>,
  Assert<Same<Pair<First, Missing>["contradiction"], true>>,
  Assert<Same<Pair<EqColumnAtom<string, "a.id">, Missing>["contradiction"], true>>,
  Assert<Same<Pair<EqColumnAtom<"a.id", string>, Missing>["contradiction"], true>>,
  Assert<Same<Pair<First | Second, Missing>["contradiction"], boolean>>,
  Assert<Same<Pair<First, Conflicting>["contradiction"], true>>
]

// Inferring one atom from alternative formulas removes the narrower subtype.
// A union inside a single atom formula above still distributes.
type Widened = AtomFormula<First> | AtomFormula<EqColumnAtom<string, string>>
type JoinChecks = [
  Assert<Same<AssumeFactsTrue<Missing, Widened>["contradiction"], false>>,
  Assert<Same<JoinFacts<Missing, Widened>["contradiction"], false>>,
  Assert<Same<JoinFacts<Missing, AtomFormula<First | Second>>["contradiction"], boolean>>,
  Assert<Same<JoinFacts<Conflicting, AtomFormula<First>>["contradiction"], true>>
]
