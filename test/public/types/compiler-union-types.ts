import { Column, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

declare const flag: boolean
const t = Table.make("t", { id: Column.int() })
const valid = Q.select({ id: t.id }).pipe(Q.from(t))
const literal = Q.select({ n: Q.literal(1) })
const either = flag ? valid : literal
const statement = Statement.make({ id: t.id }, ({ id }) => Q.select({ id }))
const raw = flag ? valid : statement.plan

My.Compiler.compile(valid)
My.Compiler.compile(literal)
Sq.Compiler.compile(valid)
Sq.Compiler.compile(literal)
Pg.Compiler.compile(either)
My.Compiler.compile(either)
Sq.Compiler.compile(either)
My.Compiler.compileEffect(either)
Sq.Compiler.compileEffect(either)
// @ts-expect-error A possible raw plan has no parameter bindings.
Pg.Compiler.compile(raw)
// @ts-expect-error A possible raw plan has no parameter bindings.
My.Compiler.compile(raw)
// @ts-expect-error A possible raw plan has no parameter bindings.
Sq.Compiler.compile(raw)
// @ts-expect-error A possible raw plan has no parameter bindings.
Pg.Compiler.compileEffect(raw)
// @ts-expect-error A possible raw plan has no parameter bindings.
My.Compiler.compileEffect(raw)
// @ts-expect-error A possible raw plan has no parameter bindings.
Sq.Compiler.compileEffect(raw)
