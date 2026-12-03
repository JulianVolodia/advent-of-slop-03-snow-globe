import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Projected } from './geo';

// Scene units: the glass dome has radius 1 and is centred on the origin.
const GROUND_Y = -0.85;
const GROUND_RADIUS = 0.45;
const SNOW_COUNT = 1400;
// Buildings are drawn taller than life so they read at this size. The floor sits at GROUND_Y = -0.85,
// so the highest roof is at -0.85 + 1.3 = 0.45, still under the glass (at least 0.89 high on this radius).
const VERTICAL = 7;
const MAX_HEIGHT = 1.3;
const WALLS = ['#e8d8c4', '#d9c7b0', '#c9d6df', '#f1e7d0', '#b9c4cc', '#e3b8a4', '#d7e3c8'];

export class SnowGlobe {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  private readonly controls: OrbitControls;
  private readonly city = new THREE.Group();
  private readonly snowGeometry = new THREE.BufferGeometry();
  private readonly velocity = new Float32Array(SNOW_COUNT * 3);
  private readonly phase = new Float32Array(SNOW_COUNT);
  private time = 0;
  private last = performance.now();

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);

    this.camera.position.set(0, 0.6, 3.2);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, -0.15, 0);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 6;
    this.controls.update();

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(1.5, 3, 2);
    this.scene.add(sun);

    this.scene.add(this.makeBase(), this.makeFloor(), this.makeGlass(), this.city, this.makeSnow());

    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('dblclick', () => this.shake());
    this.resize();
    requestAnimationFrame(this.frame);
  }

  // Shake the globe: every flake gets a random push, then falls again.
  shake(): void {
    for (let i = 0; i < SNOW_COUNT; i++) {
      const j = i * 3;
      this.velocity[j] = (Math.random() - 0.5) * 2.4;
      this.velocity[j + 1] = (Math.random() - 0.5) * 2.4;
      this.velocity[j + 2] = (Math.random() - 0.5) * 2.4;
    }
  }

  // Replace the city with the features, given in metres around the centre of the globe.
  setCity(features: Projected[], radius: number): void {
    this.city.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    });
    this.city.clear();

    const k = GROUND_RADIUS / radius;
    const buildings: THREE.BufferGeometry[] = [];
    const parks: THREE.BufferGeometry[] = [];
    const water: THREE.BufferGeometry[] = [];

    features.forEach((feature, index) => {
      const shape = new THREE.Shape(feature.rings.map(([x, z]) => new THREE.Vector2(x * k, -z * k)));
      if (feature.kind === 'building') {
        const height = Math.min(feature.height * k * VERTICAL, MAX_HEIGHT);
        const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
        geometry.rotateX(-Math.PI / 2);
        geometry.translate(0, GROUND_Y, 0);
        paintBuilding(geometry, WALLS[index % WALLS.length]!);
        buildings.push(geometry);
      } else {
        const geometry = new THREE.ShapeGeometry(shape);
        geometry.rotateX(-Math.PI / 2);
        geometry.translate(0, GROUND_Y + (feature.kind === 'water' ? 0.006 : 0.004), 0);
        (feature.kind === 'water' ? water : parks).push(geometry);
      }
    });

    const addMesh = (geometries: THREE.BufferGeometry[], material: THREE.Material): void => {
      const merged = geometries.length > 0 ? mergeGeometries(geometries, false) : null;
      if (merged) this.city.add(new THREE.Mesh(merged, material));
    };
    addMesh(buildings, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    addMesh(parks, new THREE.MeshStandardMaterial({ color: '#a9c79a', roughness: 1 }));
    addMesh(water, new THREE.MeshStandardMaterial({ color: '#7fb3d5', roughness: 0.3, metalness: 0.1 }));
  }

  private makeBase(): THREE.Mesh {
    const geometry = new THREE.CylinderGeometry(1.08, 1.15, 0.3, 96);
    geometry.translate(0, -1.1, 0);
    return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#6b4423', roughness: 0.7 }));
  }

  private makeFloor(): THREE.Mesh {
    const geometry = new THREE.CircleGeometry(GROUND_RADIUS, 96);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, GROUND_Y, 0);
    return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#f4f8ff', roughness: 1 }));
  }

  private makeGlass(): THREE.Mesh {
    const material = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.05,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    return new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), material);
  }

  private makeSnow(): THREE.Points {
    const positions = new Float32Array(SNOW_COUNT * 3);
    for (let i = 0; i < SNOW_COUNT; i++) {
      this.phase[i] = Math.random() * Math.PI * 2;
      this.respawn(positions, i * 3, true);
    }
    this.snowGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.028,
      map: softDot(),
      transparent: true,
      alphaTest: 0.01,
      depthWrite: false,
    });
    return new THREE.Points(this.snowGeometry, material);
  }

  private respawn(arr: Float32Array, j: number, anywhere: boolean): void {
    if (anywhere) {
      let x = 0;
      let y = 0;
      let z = 0;
      do {
        x = Math.random() * 2 - 1;
        y = Math.random() * 2 - 1;
        z = Math.random() * 2 - 1;
      } while (x * x + y * y + z * z > 0.7 || y < GROUND_Y + 0.05);
      arr[j] = x;
      arr[j + 1] = y;
      arr[j + 2] = z;
    } else {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * 0.55;
      arr[j] = r * Math.cos(angle);
      arr[j + 1] = 0.5 + Math.random() * 0.12;
      arr[j + 2] = r * Math.sin(angle);
    }
    this.velocity[j] = 0;
    this.velocity[j + 1] = 0;
    this.velocity[j + 2] = 0;
  }

  private updateSnow(dt: number): void {
    const attribute = this.snowGeometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attribute.array as Float32Array;
    const damp = Math.exp(-dt * 3);
    for (let i = 0; i < SNOW_COUNT; i++) {
      const j = i * 3;
      const phase = this.phase[i]!;
      arr[j]! += (this.velocity[j]! + Math.sin(this.time * 0.8 + phase) * 0.04) * dt;
      arr[j + 1]! += (this.velocity[j + 1]! - (0.08 + (phase % 1) * 0.05)) * dt;
      arr[j + 2]! += (this.velocity[j + 2]! + Math.cos(this.time * 0.7 + phase) * 0.04) * dt;
      this.velocity[j] = this.velocity[j]! * damp;
      this.velocity[j + 1] = this.velocity[j + 1]! * damp;
      this.velocity[j + 2] = this.velocity[j + 2]! * damp;

      const x = arr[j]!;
      const y = arr[j + 1]!;
      const z = arr[j + 2]!;
      if (y < GROUND_Y || x * x + y * y + z * z > 0.81) this.respawn(arr, j, false);
    }
    attribute.needsUpdate = true;
  }

  private resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private frame = (now: number): void => {
    const dt = Math.min((now - this.last) / 1000, 0.05);
    this.last = now;
    this.time += dt;
    this.updateSnow(dt);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.frame);
  };
}

// Vertex colours: roofs (faces pointing up) stay white like snow, walls take the building's colour.
function paintBuilding(geometry: THREE.BufferGeometry, wall: string): void {
  const normal = geometry.getAttribute('normal');
  const count = normal.count;
  const color = new THREE.Color(wall);
  const colors = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) {
    const c = Math.abs(normal.getY(v)) > 0.5 ? new THREE.Color('#ffffff') : color;
    colors[v * 3] = c.r;
    colors[v * 3 + 1] = c.g;
    colors[v * 3 + 2] = c.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function softDot(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.5, 'rgba(255,255,255,0.8)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(canvas);
}
