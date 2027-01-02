import type * as Expr from "../expression-ast.js"
import * as Scalar from "../scalar.js"
import { expressionNode } from "./visitor.js"

// Each OR branch must connect both sides. In a conjunction a single such
// condition suffices. Two independent filters do not establish a connection.
type Linked<A extends Scalar.Any, B extends Scalar.Any, Left, Right> =
  [Extract<Scalar.DependenciesOf<A>, Left>] extends [never] ? false :
    [Right] extends [Scalar.DependenciesOf<B>] ? true : false

type BinaryLink<A, B, Left, Right> = A extends Scalar.Any ? B extends Scalar.Any
  ? Linked<A, B, Left, Right> extends true ? true : Linked<B, A, Left, Right> : false : false

type RangeLink<Op, Values, Left, Right, Negated> =
  Values extends readonly [infer A, ...infer Rest]
    ? number extends Rest["length"] ? false : Rest extends readonly [] ? false
      : { [I in keyof Rest]: [BinaryLink<A, Rest[I], Left, Right>] extends [true] ? true : false }[number] extends infer Tests
      ? Op extends (Negated extends true ? "in" : "between" | "notIn")
        ? true extends Tests ? true : false
        : false extends Tests ? false : true
      : false
    : false

type Connects<P, Left, Right, Negated extends boolean = false> =
  P extends { readonly [Expr.TypeId]: Expr.UnaryNode<"not", infer V> }
    ? Connects<V, Left, Right, Negated extends true ? false : true> :
  P extends { readonly [Expr.TypeId]: Expr.VariadicNode<infer Op extends "and" | "or", infer Terms> }
    ? number extends Terms["length"] ? false
      : { [I in keyof Terms]: [Connects<Terms[I], Left, Right, Negated>] extends [true] ? true : false }[number] extends infer Tests
        ? Op extends (Negated extends true ? "or" : "and")
          ? true extends Tests ? true : false
          : false extends Tests ? false : true
        : false
    : P extends { readonly [Expr.TypeId]: Expr.BinaryNode<Expr.BinaryKind, infer A, infer B> }
      ? BinaryLink<A, B, Left, Right>
      : P extends { readonly [Expr.TypeId]: Expr.VariadicNode<infer Op extends "in" | "notIn" | "between", infer Terms> }
        ? RangeLink<Op, Terms, Left, Right, Negated> : false

type ColumnAt<Name> = { readonly [Expr.TypeId]: { readonly kind: "column"; readonly tableName: Name } }

// The common comparison has exactly two column operands. Read their names
// directly, keeping the recursive predicate walk off ordinary joins.
export type Disconnected<On, Left, Right> =
  On extends
    | { readonly [Expr.TypeId]: { readonly left: ColumnAt<Left>; readonly right: ColumnAt<Right> } }
    | { readonly [Expr.TypeId]: { readonly left: ColumnAt<Right>; readonly right: ColumnAt<Left> } }
    ? never
    : [Connects<On, Left, Right>] extends [true] ? never : "disconnectedJoin"

export const connects = (on: Scalar.Any, left: object, right: string, negated = false): boolean => {
  const node = expressionNode(on)
  if (node.kind === "not") return connects(node.value, left, right, !negated)
  if (node.kind === "and" || node.kind === "or") {
    const test = (term: Scalar.Any) => connects(term, left, right, negated)
    return (node.kind === "and") !== negated ? node.values.some(test) : node.values.every(test)
  }
  const linked = (a: Scalar.Any, b: Scalar.Any) =>
    Object.hasOwn(b[Scalar.TypeId].dependencies, right) &&
    Object.keys(a[Scalar.TypeId].dependencies).some(name => Object.hasOwn(left, name))
  const pair = (a: Scalar.Any, b: Scalar.Any) => linked(a, b) || linked(b, a)
  if (node.kind === "in" || node.kind === "notIn" || node.kind === "between") {
    const [first, ...terms] = node.values
    if (!first || !terms.length) return false
    const test = (other: Scalar.Any) => pair(first, other)
    return (node.kind === "in") !== negated ? terms.every(test) : terms.some(test)
  }
  return "left" in node && "right" in node && !!node.left && !!node.right && pair(node.left, node.right)
}
