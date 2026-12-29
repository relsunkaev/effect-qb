import { Json, Scalar } from "effect-qb"
import { Jsonb } from "effect-qb/postgres"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const document = Jsonb.buildObject({
  id: 1,
  a: { b: { c: { d: { e: { f: { g: { h: { active: false, config: { enabled: true } } } } } } } } }
})
const pgEight = document.pipe(
  Jsonb.key("a"), Jsonb.key("b"), Jsonb.key("c"), Jsonb.key("d"),
  Jsonb.key("e"), Jsonb.key("f"), Jsonb.key("g"), Jsonb.key("h")
)
const eight = document.pipe(
  Json.key("a"), Json.key("b"), Json.key("c"), Json.key("d"),
  Json.key("e"), Json.key("f"), Json.key("g"), Json.key("h")
)

Jsonb.remove(pgEight)
Json.remove(eight)
const changed = pgEight.pipe(Jsonb.key("active"), Jsonb.set(true as const))
const inserted = eight.pipe(Json.key("added"), Json.insert(2 as const))
const removed = Jsonb.remove(eight.pipe(Json.key("config")).enabled)
type _Set = Expect<Equal<Scalar.RuntimeOf<typeof changed>["a"]["b"]["c"]["d"]["e"]["f"]["g"]["h"]["active"], true>>
type _Insert = Expect<Equal<Scalar.RuntimeOf<typeof inserted>["a"]["b"]["c"]["d"]["e"]["f"]["g"]["h"]["added"], 2>>
type _Remove = Expect<Equal<keyof Scalar.RuntimeOf<typeof removed>["a"]["b"]["c"]["d"]["e"]["f"]["g"]["h"]["config"], never>>

const absent = Jsonb.buildObject({ present: true })
const key = Json.key("absent")
const missing = absent.pipe(key, key, key, key, key, key, key, key)
const unchanged = Json.set(missing, true)
const stillUnchanged = Jsonb.insert(missing.pipe(key), true)
type _MissingSet = Expect<Equal<Scalar.RuntimeOf<typeof unchanged>, Scalar.RuntimeOf<typeof absent>>>
type _MissingInsert = Expect<Equal<Scalar.RuntimeOf<typeof stillUnchanged>, Scalar.RuntimeOf<typeof absent>>>

const wildcard = absent.pipe(key, Jsonb.wildcard(), key, key, key, key, key, key, key, key)
const slice = absent.pipe(key, Json.slice(0, 1), key, key, key, key, key, key, key, key)
// @ts-expect-error a long suffix must not hide the wildcard
Jsonb.set(wildcard, true)
// @ts-expect-error a long suffix must not hide the slice
Json.insert(slice, true)
// @ts-expect-error even after a missing parent, wildcards are read-only
Json.remove(missing.pipe(Json.wildcard()))
// @ts-expect-error even after a missing parent, slices are read-only
Jsonb.remove(missing.pipe(Jsonb.slice(0, 1)))

const choose = Math.random() > 0.5
const exactOrWildcard = choose ? missing.pipe(key) : missing.pipe(Json.wildcard())
// @ts-expect-error a valid branch cannot hide a wildcard in another branch
Json.set(exactOrWildcard, true)
// @ts-expect-error insertion must be valid on both branches
Json.insert(exactOrWildcard, true)
// @ts-expect-error deletion must be valid on both branches
Json.remove(exactOrWildcard)
const root = choose ? absent : absent.pipe(key, Jsonb.wildcard())
const nested = Jsonb.get(root, key).pipe(key, key, key, key, key, key, key, key, key)
// @ts-expect-error the wildcard is part of the base expression
Jsonb.set(nested, true)
// @ts-expect-error a missing suffix cannot hide the wildcard
Jsonb.remove(nested)
// @ts-expect-error the portable API enforces the same rule
Json.insert(nested, true)
const exact = choose ? missing : missing.pipe(key)
Json.set(exact, true)
Jsonb.remove(exact)

// The same leaf can belong to an object or to a row in an array.
const objectItem = Jsonb.buildObject({ keep: "yes", item: { info: { n: 1 }, tags: ["a"] } }).pipe(Json.key("item"))
const arrayItem = Jsonb.buildArray(Jsonb.buildObject({ info: { n: 2 }, tags: ["b"] })).pipe(Jsonb.index(0))
const item = choose ? objectItem : arrayItem
const leaf = choose ? objectItem.info.n : arrayItem.info.n
const changedLeaf = Json.set(leaf, true as const)
const info = Json.get(item, Json.key("info"))
const changedProperty = Jsonb.set(info.n, true as const)
const changedAfterGet = Json.get(info).n.pipe(Json.set(true as const))
type ChangedDocument =
  | { readonly keep: string, readonly item: { readonly info: { readonly n: true }, readonly tags: readonly string[] } }
  | readonly [{ readonly info: { readonly n: true }, readonly tags: readonly string[] }]
type Fields<Value> = { [K in keyof Value]: Fields<Value[K]> }
type _Leaf = Expect<Equal<Fields<Scalar.RuntimeOf<typeof changedLeaf>>, ChangedDocument>>
type _Property = Expect<Equal<Fields<Scalar.RuntimeOf<typeof changedProperty>>, ChangedDocument>>
type _Get = Expect<Equal<Fields<Scalar.RuntimeOf<typeof changedAfterGet>>, ChangedDocument>>

Json.insert(leaf, true)
Jsonb.insert(leaf, true)
Json.delete(leaf)
Json.remove(leaf)
Jsonb.remove(info.n)
const firstTag = Json.get(item, Json.key("tags"))[0]!
Jsonb.set(firstTag, "updated")
Json.remove(firstTag)

const readOnly = choose ? objectItem : arrayItem.pipe(Json.wildcard())
const maybeWildcard = Json.get(readOnly, Json.key("info")).n
// @ts-expect-error property access must preserve a wildcard in either root
Json.set(maybeWildcard, true)
// @ts-expect-error the PostgreSQL guard checks both roots as well
Jsonb.insert(maybeWildcard, true)
