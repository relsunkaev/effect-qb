import { make, effect } from "../internal/compiler.js"
import { mysql } from "./renderer.js"

export {
  isBoundQuery,
  isCompiledStatement,
  ParameterEncodingError,
  QueryRenderError,
  type BoundQuery,
  type CompiledStatement,
  type CompileError
} from "../internal/compiler.js"

export const compile: ReturnType<typeof make<"mysql">> = /*#__PURE__*/ make(mysql)
export const compileEffect: ReturnType<typeof effect<"mysql">> = /*#__PURE__*/ effect<"mysql">(compile)
