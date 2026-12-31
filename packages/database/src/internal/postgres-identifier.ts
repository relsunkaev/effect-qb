export const quote = (value: string): string =>
  `"${value.replaceAll("\"", "\"\"")}"`

export const parseIdentifierPart = (
  input: string,
  start: number
): { readonly value: string; readonly quoted: boolean; readonly next: number } | undefined => {
  if (input[start] === "\"") {
    let value = ""
    for (let index = start + 1; index < input.length; index++) {
      if (input[index] !== "\"") {
        value += input[index]
        continue
      }
      if (input[index + 1] === "\"") {
        value += "\""
        index++
        continue
      }
      return {
        value,
        quoted: true,
        next: index + 1
      }
    }
    return undefined
  }
  const match = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(input.slice(start))
  return match === null
    ? undefined
    : {
        value: match[0],
        quoted: false,
        next: start + match[0].length
      }
}

export const parseQualifiedIdentifier = (value: string): readonly [string, ...string[]] | undefined => {
  const input = value.trim()
  if (input.length === 0) {
    return undefined
  }
  const first = parseIdentifierPart(input, 0)
  if (!first) return undefined
  const parts: [string, ...string[]] = [first.value]
  let index = first.next
  while (index < input.length) {
    if (input[index] !== ".") return undefined
    const part = parseIdentifierPart(input, index + 1)
    if (!part) return undefined
    parts.push(part.value)
    index = part.next
  }
  return parts
}

export const objectKey = (
  schemaName: string | undefined,
  name: string
): string =>
  JSON.stringify([schemaName ?? "public", name])

export const parseQualifiedNameLiteral = (
  value: string
): {
  readonly schemaName?: string
  readonly name: string
} | undefined => {
  const trimmed = value.trim()
  const nameOf = (part: { value: string; quoted: boolean }) => part.quoted ? part.value : part.value.toLowerCase()
  const first = parseIdentifierPart(trimmed, 0)
  if (!first || !first.value) return undefined
  if (first.next === trimmed.length) return { name: nameOf(first) }
  if (trimmed[first.next] !== ".") return undefined
  const second = parseIdentifierPart(trimmed, first.next + 1)
  if (!second || !second.value || second.next !== trimmed.length) return undefined
  return { schemaName: nameOf(first), name: nameOf(second) }
}
