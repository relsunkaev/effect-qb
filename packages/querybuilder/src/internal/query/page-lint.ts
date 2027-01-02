import type * as Query from "./plan.js"

type Size<Requirements, Kind extends "limit" | "offset"> =
  Extract<Requirements, { readonly page: Kind; readonly size: unknown }>["size"]

// LIMIT takes precedence, including LIMIT 0 OFFSET n. A computed size or
// a literal union containing zero needs the runtime visit to decide.
export type Page<Requirements> = [Size<Requirements, "limit">] extends [never]
  ? Size<Requirements, "offset"> : Size<Requirements, "limit">

type Local<P extends Query.Plan.Any, Requirements = Query.PlanRequirements<P>, Value = Page<Requirements>> =
  [Value] extends [never] ? never : 0 extends Value ? never
  : [Extract<Requirements, { readonly orderBy: unknown }>] extends [never]
    ? Query.StatementOfPlan<P> extends "select"
      ? [keyof Query.AvailableOfPlan<P>] extends [never] ? never : { readonly unorderedPage: true }
      : { readonly unorderedPage: true }
    : never

/** A closed scope cannot gain ordering from another SELECT. */
export type UnorderedPage<P extends Query.Plan.Any, Closed extends boolean = false> =
  [Extract<Query.PlanRequirements<P>, { readonly page: string }>] extends [never] ? never
    : P extends unknown ? Local<P> | (Closed extends true ? import("./pagination.js").PageIssue<P> : never) : never
