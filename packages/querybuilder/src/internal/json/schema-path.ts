import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"
import type * as JsonPath from "./path.js"

export const unionAst = (asts: readonly SchemaAST.AST[]): SchemaAST.AST | undefined =>
  asts.length < 2 ? asts[0] : new SchemaAST.Union(asts, { mode: "anyOf" })

/** JSON object keys are strings, including those constrained by a template. */
export const indexMatches = (parameter: SchemaAST.AST) => Schema.is(Schema.make<Schema.Top>(parameter))

export const memberAst = (ast: SchemaAST.AST, key: string | number): SchemaAST.AST | undefined => {
  switch (ast._tag) {
    case "Suspend":
      return memberAst(ast.thunk(), key)
    case "Objects":
      if (typeof key !== "string") return
      return ast.propertySignatures.find(entry => entry.name === key)?.type
        ?? ast.indexSignatures.find(entry => indexMatches(entry.parameter)(key))?.type
    case "Arrays":
      if (typeof key !== "number") return
      if (key < 0 && ast.rest.length === 0) return ast.elements.at(key)
      return ast.elements[key] ?? unionAst(ast.rest)
    case "Union":
      return unionAst(ast.types.flatMap(member => memberAst(member, key) ?? []))
  }
}

/** SQL paths read stored keys and return encoded leaves. */
export const storedAstAtPath = (
  root: SchemaAST.AST, segments: readonly JsonPath.CanonicalSegment[]
): SchemaAST.AST | undefined => {
  let current: SchemaAST.AST | undefined = SchemaAST.toEncoded(root)
  for (const segment of segments) {
    if (!current || (segment.kind !== "key" && segment.kind !== "index")) return
    current = memberAst(current, segment.kind === "key" ? segment.key : segment.index)
  }
  return current
}
