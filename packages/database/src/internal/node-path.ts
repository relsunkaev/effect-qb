import * as NodePath from "@effect/platform-node/NodePath"
import * as Effect from "effect/Effect"
import type * as Path from "effect/Path"

export const runNodePath = <A, E>(
  effect: Effect.Effect<A, E, Path.Path>
): A =>
  Effect.runSync(Effect.provide(effect, NodePath.layer))
