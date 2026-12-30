# Parsing schema files in effect-db

The CLI uses [oxc-parser](https://oxc.rs/docs/guide/usage/parser) to read
JavaScript and TypeScript syntax. The workspace uses `tsgo` to typecheck
and emit declarations. The root development dependency on `typescript`
supplies compiler traces for query benchmarks.

## How the CLI uses source files

- [Discovery](../packages/database/src/internal/postgres-source-discovery.ts)
  checks static imports before walking the syntax tree. It locates top-level
  declarations and records the full statement, including any export prefix.
  Node imports a temporary copy of each matching module to read the actual
  schema values, including local bindings. Module side effects still run.
- [Pull](../packages/database/src/postgres/pull.ts) uses those positions to
  replace declarations, reserve existing names, merge imports and exports,
  and update generated foreign keys. It edits the original string so unrelated
  code and comments survive.
- [Parsing](../packages/database/src/internal/schema-source.ts) stops on syntax
  errors. An incomplete tree could make a table appear absent from a snapshot
  or migration plan.

Where Oxc supports direct transfer of the syntax tree from native code to
JavaScript, the parser uses it to avoid serializing the tree as JSON.
The CLI and the PostgreSQL push and pull entry points load the parser.
Install its platform-specific native binding when deploying these entry
points. The query builder has no parser dependency on Oxc.

## Local measurements

Median elapsed time for the built CLI on macOS arm64 with Node 24.22.1.
Each cell covers 13 fresh processes after two warmups per build, alternating
the order of the TypeScript 6.0.3 and Oxc 0.165.1 builds. All output matched
byte for byte.

| Command | TypeScript | Oxc |
| --- | ---: | ---: |
| `effectdb --help` | 577 ms | 473 ms |
| `effectdb snapshot --source`, 5 tables in one file | 472 ms | 378 ms |
| `effectdb snapshot --source`, 1,000 tables in 40 files | 659 ms | 533 ms |

Each synthetic table had five columns and a primary key. The timings include
startup, file access, module evaluation and output. They vary with machine
load. The benchmark ran offline and did not measure query execution.

With source text already in memory and the parsers loaded, discovery for the
1,000 tables took a median of 12.19 ms with TypeScript and 4.19 ms with Oxc
over 31 alternating runs after five warmups. The declaration names, kinds,
file paths and start and end offsets matched exactly.
