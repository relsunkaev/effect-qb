import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import type { SchemaModel } from "effect-qb/postgres/metadata"

import * as Catalog from "../postgres/catalog.js"
import { planPostgresSchemaDiff } from "./postgres-schema-diff.js"

export const encodeSnapshot = (model: SchemaModel) =>
  Effect.try(() => Catalog.encode(Catalog.fromModel(model)))

export const readSnapshot = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const input = yield* fs.readFileString(path)
    return yield* Catalog.decodeEffect(input).pipe(
      Effect.map(Catalog.toModel),
      Effect.mapError((cause) => new Error(`Invalid schema snapshot '${path}'`, { cause }))
    )
  })

export const diffSnapshots = (from: string, to: string) =>
  Effect.gen(function*() {
    const previous = yield* readSnapshot(from)
    const next = yield* readSnapshot(to)
    return planPostgresSchemaDiff(next, previous)
  })
