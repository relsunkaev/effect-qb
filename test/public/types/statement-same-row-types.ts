import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
declare const flag: boolean
const text = Statement.make({ id: Column.text() }, ({ id }) => Query.select({ id }))
const short = Statement.make({ id: Column.varchar(3) }, ({ id }) => Query.select({ id }))
const compiled = Pg.Compiler.compile(flag ? short : text)
compiled.bind({id:"yes"})
// @ts-expect-error A possible three-character limit must apply even when both output rows are identical.
compiled.bind({id:"long"})
const longer = Statement.make({ id: Column.varchar(6) }, ({ id }) => Query.select({ id }))
const eitherWidth = Pg.Compiler.compile(flag ? longer : short)
eitherWidth.bind({ id: "abc" })
// @ts-expect-error Both kinds have the same name, but their limits differ.
eitherWidth.bind({ id: "four" })
