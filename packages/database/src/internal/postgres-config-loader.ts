import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"

import {
  validatePartialPostgresConfig, validateResolvedPostgresConfig,
  type EffectDbConfig, type LoadedPostgresConfig
} from "./postgres-config.js"

const DEFAULT_CONFIG_NAMES = [
  "effectdb.config.ts",
  "effectdb.config.mts",
  "effectdb.config.js",
  "effectdb.config.mjs"
] as const

const defaultConfig = (): EffectDbConfig => ({
  dialect: "postgres",
  db: {},
  source: {
    include: [
      "src/**/*.ts",
      "src/**/*.tsx",
      "src/**/*.js",
      "src/**/*.jsx"
    ]
  },
  migrations: {
    dir: "migrations",
    table: "effect_qb_migrations"
  },
  safety: {
    nonDestructiveDefault: true
  }
})

const loadModuleConfig = (path: string): Effect.Effect<unknown, Error, Path.Path> =>
  Effect.gen(function*() {
    const paths = yield* Path.Path
    const url = yield* paths.toFileUrl(path)
    const imported = yield* Effect.tryPromise({
      try: () => import(url.href),
      catch: (cause) => cause instanceof Error ? cause : new Error(String(cause))
    })
    return imported.default ?? imported.config ?? imported
  })

export const loadPostgresConfigEffect = (
  cwd: string,
  explicitPath?: string
): Effect.Effect<LoadedPostgresConfig, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const configPath = explicitPath === undefined
      ? yield* Effect.gen(function*() {
          for (const name of DEFAULT_CONFIG_NAMES) {
            const candidate = paths.resolve(cwd, name)
            if (yield* fs.exists(candidate)) {
              return candidate
            }
          }
          return undefined
        })
      : paths.resolve(cwd, explicitPath)

    if (configPath === undefined) {
      return {
        config: defaultConfig(),
        cwd
      }
    }

    const loaded = yield* loadModuleConfig(configPath)
    if (typeof loaded !== "object" || loaded === null) {
      return yield* Effect.fail(new Error(`Config file '${configPath}' did not export an object`))
    }
    yield* Effect.try({
      try: () => validatePartialPostgresConfig(loaded, "config"),
      catch: (cause) => cause
    })

    const partial = loaded as Partial<EffectDbConfig>

    const merged = {
      ...defaultConfig(),
      ...partial,
      db: {
        ...defaultConfig().db,
        ...(partial.db ?? {})
      },
      source: {
        ...defaultConfig().source,
        ...(partial.source ?? {})
      },
      filter: partial.filter === undefined
        ? undefined
        : {
            ...(partial.filter ?? {})
          },
      migrations: {
        ...defaultConfig().migrations,
        ...(partial.migrations ?? {})
      },
      safety: {
        ...defaultConfig().safety,
        ...(partial.safety ?? {})
      }
    } satisfies EffectDbConfig

    yield* Effect.try({
      try: () => validateResolvedPostgresConfig(merged),
      catch: (cause) => cause
    })

    return {
      config: merged,
      cwd: paths.dirname(configPath),
      path: configPath
    }
  })

export const loadPostgresConfig = async (
  cwd: string,
  explicitPath?: string
): Promise<LoadedPostgresConfig> => {
  const { runNodePlatform } = await import("./node-platform.js")
  return runNodePlatform(loadPostgresConfigEffect(cwd, explicitPath))
}
