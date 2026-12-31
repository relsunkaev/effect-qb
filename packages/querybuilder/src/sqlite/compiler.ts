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

export const compile: ReturnType<typeof make<"sqlite">> = /*#__PURE__*/ make(sqlite)
export const compileEffect: ReturnType<typeof effect<"sqlite">> = /*#__PURE__*/ effect<"sqlite">(compile)
