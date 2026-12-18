import { buildingOf, floorsIn, floorTitle } from './buildings.ts';
import { reachability } from './pathfinder.ts';
import { visitorRole } from './types.ts';
import type { MapData } from './types.ts';

export interface Problem {
  /** Stable key, e.g. `floor:<id>` or `place:<id>`. */
  key: string;
  /** Short plain text shown in the list. */
  text: string;
  /** What clicking selects and focuses. */
  target: { kind: 'floor' | 'block'; id: string };
}

/**
 * Finds floors and places visitors can't walk to, using the route finder's grids, access cells
 * and floor links so warnings and routes always agree.
 */
export function findProblems(map: MapData): Problem[] {
  const { reachedPlaces, linkedFloors } = reachability(map);
  const items: { problem: Problem; level: number; label: string }[] = [];
  const multiFloor = map.floors.length > 1;

  for (const floor of map.floors) {
    const places = map.blocks.filter(
      (b) => b.floorId === floor.id && !b.id.endsWith(':outside') && visitorRole(b) === 'place',
    );
    if (!places.length) continue;

    const unreached = places.filter((p) => !reachedPlaces.has(p.id));
    if (!unreached.length) continue;

    const someReached = unreached.length < places.length;
    if (someReached || !multiFloor) {
      for (const p of unreached) {
        const label = p.label.trim() || 'Unnamed';
        items.push({
          problem: {
            key: `place:${p.id}`,
            text: multiFloor ? `Can't reach ${label} (${floorTitle(map, floor)})` : `Can't reach ${label}`,
            target: { kind: 'block', id: p.id },
          },
          level: floor.level,
          label,
        });
      }
      continue;
    }

    // No place on this floor is reached: report one problem for the floor instead of one per place.
    const label = floorTitle(map, floor);
    const hasLink = linkedFloors.has(floor.id);
    const bld = buildingOf(map, floor);
    const lowestInBuilding = !!bld && floorsIn(map, bld.id)[0]?.level === floor.level;
    const text = !hasLink && lowestInBuilding
      ? `No way in: add a doorway to ${label}`
      : !hasLink
        ? `Can't reach ${label}: add stairs, an escalator or a lift`
        : `Can't reach ${label}: no walkway leads to its stairs or doorways`;
    items.push({
      problem: {
        key: `floor:${floor.id}`,
        text,
        target: { kind: 'floor', id: floor.id },
      },
      level: floor.level,
      label,
    });
  }

  items.sort((a, b) =>
    (a.problem.target.kind === 'floor' ? 0 : 1) - (b.problem.target.kind === 'floor' ? 0 : 1) ||
    a.level - b.level ||
    a.label.localeCompare(b.label),
  );
  return items.map((x) => x.problem);
}
