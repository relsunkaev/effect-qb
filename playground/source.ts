import { initial, type Example, type Field } from "./preview"

export const lessons: { group: string; title: string; hint: string; input: Example }[] = [
  {
    group: "Queries", title: "Filter rows",
    hint: "Edit the highlighted value to see how parameters are bound.",
    input: initial
  },
  {
    group: "Queries", title: "Select columns",
    hint: "Open schema.ts and toggle a column’s visibility to change the result shape.",
    input: { ...initial, filter: null, fields: initial.fields.map(f => ({ ...f, selected: f.name !== "city" })) }
  },
  {
    group: "Queries", title: "Sort and limit",
    hint: "Choose a sort column to resolve the warning about unpredictable row order.",
    input: { ...initial, filter: null, order: null, limit: "5" }
  },
  {
    group: "Data types", title: "Nullable columns",
    hint: "Switch isNull to eq, then compare the two row types under Types.",
    input: { ...initial, filter: 1, value: null, fields: initial.fields.map(f => ({ ...f, nullable: f.name === "name" })) }
  },
  {
    group: "Data types", title: "Boolean decoding",
    hint: "Switch to SQLite and compare the driver’s number with the decoded boolean under Rows.",
    input: {
      ...initial, value: "true",
      fields: [...initial.fields.slice(0, 2), { name: "active", type: "boolean", nullable: false, selected: true }]
    }
  }
]

type Control = {
  label: string
  text: string
  edit: (next: string) => void
  choices?: string[]
  quoted?: boolean
}
export type Line = (string | Control)[]
export type FileName = "query" | "schema"

const defaultValue = (type: Field["type"]) => ({ int: "1", text: "Ada", boolean: "true" })[type]
const definition = (f: Pick<Field, "type" | "nullable">) =>
  `${f.type}()${f.nullable ? ".pipe(Column.nullable)" : ""}`
const definitions = (["int", "text", "boolean"] as const)
  .flatMap(type => [false, true].map(nullable => ({ type, nullable })))

/** Keep displayed and copied source together, including escaping for editable string literals. */
export function files(input: Example) {
  const { fields, filter, order, limit } = input
  const names = fields.map(f => f.name)
  const schema: Line[] = [
    ['import { Column, Table } from "effect-qb"'],
    [],
    ['export const table = Table.make(', {
      label: "Table name", text: input.table, quoted: true, edit: next => input.table = next
    }, ', {']
  ]
  fields.forEach((field, index) => {
    schema.push(["  ", {
      label: `Column ${index + 1} name`, text: field.name, edit: next => field.name = next
    }, ": Column.", {
      label: `Type of ${field.name}`, text: definition(field), choices: definitions.map(definition),
      edit(next) {
        Object.assign(field, definitions.find(d => definition(d) === next))
        if (filter === index) input.value = defaultValue(field.type)
      }
    }, index === fields.length - 1 ? "" : ","])
  })
  schema.push(["})"])

  const query: Line[] = [
    ['import { Query } from "effect-qb"'],
    [`import { Renderer } from "effect-qb/${input.dialect}"`],
    ['import { table } from "./schema"'],
    []
  ]
  const chosen = fields.filter(f => f.selected)
  const selection = chosen.length === fields.length ? "table.columns" :
    `{\n${chosen.map(f => `  ${f.name}: table.columns.${f.name}`).join(",\n")}\n}`
  for (const line of `const query = Query.select(${selection}).pipe(`.split("\n")) query.push([line])
  const firstClause = query.length
  query.push(["  Query.from(table)"])
  const field = filter === null ? undefined : fields[filter]
  if (field) {
    const operator = input.value === null ? "isNull" : "eq"
    const clause: Line = ["  Query.where(Query.", field.nullable ? {
      label: "Filter operator", text: operator, choices: ["eq", "isNull"],
      edit: next => input.value = next === "isNull" ? null : defaultValue(field.type)
    } : operator, "(table.columns.", {
      label: "Filter column", text: field.name, choices: names,
      edit(next) {
        input.filter = names.indexOf(next)
        input.value = defaultValue(fields[input.filter]!.type)
      }
    }]
    if (input.value !== null) clause.push(", ", {
      label: "Filter value", text: input.value, quoted: field.type === "text",
      ...(field.type === "boolean" && { choices: ["true", "false"] }),
      edit: next => input.value = next
    })
    clause.push("))")
    query.push(clause)
  }
  if (order !== null) query.push(["  Query.orderBy(table.columns.", {
    label: "Sort column", text: names[order]!, choices: [...names, "No ordering"],
    edit: next => input.order = next === "No ordering" ? null : names.indexOf(next)
  }, ")"])
  if (limit) query.push(["  Query.limit(", {
    label: "Row limit", text: limit, edit: next => input.limit = next
  }, ")"])
  for (const line of query.slice(firstClause, -1)) line.push(",")
  query.push([")"], [], ["type Row = Query.ResultRow<typeof query>"], ["const { sql, params } = Renderer.make().render(query)"])
  return { query, schema }
}

export const source = (lines: Line[]) => lines.map(line =>
  line.map(token => typeof token === "string" ? token : token.quoted ? JSON.stringify(token.text) : token.text).join("")
).join("\n")
