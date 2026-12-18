import { polygonArea, type Pt } from '../src/core/blockShape.ts';
import { mergeBlocks, type MergeResult } from '../src/core/merge.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS, type Block, type BlockType, type MapData } from '../src/core/types.ts';
import { parseMap } from '../server/validate.ts';

const mk = (
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: Partial<Block> & { type?: BlockType } = {},
): Block => {
  const type = opts.type ?? 'room';
  return {
    id,
    floorId: 'f1',
    type,
    x,
    y,
    w,
    h,
    height: TYPE_DEFAULTS[type].height,
    color: TYPE_DEFAULTS[type].color,
    label: '',
    linkId: null,
    direction: 'both',
    ...opts,
  };
};

const mkMap = (blocks: Block[]): MapData =>
  ({
    id: 'check-merge',
    name: 'Merge check',
    settings: DEFAULT_SETTINGS,
    floors: [
      { id: 'f1', name: 'Floor 1', level: 0, gridW: 20, gridH: 20, visible: true },
      { id: 'f2', name: 'Floor 2', level: 1, gridW: 20, gridH: 20, visible: true },
    ],
    blocks,
  }) as MapData;

const toPlan = (b: Block, ring: [number, number][]): Pt[] => ring.map(([u, v]) => [b.x + u * b.w, b.y + v * b.h]);
const near = (a: number, b: number, eps = 1e-5) => Math.abs(a - b) <= eps;

let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function assertErr(res: MergeResult, expected: string) {
  assert(!res.ok, `expected failure "${expected}", got ok`);
  assert(res.reason === expected, `expected reason "${expected}", got "${res.reason}"`);
}

let lResult: MergeResult | undefined;
let ringResult: MergeResult | undefined;
let ovalResult: MergeResult | undefined;

check('1. L shape', () => {
  const res = mergeBlocks(mkMap([mk('a', 0, 0, 4, 2), mk('b', 0, 2, 2, 2)]), ['a', 'b']);
  lResult = res;
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  const { block } = res;
  assert(block.shape === 'custom', `expected custom shape, got ${block.shape}`);
  assert(near(block.x, 0) && near(block.y, 0) && near(block.w, 4) && near(block.h, 4), `unexpected box ${block.x},${block.y},${block.w},${block.h}`);
  assert(block.points?.length === 6, `expected 6 outer points, got ${block.points?.length}`);
  assert(!block.holes, `expected no holes, got ${JSON.stringify(block.holes)}`);
});

check('2. T shape', () => {
  const res = mergeBlocks(mkMap([mk('a', 0, 0, 6, 2), mk('b', 2, 2, 2, 3)]), ['a', 'b']);
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  assert(res.block.points?.length === 8, `expected 8 points, got ${res.block.points?.length}`);
});

check('3. Ring with 2x2 hole', () => {
  const res = mergeBlocks(
    mkMap([mk('top', 0, 0, 6, 2), mk('bot', 0, 4, 6, 2), mk('left', 0, 2, 2, 2), mk('right', 4, 2, 2, 2)]),
    ['top', 'bot', 'left', 'right'],
  );
  ringResult = res;
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  assert(res.block.holes?.length === 1, `expected 1 hole, got ${res.block.holes?.length}`);
  assert(res.block.holes[0].length === 4, `expected 4 hole points, got ${res.block.holes[0].length}`);
});

check('4. Two overlapping ovals', () => {
  const res = mergeBlocks(
    mkMap([mk('a', 0, 0, 4, 4, { shape: 'oval' }), mk('b', 3, 0, 4, 4, { shape: 'oval' })]),
    ['a', 'b'],
  );
  ovalResult = res;
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  const { block } = res;
  assert(block.shape === 'custom', `expected custom shape, got ${block.shape}`);
  assert(near(block.x, 0) && near(block.y, 0) && near(block.w, 7) && near(block.h, 4), `unexpected box ${block.x},${block.y},${block.w},${block.h}`);
  assert((block.points?.length ?? 0) > 40, `expected > 40 points, got ${block.points?.length}`);
});

check('5. Rect + rect turned 45deg', () => {
  const res = mergeBlocks(
    mkMap([mk('a', 0, 0, 4, 4), mk('b', 3, 0, 4, 4, { rotation: 45 })]),
    ['a', 'b'],
  );
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  const { block } = res;
  assert(block.shape === 'custom', `expected custom shape, got ${block.shape}`);
  assert(block.rotation === undefined, `expected rotation deleted, got ${block.rotation}`);
  assert(
    Number.isInteger(block.x) && Number.isInteger(block.y) && Number.isInteger(block.w) && Number.isInteger(block.h),
    `expected integer box, got ${block.x},${block.y},${block.w},${block.h}`,
  );
});

check('6. Disjoint rects', () => {
  assertErr(mergeBlocks(mkMap([mk('a', 0, 0, 2, 2), mk('b', 5, 5, 2, 2)]), ['a', 'b']), "These blocks don't touch.");
});

check('7. Corner touch only', () => {
  assertErr(mergeBlocks(mkMap([mk('a', 0, 0, 2, 2), mk('b', 2, 2, 2, 2)]), ['a', 'b']), "These blocks don't touch.");
});

