export const mysqlErrorCategories = {
  server: "server",
  client: "client",
  global: "global"
} as const

export type MysqlErrorCategory = keyof typeof mysqlErrorCategories
export type MysqlCategoryOfSymbol<Symbol extends string> =
  Symbol extends `ER_${string}` ? "server" :
  Symbol extends `CR_${string}` ? "client" :
  Symbol extends `EE_${string}` ? "global" :
  MysqlErrorCategory
