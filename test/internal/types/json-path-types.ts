import type { IndexSegment, IsExactPath, KeySegment, Path, WildcardSegment } from "#internal/json/path.js"

type Assert<T extends true> = T
type Mixed = Path<readonly [KeySegment] | readonly [KeySegment, WildcardSegment]>
type Exact = Path<readonly [KeySegment] | readonly [KeySegment, IndexSegment]>

type BothLengthsExact = Assert<IsExactPath<Exact>>
type ShortPathCanBeExact = Assert<true extends IsExactPath<Mixed> ? true : false>
type LongPathCanTraverse = Assert<false extends IsExactPath<Mixed> ? true : false>
