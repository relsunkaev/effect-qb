export const tableKey = (schemaName: string | undefined, name: string): string =>
  `${schemaName ?? "public"}.${name}`

export const enumKey = (schemaName: string | undefined, name: string): string =>
  `${schemaName ?? "public"}.${name}`

export const modelIdentityKey = (schemaName: string | undefined, name: string): string =>
  JSON.stringify([schemaName ?? "public", name])
