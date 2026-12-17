/**
 * Proves the block-tree converter is lossless (plan 03, step 1).
 * For every demo map, and every MapData JSON file given as an argument:
 *  - checkTree(upgradeMap(m)) finds no problems;
 *  - flattenDoc(upgradeMap(m)) deep-equals m;
 *  - routes between start points and destinations are the same on both (both avoidStairs values).
 *
 * Usage: npm run check:tree [-- map1.json map2.json …]
 */
import { deepStrictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import type { MapData } from '../src/core/types.ts';
import { isDestination, isStartPoint } from '../src/core/types.ts';
import { checkTree, flattenDoc, upgradeMap } from '../src/core/tree.ts';
import { findRoute } from '../src/core/pathfinder.ts';
import { demoMaps } from '../server/seed.ts';

const MAX_PAIRS = 400;
const json = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/** Checks one map; returns the number of route pairs compared and the problems found. */
function checkMap(m: MapData): { pairs: number; problems: string[] } {
  const problems: string[] = [];
  const doc = upgradeMap(m);
  problems.push(...checkTree(doc));

  const back = flattenDoc(doc);
  try {
    deepStrictEqual(json(back), json(m));
  } catch (err) {
    problems.push(`Round trip differs: ${(err as Error).message.slice(0, 2000)}`);
  }

  let pairs = 0;
  outer: for (const a of m.blocks) {
    if (!isStartPoint(a.type)) continue;
    for (const b of m.blocks) {
      if (a.id === b.id || !isDestination(b)) continue;
      if (pairs >= MAX_PAIRS) break outer;
      pairs++;
      for (const avoidStairs of [false, true]) {
        const before = json(findRoute(m, a.id, b.id, { avoidStairs }));
        const after = json(findRoute(back, a.id, b.id, { avoidStairs }));
        try {
          deepStrictEqual(after, before);
        } catch {
          problems.push(`Route differs: "${a.label}" → "${b.label}" (avoidStairs ${avoidStairs})`);
        }
      }
    }
  }
  return { pairs, problems };
}

const maps: MapData[] = [
  ...demoMaps(),
  ...process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')) as MapData),
];

let failed = false;
for (const m of maps) {
  const { pairs, problems } = checkMap(m);
  console.log(`${problems.length ? 'FAIL' : 'OK  '}  ${m.name}  (${pairs} pairs)`);
  for (const p of problems.slice(0, 10)) console.log(`      ${p}`);
  if (problems.length > 10) console.log(`      … and ${problems.length - 10} more`);
  if (problems.length) failed = true;
}
process.exit(failed ? 1 : 0);
