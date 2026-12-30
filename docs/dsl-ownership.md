# Query DSL implementation ownership

Root `effect-qb` exports the portable query API. Dialect entry points export their
own query extensions.

Shared query construction lives in `packages/querybuilder/src/internal/query/`:

- `plan.ts`: runtime construction, updates, and state access; the existing import surface.
- `plan-types.ts`: compile-time plan model and inference constraints, re-exported by `plan.ts`.
- `ast.ts` and `requirements.ts`: statement structure and capabilities.
- `selection.ts`: selection, value sources, grouping, and returning.
- `modifiers.ts`: source attachment, joins, predicates, ordering, and limits.
- `mutations.ts`: inserts, updates, deletes, and conflicts.
- `statements.ts`: transactions and DDL.
- `literal.ts`: literal and unqualified-column construction.

Each dialect assembles these owners in its own `internal/dsl.ts`. Those modules
choose datatype witnesses and enforce dialect-specific rules for features such
as casts, JSON mutations, and conflict targets.

- `dsl-expression-types.ts` and `dsl-json-types.ts` hold shared scalar, predicate,
  window, and JSON inference.
- `dsl-source-types.ts` and `dsl-selection-types.ts` hold shared constraints for
  sources, mutations, and query modifiers.
- `dsl-runtime.ts` binds literals and predicate construction to each dialect's
  existing profile. It also holds the common operand and result helpers.

For table inputs, `FROM` and joins project the source name, SQL dialect, and
keys of non-null columns before typing the pipe callback. The keys let query
inference determine whether an outer join produced a row without comparing the
full selection type.

When a conditional modifier produces several possible plans, a join must be
legal for all of them. Check the input as a whole, then infer the result for
each branch separately. Binding each branch once lets the compiler reuse its
selection, grouping keys, and nullability facts across the pipe.

## Compiler measurements

Run the benchmark from the workspace root after building the package.

```sh
bun run build
bun scripts/benchmark-query-types.ts
```

The benchmark uses emitted declarations with `skipLibCheck` and reports the
median of five fresh TSRS processes. It compares dialect imports and holds
the schema at 24 tables while adding six or 24 queries with four joins each.
Pass an output directory to trace the 24-query example in a separate `tsgo` run.
The trace uses the same source, but its compiler timings and type counts can differ.
`legend.json` lists the type files for each checker alongside `trace.json`.

```sh
bun scripts/benchmark-query-types.ts /tmp/effect-qb-query-trace
```
