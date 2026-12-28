/** Compiles a selection to reusable metadata, a result schema and a driver-row decoder. */
export { compileProjection as compile } from "../internal/row-decoder.js"
export type {
  CompiledProjection,
  DecodeOptions,
  FlatRow,
  ProjectionColumn,
  ProjectionOrigin,
  RowDecodeError
} from "../internal/row-decoder.js"
