import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"

declare const flag: boolean
const number = Statement.make({ id: Column.int() }, ({ id }) => Query.select({ id }))
const text = Statement.make({ id: Column.text() }, ({ id }) => Query.select({ id }))
const short = Statement.make({ id: Column.varchar(3) }, ({ id }) => Query.select({ shortId: id }))
const either = Pg.Compiler.compile(flag ? number : text)
const strings = Pg.Compiler.compile(flag ? short : text)
Pg.Compiler.compile(number).bind({ id: 1 })
Pg.Compiler.compile(text).bind({ id: "text" })
strings.bind({ id: "hi" })
// @ts-expect-error One possible statement requires text.
either.bind({ id: 1 })
// @ts-expect-error One possible statement requires an integer.
either.bind({ id: "x" })
// @ts-expect-error Independent choices cannot guarantee matching input.
either.bind(flag ? { id: 1 } : { id: "x" })
// @ts-expect-error The effectful call accepts the same inputs as bind.
either.bindEffect({ id: 1 })
// @ts-expect-error The limit on one branch must still apply.
strings.bind({ id: "long" })
