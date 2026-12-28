# SQL foundation acceptance criteria

This contract covers the eight foundations for authors of queries, drivers,
extensions and PostgreSQL migrations. A consumer must be able to construct
and inspect SQL without loading a driver or the migration CLI. The feature
ideas these systems make possible are future work. In particular, this scope
excludes additional extension packages, automatic extension installation,
a general SQL optimizer and a plugin registry.

## What the checks must demonstrate

| Requirement | Observable result | Primary evidence |
| --- | --- | --- |
| 1. Compilation | Build, analyze, compile, bind repeatedly, decode and execute independently. Direct and bound calls agree. CTEs occur once per owner. Anonymous values follow final SQL order, including the inner 5 before the outer 42. | [Statements](../test/public/behavior/statement.behavior.test.ts), [SQL execution](../test/public/integration/sql-compilation.integration.ts) |
| 2. Analysis | A shared traversal resolves scopes, aliases, correlation, recursion, mutations under EXISTS, set operands and opaque SQL. Expose dependencies, requirements, capabilities, parameters, ordering and projections without bind values. | [Analysis](../test/public/behavior/analysis.behavior.test.ts), [recursive execution](../test/public/integration/recursive-conformance.integration.ts), [public types](../test/public/types/analysis-types.ts) |
| 3. Capabilities | Types and runtime guards use the same SQL feature definitions. Composition preserves engine identity, requirements and effects separately. Target checks distinguish server versions, driver limitations and extensions. | [Feature coverage](../test/public/behavior/feature-coverage.behavior.test.ts), [independent scenarios](../test/public/conformance/), [target checks](../test/public/behavior/inspection.behavior.test.ts) |
| 4. Metadata | An expression describes its codec, database type, nullability, dependencies, requirements and aggregation. Compiled projections retain paths and origins. Decoding and result schemas agree with inferred application rows. | [Projection metadata](../test/public/behavior/projection-metadata.behavior.test.ts), [decoded types](../test/public/types/compiled-projection-types.ts) |
| 5. Execution | The same lifecycle handles compilation through decoding for all engines. Invalid plans and binding errors fail through Effect. Read-only, mutation filters, custom policies, observation and tracing compose independently on ordinary and prepared calls. | [Execution](../test/public/behavior/compiled-execution.behavior.test.ts), [policies](../test/public/behavior/executor-policies.behavior.test.ts) |
| 6. Migrations | Declarations, introspection and snapshots yield serializable objects with dependencies. Order schemas, external extensions, types, sequences, tables, constraints, indexes and views. Add cyclic foreign keys after tables. Plan in-place changes and validation, with SQL, reversal, data risk, transaction, lock and manual intervention information. | [Catalog](../test/public/integration/postgres-catalog.integration.ts), [operations](../test/public/integration/postgres-operations.integration.ts), [planning](../test/internal/behavior/postgres-operations.behavior.test.ts) |
| 7. Extensions | Third parties can author types with codecs, operators and functions through public imports. The optional trigram module exercises the same dialect, dependencies, nullability and transport as built-ins. | [Extension types](../test/public/types/postgres-extensions-types.ts), [PostgreSQL](../test/public/integration/postgres-extensions.integration.ts) |
| 8. Conformance and cost | Independent scenarios cover every declared feature. Representative expressions exercise direct, aliased, derived, CTE, nested CTE, EXISTS, scalar, set, conditional and prepared contexts. Verify legality, exact row type, SQL, encoded parameter order, untyped guards, database results and decoding against source and packaged declarations. | [Conformance tests](../test/public/behavior/conformance.behavior.test.ts), [packed consumers](../scripts/check-packed-querybuilder.ts), [budgets](../scripts/benchmark-query-types.ts) |

## Evidence for a release

Compare the original request with this table before reviewing the implementation.
For each row record the passing check on the candidate revision, or name the
missing, skipped or failing check. A green aggregate count cannot establish
that a requirement is covered. Review changes to expectations and limits
independently of the code they measure.

1. Run `bun install --frozen-lockfile` and `bun run build`.
2. Run `bun test --coverage` and `bun run test:types` for behavior, public
   inference and production code under Node.
3. Run `GOMAXPROCS=2 bun run test:budgets`. Keep the five historical workloads
   intact. Measure composition, nesting, MySQL errors, wide schemas, deep JSON,
   bulk inserts, complex mutations, nested CTEs, public imports and declaration
   generation separately. Record five-sample medians for compiler check time,
   types, instantiations and memory, plus declaration emit time and size.
   Enforce limits on check time, compiler work, memory, declarations for both packages,
   browser imports and Node entry points. Check render latency and decoded
   rows per CPU second against a same-process codec in both schema modes.
4. Run `bun run test:integration` with Docker. It builds and tests packed
   consumers including strict declaration emit and isolated pnpm installation,
   then executes real PostgreSQL, MySQL and SQLite tests. Verify the Node
   versions in the [workflow](../.github/workflows/ci.yml).
5. Before releasing, match the tested revision to the merge and verify all
   required jobs succeeded. After publication, compare the tag and package
   provenance with the merge, verify both registry tarballs and run a fresh
   consumer. Record these results separately from local tests.
