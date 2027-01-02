import type * as Expression from "../internal/scalar.js"
import { standardDatatypes } from "./datatypes/index.js"

export const driverValueMapping = <Db extends Expression.DbType.Any>(
  dbType: Db,
  mapping: Expression.DriverValueMapping
): Db => ({
  ...dbType,
  driverValueMapping: mapping
})

/** Portable database-type constructors for casts and typed references. */
export const type = /*#__PURE__*/ (() => ({
  ...standardDatatypes,
  driverValueMapping
}))()
