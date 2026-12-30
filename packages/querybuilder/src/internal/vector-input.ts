import type { IntegerInRange } from "./literal-number.js"
import type * as Scalar from "./scalar.js"

type Vector = { readonly extension: "vector"; readonly dimensions: number | undefined }
type Length<Value> = Value extends readonly number[] ? Value["length"]
  : Value extends Scalar.Any ? Scalar.DbTypeOf<Value> extends infer Db extends Vector ? Db["dimensions"] : never
  : never

// Check the caller's tuple, not a tuple synthesized from the column size.
// A dynamic array has no statically known length and still runs the codec.
export type VectorMismatch<Db, Value> = Db extends Vector
  ? Length<Value> extends infer N extends number
    ? number extends N ? never
      : IntegerInRange<N, 1, 16000> extends true
        ? Db["dimensions"] extends number ? Exclude<N, Db["dimensions"]> : never
        : N
    : never
  : never
