import * as Effect from "effect/Effect"
import {
  parseSync, rawTransferSupported, visitorKeys,
  type Expression, type Node, type ParseResult, type StaticMemberExpression
} from "oxc-parser"

export const isStandardModule = (value: string): boolean =>
  value === "effect-qb" || value === "#standard"

export const parseSchemaSource = (filePath: string, contents: string): Effect.Effect<ParseResult, Error> =>
  Effect.try({
    try: () => {
      const result = parseSync(filePath, contents, { rawTransfer: rawTransferSupported() })
      // A partial tree could make existing database objects appear to have been removed.
      const error = result.errors.find((error) => error.severity === "Error")
      if (error) throw new Error(`Cannot parse '${filePath}': ${error.message}`)
      return result
    },
    catch: (cause) => cause instanceof Error ? cause : new Error(String(cause))
  })

export const unwrapChain = (expression: Expression): Expression =>
  expression.type === "ChainExpression" ? expression.expression : expression

export const isMember = (expression: Expression): expression is StaticMemberExpression =>
  expression.type === "MemberExpression" && !expression.computed && expression.property.type === "Identifier"

// Oxc's Visitor walks an entire program. Here a match can own a whole subtree,
// e.g. the column definitions inside a table are not separate declarations.
export const walkSource = (node: Node, visit: (node: Node) => boolean | void): void => {
  if (visit(node) === false) return
  for (const key of visitorKeys[node.type] ?? []) {
    const child: Node | (Node | null)[] | null = Reflect.get(node, key)
    if (Array.isArray(child)) {
      for (const item of child) if (item) walkSource(item, visit)
    } else if (child) {
      walkSource(child, visit)
    }
  }
}
