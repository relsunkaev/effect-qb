import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as JsonSchema from "effect-qb/postgres/json-schema"

const line = Schema.Struct({
  label: Schema.String.annotate({ identifier: "Label" }),
  quantity: Schema.NumberFromString
}).pipe(Schema.encodeKeys({ quantity: "stored_quantity" }))

test("the inspected document matches the automatic json and jsonb checks including references", () => {
  const report = JsonSchema.derive(line)
  const { schema, definitions } = Schema.toJsonSchemaDocument(Schema.toEncoded(line))
  expect(report.schema).toEqual({ ...schema, $schema: "https://json-schema.org/draft/2020-12/schema", $defs: definitions })
  expect(report.schema.$defs).toHaveProperty("Label")
  const render = (options?: JsonSchema.Report) => {
    const table = Table.make("lines", {
      plain: Column.json(line).pipe(Pg.Column.checkJsonSchema(options)),
      binary: Pg.Column.jsonb(line).pipe(Pg.Column.checkJsonSchema(options))
    })
    return Pg.Renderer.make().render(Query.createTable(table))
  }
  expect(render(report)).toEqual(render())
  const literal = JSON.stringify(report.schema).replaceAll("'", "''")
  expect(render().sql).toContain(`"json_matches_schema"('${literal}'::json, "plain")`)
  expect(render().sql).toContain(`"jsonb_matches_schema"('${literal}'::json, "binary")`)
})

test("diagnostics identify stored keys, union alternatives, tuple offsets and repeated entries", () => {
  const codec = Schema.Struct({
    pair: Schema.Tuple([Schema.String, Schema.Array(line)]),
    entries: Schema.Record(Schema.String, line),
    choice: Schema.Union([Schema.Null, line], { mode: "oneOf" })
  })
  const report = JsonSchema.derive(codec)
  const numbers = report.diagnostics.filter(d => d.code === "numberFromString")
  expect(numbers.map(({ path, branches }) => [path, branches])).toEqual([
    [["pair", 1, "*", "stored_quantity"], []],
    [["entries", "*", "stored_quantity"], []],
    [["choice", "stored_quantity"], [1]]
  ])
  expect(report.diagnostics.find(d => d.code === "union")?.path).toEqual(["choice"])
  expect(report.diagnostics.some(d => d.code === "transformation")).toBe(true)
  const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(codec)))
  expect(failure).toBeInstanceOf(JsonSchema.JsonSchemaDerivationError)
  expect(failure.reason).toBe("lossy")
  expect(failure.diagnostics).toEqual(report.diagnostics)
})

test("walking a recursive schema keeps each shared occurrence without chasing cycles", () => {
  type Tree<T> = { readonly value: T; readonly children: readonly Tree<T>[] }
  const tree: Schema.Codec<Tree<number>, Tree<string>> = Schema.Struct({
    value: Schema.NumberFromString,
    children: Schema.Array(Schema.suspend(() => tree))
  })
  const report = JsonSchema.derive(Schema.Struct({ left: tree, right: tree }))
  expect(report.diagnostics.map(d => d.path)).toEqual([["left", "value"], ["right", "value"]])
  expect(Object.keys(report.schema.$defs).length).toBeGreaterThan(0)
})

test("a key rename with ambiguous encoded types never guesses a decoder by position", () => {
  const codec = Schema.Struct({
    number: Schema.NumberFromString,
    text: Schema.toEncoded(Schema.NumberFromString)
  }).pipe(Schema.encodeKeys({ number: "2", text: "1" }))
  expect(Schema.encodeSync(codec)({ number: 7, text: "abc" })).toEqual({ "1": "abc", "2": "7" })
  const warnings = JsonSchema.derive(codec).diagnostics
  expect(warnings.filter(d => d.code === "numberFromString")).toEqual([])
  expect(warnings.filter(d => d.path.length > 0).map(d => d.path)).toEqual([["1"], ["2"]])
})

test("custom predicates stay in Effect and approximations have actionable diagnostics", () => {
  let calls = 0
  const codec = Schema.Struct({
    code: Schema.String.check(Schema.makeFilter(value => {
      calls++
      return value.startsWith("US")
    })),
    size: Schema.String.check(Schema.isMinLength(4)),
    pattern: Schema.String.check(Schema.isPattern(/^a/i)),
    maybe: Schema.optional(Schema.String),
    unbounded: Schema.Unknown,
    date: Schema.Date
  })
  const report = JsonSchema.derive(codec)
  expect(calls).toBe(0)
  expect(report.diagnostics.map(d => [d.code, d.path])).toEqual([
    ["refinement", ["code"]], ["refinement", ["size"]], ["refinement", ["pattern"]],
    ["unsupported", ["maybe"]], ["unconstrained", ["unbounded"]], ["unsupported", ["date"]]
  ])
  expect(report.diagnostics[1]?.message).toContain("UTF-16")
  expect(report.diagnostics[2]?.message).toContain("flags")
})

test("strict derivation permits plain JSON and accepts explicit assertions without inspecting the codec", () => {
  const codec = Schema.Struct({ name: Schema.String, active: Schema.Boolean, price: Schema.Finite })
  const result = Effect.runSync(JsonSchema.deriveStrict(codec))
  expect(result).toEqual({ source: "derived", schema: JsonSchema.derive(codec).schema, diagnostics: [] })
  const broken = Schema.suspend((): typeof Schema.String => { throw new Error("unexpected inspection") })
  for (const schema of [false, true, { type: "object" }]) {
    expect(Effect.runSync(JsonSchema.deriveStrict(broken, { schema }))).toEqual({
      source: "explicit", schema, diagnostics: []
    })
  }
})

