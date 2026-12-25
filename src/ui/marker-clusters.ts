/**
 * Marker clustering (MARKER-11): nearby pins group into one count badge.
 *
 * Grouping happens in screen space at the current zoom: two pins are near when
 * their screen positions are within `radiusPx`. That keeps the grouping stable
 * while the map pans (screen distances do not change) and lets it dissolve as
 * the view zooms in (screen distances grow). The greedy pass follows
 * Leaflet.markercluster: candidates are visited in the layer's insertion order,
 * each one joins the nearest existing group whose running centre is within the
 * radius, and otherwise starts a new group — so the result is deterministic and
 * a member is always within the radius of the centre it met.
 *
 * The badge artwork is generated per member count: a flat circle with a white
 * rim and the count as text, in three size tiers. Artwork is derived only from
 * the count, so the controller can cache one asset per label.
 */

import { assertArgument } from '../api/errors.ts';
import type { ScreenPoint } from '../api/types.ts';

/** One clusterable point in screen coordinates (CSS px). */
export interface ClusterCandidate<T = string> {
  /** Carry the underlying record through grouping without a second ID lookup. */
  readonly key: T;
  readonly x: number;
  readonly y: number;
}

/** A group of nearby points; `x`/`y` is the running average of its members. */
export interface ClusterGroup<T = string> {
  readonly members: readonly T[];
  readonly x: number;
  readonly y: number;
}

export interface ClusterPartition<T = string> {
  /** Groups that reached `minCount`; every other point stays individual. */
  readonly clusters: readonly ClusterGroup<T>[];
  /** Keys of the individual points, in input order. */
  readonly singles: readonly T[];
}

/**
 * Groups points whose screen distance is within `radiusPx`, joining the nearest
 * running centre and starting a new group when none is in reach.
 */
export function clusterByProximity<T>(
  points: readonly ClusterCandidate<T>[],
  radiusPx: number,
  minCount: number,
): ClusterPartition<T> {
  const radius = Math.max(radiusPx, 1);
  type Group = { x: number; y: number; members: T[] };
  const groups: Group[] = [];
  // Avoid nine temporary string keys per pin without packing signed coordinates
  // into a fixed range: offscreen markers may be very far from the origin.
  const grid = new Map<number, Map<number, Group[]>>();
  const addToGrid = (group: Group, x: number, y: number): void => {
    let column = grid.get(x);
    if (!column) {
      column = new Map();
      grid.set(x, column);
    }
    const bucket = column.get(y);
    if (bucket) bucket.push(group);
    else column.set(y, [group]);
  };

  for (const point of points) {
    const cellX = Math.floor(point.x / radius);
    const cellY = Math.floor(point.y / radius);
    // A group is indexed at its centre, so every group whose centre is within
    // the radius sits in one of the nine cells around the candidate.
    let best: Group | undefined;
    let bestDistance = radius;
    for (let dx = -1; dx <= 1; dx++) {
      const column = grid.get(cellX + dx);
      if (!column) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = column.get(cellY + dy);
        if (!bucket) continue;
        for (const group of bucket) {
          const distance = Math.hypot(group.x - point.x, group.y - point.y);
          if (distance <= bestDistance) {
            best = group;
            bestDistance = distance;
          }
        }
      }
    }
    if (!best) {
      const group = { x: point.x, y: point.y, members: [point.key] };
      groups.push(group);
      addToGrid(group, cellX, cellY);
      continue;
    }
    const oldX = Math.floor(best.x / radius);
    const oldY = Math.floor(best.y / radius);
    best.members.push(point.key);
    best.x += (point.x - best.x) / best.members.length;
    best.y += (point.y - best.y) / best.members.length;
    // The centre moves with every member; re-index it so later candidates in a
    // chain still find the group (a chain may walk far from its first point).
    const x = Math.floor(best.x / radius);
    const y = Math.floor(best.y / radius);
    if (x !== oldX || y !== oldY) {
      const previous = grid.get(oldX)!.get(oldY)!;
      previous.splice(previous.indexOf(best), 1);
      addToGrid(best, x, y);
    }
  }

  const clusters: ClusterGroup<T>[] = [];
  const singles: T[] = [];
  for (const group of groups) {
    if (group.members.length >= minCount) {
      clusters.push(group);
    } else {
      for (const key of group.members) singles.push(key);
    }
  }
  return { clusters, singles };
}

