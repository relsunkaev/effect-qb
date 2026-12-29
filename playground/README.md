# Query playground

Run `bun run playground` from the repository root after `bun install`. Open
<http://127.0.0.1:3030> or set `PLAYGROUND_PORT` to choose a different port.
The server binds to loopback. All edits stay in the browser and disappear on reload.

Start with **Filter rows**. Edit the underlined city and compare SQL placeholders
and parameters across PostgreSQL, MySQL and SQLite. In **schema.ts**, rename a
column or change its type, including nullability. The eye button changes which
columns appear in the result. **Sort and limit** demonstrates the warning from
`effect-qb/lint` when a limit has no ordering.

- **Copy** copies the current TypeScript file. Save both files together to use
  the example. The SQL copy button preserves the renderer’s original formatting.
- **Types** previews the row from projection metadata and the lesson’s equality
  or null filter. For TypeScript inference use `Query.ResultRow<typeof query>`
  in the copied example.
- **Rows** shows a synthetic driver row and the result of decoding it through
  `Projection.compile(query).decode`. Try **Boolean decoding** on SQLite.

Only the underlined inputs are editable. The playground constructs queries with
the public API. It never evaluates pasted code, connects to a database or executes SQL.

Run `bun test ./playground` and `bunx tsgo -p playground/tsconfig.json` to check the examples and browser code.