test("number metadata preserves trusted checks and strict review follows the actual safe-integer bounds", () => {
  const price = Schema.Finite.annotate({ title: "Price" })
  expect(Effect.runSync(JsonSchema.deriveStrict(price)).diagnostics).toEqual([])
  const { schema } = Schema.toJsonSchemaDocument(Schema.toEncoded(Schema.Int))
  const bounded = schema.minimum === Number.MIN_SAFE_INTEGER && schema.maximum === Number.MAX_SAFE_INTEGER
  for (const count of [Schema.Int, Schema.Int.annotate({ identifier: "Count" })]) {
    const codec = Schema.Struct({ count, price })
    if (bounded) {
      expect(Effect.runSync(JsonSchema.deriveStrict(codec)).diagnostics).toEqual([])
    } else {
      const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(codec)))
      expect(failure.diagnostics).toMatchObject([{ code: "refinement", path: ["count"] }])
      expect(failure.diagnostics[0]?.message).toContain("safe integer")
    }
  }
})

test("a fresh numeric check needs review without implying the generated document allows strings", () => {
  for (const check of [Schema.isFinite(), Schema.isInt()]) {
    const report = JsonSchema.derive(Schema.Number.check(check))
    expect(report.diagnostics.map(d => d.code)).toEqual(["refinement"])
    expect(report.diagnostics[0]?.message).not.toContain("strings")
  }
  expect(JsonSchema.derive(Schema.Number).diagnostics[0]?.code).toBe("unsupported")
})

test("a copied filter must retain both its predicate and its JSON translation", () => {
  const builtin = Schema.Finite.ast.checks?.[0]
  if (builtin?._tag !== "Filter") throw new Error("expected a finite number filter")
  const checks = [
    builtin.annotate({ toJsonSchema: () => [{}, true] }),
    Schema.makeFilter<number>(value => value > 0, builtin.annotations)
  ]
  for (const check of checks) {
    const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(Schema.Number.check(check))))
    expect(failure.diagnostics.some(d => d.code === "refinement")).toBe(true)
  }
})

test("numeric record keys can leave their values unchecked even with an exact value schema", () => {
  const plain = Schema.Record(Schema.String, Schema.String)
  expect(Effect.runSync(JsonSchema.deriveStrict(plain)).diagnostics).toEqual([])
  for (const key of [Schema.Finite, Schema.Int, Schema.Union([Schema.Finite, Schema.Literal("other")])]) {
    const codec = Schema.Struct({ values: Schema.Record(key, Schema.String) })
    expect(Schema.decodeUnknownResult(codec)({ values: { "1": 42 } })._tag).toBe("Failure")
    const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(codec)))
    expect(failure.diagnostics[0]).toMatchObject({ code: "refinement", path: ["values", "*"] })
    expect(failure.diagnostics[0]?.message).toContain("record")
  }
})

test("replacing a built-in JSON Schema translation still requires review and only runs it once", () => {
  let calls = 0
  const approximate = Schema.Number.check(Schema.isFinite({
    toJsonSchema: () => {
      calls++
      return [{}, true]
    }
  }))
  const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(approximate)))
  expect(failure.diagnostics.some(d => d.code === "refinement")).toBe(true)
  expect(calls).toBe(1)
})

test("generation failures retain the original cause and diagnostics without a permissive fallback", () => {
  const codec = Schema.Struct({ nested: Schema.Struct({ [Symbol("field")]: Schema.String }) })
  expect(() => JsonSchema.derive(codec)).toThrow(JsonSchema.JsonSchemaDerivationError)
  const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(codec)))
  expect(failure._tag).toBe("JsonSchemaDerivationError")
  expect(failure.reason).toBe("unsupported")
  expect(failure.cause).toBeInstanceOf(Error)
  expect(failure.diagnostics[0]).toMatchObject({ code: "unsupported", path: ["nested"] })
})

test("a failing suspended codec identifies its location and cause in the typed error channel", () => {
  const cause = new Error("unresolved schema")
  const codec = Schema.Struct({ nested: Schema.suspend((): typeof Schema.String => { throw cause }) })
  const failure = Effect.runSync(Effect.flip(JsonSchema.deriveStrict(codec)))
  expect(failure.cause).toBe(cause)
  expect(failure.diagnostics[0]).toMatchObject({ code: "unsupported", path: ["nested"] })
})

test("a review retains diagnostics and identifies the check installed on a bound field", () => {
  const report = JsonSchema.derive(line)
  const reviewed = JsonSchema.review(report)
  expect(reviewed.diagnostics.length).toBeGreaterThan(0)
  expect(reviewed.diagnostics).toEqual(report.diagnostics)
  const source = Table.make("origins", {
    inferred: Column.json(line).pipe(Pg.Column.checkJsonSchema()),
    inspected: Column.json(line).pipe(Pg.Column.checkJsonSchema(report)),
    accepted: Pg.Column.jsonb(line).pipe(Pg.Column.checkJsonSchema(reviewed), Column.nullable),
    supplied: Pg.Column.jsonb(line).pipe(Pg.Column.checkJsonSchema({ schema: false }))
  })
  expect(source.inferred.metadata.checks[0].source).toBe("derived")
  expect(source.inspected.metadata.checks[0].source).toBe("derived")
  expect(source.accepted.metadata.checks[0].source).toBe("reviewed")
  expect(source.supplied.metadata.checks[0].source).toBe("explicit")
  expect(Pg.Renderer.make().render(Query.createTable(source)).sql).toContain("'false'::json")
  expect(() => JsonSchema.review(JsonSchema.derive(line, { schema: false }) as unknown as JsonSchema.Derived))
    .toThrow("Only a derived")
})
