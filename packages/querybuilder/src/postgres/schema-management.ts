import * as Schema from "effect/Schema"
import { pipeArguments, type Pipeable } from "effect/Pipeable"

import type * as Expression from "../internal/scalar.js"
import { makeColumnDefinition, type ColumnDefinition } from "../internal/column-state.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { renderIdentifier, type RenderIdentifier } from "./internal/schema-identifier.js"
import type { DomainDefinition } from "./domain.js"
import { sequence, type SequenceDefinition, type AnySequenceDefinition, type SequenceOptions } from "./sequence.js"

export * from "./sequence.js"

export const EnumTypeId: unique symbol = Symbol.for("effect-qb/SchemaManagement/Enum")

type QualifiedName<
  Name extends string,
  SchemaName extends string | undefined
> = SchemaName extends string
  ? SchemaName extends "public"
    ? Name
    : `${SchemaName}.${Name}`
  : Name

type RenderQualifiedTypeName<
  Name extends string,
  SchemaName extends string | undefined
> = SchemaName extends string
  ? SchemaName extends "public"
    ? RenderIdentifier<Name>
    : `${RenderIdentifier<SchemaName>}.${RenderIdentifier<Name>}`
  : RenderIdentifier<Name>

type EnumColumn<
  Name extends string,
  Values extends readonly [string, ...string[]],
  SchemaName extends string | undefined
> = ColumnDefinition<
  Values[number],
  Values[number],
  Values[number],
  Expression.DbType.Enum<"postgres", RenderQualifiedTypeName<Name, SchemaName>>,
  false,
  false,
  false,
  false,
  false,
  undefined
>

const renderQualifiedTypeName = (
  name: string,
  schemaName: string | undefined
): string =>
  schemaName === undefined || schemaName === "public"
    ? renderIdentifier(name)
    : `${renderIdentifier(schemaName)}.${renderIdentifier(name)}`

const EnumProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  },
  qualifiedName(this: EnumDefinition) {
    return this.schemaName === undefined || this.schemaName === "public"
      ? this.name
      : `${this.schemaName}.${this.name}`
  },
  type(this: EnumDefinition) {
    return {
      dialect: "postgres",
      kind: renderQualifiedTypeName(this.name, this.schemaName),
      variant: "enum"
    }
  },
  column(this: EnumDefinition) {
    return makeColumnDefinition(
      Schema.Literals(this.values),
      {
        dbType: this.type(),
        nullable: false,
        hasDefault: false,
        generated: false,
        primaryKey: false,
        unique: false,
        references: undefined,
        ddlType: renderQualifiedTypeName(this.name, this.schemaName),
        identity: undefined,
        enum: {
          name: this.name,
          schemaName: this.schemaName,
          values: this.values
        }
      }
    )
  }
}

export interface EnumDefinition<
  Name extends string = string,
  Values extends readonly [string, ...string[]] = readonly [string, ...string[]],
  SchemaName extends string | undefined = undefined
> extends Pipeable {
  readonly name: Name
  readonly values: Values
  readonly schemaName: SchemaName
  readonly [EnumTypeId]: {
    readonly kind: "enum"
    readonly name: Name
    readonly values: Values
    readonly schemaName: SchemaName
  }
  readonly qualifiedName: () => QualifiedName<Name, SchemaName>
  readonly type: () => Expression.DbType.Enum<"postgres", RenderQualifiedTypeName<Name, SchemaName>>
  readonly column: () => EnumColumn<Name, Values, SchemaName>
}

export type AnyEnumDefinition = EnumDefinition<string, readonly [string, ...string[]], string | undefined>
export type AnyDefinition = AnyEnumDefinition | AnySequenceDefinition | DomainDefinition

export function enumType<
  Name extends string,
  const Values extends readonly [string, ...string[]]
>(
  name: NonEmptyStringInput<Name>,
  values: Values
): EnumDefinition<Name, Values, undefined>
export function enumType<
  Name extends string,
  const Values extends readonly [string, ...string[]],
  SchemaName extends string
>(
  name: NonEmptyStringInput<Name>,
  values: Values,
  schemaName: NonEmptyStringInput<SchemaName>
): EnumDefinition<Name, Values, SchemaName>
export function enumType(
  name: string,
  values: readonly [string, ...string[]],
  schemaName?: string
): EnumDefinition<string, readonly [string, ...string[]], string | undefined> {
  const definition = Object.create(EnumProto)
  definition.name = name
  definition.values = values
  definition.schemaName = schemaName
  definition[EnumTypeId] = {
    kind: "enum",
    name,
    values,
    schemaName
  }
  return definition
}

export const schema = <SchemaName extends string>(
  schemaName: NonEmptyStringInput<SchemaName>
) => ({
  schemaName,
  enumType: <
    Name extends string,
    const Values extends readonly [string, ...string[]]
  >(
    name: NonEmptyStringInput<Name>,
    values: Values
  ): EnumDefinition<Name, Values, SchemaName> =>
    enumType(name, values, schemaName) as EnumDefinition<Name, Values, SchemaName>,
  sequence: <
    Name extends string
  >(
    name: NonEmptyStringInput<Name>,
    options?: SequenceOptions
  ): SequenceDefinition<Name, SchemaName> =>
    sequence(name, schemaName, options) as SequenceDefinition<Name, SchemaName>
})

export const isEnumDefinition = (value: unknown): value is AnyEnumDefinition =>
  typeof value === "object" && value !== null && EnumTypeId in value
