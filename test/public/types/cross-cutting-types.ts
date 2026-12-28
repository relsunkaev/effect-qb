import * as Std from "effect-qb"
import * as Mysql from "effect-qb/mysql";
import * as Postgres from "effect-qb/postgres";
import { Query as Q } from "effect-qb"

const users = Std.Table.make("users", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  email: Std.Column.text(),
  bio: Std.Column.text().pipe(Std.Column.nullable),
});

const incomingUsers = Std.Table.make("incoming_users", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  email: Std.Column.text(),
  bio: Std.Column.text().pipe(Std.Column.nullable),
});

const truncatePlan = Q.truncate(users, {
  restartIdentity: true,
  cascade: true,
});

const mergePlan = Q.merge(
  users,
  incomingUsers,
  Q.eq(users.id, incomingUsers.id),
  {
    whenMatched: {
      update: {
        email: incomingUsers.email,
        bio: incomingUsers.bio,
      },
    },
    whenNotMatched: {
      values: {
        id: incomingUsers.id,
        email: incomingUsers.email,
        bio: incomingUsers.bio,
      },
    },
  },
);

const completeMergePlan: Q.CompletePlan<typeof mergePlan> = mergePlan;
void completeMergePlan;

// @ts-expect-error merge source names must differ from the target source name
const duplicateMergeSourceName = Q.merge(users, users, Q.eq(users.id, users.id), {
  whenMatched: {
    delete: true,
  },
});
void duplicateMergeSourceName;

// @ts-expect-error merge requires at least one matched or not-matched action
const missingMergeActions = Q.merge(
  users,
  incomingUsers,
  Q.eq(users.id, incomingUsers.id),
);
void missingMergeActions;

Q.merge(users, incomingUsers, Q.eq(users.id, incomingUsers.id), {
  whenMatched: {
    // @ts-expect-error merge update actions require at least one assignment
    update: {},
  },
});

Q.merge(users, incomingUsers, Q.eq(users.id, incomingUsers.id), {
  whenNotMatched: {
    // @ts-expect-error merge insert actions require at least one value
    values: {},
  },
});

const badMergeMysqlPredicate = Q.merge(
  users,
  incomingUsers,
  Q.eq(Mysql.Function.upper("x"), "X"),
  {
    whenMatched: {
      delete: true,
    },
  },
);

const badMergeMysqlPredicateRendered = Postgres.Renderer.make().render(
  // @ts-expect-error postgres merge predicates cannot use mysql expressions
  badMergeMysqlPredicate,
);
void badMergeMysqlPredicateRendered;

const badMergeMatchedPredicate = Q.merge(
  users,
  incomingUsers,
  Q.eq(users.id, incomingUsers.id),
  {
    whenMatched: {
      delete: true,
      predicate: Q.eq(Mysql.Function.upper("x"), "X"),
    },
  },
);

const badMergeMatchedPredicateRendered = Postgres.Renderer.make().render(
  // @ts-expect-error postgres merge matched predicates cannot use mysql expressions
  badMergeMatchedPredicate,
);
void badMergeMatchedPredicateRendered;

const badMergeMatchedUpdate = Q.merge(users, incomingUsers, Q.eq(users.id, incomingUsers.id), {
  whenMatched: {
    update: {
      email: Mysql.Function.lower("ALICE@EXAMPLE.COM"),
    },
  },
});

const badMergeMatchedUpdateRendered = Postgres.Renderer.make().render(
  // @ts-expect-error postgres merge updates cannot use mysql expressions
  badMergeMatchedUpdate,
);
void badMergeMatchedUpdateRendered;

const badMergeNotMatchedPredicate = Q.merge(
  users,
  incomingUsers,
  Q.eq(users.id, incomingUsers.id),
  {
    whenNotMatched: {
      predicate: Q.eq(Mysql.Function.upper("x"), "X"),
      values: {
        id: incomingUsers.id,
        email: incomingUsers.email,
      },
    },
  },
);

const badMergeNotMatchedPredicateRendered = Postgres.Renderer.make().render(
  // @ts-expect-error postgres merge not-matched predicates cannot use mysql expressions
  badMergeNotMatchedPredicate,
);
void badMergeNotMatchedPredicateRendered;

