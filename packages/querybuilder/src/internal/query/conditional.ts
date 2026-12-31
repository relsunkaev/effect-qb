/** Applies a query modifier only when the condition is true. */
export const when = <
  const Condition extends boolean,
  Value,
  Modified
>(
  condition: Condition,
  modifier: (value: Value) => Modified
) => (
  value: Value
): Condition extends true ? Modified : Value =>
  (condition ? modifier(value) : value) as never

/**
 * Returns a selection fragment suitable for object spread.
 *
 * Dynamic conditions correctly make the selected fields optional.
 */
export const includeIf = <
  const Condition extends boolean,
  const Selection extends Readonly<Record<string, unknown>>
>(
  condition: Condition,
  selection: Selection
): Condition extends true
  ? Selection
  : Condition extends false
    ? {}
    : Partial<Selection> =>
  (condition ? selection : {}) as never
