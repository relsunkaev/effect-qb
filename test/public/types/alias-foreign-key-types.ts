import { Column as C, Table as T, Query as Q } from "effect-qb"
const parent = T.make("parent", { id:C.int().pipe(C.brand.qualified,C.primaryKey) })
const child = T.make("child", { id:C.int(), owner:C.int().pipe(C.references(()=>parent.id)) })
const bare = T.make("child", { id:C.int(), owner:C.int() })
const named = T.alias(child,"c")
const impostor = T.alias(bare,"c")
const pair = T.foreignKey(bare,[bare.owner],()=>[parent.id])
const paired = T.alias(pair,"c")
const from = Q.select({id:parent.id}).pipe(Q.from(parent))
Q.select({owner:named.owner}).pipe(Q.from(named))
Q.select({owner:paired.owner}).pipe(Q.from(paired))
from.pipe(Q.innerJoin(named,Q.eq(parent.id,named.owner)))
from.pipe(Q.innerJoin(paired,Q.eq(parent.id,paired.owner)))
// @ts-expect-error the same name does not establish the referenced key's identity
Q.select({owner:impostor.owner}).pipe(Q.from(named))
// @ts-expect-error the same rule holds for a table-level foreign key
Q.select({owner:impostor.owner}).pipe(Q.from(paired))
// @ts-expect-error ON must reject a foreign column with the wrong brand
from.pipe(Q.innerJoin(named,Q.eq(parent.id,impostor.owner)))
// @ts-expect-error ON must reject a foreign column with the wrong brand
from.pipe(Q.innerJoin(paired,Q.eq(parent.id,impostor.owner)))
