// Data from OpenStreetMap: place search (Nominatim) and the buildings and parks around a point (Overpass API).
// Both are free and need no key. Coordinates are turned into metres around the picked point.

export type LatLon = { lat: number; lon: number };
export type Place = { name: string; center: LatLon };
export type Kind = 'building' | 'park' | 'water' | 'road';
type Pt = [number, number];

// For buildings `height` is in metres; for roads `width` is in metres and `ring` is the centre line, not closed.
export type Feature = { kind: Kind; ring: LatLon[]; height: number; width?: number };
export type Projected = { kind: Kind; rings: Pt[]; height: number; width?: number };

// Real road widths in metres, by OpenStreetMap `highway` value.
const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 24,
  trunk: 20,
  primary: 14,
  secondary: 12,
  tertiary: 10,
  unclassified: 8,
  residential: 7,
  living_street: 6,
  pedestrian: 5,
  service: 4,
};

// Public mirrors, tried in order. overpass-api.de answered 406 to a test request, so a mirror is kept as fallback.
const OVERPASS_TIMEOUT_MS = 20_000;
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export async function searchPlaces(query: string): Promise<Place[]> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '5');
  url.searchParams.set('q', query);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const rows = (await res.json()) as { display_name: string; lat: string; lon: string }[];
  return rows.map((row) => ({
    name: row.display_name,
    center: { lat: Number(row.lat), lon: Number(row.lon) },
  }));
}

type OverpassWay = {
  type: 'way';
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
};

function parseHeight(tags: Record<string, string>): number {
  const height = Number.parseFloat(tags['height'] ?? '');
  if (Number.isFinite(height) && height > 0) return height;
  const levels = Number.parseFloat(tags['building:levels'] ?? '');
  if (Number.isFinite(levels) && levels > 0) return levels * 3.2;
  return 9;
}

function describe(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'no answer in 20 s';
  if (error instanceof SyntaxError) return 'answered with an error page, not data';
  if (error instanceof Error) return error.message;
  return 'unknown error';
}

function toFeature(way: OverpassWay): Feature | null {
  const tags = way.tags ?? {};
  const geometry = way.geometry ?? [];
  if (tags['highway']) {
    // A road is a centre line: keep every point, even the last one.
    if (geometry.length < 2) return null;
    return { kind: 'road', ring: geometry, height: 0, width: ROAD_WIDTH_M[tags['highway']] ?? 6 };
  }
  if (geometry.length < 3) return null;
  // Closed ways repeat their first point at the end; drop it.
  const ring = geometry.slice(0, -1);
  if (ring.length < 3) return null;
  if (tags['building']) return { kind: 'building', ring, height: parseHeight(tags) };
  if (tags['natural'] === 'water') return { kind: 'water', ring, height: 0 };
  return { kind: 'park', ring, height: 0 };
}

export async function fetchArea(center: LatLon, radius: number): Promise<Feature[]> {
  const around = `(around:${radius},${center.lat},${center.lon})`;
  const query =
    `[out:json][timeout:25];(` +
    `way["building"]${around};` +
    `way["leisure"="park"]${around};` +
    `way["landuse"~"^(grass|forest|meadow|recreation_ground)$"]${around};` +
    `way["natural"="water"]${around};` +
    `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|service)$"]${around};` +
    `);out geom;`;

  const reasons: string[] = [];
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const host = new URL(endpoint).host;
    try {
      // Without a limit a mirror that never answers keeps the page on "Loading…" forever.
      const res = await fetch(endpoint, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // A busy server can answer 200 with an HTML error page, so parse inside the try.
      const json = (await res.json()) as { elements: OverpassWay[] };
      return json.elements.map(toFeature).filter((f): f is Feature => f !== null);
    } catch (error) {
      reasons.push(`${host}: ${describe(error)}`);
    }
  }
  throw new Error(
    `The OpenStreetMap servers are busy and did not answer. Wait a minute and press the button again. (${reasons.join('; ')})`,
  );
}

// Metres east (x) and south (z negative going north) of the picked point, cut to a circle of `radius` metres.
export function project(features: Feature[], center: LatLon, radius: number): Projected[] {
  const kx = 111320 * Math.cos((center.lat * Math.PI) / 180);
  const kz = 110540;
  const circle = circlePolygon(radius * 0.97, 48);
  const out: Projected[] = [];
  for (const feature of features) {
    const ring = feature.ring.map((p): Pt => [(p.lon - center.lon) * kx, -(p.lat - center.lat) * kz]);
    if (feature.kind === 'road') {
      // Roads become one piece per segment, each cut to the circle, so none sticks out past the platform.
      for (let i = 0; i + 1 < ring.length; i++) {
        const piece = clipSegment(ring[i]!, ring[i + 1]!, circle);
        if (piece) out.push({ kind: 'road', rings: piece, height: 0, width: feature.width ?? 6 });
      }
      continue;
    }
    const rings = clipPolygon(ring, circle);
    if (rings.length >= 3) out.push({ kind: feature.kind, rings, height: feature.height });
  }
  return out;
}

// Cuts the segment p0-p1 to the convex, counter-clockwise polygon `clip` (Cyrus-Beck). Null if nothing is left.
function clipSegment(p0: Pt, p1: Pt, clip: Pt[]): [Pt, Pt] | null {
  const dx = p1[0] - p0[0];
  const dz = p1[1] - p0[1];
  let tEnter = 0;
  let tLeave = 1;
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const inside = (p: Pt): number => ex * (p[1] - a[1]) - ez * (p[0] - a[0]);
    const f0 = inside(p0);
    const fd = inside(p1) - f0; // the signed side changes linearly along the segment
    if (fd === 0) {
      if (f0 < 0) return null;
      continue;
    }
    const t = -f0 / fd;
    if (fd > 0) tEnter = Math.max(tEnter, t);
    else tLeave = Math.min(tLeave, t);
    if (tEnter > tLeave) return null;
  }
  return [
    [p0[0] + dx * tEnter, p0[1] + dz * tEnter],
    [p0[0] + dx * tLeave, p0[1] + dz * tLeave],
  ];
}

function circlePolygon(r: number, n: number): Pt[] {
  return Array.from({ length: n }, (_, i): Pt => {
    const a = (2 * Math.PI * i) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
}

// Sutherland-Hodgman: clips `subject` to the convex, counter-clockwise polygon `clip`.
function clipPolygon(subject: Pt[], clip: Pt[]): Pt[] {
  let output = subject;
  for (let i = 0; i < clip.length && output.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const inside = (p: Pt): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const input = output;
    output = [];
    let s = input[input.length - 1]!;
    let ds = inside(s);
    for (const e of input) {
      const de = inside(e);
      if (de >= 0) {
        if (ds < 0) output.push(crossing(s, e, ds, de));
        output.push(e);
      } else if (ds >= 0) {
        output.push(crossing(s, e, ds, de));
      }
      s = e;
      ds = de;
    }
  }
  return output;
}

function crossing(s: Pt, e: Pt, ds: number, de: number): Pt {
  const t = ds / (ds - de);
  return [s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t];
}
