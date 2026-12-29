import { Column as PgColumn } from "effect-qb/postgres"
import * as Std from "effect-qb"
import * as Schema from "effect/Schema"

import { Function as F, Json, Query as Q } from "effect-qb"
import { Jsonb as Jb } from "effect-qb/postgres"

const payloadSchema = Schema.Struct({
  profile: Schema.Struct({
    address: Schema.Struct({
      city: Schema.String,
      postcode: Schema.NullOr(Schema.String)
    }),
    tags: Schema.Array(Schema.String)
  }),
  note: Schema.NullOr(Schema.String)
})

const docsJson = Std.Table.make("docs_json", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  payload: Std.Column.json(payloadSchema)
})

const docsJsonb = Std.Table.make("docs_jsonb", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  payload: PgColumn.jsonb(payloadSchema)
})

const compatibleJsonObject = Json.buildObject({
  profile: {
    address: {
      city: "Paris",
      postcode: "1000"
    },
    tags: ["travel"]
  },
  note: null
})

const compatibleJsonbMerged = Jb.merge(
  docsJsonb.payload,
  Jb.buildObject({
    profile: {
      address: {
        city: "Paris",
        postcode: "1000"
      },
      tags: ["travel"]
    }
  })
)
const compatibleJsonbObject = Jb.buildObject({
  profile: {
    address: {
      city: "Paris",
      postcode: "1000"
    },
    tags: ["travel"]
  },
  note: null
})

const insertPlan = Q.insert(docsJson, {
  id: "doc-1",
  payload: compatibleJsonObject
})

const insertJsonbPlan = Q.insert(docsJsonb, {
  id: "doc-b",
  payload: compatibleJsonbObject
})

void insertPlan
void insertJsonbPlan
void compatibleJsonbMerged

const incompatibleNestedObject = Json.buildObject({
  profile: {
    address: {
      city: 123,
      postcode: "1000"
    },
    tags: ["travel"]
  },
  note: null
})

Q.insert(docsJson, {
  id: "doc-2",
  payload: incompatibleNestedObject as never
})

Q.update(docsJson, {
  payload: incompatibleNestedObject as never
})

Q.insert(docsJson, {
  id: "doc-3",
  payload: compatibleJsonbObject as never
})

const tupleDocs = Std.Table.make("tuple_docs", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  payload: Std.Column.json(Schema.Struct({
    pair: Schema.Tuple([Schema.Number, Schema.String])
  }))
})

const invalidTuplePayload = Json.buildObject({
  pair: Json.buildArray("north", 1)
})

type InvalidTupleInsertValues = Parameters<typeof Q.insert<typeof tupleDocs, {
  readonly id: "tuple-doc-1"
  readonly payload: typeof invalidTuplePayload
}>>[1]

type InvalidTuplePayloadError = InvalidTupleInsertValues["payload"]

type HasPreciseSecondSlotIssue =
  "__effect_qb_json_issue__pair[1]__type_mismatch" extends keyof InvalidTuplePayloadError ? true : false

// A nested array builder must retain tuple positions just like a root array.
const preciseSecondSlotIssue: HasPreciseSecondSlotIssue = true
const preciseFirstSlotIssue: keyof InvalidTuplePayloadError = "__effect_qb_json_issue__pair[0]__type_mismatch"
// @ts-expect-error diagnostics cannot refer to a nonexistent third slot
const absentSlotIssue: keyof InvalidTuplePayloadError = "__effect_qb_json_issue__pair[2]__type_mismatch"

void preciseSecondSlotIssue
void preciseFirstSlotIssue
void absentSlotIssue

const rootTupleDocs = Std.Table.make("root_tuple_docs", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey),
  payload: Std.Column.json(Schema.Tuple([Schema.Number, Schema.String]))
})

const invalidRootTuplePayload = Json.buildArray("north", 1)

type InvalidRootTupleInsertValues = Parameters<typeof Q.insert<typeof rootTupleDocs, {
  readonly id: "root-doc-1"
  readonly payload: typeof invalidRootTuplePayload
}>>[1]

type InvalidRootTuplePayloadError = InvalidRootTupleInsertValues["payload"]

type HasPreciseRootSecondSlotIssue =
  "__effect_qb_json_issue__[1]__type_mismatch" extends keyof InvalidRootTuplePayloadError ? true : false

const preciseRootSecondSlotIssue: HasPreciseRootSecondSlotIssue = true

void preciseRootSecondSlotIssue
