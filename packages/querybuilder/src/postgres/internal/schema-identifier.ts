// PostgreSQL truncates identifiers at 63 bytes. Reject a lossy name before
// discovery, where two declarations could otherwise target the same object.
const encoder = /* @__PURE__ */ new TextEncoder()

const invalidIdentifier = () => new TypeError("PostgreSQL identifiers must contain 1–63 bytes and no NUL")

// At most three UTF-8 bytes per UTF-16 code unit. Avoid encoding short names on every render.
export const checkIdentifierLength = (name: string): string => {
  if (name.length > 21 && encoder.encode(name).length > 63) {
    throw invalidIdentifier()
  }
  return name
}

export const validateIdentifier = (name: string): string => {
  if (typeof name !== "string" || !name.length || name.includes("\0")) {
    throw invalidIdentifier()
  }
  return checkIdentifierLength(name)
}