check('8. Room + walkway', () => {
  assertErr(
    mergeBlocks(mkMap([mk('a', 0, 0, 2, 2), mk('b', 2, 0, 2, 2, { type: 'walkway' })]), ['a', 'b']),
    'Pick blocks of one type.',
  );
});

check('9. Two stairs', () => {
  assertErr(
    mergeBlocks(mkMap([mk('a', 0, 0, 2, 2, { type: 'stairs' }), mk('b', 2, 0, 2, 2, { type: 'stairs' })]), ['a', 'b']),
    'Only rooms, walkways and obstacles can be merged.',
  );
});

check('10. Side by side becomes plain rect', () => {
  const plain = mergeBlocks(mkMap([mk('a', 0, 0, 2, 2), mk('b', 2, 0, 2, 2)]), ['a', 'b']);
  assert(plain.ok, `expected ok, got ${!plain.ok ? plain.reason : ''}`);
  const { block } = plain;
  assert(block.shape === undefined, `expected plain rect (no shape), got ${block.shape}`);
  assert(block.points === undefined && block.holes === undefined, 'expected points/holes removed');
  assert(near(block.x, 0) && near(block.y, 0) && near(block.w, 4) && near(block.h, 2), `unexpected box ${block.x},${block.y},${block.w},${block.h}`);
});

check('11. Keeps first metadata and reports lostDetails', () => {
  const res = mergeBlocks(
    mkMap([
      mk('first', 0, 0, 2, 2, { label: 'Main Hall', color: '#112233' }),
      mk('second', 2, 0, 2, 2, { label: 'Kitchen', description: 'x' }),
    ]),
    ['first', 'second'],
  );
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  assert(res.block.id === 'first', `expected id "first", got "${res.block.id}"`);
  assert(res.block.label === 'Main Hall', `expected label "Main Hall", got "${res.block.label}"`);
  assert(res.block.color === '#112233', `expected color "#112233", got "${res.block.color}"`);
  assert(
    res.lostDetails.length === 1 && res.lostDetails[0] === 'Kitchen',
    `expected lostDetails ["Kitchen"], got ${JSON.stringify(res.lostDetails)}`,
  );
});

check('12. Ring orientation matches traceMask', () => {
  assert(lResult?.ok && lResult.block.points, 'case 1 result missing');
  const outerArea = polygonArea(toPlan(lResult.block, lResult.block.points));
  assert(outerArea > 0, `expected positive outer signed area, got ${outerArea}`);

  assert(ringResult?.ok && ringResult.block.holes?.[0], 'case 3 result missing');
  const holeArea = polygonArea(toPlan(ringResult.block, ringResult.block.holes[0]));
  assert(holeArea < 0, `expected negative hole signed area, got ${holeArea}`);
});

check('13. Different floors', () => {
  assertErr(
    mergeBlocks(mkMap([mk('a', 0, 0, 2, 2), mk('b', 2, 0, 2, 2, { floorId: 'f2' })]), ['a', 'b']),
    'Pick blocks on one floor.',
  );
});

check('14. Oval 3x3 at 1,1 + rect 3,1,2,3 has integer box and 0..1 points', () => {
  const res = mergeBlocks(
    mkMap([mk('a', 1, 1, 3, 3, { shape: 'oval' }), mk('b', 3, 1, 2, 3)]),
    ['a', 'b'],
  );
  assert(res.ok, `expected ok, got ${!res.ok ? res.reason : ''}`);
  const { block } = res;
  assert(
    Number.isInteger(block.x) && Number.isInteger(block.y) && Number.isInteger(block.w) && Number.isInteger(block.h),
    `expected integer box, got ${block.x},${block.y},${block.w},${block.h}`,
  );
  assert(block.points && block.points.length >= 3, 'expected custom points');
  for (const [u, v] of block.points) {
    assert(u >= 0 && u <= 1 && v >= 0 && v <= 1, `point out of 0..1: [${u}, ${v}]`);
  }
});

check('15. Case 4 round-trips through server parseMap unchanged', () => {
  assert(ovalResult?.ok && ovalResult.block.points, 'case 4 result missing');
  const orig = ovalResult.block;
  const origPoints = ovalResult.block.points;
  const parsed = parseMap('check-merge', {
    name: 'Merge check',
    floors: [{ id: 'f1', name: 'Floor 1', level: 0, gridW: 20, gridH: 20 }],
    blocks: [orig],
  });
  const saved = parsed.blocks[0];
  assert(
    near(saved.x, orig.x, 1e-6) && near(saved.y, orig.y, 1e-6) && near(saved.w, orig.w, 1e-6) && near(saved.h, orig.h, 1e-6),
    `box changed on parseMap: ${orig.x},${orig.y},${orig.w},${orig.h} -> ${saved.x},${saved.y},${saved.w},${saved.h}`,
  );
  assert(saved.points && saved.points.length === origPoints.length, `point count changed: ${origPoints.length} -> ${saved.points?.length}`);
  for (let i = 0; i < origPoints.length; i++) {
    assert(
      near(saved.points[i][0], origPoints[i][0], 1e-6) && near(saved.points[i][1], origPoints[i][1], 1e-6),
      `point ${i} changed: ${JSON.stringify(origPoints[i])} -> ${JSON.stringify(saved.points[i])}`,
    );
  }
});

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll 15 checks passed.');
