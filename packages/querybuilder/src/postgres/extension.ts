import type * as Schema from "effect/Schema"
import type { DriverValueMapping } from "../internal/scalar.js"
import { checkInstallation, type CompatibleInstallation, type PgType } from "./internal/routine.js"
import {
  type IdentifierInput, type RenderIdentifier, type TypeNameInput, renderIdentifier, validateIdentifier
} from "./internal/schema-identifier.js"
import { type as PgTypeBuilder, type DefinedType } from "./type.js"

type Qualified<S extends string, Name extends string> = `${RenderIdentifier<S>}.${RenderIdentifier<Name>}`

/** An explicit deployment assumption. No catalog lookup or CREATE EXTENSION is performed. */
export interface Installation<Name extends string, S extends string, Version extends string> {
  readonly extension: Name
  readonly schema: S
  readonly extensionVersion: Version
}

export type InstalledType<Name extends string, Codec extends Schema.Codec<unknown, unknown>,
  Owner extends string, S extends string, Version extends string> =
  DefinedType<Qualified<S, Name>, Codec, Owner> & { readonly extensionSchema: S; readonly extensionVersion: Version }

export interface OperatorClass<Name extends string, Method extends string, Input extends PgType,
  Owner extends string, S extends string, Version extends string> extends Installation<Owner, S, Version> {
  readonly name: Qualified<S, Name>
  readonly method: Method
  readonly input: Input
}

type TypeOptions<K extends string, Codec extends Schema.Codec<unknown, unknown>> = {
  readonly name: IdentifierInput<K>
  readonly schema: Codec
  readonly driverValueMapping?: DriverValueMapping
}

type ClassOptions<K extends string, Method extends string, Input extends PgType> = {
  readonly name: IdentifierInput<K>
  readonly method: IdentifierInput<Method>
  readonly input: Input
}

export interface InstalledExtension<Name extends string, S extends string, Version extends string> {
  readonly declaration: Installation<Name, S, Version>
  type<const K extends string, Codec extends Schema.Codec<unknown, unknown>>(
    spec: TypeOptions<K, Codec>
  ): InstalledType<K, Codec, Name, S, Version>
  operatorClass<const K extends string, const Method extends string, Input extends PgType>(
    spec: ClassOptions<K, Method, Input> & NoInfer<CompatibleInstallation<Input, Name, S, Version>>
  ): OperatorClass<K, Method, Input, Name, S, Version>
}

/** Reuse a declared installation for overloads, types and index operator classes.
 * PostgreSQL extension version labels are compared for exact equality. */
export const install = <const Name extends string, const S extends string, const Version extends string>(
  options: {
    readonly name: IdentifierInput<Name>
    readonly schema: IdentifierInput<S>
    readonly version: Version & ([Extract<NoInfer<Version>, "" | `${string}\0${string}`>] extends [never] ? unknown : never)
  }
): InstalledExtension<Name, S, Version> => {
  const { name, schema, version } = options
  validateIdentifier(name)
  validateIdentifier(schema)
  if (typeof version !== "string" || !version || version.includes("\0")) throw new TypeError("Invalid extension version")
  const declaration: Installation<Name, S, Version> = { extension: name, schema, extensionVersion: version }
  const qualify = <K extends string>(key: K) =>
    `${renderIdentifier(schema)}.${renderIdentifier(validateIdentifier(key))}` as TypeNameInput<Qualified<S, K>>
  return {
    declaration,
    type<const K extends string, Codec extends Schema.Codec<unknown, unknown>>(
      spec: TypeOptions<K, Codec>
    ): InstalledType<K, Codec, Name, S, Version> {
      return Object.assign(PgTypeBuilder.define<Qualified<S, K>, Codec, Name>({
        ...spec, name: qualify<K>(spec.name), extension: name
      }), { extensionSchema: schema, extensionVersion: declaration.extensionVersion })
    },
    operatorClass<const K extends string, const Method extends string, Input extends PgType>(
      spec: ClassOptions<K, Method, Input>
    ): OperatorClass<K, Method, Input, Name, S, Version> {
      validateIdentifier(spec.method)
      if (spec.input.dialect !== "postgres" && spec.input.dialect !== "standard") throw new TypeError("Expected a PostgreSQL argument type")
      checkInstallation(spec.input, name, schema, version)
      return { ...declaration, name: qualify<K>(spec.name), method: spec.method, input: spec.input }
    }
  }
}
