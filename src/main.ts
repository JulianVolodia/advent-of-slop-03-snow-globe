import 'leaflet/dist/leaflet.css';
import * as L from 'leaflet';
import { fetchArea, project, searchPlaces, type LatLon, type Place } from './geo';
import { SnowGlobe } from './globe';

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing #${id} in index.html`);
  return found as T;
}

const statusLine = el<HTMLParagraphElement>('status');
const makeButton = el<HTMLButtonElement>('make');
const radiusInput = el<HTMLInputElement>('radius');
const radiusOutput = el<HTMLOutputElement>('radius-out');
const resultList = el<HTMLUListElement>('results');

const map = L.map(el('map')).setView([52.2297, 21.0122], 15);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const area = L.circle([0, 0], { radius: 250, color: '#2b6cb0', weight: 2, fillOpacity: 0.12 });
let picked: LatLon | null = null;

const globe = new SnowGlobe(el<HTMLCanvasElement>('globe'));
globe.setCity([], 250);

function radius(): number {
  return Number(radiusInput.value);
}

function pick(point: LatLon): void {
  picked = point;
  area.setLatLng([point.lat, point.lon]).setRadius(radius());
  if (!map.hasLayer(area)) area.addTo(map);
  makeButton.disabled = false;
  statusLine.textContent = 'Place picked. Set the radius, then make the snow globe.';
}

map.on('click', (event: L.LeafletMouseEvent) => pick({ lat: event.latlng.lat, lon: event.latlng.lng }));

radiusInput.addEventListener('input', () => {
  radiusOutput.textContent = `${radius()} m`;
  area.setRadius(radius());
});

el<HTMLFormElement>('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = el<HTMLInputElement>('query').value.trim();
  if (query === '') return;
  resultList.replaceChildren();
  statusLine.textContent = 'Searching…';
  try {
    const places = await searchPlaces(query);
    renderResults(places);
    statusLine.textContent = places.length > 0 ? 'Pick one of the results.' : 'Nothing found. Try another name.';
  } catch (error) {
    statusLine.textContent = error instanceof Error ? error.message : 'Search failed.';
  }
});

function renderResults(places: Place[]): void {
  for (const place of places) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = place.name;
    button.addEventListener('click', () => {
      map.setView([place.center.lat, place.center.lon], 16);
      pick(place.center);
      resultList.replaceChildren();
    });
    item.append(button);
    resultList.append(item);
  }
}

makeButton.addEventListener('click', async () => {
  if (picked === null) return;
  const center = picked;
  const size = radius();
  makeButton.disabled = true;
  statusLine.textContent = 'Loading buildings and parks from OpenStreetMap…';
  try {
    const features = await fetchArea(center, size);
    const projected = project(features, center, size);
    globe.setCity(projected, size);
    const buildings = projected.filter((f) => f.kind === 'building').length;
    statusLine.textContent = `Snow globe ready: ${buildings} buildings. Drag to turn it, double-click to shake.`;
  } catch (error) {
    statusLine.textContent = error instanceof Error ? error.message : 'Could not build the snow globe.';
  } finally {
    makeButton.disabled = false;
  }
});

el<HTMLButtonElement>('shake').addEventListener('click', () => globe.shake());
