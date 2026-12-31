import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"

import { runNodePath } from "./node-path.js"
import { runNodePlatform } from "./node-platform.js"

export interface PullFileUpdate {
  readonly filePath: string
  readonly before: string
  readonly after: string
}

export interface PullPlan {
  readonly updates: readonly PullFileUpdate[]
  /** One concrete foreign-key cycle per cyclic dependency group, not every possible cycle. */
  readonly warnings?: readonly string[]
}

export const applyPullPlanEffect = (
  plan: PullPlan
): Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    for (const update of plan.updates) {
      yield* fs.makeDirectory(paths.dirname(update.filePath), { recursive: true })
      yield* fs.writeFileString(update.filePath, update.after)
    }
  })

export const applyPullPlan = (plan: PullPlan): Promise<void> =>
  runNodePlatform(applyPullPlanEffect(plan))

export const summarizePullPlanEffect = (
  cwd: string,
  plan: PullPlan
): Effect.Effect<readonly string[], never, Path.Path> =>
  Effect.map(Path.Path, (paths) =>
    [
      ...plan.updates.map((update) =>
        `${update.before.length === 0 ? "create" : "update"} ${paths.relative(cwd, update.filePath)}`
      ),
      ...(plan.warnings ?? []).map((warning) => `warning: ${warning}`)
    ])

export const summarizePullPlan = (cwd: string, plan: PullPlan): readonly string[] =>
  runNodePath(summarizePullPlanEffect(cwd, plan))
