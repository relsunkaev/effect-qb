/** Compiles a selection to reusable metadata, a result schema and a driver-row decoder. */
export { compileProjection as compile } from "../internal/row-decoder.js"
export { describeExpression as describe } from "../internal/projection-model.js"
export type { DecodedOf, EncodedOf, ExpressionMetadata, ProjectionMetadata } from "../internal/projection-model.js"
export type {
  CompiledProjection,
  DecodeOptions,
  FlatRow,
  ProjectionColumn,
  ProjectionOrigin,
  RowDecodeError
} from "../internal/row-decoder.js"
export { compileStrict, type StrictProjection, type StrictRendered } from "../internal/strict-projection.js"
