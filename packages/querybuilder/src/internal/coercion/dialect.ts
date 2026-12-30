/** Keep portable inputs neutral. A concrete requirement cannot be erased by a literal. */
export const mergeDialect = (...dialects: readonly string[]): string => {
  let result = "standard"
  for (const dialect of dialects) {
    if (dialect === "standard") continue
    if (result !== "standard" && result !== dialect) {
      throw new TypeError(`Cannot combine ${result} and ${dialect} expressions`)
    }
    result = dialect
  }
  return result
}
