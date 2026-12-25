import test from 'node:test';
import assert from 'node:assert/strict';

import { isMapletError } from '../../src/api/errors.ts';
import { makeMap } from '../helpers/fixture.ts';
import type { MarkerHandle } from '../../src/index.ts';
import {
  DEFAULT_CLUSTER_MIN_COUNT,
  DEFAULT_CLUSTER_RADIUS_PX,
  clusterBadge,
  clusterByProximity,
  resolveMarkerClustering,
  spiderLayout,
  type ClusterCandidate,
} from '../../src/ui/marker-clusters.ts';

const at = (key: string, x: number, y: number): ClusterCandidate => ({ key, x, y });

test('a lazy marker handle cannot read, change or subscribe to a reused ID after rollback', async () => {
  const { map } = await makeMap();
  map.addMarker({ id: 'existing', position: [50, 14] });
  let stale!: MarkerHandle;
  assert.throws(
    () =>
      map.batch(() => {
        stale = map.addMarker({ id: 'retry', position: [50, 14] });
        throw new Error('rollback');
      }),
    /rollback/,
  );
  const replacement = map.addMarker({ id: 'retry', position: [51, 15] });
  const rejected = (error: unknown) => isMapletError(error) && error.code === 'stale-reference';
  assert.equal(stale.removed, true);
  assert.throws(() => stale.getPosition(), rejected);
  assert.throws(() => stale.on('click', () => {}), rejected);
  assert.throws(() => stale.setPosition([52, 16]), rejected);
  assert.equal(replacement.removed, false);
  assert.equal(replacement.ref.generation, stale.ref.generation + 1);
  map.destroy();
  assert.equal(replacement.removed, true);
});

test('zoom splits a badge without republishing every still-grouped pin', async () => {
  const { map } = await makeMap({ zoom: 10 });
  const left = map.screenToPosition({ x: 380, y: 300 });
  const right = map.screenToPosition({ x: 420, y: 300 });
  const pins = map.addMarkers(
    Array.from({ length: 1000 }, (_, i) => ({
      id: i,
      position: i < 500 ? left : right,
      iconTint: '#16724c',
    })),
  );
  const layer = map.layers.list({ recursive: true }).find((l) => l.id.startsWith('markers:'))!;
  map.setMarkerClustering({ radiusPx: 64 });
  assert.equal(map.debug.countLayerRecords(layer.id), 1);
  let commits = 0;
  const stop = map.on('commit', () => commits++);
  map.setZoom(11);
  stop();
  assert.equal(map.debug.countLayerRecords(layer.id), 2);
  assert.ok(commits < 20, `only the two badges and view changed, got ${commits} commits`);
  pins[0]!.hide();
  map.setMarkerClustering(null);
  assert.equal(map.debug.countLayerRecords(layer.id), 999);
  pins[0]!.show();
  assert.equal(map.debug.countLayerRecords(layer.id), 1000);
  map.destroy();
});

test('equidistant candidates retain cell traversal order across negative grid coordinates', () => {
  const partition = clusterByProximity(
    [at('right', 30, -10), at('left', -90, -10), at('tie', -30, -10)],
    64,
    2,
  );
  assert.deepEqual(partition.clusters, [{ members: ['right', 'tie'], x: 0, y: -10 }]);
  assert.deepEqual(partition.singles, ['left']);
});

test('MARKER-11: nearby candidates group, distant ones stay single', () => {
  const { clusters, singles } = clusterByProximity(
    [at('a', 100, 100), at('b', 110, 104), at('c', 400, 300), at('d', 405, 300)],
    64,
    2,
  );
  assert.equal(clusters.length, 2);
  assert.deepEqual(clusters[0]!.members, ['a', 'b']);
  assert.deepEqual(clusters[1]!.members, ['c', 'd']);
  assert.deepEqual(singles, []);
  // The centre is the running average of the members.
  assert.equal(clusters[0]!.x, 105);
  assert.equal(clusters[0]!.y, 102);
});

test('MARKER-11: the radius is inclusive, minCount keeps small groups individual', () => {
  const touching = clusterByProximity([at('a', 0, 0), at('b', 64, 0)], 64, 2);
  assert.equal(touching.clusters.length, 1);
  assert.deepEqual(touching.clusters[0]!.members, ['a', 'b']);

  const beyond = clusterByProximity([at('a', 0, 0), at('b', 64.0001, 0)], 64, 2);
  assert.equal(beyond.clusters.length, 0);
  assert.deepEqual(beyond.singles, ['a', 'b']);

  const pair = clusterByProximity([at('a', 0, 0), at('b', 10, 0)], 64, 3);
  assert.equal(pair.clusters.length, 0);
  assert.deepEqual(pair.singles, ['a', 'b']);

  const triple = clusterByProximity([at('a', 0, 0), at('b', 10, 0), at('c', 20, 0)], 64, 3);
  assert.equal(triple.clusters.length, 1);
  assert.deepEqual(triple.clusters[0]!.members, ['a', 'b', 'c']);

  // Singles keep the input order.
  assert.deepEqual(clusterByProximity([at('z', 0, 0), at('a', 500, 0)], 64, 2).singles, ['z', 'a']);
});

