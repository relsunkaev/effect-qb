import * as Effect from "effect/Effect"

import { databaseSnapshot } from "./postgres-inspection.js"
import { runNodePlatform, type PlatformServices } from "./node-platform.js"
import type { EffectDbConfig } from "./postgres-config.js"
import { planPostgresSchemaDiff, type SchemaPlan } from "./postgres-schema-diff.js"
import { discoverConfiguredSource, type DiscoveredSourceSchema } from "./postgres-source-discovery.js"

export const loadPostgresSchemaPlanEffect = (
  cwd: string,
  config: EffectDbConfig,
  databaseUrl: string
): Effect.Effect<{
  readonly plan: SchemaPlan
  readonly discovered: DiscoveredSourceSchema
}, unknown, PlatformServices> =>
  Effect.gen(function*() {
    const discovered = yield* discoverConfiguredSource(cwd, config)
    const database = yield* databaseSnapshot(config, databaseUrl)
    return {
      plan: planPostgresSchemaDiff(discovered.model, database),
      discovered
    }
  })

export const loadPostgresSchemaPlan = (
  cwd: string,
  config: EffectDbConfig,
  databaseUrl: string
): Promise<{
  readonly plan: SchemaPlan
  readonly discovered: DiscoveredSourceSchema
}> =>
  runNodePlatform(loadPostgresSchemaPlanEffect(cwd, config, databaseUrl))