const badMergeNotMatchedValues = Q.merge(users, incomingUsers, Q.eq(users.id, incomingUsers.id), {
  whenNotMatched: {
    values: {
      id: incomingUsers.id,
      email: Mysql.Function.lower("ALICE@EXAMPLE.COM"),
    },
  },
});

const badMergeNotMatchedValuesRendered = Postgres.Renderer.make().render(
  // @ts-expect-error postgres merge insert values cannot use mysql expressions
  badMergeNotMatchedValues,
);
void badMergeNotMatchedValuesRendered;

const transactionPlan = Q.transaction({
  isolationLevel: "serializable",
  readOnly: true,
});

Q.transaction({
  // @ts-expect-error transaction isolation level must be supported by the dialect
  isolationLevel: "chaos",
});

Q.transaction({
  // @ts-expect-error transaction readOnly must be boolean
  readOnly: "yes",
});

Q.truncate(users, {
  // @ts-expect-error truncate cascade must be boolean
  cascade: "yes",
});

// @ts-expect-error savepoint names must be non-empty
Q.savepoint("");

// @ts-expect-error rollbackTo names must be non-empty
Q.rollbackTo("");

// @ts-expect-error releaseSavepoint names must be non-empty
Q.releaseSavepoint("");

// @ts-expect-error createIndex option names must be non-empty
Q.createIndex(users, "id", { name: "" });

// @ts-expect-error dropIndex option names must be non-empty
Q.dropIndex(users, "id", { name: "" });

const commitPlan = Q.commit();
const rollbackPlan = Q.rollback();
const savepointPlan = Q.savepoint("before_merge");
const rollbackToPlan = Q.rollbackTo("before_merge");
const releaseSavepointPlan = Q.releaseSavepoint("before_merge");

type TruncateStatement = Q.StatementOfPlan<typeof truncatePlan>;
type MergeStatement = Q.StatementOfPlan<typeof mergePlan>;
type TransactionStatement = Q.StatementOfPlan<typeof transactionPlan>;
type CommitStatement = Q.StatementOfPlan<typeof commitPlan>;
type RollbackStatement = Q.StatementOfPlan<typeof rollbackPlan>;
type SavepointStatement = Q.StatementOfPlan<typeof savepointPlan>;
type RollbackToStatement = Q.StatementOfPlan<typeof rollbackToPlan>;
type ReleaseSavepointStatement = Q.StatementOfPlan<typeof releaseSavepointPlan>;

const truncateStatement: TruncateStatement = "truncate";
const mergeStatement: MergeStatement = "merge";
const transactionStatement: TransactionStatement = "transaction";
const commitStatement: CommitStatement = "commit";
const rollbackStatement: RollbackStatement = "rollback";
const savepointStatement: SavepointStatement = "savepoint";
const rollbackToStatement: RollbackToStatement = "rollbackTo";
const releaseSavepointStatement: ReleaseSavepointStatement = "releaseSavepoint";
void truncateStatement;
void mergeStatement;
void transactionStatement;
void commitStatement;
void rollbackStatement;
void savepointStatement;
void rollbackToStatement;
void releaseSavepointStatement;

type TruncateCapability = Q.CapabilitiesOfPlan<typeof truncatePlan>;
type MergeCapability = Q.CapabilitiesOfPlan<typeof mergePlan>;
type TransactionCapability = Q.CapabilitiesOfPlan<typeof transactionPlan>;

const truncateCapability: TruncateCapability = "write";
const mergeCapability: MergeCapability = "write";
const transactionCapability: TransactionCapability = "transaction";
void truncateCapability;
void mergeCapability;
void transactionCapability;

type PostgresTransactionError = Postgres.Executor.PostgresQueryError<
  typeof transactionPlan
>;
type MysqlTransactionError = Mysql.Executor.MysqlQueryError<
  typeof transactionPlan
>;

const postgresTransactionError: PostgresTransactionError =
  null as never as Postgres.Executor.PostgresExecutorError;
const mysqlTransactionError: MysqlTransactionError =
  null as never as Mysql.Executor.MysqlExecutorError;
void postgresTransactionError;
void mysqlTransactionError;

// @ts-expect-error truncate plans cannot be filtered
Q.where(Q.eq(users.id, "user-id"))(truncatePlan);

// @ts-expect-error merge plans cannot return rows through returning(...)
Q.returning({ id: users.id })(mergePlan);

// @ts-expect-error transaction statements cannot be used as a source
Q.from(users)(transactionPlan);
