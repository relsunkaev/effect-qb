import { makeDatatypeModule } from "../../internal/datatypes/define.js"
import { encodeJson } from "../../internal/runtime/json-value.js"
import type * as Expression from "../../internal/scalar.js"
import { standardDatatypeFamilies, standardDatatypeKinds } from "./spec.js"

const baseDatatypes = /*#__PURE__*/ makeDatatypeModule("standard", standardDatatypeKinds, standardDatatypeFamilies)

// Keep the named type visible when query results are exported from a consumer.
type StandardConstructors = Pick<typeof baseDatatypes, "custom"> & {
  readonly [Kind in keyof typeof standardDatatypeKinds]: () => Expression.DbType.Standard<Kind>
}

const standardDatatypeModule = {
  ...(baseDatatypes satisfies StandardConstructors)
} as Record<string, (...args: readonly any[]) => Expression.DbType.Base<"standard", string>>

type StandardUuidWitness = Expression.DbType.Base<"standard", "uuid"> & {
  readonly family: "uuid"
  readonly runtime: "string"
  readonly compareGroup: "uuid"
  readonly castTargets: readonly ["uuid", "char", "varchar", "text"]
  readonly traits: {
    readonly textual: true
  }
}

type StandardJsonWitness = Expression.DbType.Base<"standard", "json"> & {
  readonly family: "json"
  readonly runtime: "json"
  readonly compareGroup: "json"
  readonly castTargets: readonly ["json", "text"]
  readonly driverValueMapping: {
    readonly toDriver: (value: unknown) => unknown
  }
}

standardDatatypeModule.json = () => ({
  ...baseDatatypes.json(),
  driverValueMapping: {
    toDriver: encodeJson
  }
}) as StandardJsonWitness

export const standardDatatypes = {
  ...(standardDatatypeModule as StandardConstructors & {
    readonly uuid: () => StandardUuidWitness
    readonly json: () => StandardJsonWitness
  })
}

export type StandardDatatypeModule = typeof standardDatatypes
