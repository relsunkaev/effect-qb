import { make, effect } from "../internal/compiler.js"
import { sqlite } from "./renderer.js"

export {
  isBoundQuery,
  isCompiledStatement,
  ParameterEncodingError,
  QueryRenderError,
  type BoundQuery,
  type CompiledStatement,
  type CompileError
} from "../internal/compiler.js"

export const compile: ReturnType<typeof make<"sqlite">> = make(sqlite)
export const compileEffect: ReturnType<typeof effect<"sqlite">> = effect<"sqlite">(compile)
