import * as Schema from "effect/Schema"
import * as AST from "effect/SchemaAST"

export interface Diagnostic {
  readonly code: "numberFromString" | "transformation" | "refinement" | "union" | "unconstrained" | "unsupported"
  /** Stored keys and tuple offsets. A wildcard "*" denotes a repeated item or record entry. */
  readonly path: readonly (string | number)[]
  /** Zero-based union alternatives, outermost first. */
  readonly branches: readonly number[]
  readonly message: string
}

// Effect copies filters when applying metadata. A custom check can reuse a
// built-in id, so compare both the predicate and the JSON translation.
const sameFilter = (check: AST.Check<never>, builtin: AST.Check<never> | undefined) =>
  check._tag === "Filter" && builtin?._tag === "Filter" &&
  check.run === builtin.run && check.annotations?.toJsonSchema === builtin.annotations?.toJsonSchema

// Older Effect generators emit only "integer". Probe the installed generator
// once, and only when inspecting a built-in integer check.
let safeIntegerBounds: boolean | undefined
const emitsSafeIntegerBounds = () => {
  if (safeIntegerBounds === undefined) {
    const { schema } = Schema.toJsonSchemaDocument(Schema.toEncoded(Schema.Int))
    safeIntegerBounds = schema.minimum === Number.MIN_SAFE_INTEGER && schema.maximum === Number.MAX_SAFE_INTEGER
  }
  return safeIntegerBounds
}

// Schema.encodeKeys builds a new struct from the encoded ASTs of the original
// fields. Follow that identity so checks removed by toEncoded still have the
// stored key in their path. Never execute an application transform to infer it.
const sourceFields = (original: AST.Objects) => {
  const sources = new Map<AST.AST, AST.AST | null>()
  for (const { type } of original.propertySignatures) {
    const encoded = AST.toEncoded(type)
    const previous = sources.get(encoded)
    // Different decoders can share an encoded AST. Integer-like keys can
    // reorder fields, so their position cannot resolve an ambiguous match.
    sources.set(encoded, previous === undefined || previous === type ? type : null)
  }
  return sources
}

export const inspect = (root: AST.AST, diagnostics: Diagnostic[]) => {
  // Only cut cycles on the current path. A shared field can occur at several paths.
  const active = new Set<AST.AST>()
  const visit = (
    node: AST.AST,
    path: Diagnostic["path"],
    branches: Diagnostic["branches"],
    original?: AST.Objects
  ) => {
    if (active.has(node)) return
    active.add(node)
    const warn = (code: Diagnostic["code"], message: string) => {
      diagnostics.push({ code, path, branches, message })
    }
    const encoded = node.encoding?.at(-1)?.to
    let numberChecked = false
    const check = (filter: AST.Check<never>) => {
      if (filter._tag === "FilterGroup" && !filter.annotations?.toJsonSchema) {
        filter.checks.forEach(check)
        return
      }
      if (node._tag === "Number") {
        numberChecked = true
        if (sameFilter(filter, Schema.Finite.ast.checks?.[0])) return
        if (sameFilter(filter, Schema.Int.ast.checks?.[0])) {
          if (!emitsSafeIntegerBounds()) {
            warn("refinement", "The document omits JavaScript's safe integer bounds. Supply explicit minimum and maximum values.")
          }
          return
        }
      }
      const id = filter.annotations?.representation?.id
      if (encoded || !filter.annotations?.toJsonSchema) {
        warn("refinement", "This check is outside the stored JSON Schema. Keep it in Effect or supply an explicit constraint.")
      } else if (node._tag === "Number") {
        warn("refinement", "Review the generated number bounds and how the document handles non-finite values.")
      } else if (node._tag === "String" && id?.endsWith("Length")) {
        warn("refinement", "Compare the length bound. JSON Schema counts Unicode code points and Effect counts UTF-16 code units.")
      } else if (id === "effect/schema/isPattern") {
        warn("refinement", "Verify the generated pattern. JSON Schema cannot preserve JavaScript regular expression flags.")
      } else {
        warn("refinement", "Review this filter's JSON Schema translation. PostgreSQL cannot run its Effect predicate.")
      }
    }
    node.checks?.forEach(check)
    if ("encodingChecks" in node) node.encodingChecks?.forEach(check)
    if (encoded) {
      if (node._tag === "Number" && encoded._tag === "String") {
        warn("numberFromString", "PostgreSQL checks a string without running the numeric conversion. Supply a pattern for the accepted spelling.")
      } else {
        warn("transformation", "PostgreSQL checks the stored representation. Verify the decoder and any checks after conversion separately.")
      }
      visit(encoded, path, branches, node._tag === "Objects" ? node : undefined)
    } else {
      switch (node._tag) {
        case "Suspend": {
          let target: AST.AST
          try {
            target = node.thunk()
          } catch (cause) {
            warn("unsupported", "The suspended schema could not be resolved. Check the lazy schema definition.")
            throw cause
          }
          visit(target, path, branches)
          break
        }
        case "Objects": {
          const sources = original && sourceFields(original)
          for (const { name, type } of node.propertySignatures) {
            if (typeof name === "symbol") {
              warn("unsupported", "Symbol keys have no JSON representation. Encode them as strings.")
            } else {
              const source = sources?.get(type)
              const field = [...path, name]
              if (source === null) diagnostics.push({
                code: "transformation", path: field, branches,
                message: "Multiple decoders share this stored shape. Verify the field's transformation explicitly."
              })
              visit(source ?? type, field, branches)
            }
          }
          for (const { parameter, type } of node.indexSignatures) {
            const entry = [...path, "*"]
            if (parameter._tag === "String") {
              visit(parameter, entry, branches)
            } else {
              diagnostics.push({
                code: "refinement", path: entry, branches,
                message: "Verify the record key pattern. JSON object keys are strings and some values may escape validation."
              })
            }
            visit(type, entry, branches)
          }
          break
        }
        case "Arrays":
          node.elements.forEach((item, index) => visit(item, [...path, index], branches))
          node.rest.forEach(item => visit(item, [...path, "*"], branches))
          if (node.rest.length > 1) warn("unsupported", "Check trailing tuple elements after a variable-length rest in Effect.")
          break
        case "Union": {
          const start = diagnostics.length
          node.types.forEach((type, index) => visit(type, path, [...branches, index]))
          if (node.options?.mode === "oneOf" && diagnostics.length > start) {
            warn("union", "Verify that exactly one stored alternative matches. Approximate branches can change oneOf semantics.")
          }
          break
        }
        case "Any":
        case "Unknown":
          warn("unconstrained", "This type allows any JSON value. Supply a narrower stored shape if required.")
          break
        case "Number":
          if (!numberChecked) warn("unsupported", "Non-finite numbers can appear as strings in the document. Use Schema.Finite or Schema.Int for JSON numbers.")
          break
        case "TemplateLiteral":
          warn("refinement", "Verify the generated pattern against the template's accepted strings.")
          break
        case "Literal":
          if (typeof node.literal === "bigint") warn("unsupported", "Encode bigint literals as strings before storage.")
          break
        case "Declaration":
        case "BigInt":
        case "Symbol":
        case "UniqueSymbol":
        case "Undefined":
        case "Void":
          warn("unsupported", node._tag + " can differ from Effect's canonical JSON representation. Use a JSON-compatible codec.")
          break
      }
    }
    active.delete(node)
  }
  visit(root, [], [])
}
