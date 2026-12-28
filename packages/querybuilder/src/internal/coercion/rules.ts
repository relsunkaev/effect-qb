import type * as Expression from "../scalar.js"
import type {
  CanCastDbType as LookupCanCastDbType,
  CanContainDbTypes as LookupCanContainDbTypes,
  CanImplicitlyConvertDbType as LookupCanImplicitlyConvertDbType,
  CanTextuallyCoerceDbType as LookupCanTextuallyCoerceDbType
} from "../datatypes/lookup.js"

export type { CanCompareDbTypes } from "../datatypes/lookup.js"

export type CanContainDbTypes<
  Left extends Expression.DbType.Any,
  Right extends Expression.DbType.Any,
  Dialect extends string
> = LookupCanContainDbTypes<Left, Right, Dialect>

export type CanTextuallyCoerceDbType<
  Db extends Expression.DbType.Any,
  Dialect extends string
> = LookupCanTextuallyCoerceDbType<Db, Dialect>

export type CanImplicitlyConvertDbType<
  Source extends Expression.DbType.Any,
  Target extends Expression.DbType.Any,
  Dialect extends string
> = LookupCanImplicitlyConvertDbType<Source, Target, Dialect>

export type CanCastDbType<
  Source extends Expression.DbType.Any,
  Target extends Expression.DbType.Any,
  Dialect extends string
> = LookupCanCastDbType<Source, Target, Dialect>
