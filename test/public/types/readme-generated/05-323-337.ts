// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 323-337

// README.md:323-337
import { Column, Table } from "effect-qb"

class Users extends Table.Class<Users>("users")({
  id: Column.uuid().pipe(Column.primaryKey),
  email: Column.text(),
  displayName: Column.text().pipe(Column.nullable)
}) {
  static override readonly [Table.options] = [
    Table.option({ kind: "index", columns: ["email"] as const, name: "users_email_idx" })
  ]
}

const usersByEmail = Users.email

export {};