/**
 * Clustering options; `null` in `setMarkerClustering` turns clustering off.
 * A badge whose members cannot be separated by zooming fans them around it
 * (MARKER-18).
 */
export interface MarkerClusteringOptions {
  /** Screen radius in CSS px within which pins group; default 64. */
  readonly radiusPx?: number;
  /** Members a group needs to replace individual pins; default 2. */
  readonly minCount?: number;
  /** Zoom at and above which every pin draws individually; default `null`. */
  readonly disableAtZoom?: number | null;
}

/** Options with the defaults applied (what `getMarkerClustering` reports). */
export interface ResolvedMarkerClustering {
  readonly radiusPx: number;
  readonly minCount: number;
  readonly disableAtZoom: number | null;
}

export const DEFAULT_CLUSTER_RADIUS_PX = 64;
export const DEFAULT_CLUSTER_MIN_COUNT = 2;

/** Groups up to this size use an evenly spaced circle. */
const SPIDER_CIRCLE_MAX = 8;
/** Nominal spacing for the default 32px pins, including a gap. */
const SPIDER_SPACING_PX = 40;

/**
 * Screen offsets that fan a badge's members around its centre (MARKER-18).
 *
 * Small groups form a circle; larger groups use a deterministic golden-angle
 * sunflower so every pin keeps a visible gap. The first point sits at the top
 * for a circle, and the result order matches the member order. A count below
 * one returns no offsets.
 */
export function spiderLayout(count: number, spacing = SPIDER_SPACING_PX): ScreenPoint[] {
  if (count <= 0) return [];
  if (count === 1) return [{ x: 0, y: 0 }];
  if (count <= SPIDER_CIRCLE_MAX) {
    const radius = Math.max(32, spacing / (2 * Math.sin(Math.PI / count)));
    return Array.from({ length: count }, (_, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
    });
  }
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, index) => {
    // Give each pin spacing² of disc area, including at the outer edge.
    const angle = index * goldenAngle;
    const radius = spacing * Math.sqrt((index + 1) / Math.PI);
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
}

export function resolveMarkerClustering(
  options: MarkerClusteringOptions,
): ResolvedMarkerClustering {
  assertArgument(
    typeof options === 'object' && options !== null,
    'marker clustering options must be an object',
  );
  const radiusPx = options.radiusPx ?? DEFAULT_CLUSTER_RADIUS_PX;
  const minCount = options.minCount ?? DEFAULT_CLUSTER_MIN_COUNT;
  const disableAtZoom = options.disableAtZoom ?? null;
  assertArgument(
    Number.isFinite(radiusPx) && radiusPx > 0,
    'clustering radiusPx must be a positive number',
    { radiusPx },
  );
  assertArgument(
    Number.isInteger(minCount) && minCount >= 2,
    'clustering minCount must be an integer of at least 2',
    { minCount },
  );
  assertArgument(
    disableAtZoom === null || Number.isFinite(disableAtZoom),
    'clustering disableAtZoom must be a finite number or null',
    { disableAtZoom },
  );
  return { radiusPx, minCount, disableAtZoom };
}

/** Generated badge artwork for a member count. */
export interface ClusterBadgeArt {
  /** Count text: exact up to 999, then `1.2k` / `12k`. */
  readonly label: string;
  /** Square size in CSS px; three tiers keep a dense map readable. */
  readonly size: number;
  /** Body colour of the badge circle. */
  readonly color: string;
  /** Ready-to-register SVG data URL. */
  readonly url: string;
}

export function clusterBadge(count: number): ClusterBadgeArt {
  const label =
    count <= 999
      ? String(count)
      : count <= 9999
        ? `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`
        : `${Math.round(count / 1000)}k`;
  const size = count < 10 ? 34 : count < 100 ? 40 : 46;
  const color = count < 10 ? '#2563eb' : count < 100 ? '#1d4ed8' : '#1e3a8a';
  const fontSize = size < 36 ? 13 : size < 44 ? 15 : 17;
  const center = size / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<circle cx="${center}" cy="${center}" r="${center - 1.5}" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>` +
    `<text x="${center}" y="${center}" dy="0.35em" text-anchor="middle" font-family="system-ui, sans-serif"` +
    ` font-size="${fontSize}" font-weight="600" fill="#ffffff">${label}</text></svg>`;
  return { label, size, color, url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) };
}
