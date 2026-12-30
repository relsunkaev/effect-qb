import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"
import { memberAst } from "../json/schema-path.js"
import type { JsonNode } from "../json/ast.js"
import { postgresAssignment } from "../coercion/assignment.js"
import * as Expression from "../scalar.js"
import type { TableFieldMap } from "../schema-derivation.js"
import * as Ast from "./ast.js"
import type { Plan } from "./plan.js"
import { expressionNode, type QueryScope } from "./visitor.js"

// SQL edits bypass the whole-column encoder. Before sending an edit to
// the driver, check literal object values against the stored target shape.
// A projection alone can deliberately produce a different JSON document.
const checkObjectEdit = (node: JsonNode, target: Schema.Top, name: string) => {
  const input = node.kind === "jsonSet" ? node.newValue : node.insert
  if (!input || !node.base || !node.segments?.length) return
  const change = expressionNode(input)
  if (change?.kind !== "literal") return
  let expected = SchemaAST.toEncoded(target.ast)
  const source = node.base[Expression.TypeId].runtimeSchema
  let current = source && SchemaAST.toEncoded(source.ast)
  for (const [index, part] of node.segments.entries()) {
    if (part.kind !== "key" || expected._tag !== "Objects") return
    const field = memberAst(expected, part.key)
    if (!field) return
    if (node.kind === "jsonInsert" && index === node.segments.length - 1) {
      // A required object property already exists, so insert leaves it intact.
      if (current?._tag !== "Objects" ||
        current.propertySignatures.some(p => p.name === part.key && !p.type.context?.isOptional)) return
    }
    expected = field
    current = current && memberAst(current, part.key)
  }
  if (!Schema.is(Schema.make<Schema.Top>(expected))(change.value)) {
    throw new TypeError(`JSON edit is incompatible with the stored shape of '${name}'`)
  }
}

// Inspect each actual assignment against its own target. Normalized VALUES
// literals have already acquired the target codec. A bare SELECT string
// parameter likewise gets its type from the surrounding INSERT on PostgreSQL.
export const invalidAssignment = (
  ast: QueryScope["ast"], clause: Ast.FromClause | Ast.JoinClause, fields: TableFieldMap
): boolean => {
  const incompatible = (name: string, value: Expression.Any, select = false): boolean => {
    const node = expressionNode(value)
    if (!node || (node.kind === "literal" && (!select || typeof node.value === "string" || node.value === null))) return false
    const column = fields[name]
    if (column && (node.kind === "jsonInsert" || node.kind === "jsonSet")) {
      checkObjectEdit(node, column.schema, name)
    }
    return !!column && !postgresAssignment(value[Expression.TypeId].dbType, column.metadata.dbType)
  }
  const invalid = (row?: readonly Ast.AssignmentClause[]) =>
    row?.some(entry => (entry.tableName === undefined || entry.tableName === clause.tableName) &&
      incompatible(entry.columnName, entry.value)) ?? false
  switch (ast.kind) {
    case "insert": {
      if (invalid(ast.conflict?.values)) return true
      const source = ast.insertSource
      if (!source) return invalid(ast.values)
      if (source.kind === "values") return source.rows.some(row => invalid(row.values))
      if (source.kind === "unnest") return false
      const query = (source.query as Plan.Any)[Ast.TypeId]
      if (query.kind === "set") {
        // The final operator owns the promoted types. Inspection never needs to
        // construct result schemas or reconcile application driver mappings.
        const types = query.setOperations!.at(-1)!.types
        return source.columns.some((name, i) => !postgresAssignment(types[i]!, fields[name]!.metadata.dbType))
      }
      return source.columns.some(name => incompatible(name, query.select[name], true))
    }
    case "update": return invalid(ast.set)
    case "merge": return (ast.merge?.whenMatched?.kind === "update" && invalid(ast.merge.whenMatched.values)) ||
      invalid(ast.merge?.whenNotMatched?.values)
    case "createTable":
      for (const name in fields) {
        const metadata = fields[name]!.metadata
        const value = metadata.generatedValue ?? metadata.defaultValue
        if (value && Expression.TypeId in value && incompatible(name, value)) return true
      }
  }
  return false
}
