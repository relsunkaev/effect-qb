import { preview, type Dialect } from "./preview"
import { files, lessons, source, type FileName, type Line } from "./source"

const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const editor = get("#editor")
const output = get("#output")
const diagnostics = get("#diagnostics")
let lesson = lessons[0]!
let input = structuredClone(lesson.input)
let file: FileName = "query"
let tab = "sql"
let copiedOutput = ""

function button(label: string, action: () => void, icon?: string) {
  const el = document.createElement("button")
  el.onclick = action
  if (icon) {
    el.title = label
    el.setAttribute("aria-label", label)
    el.innerHTML = `<svg><use href="#${icon}"/></svg>`
  } else el.textContent = label
  return el
}

// All user-provided values are appended as text nodes.
function highlight(parent: HTMLElement, text: string) {
  const pieces = text.split(/("(?:\\.|[^"\\])*"|`[^`]*`|\b(?:import|export|const|from|type|typeof|readonly|SELECT|AS|FROM|WHERE|IS|NULL|ORDER BY|ASC|LIMIT)\b|\b\w+(?=\()|\b(?:true|false|null|\d+)\b|(?:--|\/\/) [^\n]*)/g)
  for (const [i, piece] of pieces.entries()) {
    if (!(i % 2)) {
      parent.append(piece)
      continue
    }
    const token = document.createElement("span")
    token.className = /^["`]/.test(piece) ? "literal" : /^(--|\/\/)/.test(piece) ? "muted" :
      pieces[i + 1]?.startsWith("(") || /^(true|false|null|\d+)$/.test(piece) ? "call" : "keyword"
    token.textContent = piece
    parent.append(token)
  }
}

function control(row: HTMLElement, token: Exclude<Line[number], string>) {
  const el = document.createElement(token.choices ? "select" : "input")
  if (el instanceof HTMLSelectElement) {
    for (const choice of token.choices!) el.add(new Option(choice))
    el.onchange = () => {
      token.edit(el.value)
      render()
    }
  } else {
    el.spellcheck = false
    el.autocomplete = "off"
    el.oninput = () => {
      token.edit(el.value)
      el.style.width = Math.max(1, el.value.length) + "ch"
      updateOutput()
    }
    el.onkeydown = event => {
      if (event.key === "Enter") el.blur()
      if (event.key === "Escape") {
        token.edit(token.text)
        render()
      }
    }
    el.onfocus = () => el.select()
  }
  el.setAttribute("aria-label", token.label)
  el.title = token.label
  el.value = token.text
  el.style.width = Math.max(1, token.text.length) + "ch"
  el.className = token.quoted ? "literal" : token.choices ? "choice" : "call"
  if (token.quoted) row.append('"')
  row.append(el)
  if (token.quoted) row.append('"')
}

function render() {
  get("h1").textContent = lesson.title
  get("#hint").textContent = lesson.hint
  document.querySelectorAll<HTMLButtonElement>("button[value]").forEach(el => {
    const pressed = [file, tab, input.dialect, lesson.title].includes(el.value)
    el.setAttribute("aria-pressed", String(pressed))
  })
  editor.replaceChildren()
  files(input)[file].forEach((line, i) => {
    const row = document.createElement("div")
    for (const part of line) typeof part === "string" ? highlight(row, part) : control(row, part)
    const index = i - 3
    const field = file === "schema" && input.fields[index]
    if (field) {
      row.append(button(`${field.selected ? "Omit" : "Select"} ${field.name}`, () => {
        field.selected = !field.selected
        render()
      }, field.selected ? "eye" : "hidden"))
      if (input.fields.length > 1) row.append(button(`Remove ${field.name}`, () => {
        input.fields.splice(index, 1)
        for (const key of ["filter", "order"] as const) {
          const previous = input[key]
          if (previous !== null && previous >= index) input[key] = previous === index ? null : previous - 1
        }
        render()
      }, "remove"))
    }
    editor.append(row)
  })

  const tools = get(".tools")
  tools.replaceChildren()
  if (file === "schema") {
    tools.append(button("+ Add column", () => {
      let n = input.fields.length + 1
      while (input.fields.some(f => f.name === "column" + n)) n++
      input.fields.push({ name: "column" + n, type: "text", nullable: false, selected: true })
      render()
      editor.querySelectorAll("input")[input.fields.length]?.focus()
    }))
  } else if (lesson.input.limit && !input.limit) {
    tools.append(button("+ Limit", () => {
      input.limit = lesson.input.limit
      render()
    }))
  } else if (input.order === null && input.limit) {
    tools.append(button("+ Order by", () => {
      input.order = 0
      render()
    }))
  }
  updateOutput()
}

function updateOutput() {
  output.replaceChildren()
  diagnostics.textContent = ""
  const copy = document.querySelector<HTMLButtonElement>("#copy-output")!
  copy.title = copy.ariaLabel = `Copy ${tab === "sql" ? "SQL" : tab}`
  try {
    const result = preview(input)
    diagnostics.textContent = result.diagnostics.map(d => d.message).join("\n")
    if (tab === "sql") {
      copiedOutput = result.sql
      // Only lay out the known SELECT grammar. Copy preserves the renderer's exact string.
      const sql = result.sql.replace(/\b(select|as|from|where|is null|order by|asc|limit)\b(?=\s|\)|$)/g, w => w.toUpperCase())
        .replace(/ (FROM|WHERE|ORDER BY|LIMIT) /g, "\n$1 ")
      highlight(output, `${sql}\n\n-- Parameters\n${JSON.stringify(result.params)}`)
    } else if (tab === "types") {
      copiedOutput = result.type
      highlight(output, `// Row preview from the projection and filter\n${result.type}`)
    } else {
      copiedOutput = JSON.stringify(result.sample, null, 2)
      highlight(output, `// Simulated driver row\n${JSON.stringify(result.driverRow)}\n\n// Decoded sample\n${copiedOutput}`)
    }
    copy.disabled = copySource.disabled = false
  } catch (error) {
    diagnostics.textContent = error instanceof Error ? error.message : String(error)
    copy.disabled = copySource.disabled = true
  }
}

const nav = get("nav")
for (const [group, examples] of Object.entries(Object.groupBy(lessons, l => l.group))) {
  const heading = document.createElement("h2")
  heading.textContent = group
  nav.append(heading)
  for (const example of examples!) {
    const item = button(example.title, () => {
      lesson = example
      input = { ...structuredClone(example.input), dialect: input.dialect }
      file = "query"
      tab = "sql"
      render()
    })
    item.value = example.title
    nav.append(item)
  }
}
for (const el of document.querySelectorAll<HTMLButtonElement>(".bar button[value]")) {
  el.onclick = () => {
    if (el.closest("#dialects")) input.dialect = el.value as Dialect
    else if (el.closest("#files")) file = el.value as FileName
    else tab = el.value
    render()
  }
}
let noticeTimer: number
async function copy(content: string) {
  const notice = get("#notice")
  try {
    await navigator.clipboard.writeText(content)
    notice.textContent = "Copied"
  } catch {
    notice.textContent = "Clipboard unavailable. Select and copy the text manually."
  }
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => notice.textContent = "", 2000)
}
const copySource = document.querySelector<HTMLButtonElement>("#copy-source")!
copySource.onclick = () => copy(source(files(input)[file]))
get("#copy-output").onclick = () => copy(copiedOutput)
get("#restore").onclick = () => {
  input = structuredClone(lesson.input)
  render()
}
render()
