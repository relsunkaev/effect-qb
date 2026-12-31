import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import type * as Path from "effect/Path"

export type PlatformServices =
  | FileSystem.FileSystem
  | Path.Path

export const runNodePlatform = <A, E>(
  effect: Effect.Effect<A, E, PlatformServices>
): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, NodeServices.layer))
