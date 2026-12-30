// Some PostgreSQL types lack a portable binary decoder. Cast only at the
// driver boundary so joins, operators and indexes keep the native SQL type.
export const projectText = (sql: string) => `(${sql})::pg_catalog.text`
