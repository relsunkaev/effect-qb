/**
 * Official MySQL Error Message Reference catalog from the current docs.
 * Sources:
 * - server: https://dev.mysql.com/doc/mysql-errors/en/server-error-reference.html
 * - client: https://dev.mysql.com/doc/mysql-errors/en/client-error-reference.html
 * - global: https://dev.mysql.com/doc/mysql-errors/en/global-error-reference.html
 */

// The numeric literal members preserve each code under contextual typing
// without repeating a readonly modifier on every row. The public descriptors
// and lookup tables remain readonly.
export type Code = 0 | (number & {})
export type Row = [
  code: Code,
  suffix: Lowercase<string>,
  messageTemplate: "%s" | (string & {}),
  sqlState?: Uppercase<string>
]

// Only the packed JavaScript modules use this decoder. Every build checks
// that it reproduces the original typed rows, including order and SQLSTATE.
export const expandRows = (lines: string) => {
  const rows: Record<string, [number, string, string, string?]> = {}
  let symbol = ""
  for (const line of lines.split("\n")) {
    const [prefix, tail, code, message, state] = line.split("\t")
    symbol = symbol.slice(0, Number(prefix)) + tail
    const suffix = symbol.replace(/^(CR|EE|ER)_/, "").toLowerCase().replaceAll("_", "-")
    const row: [number, string, string, string?] = [Number(code), suffix, message!]
    if (state !== undefined) row.push(state)
    rows[symbol] = row
  }
  return rows
}

export const expandInnodb = (pairs: readonly (readonly [id: number, code: number])[]) =>
  Object.fromEntries(pairs.map(([id, code]) => [`ER_IB_MSG_${id}`, code]))
