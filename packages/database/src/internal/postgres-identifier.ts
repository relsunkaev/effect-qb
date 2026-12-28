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