test('MARKER-11: a group centre is re-indexed as it drifts, so a later neighbour still joins', () => {
  // 60, 124 and 150 from the origin: each one is within the radius of the
  // running centre it meets, but the centre crosses into the next grid cell —
  // were the group left behind in its first cell the third candidate would miss
  // it (its lookup scans only the nine cells around itself).
  const { clusters, singles } = clusterByProximity(
    [at('a', 60, 0), at('b', 124, 0), at('c', 150, 0)],
    64,
    2,
  );
  assert.deepEqual(singles, []);
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]!.members, ['a', 'b', 'c']);
  assert.ok(Math.abs(clusters[0]!.x - 334 / 3) < 1e-9, 'centre is the members mean');
});

test('MARKER-11: candidates join the nearest group and the pass is deterministic', () => {
  const points = [
    at('a', 0, 0),
    at('a2', 20, 0),
    at('b1', 100, 0),
    at('b2', 120, 0),
    at('q', 50, 0),
  ];
  const first = clusterByProximity(points, 64, 2);
  assert.equal(first.clusters.length, 2);
  // q is within the radius of both centres (40 px vs 60 px) and joins the closer one.
  assert.deepEqual(first.clusters[0]!.members, ['a', 'a2', 'q']);
  assert.deepEqual(first.clusters[1]!.members, ['b1', 'b2']);

  const again = clusterByProximity(points, 64, 2);
  assert.deepEqual(again, first);
});

test('MARKER-11: clustering options resolve defaults and reject nonsense', () => {
  assert.deepEqual(resolveMarkerClustering({}), {
    radiusPx: DEFAULT_CLUSTER_RADIUS_PX,
    minCount: DEFAULT_CLUSTER_MIN_COUNT,
    disableAtZoom: null,
  });
  assert.deepEqual(resolveMarkerClustering({ radiusPx: 32, minCount: 3, disableAtZoom: 12 }), {
    radiusPx: 32,
    minCount: 3,
    disableAtZoom: 12,
  });
  const invalid = (options: unknown): boolean =>
    (() => {
      try {
        resolveMarkerClustering(options as never);
        return false;
      } catch (error) {
        return isMapletError(error) && error.code === 'invalid-argument';
      }
    })();
  assert.equal(invalid({ radiusPx: 0 }), true);
  assert.equal(invalid({ radiusPx: Number.NaN }), true);
  assert.equal(invalid({ minCount: 1 }), true);
  assert.equal(invalid({ minCount: 2.5 }), true);
  assert.equal(invalid({ disableAtZoom: Number.POSITIVE_INFINITY }), true);
  assert.equal(invalid(null), true);
});

test('MARKER-18: spider offsets form a circle for small groups and a stable sunflower for large ones', () => {
  assert.deepEqual(spiderLayout(0), []);
  assert.deepEqual(spiderLayout(1), [{ x: 0, y: 0 }]);

  const pair = spiderLayout(2);
  assert.equal(pair.length, 2);
  assert.ok(Math.abs(pair[0]!.x) < 1e-9 && Math.abs(pair[0]!.y + 32) < 1e-9);
  assert.ok(Math.abs(pair[1]!.x) < 1e-9 && Math.abs(pair[1]!.y - 32) < 1e-9);

  const circle = spiderLayout(4);
  assert.equal(circle.length, 4);
  for (const [index, offset] of circle.entries()) {
    const expected = [
      { x: 0, y: -32 },
      { x: 32, y: 0 },
      { x: 0, y: 32 },
      { x: -32, y: 0 },
    ][index]!;
    assert.ok(Math.abs(offset.x - expected.x) < 1e-9);
    assert.ok(Math.abs(offset.y - expected.y) < 1e-9);
  }

  const many = spiderLayout(20);
  assert.equal(many.length, 20);
  const keys = new Set(many.map((offset) => `${offset.x.toFixed(6)}:${offset.y.toFixed(6)}`));
  assert.equal(keys.size, 20, 'every spider point has its own position');
  const radii = many.map((offset) => Math.hypot(offset.x, offset.y));
  assert.ok(radii.every((radius, index) => index === 0 || radius >= radii[index - 1]!));
  assert.deepEqual(spiderLayout(20), many);
});

test('MARKER-18: dense fans keep at least a default pin width between centres', () => {
  const offsets = spiderLayout(100);
  const distances = offsets.flatMap((point, index) =>
    offsets.slice(0, index).map((other) => Math.hypot(point.x - other.x, point.y - other.y)),
  );
  assert.ok(Math.min(...distances) >= 32, 'the 32px markers need separate click targets');
});

test('MARKER-11: badge artwork follows the member count in three tiers', () => {
  const small = clusterBadge(2);
  assert.equal(small.label, '2');
  assert.equal(small.size, 34);
  assert.equal(small.color, '#2563eb');
  assert.match(small.url, /^data:image\/svg\+xml/);
  assert.match(decodeURIComponent(small.url), />2<\/text>/);

  assert.equal(clusterBadge(9).size, 34);
  assert.equal(clusterBadge(10).size, 40);
  assert.equal(clusterBadge(10).color, '#1d4ed8');
  assert.equal(clusterBadge(99).size, 40);
  assert.equal(clusterBadge(100).size, 46);
  assert.equal(clusterBadge(100).color, '#1e3a8a');
  assert.equal(clusterBadge(999).label, '999');
  assert.equal(clusterBadge(1000).label, '1k');
  assert.equal(clusterBadge(1200).label, '1.2k');
  assert.equal(clusterBadge(9999).label, '10k');
  assert.equal(clusterBadge(12000).label, '12k');
  assert.match(clusterBadge(1000).url, /^data:image\/svg\+xml/);
});
