import { expect, test, type Page } from '@playwright/test';

const CENTRE = { lat: 52.2297, lon: 21.0122 };

// Overpass `out geom` answer: three buildings and a park, all within the 250 m default radius.
function overpassFixture() {
  const box = (dLat: number, dLon: number, size: number) => {
    const lat = CENTRE.lat + dLat;
    const lon = CENTRE.lon + dLon;
    return [
      { lat, lon },
      { lat, lon: lon + size },
      { lat: lat + size, lon: lon + size },
      { lat: lat + size, lon },
      { lat, lon },
    ];
  };
  return {
    elements: [
      { type: 'way', id: 1, tags: { building: 'yes', height: '30' }, geometry: box(0.0003, 0.0003, 0.0002) },
      { type: 'way', id: 2, tags: { building: 'yes', 'building:levels': '4' }, geometry: box(-0.0005, 0.0004, 0.0002) },
      { type: 'way', id: 3, tags: { building: 'yes' }, geometry: box(0.0004, -0.0006, 0.0002) },
      { type: 'way', id: 4, tags: { leisure: 'park' }, geometry: box(-0.001, -0.001, 0.0008) },
    ],
  };
}

// Opens the page with the outside services replaced: no map tiles, a fixed Overpass answer.
async function open(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (err) => errors.push(err.message));
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort());
  await page.route('**/interpreter', (route) => route.fulfill({ json: overpassFixture() }));
  await page.goto('/');
  await expect(page.locator('#globe')).toBeVisible();
}

test.describe('page', () => {
  test('has the right title and the Advent badge for day 3', async ({ page }) => {
    await page.route('https://tile.openstreetmap.org/**', (route) => route.abort());
    await page.goto('/');
    await expect(page).toHaveTitle('Snow globe of anywhere, Advent of AI Slop');
    const badge = page.locator('advent-badge');
    await expect(badge.locator('a').first()).toHaveText('Advent of AI Slop');
    await expect(badge.locator('a').last()).toHaveText('[Day 3] Snow globe');
    await expect(badge.locator('a').last()).toHaveAttribute('href', 'https://advent-of-slop.quesma.com/day/3/');
  });

  test('renders the map and the globe without page errors', async ({ page }) => {
    const errors: string[] = [];
    await open(page, errors);
    await expect(page.locator('#map.leaflet-container')).toBeVisible();
    await expect(page.locator('#globe')).toBeVisible();
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);
  });

  test('starts with nothing picked and the build button off', async ({ page }) => {
    await open(page, []);
    await expect(page.locator('#make')).toBeDisabled();
    await expect(page.locator('#status')).toHaveText('Click the map to pick a place.');
    await expect(page.locator('#radius')).toHaveValue('250');
    await expect(page.locator('#radius-out')).toHaveText('250 m');
  });
});

test.describe('map', () => {
  test('clicking the map picks a place and enables the build button', async ({ page }) => {
    await open(page, []);
    await page.locator('#map').click();
    await expect(page.locator('#make')).toBeEnabled();
    await expect(page.locator('#status')).toHaveText('Place picked. Set the radius, then make the snow globe.');
    await expect(page.locator('#map path.leaflet-interactive').first()).toBeVisible();
  });

  test('the radius slider changes the label', async ({ page }) => {
    await open(page, []);
    await page.locator('#radius').evaluate((el) => {
      const input = el as HTMLInputElement;
      input.value = '400';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#radius-out')).toHaveText('400 m');
  });

  test('search lists places and picking one sets the place', async ({ page }) => {
    await open(page, []);
    await page.route('https://nominatim.openstreetmap.org/**', (route) =>
      route.fulfill({
        json: [{ display_name: 'Rynek Główny, Kraków, Polska', lat: '50.0617', lon: '19.9373' }],
      }),
    );
    await page.locator('#query').fill('Rynek Główny');
    await page.locator('#search button').click();
    const result = page.locator('#results button');
    await expect(result).toHaveText('Rynek Główny, Kraków, Polska');
    await result.click();
    await expect(page.locator('#make')).toBeEnabled();
    await expect(page.locator('#results button')).toHaveCount(0);
  });
});

test.describe('snow globe', () => {
  test('making the globe reads the buildings and says how many', async ({ page }) => {
    const errors: string[] = [];
    await open(page, errors);
    await page.locator('#map').click();
    await page.locator('#make').click();
    await expect(page.locator('#status')).toContainText('Snow globe ready: 3 buildings');
    await expect(page.locator('#make')).toBeEnabled();
    await page.locator('#shake').click();
    await page.locator('#globe').dblclick();
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
  });

  test('when every Overpass mirror fails, the status says so and the button comes back', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.route('https://tile.openstreetmap.org/**', (route) => route.abort());
    await page.route('**/interpreter', (route) => route.fulfill({ status: 504, body: 'gateway timeout' }));
    await page.goto('/');
    await page.locator('#map').click();
    await page.locator('#make').click();
    await expect(page.locator('#status')).toContainText('OpenStreetMap data is not available');
    await expect(page.locator('#make')).toBeEnabled();
    expect(errors).toEqual([]);
  });
});
