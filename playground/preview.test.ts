import { expect, test } from "bun:test"
import { Column, Query, Table } from "effect-qb"
import { Renderer } from "effect-qb/postgres"
import { initial, preview } from "./preview"
import { files, lessons, source } from "./source"

test("the default preview matches a consumer's query, including literal narrowing", () => {
  const table = Table.make("users", {
    id: Column.int(), name: Column.text(), city: Column.text()
  })
  const query = Query.select(table.columns).pipe(
    Query.from(table),
    Query.where(Query.eq(table.columns.city, "Berlin"))
  )
  const result = preview(initial)
  const { sql, params } = Renderer.make().render(query)
  expect(result.sql).toBe(sql)
  expect(result.params).toEqual(params)
  const row: Query.ResultRow<typeof query> = { id: 1, name: "Ada", city: "Berlin" }
  const city: "Berlin" = row.city
  expect(result.sample).toEqual(row)
  expect(result.type).toContain(`readonly city: "${city}"`)
})

test("every lesson renders and decodes for each supported dialect", () => {
  for (const { input } of lessons) for (const dialect of ["postgres", "mysql", "sqlite"] as const) {
    const example = { ...input, dialect }
    const { sql, sample } = preview(example)
    expect(sql).toStartWith("select ")
    expect(Object.keys(sample)).toEqual(input.fields.filter(f => f.selected).map(f => f.name))
    expect(source(files(example).query)).toContain(`from "effect-qb/${dialect}"`)
  }
})

test("booleans pass through the dialect's renderer and projection decoder", () => {
  const filter = { ...lessons.find(l => l.title === "Boolean decoding")!.input, value: "false" }
  const sqlite = preview({ ...filter, dialect: "sqlite" })
  expect(sqlite.params).toEqual([0])
  expect(sqlite.driverRow.active).toBe(0)
  expect(sqlite.sample.active).toBe(false)
  expect(preview(filter).sql).toContain(" = false")
  expect(preview({ ...filter, dialect: "mysql" }).sql).toContain("`users`.`active`")
})

test("editable text is bound as a value and safely quoted in copied source", () => {
  const value = 'A "quoted" name with a \\ and a newline\n'
  const example = { ...initial, value }
  const result = preview(example)
  expect(result.sql).toContain(" = $1")
  expect(result.sql).not.toContain(value)
  expect(result.params).toEqual([value])
  expect(source(files(example).query)).toContain(JSON.stringify(value))
})

test("column changes, nullable filters and ordering apply to code, diagnostics and output", () => {
  const fields = [{ name: "score", type: "int", selected: true, nullable: true }] as const
  const example = { ...initial, fields: [...fields], filter: null, limit: "5" }
  const unfiltered = preview(example)
  expect(unfiltered.type).toContain("readonly score: number | null")
  expect(unfiltered.diagnostics.map(d => d.code)).toEqual(["unordered-pagination"])
  const ordered = { ...example, filter: 0, value: null, order: 0 }
  expect(preview(ordered).diagnostics).toEqual([])
  expect(preview(ordered).type).toContain("readonly score: null")
  expect(preview(ordered).sample).toEqual({ score: null })
  expect(source(files(ordered).query)).toContain("Query.where(Query.isNull(table.columns.score)),")
  expect(source(files(ordered).schema)).toContain("score: Column.int().pipe(Column.nullable)")
  expect(preview({ ...ordered, value: "-6" }).params).toEqual([-6, 5])
})

test("reject invalid edits before rendering", () => {
  expect(() => preview({ ...initial, table: "two words" })).toThrow("name")
  expect(() => preview({ ...initial, fields: [] })).toThrow("Select")
  expect(() => preview({ ...initial, fields: [...initial.fields, initial.fields[0]!] })).toThrow("unique")
  expect(() => preview({ ...initial, fields: [{ ...initial.fields[0]!, name: "toString" }] })).toThrow("reserved")
  expect(preview({ ...initial, filter: null, fields: [{ ...initial.fields[0]!, name: "columns" }] }).sample).toEqual({ columns: 1 })
  expect(() => preview({ ...initial, limit: "-1" })).toThrow("positive")
  expect(() => preview({ ...initial, filter: 0, value: "01" })).toThrow("integer")
  expect(() => preview({ ...initial, filter: 0, value: "2147483648" })).toThrow("integer")
})

test("editing the generated source changes the same inputs that build the plan", () => {
  const draft = structuredClone(initial)
  const edit = (label: string, next: string) => {
    const { query, schema } = files(draft)
    const control = [...query, ...schema].flat().find(t => typeof t !== "string" && t.label === label)
    if (!control || typeof control === "string") throw new Error(`Missing control ${label}`)
    control.edit(next)
  }
  edit("Table name", "people")
  edit("Column 3 name", "age")
  edit("Type of age", "int().pipe(Column.nullable)")
  edit("Filter value", "32")
  expect(preview(draft).params).toEqual([32])
  expect(source(files(draft).query)).toContain("Query.eq(table.columns.age, 32)")
  edit("Filter operator", "isNull")
  expect(preview(draft).sql).toContain('"people"."age" is null')
  edit("Filter column", "name")
  expect(preview(draft).params).toEqual(["Ada"])
  expect(source(files(draft).query)).toContain('Query.eq(table.columns.name, "Ada")')
})
