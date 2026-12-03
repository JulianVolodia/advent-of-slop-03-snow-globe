import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchArea, project, type Feature, type LatLon } from './geo';

const centre: LatLon = { lat: 52.2297, lon: 21.0122 };
const metresPerDegLat = 110540;
const metresPerDegLon = 111320 * Math.cos((centre.lat * Math.PI) / 180);

// A closed square, the way Overpass `out geom` returns it: the first point is repeated at the end.
function closedSquare(lat: number, lon: number, size: number): LatLon[] {
  return [
    { lat, lon },
    { lat, lon: lon + size },
    { lat: lat + size, lon: lon + size },
    { lat: lat + size, lon },
    { lat, lon },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('project', () => {
  it('turns coordinates into metres east (x) and south (z negative going north) of the centre', () => {
    const features: Feature[] = [
      {
        kind: 'building',
        ring: [
          { lat: centre.lat, lon: centre.lon },
          { lat: centre.lat, lon: centre.lon + 0.001 },
          { lat: centre.lat + 0.001, lon: centre.lon + 0.001 },
        ],
        height: 12,
      },
    ];
    const [building] = project(features, centre, 250);
    expect(building?.kind).toBe('building');
    expect(building?.height).toBe(12);
    const xs = building!.rings.map(([x]) => x);
    const zs = building!.rings.map(([, z]) => z);
    expect(Math.max(...xs)).toBeCloseTo(0.001 * metresPerDegLon, 1);
    expect(Math.min(...zs)).toBeCloseTo(-0.001 * metresPerDegLat, 1);
  });

  it('cuts a building that crosses the circle, so no point lies outside it', () => {
    const radius = 250;
    const big: Feature[] = [
      {
        kind: 'building',
        ring: closedSquare(centre.lat - 0.01, centre.lon - 0.01, 0.02).slice(0, -1),
        height: 20,
      },
    ];
    const [building] = project(big, centre, radius);
    expect(building).toBeDefined();
    for (const [x, z] of building!.rings) {
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(radius * 0.97 + 1e-6);
    }
  });

  it('cuts a road that crosses the circle to its width, so it ends at the edge', () => {
    const radius = 250;
    const road: Feature[] = [
      {
        kind: 'road',
        ring: [
          { lat: centre.lat, lon: centre.lon - 0.02 },
          { lat: centre.lat, lon: centre.lon + 0.02 },
        ],
        height: 0,
        width: 14,
      },
    ];
    const pieces = project(road, centre, radius);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.kind).toBe('road');
    expect(pieces[0]!.width).toBe(14);
    for (const [x, z] of pieces[0]!.rings) {
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(radius * 0.97 + 1e-6);
    }
    // The cut ends are on the circle, not at the original far-away points.
    const [a, b] = pieces[0]!.rings;
    expect(Math.abs(a![0] - b![0])).toBeGreaterThan(400);
  });

  it('drops features that lie outside the circle', () => {
    const far: Feature[] = [
      { kind: 'park', ring: closedSquare(centre.lat + 0.05, centre.lon, 0.001).slice(0, -1), height: 0 },
    ];
    expect(project(far, centre, 250)).toEqual([]);
  });
});

describe('fetchArea', () => {
  it('reads buildings and parks, drops the repeated closing point, and takes the height from the tags', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        elements: [
          { type: 'way', tags: { building: 'yes', height: '30' }, geometry: closedSquare(centre.lat, centre.lon, 0.0002) },
          { type: 'way', tags: { building: 'yes', 'building:levels': '4' }, geometry: closedSquare(centre.lat, centre.lon, 0.0002) },
          { type: 'way', tags: { building: 'yes' }, geometry: closedSquare(centre.lat, centre.lon, 0.0002) },
          { type: 'way', tags: { leisure: 'park' }, geometry: closedSquare(centre.lat, centre.lon, 0.0002) },
          { type: 'way', tags: { building: 'yes' }, geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }] },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const features = await fetchArea(centre, 250);
    expect(features.map((f) => [f.kind, f.height])).toEqual([
      ['building', 30],
      ['building', 12.8],
      ['building', 9],
      ['park', 0],
    ]);
    expect(features[0]!.ring).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the centre line of a road and takes its width from the type', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          elements: [
            {
              type: 'way',
              tags: { highway: 'primary' },
              geometry: [
                { lat: centre.lat, lon: centre.lon },
                { lat: centre.lat + 0.0005, lon: centre.lon + 0.0005 },
              ],
            },
          ],
        }),
      ),
    );
    const [road] = await fetchArea(centre, 250);
    expect(road?.kind).toBe('road');
    expect(road?.width).toBe(14);
    expect(road?.ring).toHaveLength(2);
  });

  it('falls back to the next Overpass mirror when one fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('nope', { status: 406 }))
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchArea(centre, 250)).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('throws when every mirror fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 504 })));
    await expect(fetchArea(centre, 250)).rejects.toThrow('servers are busy');
  });

  it('treats an HTML error page sent with status 200 as a failed mirror, not a crash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<?xml version="1.0"?><html>busy</html>', { status: 200 })));
    await expect(fetchArea(centre, 250)).rejects.toThrow('answered with an error page');
  });
});
