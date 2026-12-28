import { make, effect } from "../internal/compiler.js"
import { postgres } from "./renderer.js"

export {
  isBoundQuery,
  isCompiledStatement,
  ParameterEncodingError,
  QueryRenderError,
  type BoundQuery,
  type CompiledStatement,
  type CompileError
} from "../internal/compiler.js"

export const compile: ReturnType<typeof make<"postgres">> = make(postgres)
export const compileEffect: ReturnType<typeof effect<"postgres">> = effect<"postgres">(compile)
