export const sqliteErrorCategories = {
  sqlite: "sqlite"
} as const

export type SqliteErrorCategory = keyof typeof sqliteErrorCategories

type SqliteErrorDescriptorShape<Symbol extends string = string> = {
  readonly category: "sqlite"
  readonly number: `${number}`
  readonly symbol: Symbol
  readonly tag: `@sqlite/${Lowercase<Symbol>}`
  readonly messageTemplate: string
}

const rows = {
  SQLITE_ERROR: ["1", "SQL error or missing database"],
  SQLITE_INTERNAL: ["2", "Internal SQLite logic error"],
  SQLITE_PERM: ["3", "Access permission denied"],
  SQLITE_ABORT: ["4", "Callback routine requested an abort"],
  SQLITE_BUSY: ["5", "Database file is locked"],
  SQLITE_LOCKED: ["6", "Database table is locked"],
  SQLITE_NOMEM: ["7", "Out of memory"],
  SQLITE_READONLY: ["8", "Attempt to write a readonly database"],
  SQLITE_INTERRUPT: ["9", "Operation terminated by sqlite3_interrupt"],
  SQLITE_IOERR: ["10", "Disk I/O error"],
  SQLITE_CORRUPT: ["11", "Database disk image is malformed"],
  SQLITE_NOTFOUND: ["12", "Unknown opcode"],
  SQLITE_FULL: ["13", "Insertion failed because database is full"],
  SQLITE_CANTOPEN: ["14", "Unable to open the database file"],
  SQLITE_PROTOCOL: ["15", "Database lock protocol error"],
  SQLITE_EMPTY: ["16", "Database is empty"],
  SQLITE_SCHEMA: ["17", "Database schema changed"],
  SQLITE_TOOBIG: ["18", "String or blob exceeds size limit"],
  SQLITE_CONSTRAINT: ["19", "Constraint violation"],
  SQLITE_MISMATCH: ["20", "Data type mismatch"],
  SQLITE_MISUSE: ["21", "Library used incorrectly"],
  SQLITE_NOLFS: ["22", "Uses OS features not supported on host"],
  SQLITE_AUTH: ["23", "Authorization denied"],
  SQLITE_FORMAT: ["24", "Auxiliary database format error"],
  SQLITE_RANGE: ["25", "Bind parameter index out of range"],
  SQLITE_NOTADB: ["26", "File is not a database"],
  SQLITE_NOTICE: ["27", "Notifications from sqlite3_log"],
  SQLITE_WARNING: ["28", "Warnings from sqlite3_log"],
  SQLITE_ROW: ["100", "sqlite3_step has another row ready"],
  SQLITE_DONE: ["101", "sqlite3_step has finished executing"],
  SQLITE_BUSY_RECOVERY: ["261", "Database is busy recovering"],
  SQLITE_BUSY_SNAPSHOT: ["517", "Database snapshot is busy"],
  SQLITE_BUSY_TIMEOUT: ["773", "Blocking POSIX advisory lock timed out"],
  SQLITE_LOCKED_SHAREDCACHE: ["262", "Database table is locked in a shared cache"],
  SQLITE_LOCKED_VTAB: ["518", "Virtual table is locked"],
  SQLITE_CANTOPEN_NOTEMPDIR: ["270", "No temporary directory available"],
  SQLITE_CANTOPEN_ISDIR: ["526", "Database path is a directory"],
  SQLITE_CANTOPEN_FULLPATH: ["782", "Unable to resolve the full database path"],
  SQLITE_CANTOPEN_CONVPATH: ["1038", "Unable to convert the database path"],
  SQLITE_CANTOPEN_SYMLINK: ["1550", "Database path is a symbolic link"],
  SQLITE_CONSTRAINT_ROWID: ["2579", "ROWID constraint failed"],
  SQLITE_CONSTRAINT_CHECK: ["275", "CHECK constraint failed"],
  SQLITE_CONSTRAINT_FOREIGNKEY: ["787", "FOREIGN KEY constraint failed"],
  SQLITE_CONSTRAINT_NOTNULL: ["1299", "NOT NULL constraint failed"],
  SQLITE_CONSTRAINT_PRIMARYKEY: ["1555", "PRIMARY KEY constraint failed"],
  SQLITE_CONSTRAINT_UNIQUE: ["2067", "UNIQUE constraint failed"]
} as const satisfies Record<string, readonly [number: `${number}`, messageTemplate: string]>

const indexBySymbol = () => Object.fromEntries<SqliteErrorDescriptorShape>(
  Object.entries(rows).map(([symbol, [number, messageTemplate]]) => [symbol, {
    category: "sqlite",
    number,
    symbol,
    tag: `@sqlite/${symbol.toLowerCase()}` as SqliteErrorDescriptorShape["tag"],
    messageTemplate
  }])
) as { readonly [S in keyof typeof rows]: SqliteErrorDescriptorShape<S> }

export const sqliteErrorCatalogBySymbol = /*#__PURE__*/ indexBySymbol()

export type SqliteErrorSymbol = keyof typeof sqliteErrorCatalogBySymbol

export type SqliteErrorDescriptor = (typeof sqliteErrorCatalogBySymbol)[SqliteErrorSymbol]

export type SqliteErrorNumber = SqliteErrorDescriptor["number"]

export type SqliteErrorTag = SqliteErrorDescriptor["tag"]

const indexByNumber = () => {
  const grouped: Record<SqliteErrorNumber, SqliteErrorDescriptor[]> = {}
  for (const entry of Object.values(sqliteErrorCatalogBySymbol)) {
    const matches = grouped[entry.number] ??= []
    matches.push(entry)
  }
  return grouped as Record<SqliteErrorNumber, readonly SqliteErrorDescriptor[]>
}

export const sqliteErrorCatalogByNumber = /*#__PURE__*/ indexByNumber()

export const isSqliteErrorSymbol = (value: string): value is SqliteErrorSymbol =>
  Object.hasOwn(sqliteErrorCatalogBySymbol, value)

export const isSqliteErrorNumber = (value: string): value is SqliteErrorNumber =>
  Object.hasOwn(sqliteErrorCatalogByNumber, value)

export const getSqliteErrorDescriptor = (
  symbol: SqliteErrorSymbol
): SqliteErrorDescriptor => sqliteErrorCatalogBySymbol[symbol]

export const findSqliteErrorDescriptorsByNumber = (
  number: SqliteErrorNumber
): readonly SqliteErrorDescriptor[] => sqliteErrorCatalogByNumber[number] ?? []

export const findSqliteErrorDescriptorsByNumberLoose = (
  number: string
): readonly SqliteErrorDescriptor[] | undefined =>
  isSqliteErrorNumber(number) ? sqliteErrorCatalogByNumber[number] : undefined
