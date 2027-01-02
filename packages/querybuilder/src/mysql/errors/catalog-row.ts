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
