import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"
import { inspect, type Diagnostic } from "./internal/json-schema-diagnostics.js"
import { deriveJsonSchema, type JsonSchema } from "./internal/json-schema-document.js"

export type { Diagnostic, JsonSchema }

export interface Options {
  /** A caller-supplied assertion. Skips both conversion and inspection, including in strict mode. */
  readonly schema?: JsonSchema
}

export interface Derived {
  readonly source: "derived"
  readonly schema: Readonly<Record<string, unknown>> & ReturnType<typeof deriveJsonSchema>
  readonly diagnostics: readonly Diagnostic[]
}

export interface Explicit {
  readonly source: "explicit"
  readonly schema: JsonSchema
  readonly diagnostics: readonly []
}

export type Report = Derived | Explicit

/** Records a caller's review of the generated document and its diagnostics. */
export interface Reviewed extends Omit<Derived, "source"> {
  readonly source: "reviewed"
}

export type Provenance = Report["source"] | Reviewed["source"]

/** All JSON Schema policies installed on this column. An unchecked column yields never. */
export type ProvenanceOf<Column> = Column extends {
  readonly metadata: { readonly checks: readonly { readonly source: infer Source extends Provenance }[] }
} ? Source : never

/** Acknowledge a derived document without discarding its fidelity diagnostics. */
export const review = (report: Derived): Reviewed => {
  if (report.source !== "derived") throw new TypeError("Only a derived JSON Schema can be reviewed")
  return { ...report, source: "reviewed" }
}

export class JsonSchemaDerivationError extends Error {
  readonly _tag = "JsonSchemaDerivationError"
  constructor(
    readonly reason: "unsupported" | "lossy",
    readonly diagnostics: readonly Diagnostic[],
    cause?: unknown
  ) {
    super(reason === "lossy"
      ? "The generated PostgreSQL JSON Schema requires review"
      : "Could not derive a PostgreSQL JSON Schema", { cause })
  }
}

/**
 * Inspect the same encoded Draft 2020-12 document used by Pg.Column.checkJsonSchema().
 * Diagnostics are conservative. An empty list does not prove decoder equivalence.
 * Throws JsonSchemaDerivationError if Effect cannot generate a document.
 */
export function derive(codec: Schema.Top, options?: { readonly schema?: never }): Derived
export function derive(codec: Schema.Top, options: { readonly schema: JsonSchema }): Explicit
export function derive(codec: Schema.Top, options?: Options): Report
export function derive(codec: Schema.Top, options?: Options): Report {
  const diagnostics: Diagnostic[] = []
  try {
    const schema = options?.schema
    if (schema !== undefined) return { source: "explicit", schema, diagnostics: [] }
    inspect(codec.ast, diagnostics)
    return { source: "derived", schema: deriveJsonSchema(codec), diagnostics }
  } catch (cause) {
    throw new JsonSchemaDerivationError("unsupported", diagnostics, cause)
  }
}

/**
 * Fail in the Effect error channel on diagnostics or failed generation.
 * Pass the successful report directly to Pg.Column.checkJsonSchema.
 */
export function deriveStrict(codec: Schema.Top, options?: { readonly schema?: never }): Effect.Effect<Derived, JsonSchemaDerivationError>
export function deriveStrict(codec: Schema.Top, options: { readonly schema: JsonSchema }): Effect.Effect<Explicit, JsonSchemaDerivationError>
export function deriveStrict(codec: Schema.Top, options?: Options): Effect.Effect<Report, JsonSchemaDerivationError>
export function deriveStrict(codec: Schema.Top, options?: Options): Effect.Effect<Report, JsonSchemaDerivationError> {
  return Effect.try({
    try: () => derive(codec, options),
    catch: (cause) => cause instanceof JsonSchemaDerivationError
      ? cause
      : new JsonSchemaDerivationError("unsupported", [], cause)
  }).pipe(
    Effect.flatMap(report => report.diagnostics.length === 0
      ? Effect.succeed(report)
      : Effect.fail(new JsonSchemaDerivationError("lossy", report.diagnostics)))
  )
}
