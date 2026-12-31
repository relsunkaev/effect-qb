#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Command } from "effect/cli"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Logger from "effect/Logger"
import * as Runtime from "effect/Runtime"

import { root } from "./commands.js"

Command.run(root, { version: "0.30.1" }).pipe(
  Effect.tapCause((cause) => Effect.logError(cause)),
  Effect.provideService(Logger.LogToStderr, true),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    teardown: (exit, onExit) => Runtime.defaultTeardown(exit, (code) => {
      if (Exit.isSuccess(exit) || Exit.hasInterrupts(exit)) return onExit(code)
      // Forced exit can deadlock V8 workers during shutdown (nodejs/node#67596).
      process.exitCode = code
    })
  })
)
