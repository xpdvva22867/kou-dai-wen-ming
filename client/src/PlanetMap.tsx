import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACTION_LABELS, CITY_TIER_LABELS, CODE_BIOME, ERAS, H, HAZARD_LABELS, W,
  WONDER_LABELS, dipStatusOf, dominantReligionId, relationOf, stageOf,
  type Biome, type Civ, type WorldState,
} from "../../server/src/sim";

export type MapLayer = "terrain" | "power" | "state" | "city" | "density"
  | "era" | "diplomacy" | "trade" | "culture"
  | "religion" | "language" | "education" | "academia" | "wonders"
  | "ruins" | "history"
  | "empire" | "military" | "transport" | "searoutes" | "ports"
  | "known" | "overseas" | "influence" | "globalecon";
const LAYERS: [MapLayer, string][] = [
  ["terrain", "地形"], ["power", "势力"], ["state", "国家"], ["city", "城市"],
  ["density", "人口"], ["era", "时代"], ["diplomacy", "外交"],
  ["trade", "贸易"], ["culture", "文化"], ["religion", "宗教"],
  ["language", "语言"], ["education", "教育"], ["academia", "学术"],
  ["wonders", "奇观"], ["ruins", "遗迹"], ["history", "历史势力"],
  ["empire", "帝国行省"], ["military", "军事"], ["transport", "陆地交通"],
  ["searoutes", "海洋航线"], ["ports", "港口船队"], ["known", "已知世界"],
  ["overseas", "海外聚落"], ["influence", "国家影响力"],
  ["globalecon", "全球经济"],
];
const ERA_COLORS = ["#8a7a5c", "#7bc96f", "#e0a100", "#9aa7b8", "#d64f8a", "#7c5cd6", "#f2c14e", "#3fe0c5"];
const WONDER_ICONS: Record<string, string> = {
  temple: "⛩", tomb: "⚰", palace: "🏯", library: "📚", statue: "🗿",
  observatory: "🔭", wall: "🧱", monument: "🗼", irrigation: "🌊",
};
function decodeRle(rle: string): number[] {
  const out: number[] = [];
  for (const part of rle.split(",")) {
    const [id, count] = part.split(":").map(Number);
    for (let i = 0; i < (count ?? 0); i++) out.push(id ?? 0);
  }
  return out;
}
/** Decode a civilization's known-world bitset (server geography format). */
const B64CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeKnownBits(encoded: string | undefined): Uint8Array {
  const out = new Uint8Array(Math.ceil(W * H / 8));
  if (!encoded) return out;
  let acc = 0, bits = 0, idx = 0;
  for (const ch of encoded) {
    if (ch === "=") break;
    const v = B64CHARS.indexOf(ch);
    if (v < 0) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (idx < out.length) out[idx++] = (acc >> bits) & 255;
    }
  }
  return out;
}
const CULTURE_PALETTE = ["#e4572e", "#2ea86b", "#7c5cd6", "#e0a100", "#2e9be4",
  "#d64f8a", "#4fc3a1", "#b5651d", "#5b8def", "#a3c614", "#c65df0", "#3fb8af"];
export const cultureColor = (cultureId: number) =>
  CULTURE_PALETTE[Math.abs(cultureId) % CULTURE_PALETTE.length] as string;

// Miniature low-poly planet renderer (Universim / Deisim / Islanders homage).
// The rectangular world wraps the FULL sphere (360° of longitude, pole to
// pole) and the globe is a free trackball: drag in any direction to rotate
// without limits — around the back, over either pole — with inertia on
// release. Wheel / pinch zooms, click picks a tile. Terrain is drawn as
// faceted low-poly triangles with radial relief, a moving day/night
// terminator, rivers, roads, farm patchwork, forests and era-appropriate
// miniature buildings with lit windows on the night side.
// This is purely visual: simulation state and saves are untouched.

const LON_RANGE = Math.PI * 2; // the world spans the full 360° of longitude
const LAT_RANGE = Math.PI; // ... and pole to pole

// ---- quaternion trackball (unbounded rotation in every direction) ----
type Quat = [number, number, number, number]; // x, y, z, w
const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qAxis = (ax: number, ay: number, az: number, angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [ax * s, ay * s, az * s, Math.cos(angle / 2)];
};
const qNorm = (q: Quat): Quat => {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
/** Orientation that brings (lon, lat) to the centre of the disc, north up. */
const qForLonLat = (lon: number, lat: number): Quat =>
  qMul(qAxis(1, 0, 0, lat), qAxis(0, 1, 0, -lon));
const qSlerp = (a: Quat, b: Quat, t: number): Quat => {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb: Quat = dot < 0 ? [-b[0], -b[1], -b[2], -b[3]] : b;
  dot = Math.abs(dot);
  if (dot > 0.9995) {
    return qNorm([
      a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t,
      a[2] + (bb[2] - a[2]) * t, a[3] + (bb[3] - a[3]) * t,
    ]);
  }
  const theta = Math.acos(Math.min(1, dot));
  const s = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / s, wb = Math.sin(t * theta) / s;
  return [
    a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb,
    a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb,
  ];
};
/** Row-major 3x3 rotation matrix for a quaternion. */
const qMatrix = (q: Quat): number[] => {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
};

const BIOME_COLOR: Record<Biome, string> = {
  deep: "#17457f", sea: "#1e86ad", beach: "#f0d894", grass: "#67b34f",
  forest: "#2e7d44", desert: "#e3ba68", hill: "#8aa653", mountain: "#7d7168",
  snow: "#eef4fa", swamp: "#4f9273",
};

function hash2(x: number, y: number, salt = 0): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(salt + 1, 974634211);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const rgbCache = new Map<string, [number, number, number]>();
function hexRgb(hex: string): [number, number, number] {
  let v = rgbCache.get(hex);
  if (!v) {
    v = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    rgbCache.set(hex, v);
  }
  return v;
}

/** Shade a biome colour by facet brightness, night-side purple and rim light. */
function shade(hex: string, bright: number, night: number, rim: number): string {
  const [r, g, b] = hexRgb(hex);
  const mix = (c: number, target: number, t: number) => c + (target - c) * t;
  let rr = r * bright, gg = g * bright, bb = b * bright;
  const nt = night * 0.58;
  rr = mix(rr, 26, nt); gg = mix(gg, 30, nt); bb = mix(bb, 82, nt);
  const rt = rim * 0.22;
  rr = mix(rr, 110, rt); gg = mix(gg, 225, rt); bb = mix(bb, 215, rt);
  return `rgb(${Math.round(Math.min(255, rr))},${Math.round(Math.min(255, gg))},${Math.round(Math.min(255, bb))})`;
}

/** Blend two hex colours (used to soften the longitude seam and ice caps). */
function mixHex(a: string, b: string, t: number): string {
  const ca = hexRgb(a), cb = hexRgb(b);
  const c = ca.map((v, i) => Math.round(v + ((cb[i] as number) - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

interface Derived {
  cornerLift: Float32Array;
  rivers: { x: number; y: number }[][];
  farms: Set<number>;
  trees: { x: number; y: number; s: number }[];
}

function derive(state: WorldState): Derived {
  // radial relief per grid corner (averaged from neighbouring tiles)
  const cornerLift = new Float32Array((W + 1) * (H + 1));
  for (let gy = 0; gy <= H; gy++) for (let gx = 0; gx <= W; gx++) {
    let sum = 0, n = 0;
    for (const [tx0, ty] of [[gx - 1, gy - 1], [gx, gy - 1], [gx - 1, gy], [gx, gy]] as const) {
      const tx = ((tx0 % W) + W) % W; // longitude wraps: east edge meets west
      if (ty >= 0 && ty < H) { sum += state.elev[ty * W + tx] ?? 0.4; n++; }
    }
    const e = n ? sum / n : 0.4;
    cornerLift[gy * (W + 1) + gx] = Math.max(0, e - 0.42) * 0.085;
  }

  const biomeAt = (x: number, y: number): Biome =>
    x < 0 || y < 0 || x >= W || y >= H ? "deep" : (CODE_BIOME[state.biomes[y * W + x] ?? "D"] ?? "deep");
  const elevAt = (x: number, y: number) => state.elev[y * W + x] ?? 0.4;

  // rivers: greedy downhill flow from high ground to the sea (visual only)
  const candidates: { x: number; y: number; e: number }[] = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const b = biomeAt(x, y);
    if (b !== "deep" && b !== "sea" && elevAt(x, y) > 0.66) candidates.push({ x, y, e: elevAt(x, y) });
  }
  candidates.sort((a, b) => b.e - a.e);
  const rivers: { x: number; y: number }[][] = [];
  const riverTiles = new Set<number>();
  const starts: { x: number; y: number }[] = [];
  for (const cand of candidates) {
    if (rivers.length >= 8) break;
    if (starts.some((s) => Math.hypot(s.x - cand.x, s.y - cand.y) < 13)) continue;
    if (riverTiles.has(cand.y * W + cand.x)) continue;
    starts.push(cand);
    const path = [{ x: cand.x, y: cand.y }];
    const visited = new Set<number>([cand.y * W + cand.x]);
    let cx = cand.x, cy = cand.y;
    for (let step = 0; step < 90; step++) {
      let best: { x: number; y: number; e: number } | null = null;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || visited.has(ny * W + nx)) continue;
        let e = elevAt(nx, ny) + hash2(nx, ny, 7) * 0.012;
        // avoid the river hugging / looping back alongside itself
        for (let ay = -1; ay <= 1; ay++) for (let ax = -1; ax <= 1; ax++) {
          const px2 = nx + ax, py2 = ny + ay;
          if ((px2 !== cx || py2 !== cy) && visited.has(py2 * W + px2)) e += 0.045;
        }
        if (!best || e < best.e) best = { x: nx, y: ny, e };
      }
      if (!best) break;
      path.push({ x: best.x, y: best.y });
      visited.add(best.y * W + best.x);
      const b = biomeAt(best.x, best.y);
      if (b === "sea" || b === "deep" || b === "beach") break;
      if (riverTiles.has(best.y * W + best.x)) break;
      if (best.e > elevAt(cx, cy) + 0.09) break;
      cx = best.x; cy = best.y;
    }
    if (path.length >= 7) {
      rivers.push(path);
      for (const p of path) riverTiles.add(p.y * W + p.x);
    }
  }

  // farm patchwork around agricultural cities + forest trees
  const farms = new Set<number>();
  for (const civ of state.civs) {
    const farming = (civ.eraIdx ?? 0) >= 1 || (state.tribes ?? []).some(
      (t) => t.civId === civ.id && t.alive && (t.techs.agriculture?.m ?? 0) >= 22 && t.buildings.farms > 0);
    if (!civ.alive || !farming) continue;
    for (const city of civ.cities) {
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const x = city.x + dx, y = city.y + dy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        if (Math.hypot(dx, dy) > 3.1 || (dx === 0 && dy === 0)) continue;
        if (biomeAt(x, y) === "grass" && hash2(x, y, 21) < 0.8) farms.add(y * W + x);
      }
    }
  }
  const trees: Derived["trees"] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const b = biomeAt(x, y);
    const h = hash2(x, y, 33);
    if ((b === "forest" && h < 0.62) || (b === "grass" && h < 0.05) || (b === "swamp" && h < 0.3)) {
      trees.push({ x: x + 0.25 + hash2(x, y, 34) * 0.5, y: y + 0.3 + hash2(x, y, 35) * 0.45, s: 0.75 + hash2(x, y, 36) * 0.6 });
    }
  }
  return { cornerLift, rivers, farms, trees };
}

export interface FocusTarget { x: number; y: number; nonce: number }

export function PlanetMap({ state, selectedCivId, tile, onSelect, focus,
  selectedResidentId, selectedTribeId, onSelectResident, onSelectTribe }: {
  state: WorldState;
  selectedCivId: number | null;
  tile: { x: number; y: number } | null;
  onSelect: (x: number, y: number) => void;
  focus: FocusTarget | null;
  selectedResidentId: number | null;
  selectedTribeId: number | null;
  onSelectResident: (id: number) => void;
  onSelectTribe: (id: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const autoRef = useRef(false);
  autoRef.current = autoRotate;
  const [layer, setLayer] = useState<MapLayer>("terrain");
  const layerRef = useRef<MapLayer>("terrain");
  layerRef.current = layer;
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const histRef = useRef<{ idx: number | null; cacheYear: number; owners: number[] }>(
    { idx: null, cacheYear: -1, owners: [] });
  histRef.current.idx = histIdx;

  const derived = useMemo(() => derive(state), [state]);
  const stateRef = useRef(state);
  stateRef.current = state;
  const derivedRef = useRef(derived);
  derivedRef.current = derived;
  const selRef = useRef({ selectedCivId, tile, selectedResidentId, selectedTribeId });
  selRef.current = { selectedCivId, tile, selectedResidentId, selectedTribeId };
  // screen positions from the last frame, for click picking
  const pickRef = useRef<{ residents: { id: number; x: number; y: number }[];
    tribes: { id: number; x: number; y: number }[] }>({ residents: [], tribes: [] });

  const viewRef = useRef<{ q: Quat; zoom: number; ready: boolean; worldKey: string }>(
    { q: [0, 0, 0, 1], zoom: 1, ready: false, worldKey: "" });
  const targetRef = useRef<{ q: Quat; zoom: number } | null>(null);
  // spin inertia after a flick: angular velocity around screen x / y (rad/s)
  const velRef = useRef({ vx: 0, vy: 0 });
  const sizeRef = useRef({ w: 300, h: 300, fitR: 140 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ moved: number; pinch: number; lastT: number } | null>(null);

  const lonLatOf = (tx: number, ty: number) => ({
    lon: (tx / W - 0.5) * LON_RANGE,
    lat: (0.5 - ty / H) * LAT_RANGE,
  });

  const homeView = (s: WorldState): { q: Quat; zoom: number } => {
    const alive = s.civs.filter((c) => c.alive);
    if (!alive.length) return { q: qForLonLat(0, 0.12), zoom: 1 };
    // average direction on the sphere (wrap-safe across the seam)
    let ax = 0, ay = 0, az = 0;
    for (const c of alive) {
      const { lon, lat } = lonLatOf(c.x + 0.5, c.y + 0.5);
      ax += Math.cos(lat) * Math.sin(lon);
      ay += Math.sin(lat);
      az += Math.cos(lat) * Math.cos(lon);
    }
    const len = Math.hypot(ax, ay, az) || 1;
    const lat = Math.asin(Math.max(-1, Math.min(1, ay / len)));
    const lon = Math.atan2(ax / len, az / len);
    // keep the opening view off the poles (free rotation can still go there)
    const homeLat = Math.max(-0.5, Math.min(0.5, lat));
    return { q: qForLonLat(lon, homeLat), zoom: 0.92 };
  };

  // focus requests from panels (locate a city / civilization): swing the
  // globe the short way round so the target faces the viewer, north up.
  const lastFocus = useRef(0);
  useEffect(() => {
    if (!focus || focus.nonce === lastFocus.current) return;
    lastFocus.current = focus.nonce;
    const { lon, lat } = lonLatOf(focus.x + 0.5, focus.y + 0.5);
    velRef.current = { vx: 0, vy: 0 };
    targetRef.current = {
      q: qForLonLat(lon, lat),
      zoom: Math.max(viewRef.current.zoom, 1.7),
    };
  }, [focus]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let lastDraw = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      sizeRef.current = { w: rect.width, h: rect.height, fitR: Math.min(rect.width, rect.height) * 0.465 };
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) return; // no drawing while the page is hidden
      if (now - lastDraw < 33) return; // ~30fps is plenty and kind to phones
      const dt = Math.min(0.1, (now - lastDraw) / 1000 || 0.033);
      lastDraw = now;
      const s = stateRef.current;
      const d = derivedRef.current;
      const v = viewRef.current;
      const { w, h, fitR } = sizeRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      const worldKey = `${s.name}|${s.seed}`;
      if (!v.ready || v.worldKey !== worldKey) {
        const home = homeView(s);
        v.q = home.q; v.zoom = home.zoom;
        v.ready = true; v.worldKey = worldKey;
        targetRef.current = null;
        velRef.current = { vx: 0, vy: 0 };
      }
      if (targetRef.current) {
        const t = targetRef.current;
        v.q = qSlerp(v.q, t.q, 0.13);
        v.zoom += (t.zoom - v.zoom) * 0.13;
        const dot = Math.abs(v.q[0] * t.q[0] + v.q[1] * t.q[1] + v.q[2] * t.q[2] + v.q[3] * t.q[3]);
        if (dot > 0.99995 && Math.abs(t.zoom - v.zoom) < 0.005) targetRef.current = null;
      } else if (pointers.current.size === 0) {
        // flick inertia: keep spinning, easing out
        const vel = velRef.current;
        const speed = Math.hypot(vel.vx, vel.vy);
        if (speed > 0.02) {
          const angle = speed * dt;
          v.q = qNorm(qMul(qAxis(vel.vx / speed, vel.vy / speed, 0, angle), v.q));
          const decay = Math.exp(-dt * 1.9);
          vel.vx *= decay; vel.vy *= decay;
        }
        if (autoRef.current) {
          // spin around the planet's own axis, forever, full 360°
          v.q = qNorm(qMul(v.q, qAxis(0, 1, 0, dt * 0.07)));
        }
      }

      const R = fitR * v.zoom;
      const cx = w / 2, cy = h * 0.5;
      const m = qMatrix(v.q);
      const m00 = m[0] as number, m01 = m[1] as number, m02 = m[2] as number;
      const m10 = m[3] as number, m11 = m[4] as number, m12 = m[5] as number;
      const m20 = m[6] as number, m21 = m[7] as number, m22 = m[8] as number;

      // sun direction (rotates slowly -> moving terminator)
      const sunA = (now / 65000) * Math.PI * 2 + 2.4;
      let sunX = Math.cos(sunA) * 0.92, sunY = 0.42, sunZ = Math.sin(sunA) * 0.78;
      const sunLen = Math.hypot(sunX, sunY, sunZ);
      sunX /= sunLen; sunY /= sunLen; sunZ /= sunLen;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // ---- space backdrop: purple-blue night, nebula, stars ----
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, "#070818"); bg.addColorStop(0.55, "#141038"); bg.addColorStop(1, "#1e1445");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      for (const [nx, ny, nr, col] of [
        [0.16, 0.2, 0.42, "rgba(124,92,214,0.20)"],
        [0.86, 0.78, 0.46, "rgba(46,155,228,0.16)"],
        [0.78, 0.14, 0.3, "rgba(214,79,138,0.12)"],
      ] as const) {
        const g = ctx.createRadialGradient(w * nx, h * ny, 0, w * nx, h * ny, Math.max(w, h) * nr);
        g.addColorStop(0, col); g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      for (let i = 0; i < 150; i++) {
        const sx = hash2(i, 3, 91) * w, sy = hash2(i, 5, 92) * h;
        const tw = 0.35 + 0.65 * Math.abs(Math.sin(now / 1400 + i * 1.7));
        ctx.fillStyle = `rgba(230,238,255,${0.25 + tw * 0.6})`;
        const r = hash2(i, 7, 93) < 0.12 ? 1.7 : 1;
        ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
      }
      // a small distant moon
      const moonX = w * 0.88, moonY = h * 0.13;
      ctx.fillStyle = "#cfd8f2";
      ctx.beginPath(); ctx.arc(moonX, moonY, Math.max(7, fitR * 0.045), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(20,16,56,0.85)";
      ctx.beginPath(); ctx.arc(moonX - fitR * 0.02, moonY - fitR * 0.012, Math.max(6, fitR * 0.04), 0, Math.PI * 2); ctx.fill();

      // ---- atmosphere glow + ocean base disc ----
      const glow = ctx.createRadialGradient(cx, cy, R * 0.92, cx, cy, R * 1.22);
      glow.addColorStop(0, "rgba(94,234,212,0.34)");
      glow.addColorStop(0.45, "rgba(124,92,214,0.20)");
      glow.addColorStop(1, "rgba(124,92,214,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.22, 0, Math.PI * 2); ctx.fill();

      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
      const ocean = ctx.createRadialGradient(
        cx + sunX * R * 0.55, cy - sunY * R * 0.55, R * 0.1, cx, cy, R * 1.05);
      ocean.addColorStop(0, "#2a9db8"); ocean.addColorStop(0.55, "#1b5f96"); ocean.addColorStop(1, "#12275e");
      ctx.fillStyle = ocean;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

      // ---- project the corner grid (full sphere, trackball orientation) ----
      const colSin = new Float32Array(W + 1), colCos = new Float32Array(W + 1);
      for (let gx = 0; gx <= W; gx++) {
        const lon = (gx / W - 0.5) * LON_RANGE;
        colSin[gx] = Math.sin(lon); colCos[gx] = Math.cos(lon);
      }
      const rowSin = new Float32Array(H + 1), rowCos = new Float32Array(H + 1);
      for (let gy = 0; gy <= H; gy++) {
        const lat = (0.5 - gy / H) * LAT_RANGE;
        rowSin[gy] = Math.sin(lat); rowCos[gy] = Math.cos(lat);
      }
      const nCorner = (W + 1) * (H + 1);
      const px = new Float32Array(nCorner), py = new Float32Array(nCorner);
      const ux = new Float32Array(nCorner), uy = new Float32Array(nCorner), uz = new Float32Array(nCorner);
      for (let gy = 0; gy <= H; gy++) for (let gx = 0; gx <= W; gx++) {
        const i = gy * (W + 1) + gx;
        const wx = (rowCos[gy] as number) * (colSin[gx] as number);
        const wy = rowSin[gy] as number;
        const wz = (rowCos[gy] as number) * (colCos[gx] as number);
        const X = m00 * wx + m01 * wy + m02 * wz;
        const Y = m10 * wx + m11 * wy + m12 * wz;
        const Z = m20 * wx + m21 * wy + m22 * wz;
        const rr = R * (1 + (d.cornerLift[i] as number));
        px[i] = cx + rr * X; py[i] = cy - rr * Y;
        ux[i] = X; uy[i] = Y; uz[i] = Z;
      }
      const project = (tx: number, ty: number, lift = 0) => {
        const lon = (tx / W - 0.5) * LON_RANGE;
        const lat = (0.5 - ty / H) * LAT_RANGE;
        const wx = Math.cos(lat) * Math.sin(lon);
        const wy = Math.sin(lat), wz = Math.cos(lat) * Math.cos(lon);
        const X = m00 * wx + m01 * wy + m02 * wz;
        const Y = m10 * wx + m11 * wy + m12 * wz;
        const Z = m20 * wx + m21 * wy + m22 * wz;
        const rr = R * (1 + lift);
        return { x: cx + rr * X, y: cy - rr * Y, z: Z, nx: X, ny: Y, nz: Z };
      };
      const daylightAt = (nx: number, ny: number, nz: number) => {
        const dot = nx * sunX + ny * sunY + nz * sunZ;
        const t = Math.max(0, Math.min(1, (dot + 0.28) / 0.75));
        return t * t * (3 - 2 * t);
      };

      const alive = s.civs.filter((c) => c.alive);
      const season = s.season;
      const tribeMap = new Map((s.tribes ?? []).map((t) => [t.id, t]));
      const civMap = new Map(alive.map((c) => [c.id, c]));
      const nationMap = new Map((s.states ?? []).filter((n) => n.alive)
        .map((n) => [n.id, n]));
      const provinceByTribe = new Map<number, number>();
      for (const p of s.provinces ?? []) {
        if (p.dissolvedYear != null) continue;
        for (const tid of p.tribeIds) provinceByTribe.set(tid, p.id);
      }
      const overseasTribes = new Set((s.overseas ?? [])
        .filter((o) => o.alive).map((o) => o.tribeId));
      // known-world layer: the selected civilization's own map of the
      // world (or the most knowledgeable one) — unknown cells go dark
      const knownCiv = alive.find((c) =>
        c.id === selRef.current.selectedCivId) ??
        [...alive].sort((a, b) =>
          (b.knownCells ?? 0) - (a.knownCells ?? 0))[0];
      const knownBits = layerRef.current === "known"
        ? decodeKnownBits(knownCiv?.knownMap) : null;

      // ---- low-poly terrain facets ----
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i00 = y * (W + 1) + x, i10 = i00 + 1, i01 = i00 + W + 1, i11 = i01 + 1;
        const nz = ((uz[i00] as number) + (uz[i10] as number) + (uz[i01] as number) + (uz[i11] as number)) / 4;
        if (nz < 0.02) continue;
        const nx = ((ux[i00] as number) + (ux[i11] as number)) / 2;
        const ny = ((uy[i00] as number) + (uy[i11] as number)) / 2;
        const day = daylightAt(nx, ny, nz);
        const night = 1 - day;
        const rim = Math.max(0, 1 - nz * 2.6);
        const biome = CODE_BIOME[s.biomes[y * W + x] ?? "D"] ?? "deep";
        let base = BIOME_COLOR[biome];
        if (d.farms.has(y * W + x)) base = (x + y) % 2 === 0 ? "#d9b84f" : "#7fbf4d";
        else if (season === 3 && biome === "grass") base = "#9db98d";
        else if (season === 3 && biome === "forest") base = "#527a5c";
        else if (season === 2 && biome === "forest") base = "#a8742f";
        else if (season === 0 && biome === "grass") base = "#77c25c";
        // soften the longitude seam: blend toward the tile across the wrap
        const seamDist = Math.min(x, W - 1 - x);
        if (seamDist < 6) {
          const otherX = x < W / 2 ? W - 1 : 0;
          const otherBiome = CODE_BIOME[s.biomes[y * W + otherX] ?? "D"] ?? "deep";
          base = mixHex(base, BIOME_COLOR[otherBiome], (6 - seamDist) / 12);
        }
        // polar ice caps (also hides the pole pinch)
        if (y < 3) base = mixHex(base, "#eef4fa", [0.92, 0.68, 0.36][y] as number);
        else if (y > H - 4) base = mixHex(base, "#eef4fa", [0.36, 0.68, 0.92][y - (H - 3)] as number);
        const poleDamp = Math.min(1, Math.min(y, H - 1 - y) / 4);
        const facet = 0.5 + (hash2(x, y, 11) - 0.5) * poleDamp;
        const facetAmp = biome === "deep" || biome === "sea" ? 0.09 : 0.22;
        const bright = (0.42 + 0.72 * day) * (0.92 + facet * facetAmp);
        // two triangles with slightly different facet shading
        ctx.fillStyle = shade(base, bright, night, rim);
        ctx.beginPath();
        ctx.moveTo(px[i00] as number, py[i00] as number);
        ctx.lineTo(px[i10] as number, py[i10] as number);
        ctx.lineTo(px[i01] as number, py[i01] as number);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = shade(base, bright * (0.96 + facet * 0.08), night, rim);
        ctx.beginPath();
        ctx.moveTo(px[i10] as number, py[i10] as number);
        ctx.lineTo(px[i11] as number, py[i11] as number);
        ctx.lineTo(px[i01] as number, py[i01] as number);
        ctx.closePath(); ctx.fill();

        // territory tint: real tribe borders from the simulation's
        // influence grid, coloured by the active map layer
        const layerNow = layerRef.current;
        let ownerId = (s.territoryMap ?? [])[y * W + x] ?? 0;
        if (layerNow === "history" && (s.powerHistory ?? []).length) {
          const snaps = s.powerHistory;
          const idx = histRef.current.idx == null
            ? snaps.length - 1
            : Math.min(histRef.current.idx, snaps.length - 1);
          const snap = snaps[idx];
          if (snap && histRef.current.cacheYear !== snap.year) {
            histRef.current.cacheYear = snap.year;
            histRef.current.owners = decodeRle(snap.rle);
          }
          ownerId = histRef.current.owners[y * W + x] ?? 0;
        }
        if (ownerId && biome !== "deep" && biome !== "sea" && layerNow !== "diplomacy") {
          const ownerTribe = tribeMap.get(ownerId);
          const ownerCiv = ownerTribe ? civMap.get(ownerTribe.civId) : undefined;
          const ownerNation = ownerTribe?.stateId != null
            ? (s.states ?? []).find((n) => n.id === ownerTribe.stateId && n.alive)
            : undefined;
          const heat = (v: number) => v > 62 ? "#e4572e" : v > 42 ? "#f2c14e"
            : v > 24 ? "#3fe0c5" : v > 10 ? "#2e9be4" : "#5a5f8a";
          const tint = layerNow === "culture"
            ? cultureColor(ownerTribe?.cultureId ?? ownerId)
            : layerNow === "religion"
              ? cultureColor(ownerTribe ? (dominantReligionId(ownerTribe) ?? ownerId) : ownerId)
              : layerNow === "language"
                ? cultureColor(ownerTribe?.languageId ?? ownerId)
                : layerNow === "education"
                  ? heat(ownerTribe?.edu?.literacy ?? 0)
                  : layerNow === "academia"
                    ? heat(ownerTribe?.edu?.academia ?? 0)
                    : layerNow === "state" || layerNow === "empire"
                      ? ownerNation?.flag.color ?? "#5a5f8a"
                      : layerNow === "influence"
                        ? heat(ownerNation?.influence ?? ownerNation?.powerScore ?? 0)
                        : layerNow === "overseas"
                          ? overseasTribes.has(ownerId)
                            ? ownerCiv?.color ?? "#f2c14e" : "#5a5f8a"
                          : layerNow === "era"
                            ? ERA_COLORS[ownerCiv?.eraIdx ?? 0] as string
                            : ownerCiv?.color ?? "#888888";
          const alpha = layerNow === "power" || layerNow === "culture" ||
              layerNow === "state" || layerNow === "era" ||
              layerNow === "religion" || layerNow === "language" ||
              layerNow === "empire" || layerNow === "influence" ||
              layerNow === "history" ? "59"
            : layerNow === "education" || layerNow === "academia" ? "4d"
            : layerNow === "overseas"
              ? overseasTribes.has(ownerId) ? "8c" : "0d"
            : layerNow === "trade" || layerNow === "density" || layerNow === "city" ||
              layerNow === "wonders" || layerNow === "ruins" ||
              layerNow === "military" || layerNow === "transport" ||
              layerNow === "searoutes" || layerNow === "ports" ||
              layerNow === "globalecon" || layerNow === "known" ? "14"
            : ownerCiv?.id === selRef.current.selectedCivId ? "2b" : "17";
          ctx.fillStyle = tint + alpha;
          ctx.beginPath();
          ctx.moveTo(px[i00] as number, py[i00] as number);
          ctx.lineTo(px[i10] as number, py[i10] as number);
          ctx.lineTo(px[i11] as number, py[i11] as number);
          ctx.lineTo(px[i01] as number, py[i01] as number);
          ctx.closePath(); ctx.fill();
          // glowing border where this tribe's land ends
          if (y >= 2 && y < H - 2 && layerNow !== "trade") {
            const ownerAt = (nx2: number, ny2: number) => {
              const tid = (s.territoryMap ?? [])[ny2 * W +
                (((nx2 % W) + W) % W)] ?? 0;
              // on the empire layer, borders follow provinces
              return layerNow === "empire"
                ? provinceByTribe.get(tid) ?? tid : tid;
            };
            const myBorderId = layerNow === "empire"
              ? provinceByTribe.get(ownerId) ?? ownerId : ownerId;
            ctx.strokeStyle = tint + (layerNow === "terrain" ? "aa" : "e6");
            // state borders follow nations, not tribes
            ctx.lineWidth = layerNow === "terrain" ? 1.1 : 1.7;
            ctx.beginPath();
            if (ownerAt(x + 1, y) !== myBorderId) { ctx.moveTo(px[i10] as number, py[i10] as number); ctx.lineTo(px[i11] as number, py[i11] as number); }
            if (ownerAt(x, y + 1) !== myBorderId) { ctx.moveTo(px[i01] as number, py[i01] as number); ctx.lineTo(px[i11] as number, py[i11] as number); }
            if (ownerAt(x - 1, y) !== myBorderId) { ctx.moveTo(px[i00] as number, py[i00] as number); ctx.lineTo(px[i01] as number, py[i01] as number); }
            if (ownerAt(x, y - 1) !== myBorderId) { ctx.moveTo(px[i00] as number, py[i00] as number); ctx.lineTo(px[i10] as number, py[i10] as number); }
            ctx.stroke();
          }
        }

        // known-world layer: what this civilization has never seen
        // stays dark — the creator sees all, the residents do not
        if (knownBits) {
          const cell = y * W + x;
          const known = ((knownBits[cell >> 3] ?? 0) >> (cell & 7)) & 1;
          if (!known) {
            ctx.fillStyle = "rgba(6,8,26,0.78)";
            ctx.beginPath();
            ctx.moveTo(px[i00] as number, py[i00] as number);
            ctx.lineTo(px[i10] as number, py[i10] as number);
            ctx.lineTo(px[i11] as number, py[i11] as number);
            ctx.lineTo(px[i01] as number, py[i01] as number);
            ctx.closePath(); ctx.fill();
          }
        }

        // glowing coastline (not on the ice caps, where edges converge)
        if (biome !== "deep" && biome !== "sea" && y >= 2 && y < H - 2) {
          const isSea = (nx2: number, ny2: number) => {
            if (ny2 < 0 || ny2 >= H) return false; // beyond the pole
            const wx2 = ((nx2 % W) + W) % W; // across the seam
            const nb = CODE_BIOME[s.biomes[ny2 * W + wx2] ?? "D"];
            return nb === "sea" || nb === "deep";
          };
          ctx.strokeStyle = `rgba(120,240,220,${0.35 + day * 0.4})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          if (isSea(x + 1, y)) { ctx.moveTo(px[i10] as number, py[i10] as number); ctx.lineTo(px[i11] as number, py[i11] as number); }
          if (isSea(x, y + 1)) { ctx.moveTo(px[i01] as number, py[i01] as number); ctx.lineTo(px[i11] as number, py[i11] as number); }
          if (isSea(x - 1, y)) { ctx.moveTo(px[i00] as number, py[i00] as number); ctx.lineTo(px[i01] as number, py[i01] as number); }
          if (isSea(x, y - 1)) { ctx.moveTo(px[i00] as number, py[i00] as number); ctx.lineTo(px[i10] as number, py[i10] as number); }
          ctx.stroke();
        }
      }

      // ---- rivers ----
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      for (const river of d.rivers) {
        const pts = river.map((p) => project(p.x + 0.5, p.y + 0.5, 0.012)).filter((q) => q.z >= 0.04);
        for (const [width, alpha] of [[Math.max(2.6, R / 110), 0.18], [Math.max(1.3, R / 200), 0.7]] as const) {
          ctx.strokeStyle = `rgba(96,205,240,${alpha})`;
          ctx.lineWidth = width;
          ctx.beginPath();
          pts.forEach((q, i) => {
            if (i === 0) ctx.moveTo(q.x, q.y);
            else {
              const prev = pts[i - 1] as typeof q;
              ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + q.x) / 2, (prev.y + q.y) / 2);
            }
          });
          ctx.stroke();
        }
      }

      // ---- roads within a civ, trade / war arcs between civs ----
      const arc = (ax: number, ay: number, bx0: number, by: number, lift: number) => {
        // take the short way around the sphere (may cross the seam)
        let bx = bx0;
        if (bx - ax > W / 2) bx -= W;
        else if (bx - ax < -W / 2) bx += W;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i <= 26; i++) {
          const t = i / 26;
          const mx = (ax + bx) / 2, my = (ay + by) / 2 - Math.hypot(bx - ax, by - ay) * 0.14;
          const x = (1 - t) * (1 - t) * ax + 2 * (1 - t) * t * mx + t * t * bx;
          const y = (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * my + t * t * by;
          const q = project(x, y, 0.015 + Math.sin(t * Math.PI) * lift);
          if (q.z < 0.04) { started = false; continue; }
          if (!started) { ctx.moveTo(q.x, q.y); started = true; } else ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
      };
      ctx.setLineDash([]);
      for (const civ of alive) {
        const capital = civ.cities[0];
        if (!capital) continue;
        ctx.strokeStyle = "rgba(238,214,160,0.75)";
        ctx.lineWidth = Math.max(1.4, R / 220);
        for (const city of civ.cities.slice(1)) {
          arc(capital.x + 0.5, capital.y + 0.5, city.x + 0.5, city.y + 0.5, 0.004);
        }
      }
      for (let i = 0; i < alive.length; i++) for (let j = i + 1; j < alive.length; j++) {
        const a = alive[i] as Civ, b = alive[j] as Civ;
        const rel = relationOf(s, a.id, b.id);
        if (rel > 42) {
          ctx.strokeStyle = "rgba(242,193,78,0.8)";
          ctx.lineWidth = 1.8;
          ctx.setLineDash([5, 5]);
          ctx.lineDashOffset = -now / 60;
          arc(a.x + 0.5, a.y + 0.5, b.x + 0.5, b.y + 0.5, 0.07);
        } else if (rel < -52) {
          ctx.strokeStyle = "rgba(228,87,46,0.75)";
          ctx.lineWidth = 1.8;
          ctx.setLineDash([3, 6]);
          ctx.lineDashOffset = now / 60;
          arc(a.x + 0.5, a.y + 0.5, b.x + 0.5, b.y + 0.5, 0.05);
        }
      }
      ctx.setLineDash([]);
      // ---- layer overlays: diplomacy web / trade routes / hazards ----
      const layerNow = layerRef.current;
      const tribeAlive = (s.tribes ?? []).filter((t) => t.alive);
      if (layerNow === "diplomacy") {
        for (const rel of s.diplomacy ?? []) {
          const ta = tribeAlive.find((t) => t.id === rel.a);
          const tb = tribeAlive.find((t) => t.id === rel.b);
          if (!ta || !tb) continue;
          const status = dipStatusOf(rel);
          ctx.strokeStyle = status === "alliance" ? "rgba(63,224,197,0.95)"
            : status === "friendly" ? "rgba(123,201,111,0.8)"
            : status === "hostile" ? "rgba(228,87,46,0.9)"
            : status === "rival" ? "rgba(242,160,60,0.75)"
            : "rgba(163,170,208,0.4)";
          ctx.lineWidth = status === "alliance" || status === "hostile" ? 2.4 : 1.5;
          ctx.setLineDash(status === "hostile" ? [4, 5] : []);
          ctx.lineDashOffset = -now / 70;
          arc(ta.x + 0.5, ta.y + 0.5, tb.x + 0.5, tb.y + 0.5, 0.055);
        }
        ctx.setLineDash([]);
      }
      if (layerNow === "trade") {
        for (const route of s.routes ?? []) {
          const ta = tribeAlive.find((t) => t.id === route.a);
          const tb = tribeAlive.find((t) => t.id === route.b);
          if (!ta || !tb) continue;
          ctx.strokeStyle = "rgba(242,193,78,0.75)";
          ctx.lineWidth = Math.min(3.4, 1 + route.trips * 0.16);
          ctx.setLineDash([6, 5]);
          ctx.lineDashOffset = -now / 55;
          arc(ta.x + 0.5, ta.y + 0.5, tb.x + 0.5, tb.y + 0.5, 0.045);
        }
        ctx.setLineDash([]);
        for (const caravan of s.caravans ?? []) {
          const q = project(caravan.x + 0.5, caravan.y + 0.5, 0.03);
          if (q.z < 0.05) continue;
          ctx.fillStyle = "#f2c14e";
          ctx.strokeStyle = "#231a02";
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(q.x, q.y, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#231a02";
          ctx.font = "bold 7px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("商", q.x, q.y + 2.4);
        }
        for (const tribe of tribeAlive) {
          if (!tribe.fair) continue;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.035);
          if (q.z < 0.05) continue;
          ctx.fillStyle = "rgba(242,193,78,0.95)";
          ctx.font = "13px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("⚖", q.x, q.y - 14);
        }
      }
      // settlements + culture totems + hazards (all layers, labelled by layer)
      for (const tribe of tribeAlive) {
        for (const st of tribe.settlements ?? []) {
          const q = project(st.x + 0.5, st.y + 0.55, 0.02);
          if (q.z < 0.05) continue;
          ctx.fillStyle = "#f3ead2";
          ctx.strokeStyle = "rgba(20,16,56,0.8)";
          ctx.lineWidth = 1;
          const r = 3 + Math.min(3, st.pop / 90);
          ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          if (layerNow === "power" || v.zoom > 1.6) {
            ctx.fillStyle = "rgba(238,240,255,0.92)";
            ctx.font = "10px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(st.name, q.x, q.y - r - 3);
          }
        }
        if (layerNow === "culture" && tribe.culture) {
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z >= 0.05) {
            ctx.fillStyle = "rgba(10,12,34,0.72)";
            const label = `${tribe.culture.totem} · ${tribe.culture.language}`;
            ctx.font = "11px sans-serif";
            const wText = ctx.measureText(label).width + 12;
            ctx.beginPath();
            ctx.roundRect(q.x - wText / 2, q.y - 30, wText, 17, 8);
            ctx.fill();
            ctx.fillStyle = cultureColor(tribe.cultureId ?? tribe.id);
            ctx.textAlign = "center";
            ctx.fillText(label, q.x, q.y - 18);
          }
        }
        if (layerNow === "power") {
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z >= 0.05) {
            ctx.fillStyle = "rgba(238,240,255,0.95)";
            ctx.font = "bold 11px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(`${tribe.name} ${tribe.landCells ?? 0}格`, q.x, q.y - 16);
          }
        }
      }
      // ---- state / city / density / era overlays ----
      if (layerNow === "state") {
        for (const nation of (s.states ?? []).filter((n) => n.alive)) {
          const capital = tribeAlive.find((t) => t.id === nation.capitalTribeId);
          if (!capital) continue;
          const q = project(capital.x + 0.5, capital.y + 0.5, 0.045);
          if (q.z < 0.05) continue;
          ctx.fillStyle = nation.flag.color;
          ctx.strokeStyle = "rgba(255,255,255,0.9)";
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(q.x, q.y - 20, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#fff";
          ctx.font = "12px serif";
          ctx.textAlign = "center";
          ctx.fillText(nation.flag.symbol, q.x, q.y - 16);
          ctx.font = "bold 11px sans-serif";
          ctx.fillStyle = "rgba(238,240,255,0.96)";
          ctx.fillText(`${nation.name} · ${Math.round(nation.pop)}人`, q.x, q.y - 36);
        }
        for (const tribe of tribeAlive) {
          if (tribe.stateId != null) continue;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          ctx.fillStyle = "rgba(200,205,235,0.75)";
          ctx.font = "10px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`${tribe.name}（未建国）`, q.x, q.y - 14);
        }
      }
      if (layerNow === "city") {
        for (const tribe of tribeAlive) {
          const tier = tribe.urban?.tier ?? 0;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          const r = 4 + tier * 2.6;
          ctx.fillStyle = ["#a3aad0", "#7bc96f", "#3fe0c5", "#f2c14e", "#e4572e"][tier] as string;
          ctx.strokeStyle = "rgba(10,12,34,0.85)";
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(q.x, q.y - 12, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#10142e";
          ctx.font = `bold ${Math.max(8, r)}px sans-serif`;
          ctx.textAlign = "center";
          ctx.fillText(["聚", "村", "镇", "城", "都"][tier] as string, q.x, q.y - 12 + r * 0.36);
          ctx.fillStyle = "rgba(238,240,255,0.94)";
          ctx.font = "10px sans-serif";
          ctx.fillText(`${tribe.cityName} · ${CITY_TIER_LABELS[tier]} · ${tribe.urban?.industry ?? ""}`,
            q.x, q.y - 12 - r - 4);
          for (const st of tribe.settlements ?? []) {
            const sq = project(st.x + 0.5, st.y + 0.5, 0.035);
            if (sq.z < 0.05) continue;
            ctx.fillStyle = "rgba(243,234,210,0.92)";
            ctx.font = "9px sans-serif";
            ctx.fillText(`${st.name}(${CITY_TIER_LABELS[st.tier ?? 0]})`, sq.x, sq.y - 9);
          }
        }
      }
      if (layerNow === "density") {
        const popOf = (tribeId: number) => (s.residents ?? [])
          .filter((p) => p.tribeId === tribeId).reduce((a, p) => a + p.n, 0);
        for (const tribe of tribeAlive) {
          const pop = popOf(tribe.id);
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.03);
          if (q.z < 0.05) continue;
          const radius = 12 + Math.sqrt(Math.max(pop, 1)) * 1.55;
          const heat = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, radius);
          const intensity = Math.min(0.72, 0.18 + pop / 900);
          heat.addColorStop(0, `rgba(255,84,60,${intensity})`);
          heat.addColorStop(0.55, `rgba(242,193,78,${intensity * 0.55})`);
          heat.addColorStop(1, "rgba(242,193,78,0)");
          ctx.fillStyle = heat;
          ctx.beginPath(); ctx.arc(q.x, q.y, radius, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "rgba(255,255,255,0.95)";
          ctx.font = "bold 10px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`${tribe.cityName} ${Math.round(pop)}`, q.x, q.y - radius * 0.55);
          for (const st of tribe.settlements ?? []) {
            const sq = project(st.x + 0.5, st.y + 0.5, 0.03);
            if (sq.z < 0.05) continue;
            const sr = 8 + Math.sqrt(Math.max(st.pop, 1)) * 1.1;
            const sheat = ctx.createRadialGradient(sq.x, sq.y, 0, sq.x, sq.y, sr);
            sheat.addColorStop(0, "rgba(255,140,60,0.5)");
            sheat.addColorStop(1, "rgba(255,140,60,0)");
            ctx.fillStyle = sheat;
            ctx.beginPath(); ctx.arc(sq.x, sq.y, sr, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      if (layerNow === "era") {
        for (const tribe of tribeAlive) {
          const civ = (s.civs ?? []).find((c) => c.id === tribe.civId);
          if (!civ) continue;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          ctx.fillStyle = "rgba(10,12,34,0.72)";
          const label = `${ERAS[civ.eraIdx ?? 0]} · ${(civ.eraScore ?? 0).toFixed(0)}分`;
          ctx.font = "11px sans-serif";
          const wText = ctx.measureText(label).width + 12;
          ctx.beginPath();
          ctx.roundRect(q.x - wText / 2, q.y - 32, wText, 17, 8);
          ctx.fill();
          ctx.fillStyle = ERA_COLORS[civ.eraIdx ?? 0] as string;
          ctx.textAlign = "center";
          ctx.fillText(label, q.x, q.y - 20);
        }
      }
      // ---- religion / language / education / academia labels ----
      if (layerNow === "religion" || layerNow === "language" ||
          layerNow === "education" || layerNow === "academia") {
        for (const tribe of tribeAlive) {
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          let label = "";
          if (layerNow === "religion") {
            const relId = dominantReligionId(tribe);
            const rel = (s.religions ?? []).find((x) => x.id === relId);
            const share = relId != null ? (tribe.religionShares?.[relId] ?? 0) : 0;
            label = rel ? `${rel.symbol} ${rel.name} ${Math.round(share * 100)}%` : "无主导信仰";
          } else if (layerNow === "language") {
            const lang = (s.languages ?? []).find((l) => l.id === tribe.languageId);
            label = lang ? `${lang.name} · ${["口传", "象形", "表意", "音节", "成熟书写"][lang.scriptStage] ?? ""}` : tribe.culture?.language ?? "";
          } else if (layerNow === "education") {
            label = `${tribe.cityName} 识字${Math.round(tribe.edu?.literacy ?? 0)}% 入学${Math.round(tribe.edu?.schooling ?? 0)}%`;
          } else {
            label = `${tribe.cityName} 学术${Math.round(tribe.edu?.academia ?? 0)} 学者${tribe.edu?.scholars ?? 0}`;
          }
          ctx.fillStyle = "rgba(10,12,34,0.74)";
          ctx.font = "11px sans-serif";
          const wText = ctx.measureText(label).width + 12;
          ctx.beginPath();
          ctx.roundRect(q.x - wText / 2, q.y - 32, wText, 17, 8);
          ctx.fill();
          ctx.fillStyle = "rgba(238,240,255,0.96)";
          ctx.textAlign = "center";
          ctx.fillText(label, q.x, q.y - 20);
        }
      }
      // ---- wonders (real coordinates; labelled on the wonder layer,
      // icon-only when zoomed in on other layers to avoid clutter) ----
      for (const wonder of s.wonders ?? []) {
        if (wonder.phase === "planning") continue;
        const showLabel = layerNow === "wonders";
        if (!showLabel && v.zoom < 1.9) continue;
        const q = project(wonder.x + 0.5, wonder.y + 0.5, 0.05);
        if (q.z < 0.05) continue;
        ctx.font = `${wonder.phase === "done" ? 17 : 13}px sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(WONDER_ICONS[wonder.kind] ?? "✦", q.x, q.y - 8);
        if (showLabel || v.zoom > 2.4) {
          ctx.fillStyle = wonder.phase === "done"
            ? "rgba(242,193,78,0.98)" : "rgba(238,240,255,0.85)";
          ctx.font = "bold 10px sans-serif";
          const phaseText = wonder.phase === "done" ? ""
            : wonder.phase === "building"
              ? ` 施工${Math.round(wonder.progress / Math.max(wonder.needed, 1) * 100)}%`
              : wonder.phase === "gathering" ? " 筹料中"
              : wonder.phase === "repairing" ? " 修复中" : " 遗迹";
          ctx.fillText(`${wonder.name}${phaseText}`, q.x, q.y - 26);
          if (showLabel) {
            ctx.fillStyle = "rgba(200,205,235,0.8)";
            ctx.font = "9px sans-serif";
            ctx.fillText(WONDER_LABELS[wonder.kind], q.x, q.y + 4);
          }
        }
      }
      // ---- heritage ruins & archaeology ----
      for (const ruin of s.ruins ?? []) {
        const showLabel = layerNow === "ruins";
        if (!showLabel && !(ruin.discovered && v.zoom > 2.1)) continue;
        const q = project(ruin.x + 0.5, ruin.y + 0.5, 0.045);
        if (q.z < 0.05) continue;
        ctx.font = "14px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(ruin.discovered ? "🏺" : "❔", q.x, q.y - 6);
        if (showLabel || v.zoom > 2.6) {
          ctx.fillStyle = "rgba(238,240,255,0.92)";
          ctx.font = "bold 10px sans-serif";
          ctx.fillText(
            `${ruin.discovered ? ruin.name : "未探索遗迹"}` +
            `${(ruin.excavation ?? 0) > 0 ? ` 发掘${Math.round(ruin.excavation ?? 0)}%` : ""}`,
            q.x, q.y - 22);
        }
      }
      if (layerNow === "history" && (s.powerHistory ?? []).length) {
        const snaps = s.powerHistory;
        const idx = histRef.current.idx == null ? snaps.length - 1
          : Math.min(histRef.current.idx, snaps.length - 1);
        ctx.fillStyle = "rgba(242,193,78,0.95)";
        ctx.font = "bold 13px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`${snaps[idx]?.year ?? ""}年势力范围`, sizeRef.current.w / 2, 24);
      }
      // ---- empire-era overlays: real paths, armies, ships, ports ----
      const drawPath = (cells: number[], style: string, width: number,
          dash: number[] = []) => {
        if (cells.length < 2) return;
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (const cell of cells) {
          const q = project((cell % W) + 0.5, Math.floor(cell / W) + 0.5,
            0.022);
          if (q.z < 0.04) { started = false; continue; }
          if (!started) { ctx.moveTo(q.x, q.y); started = true; }
          else ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };
      const label = (x: number, y: number, text: string,
          color = "rgba(238,240,255,0.96)", bold = true) => {
        const q = project(x + 0.5, y + 0.5, 0.045);
        if (q.z < 0.05) return;
        ctx.fillStyle = "rgba(10,12,34,0.72)";
        ctx.font = `${bold ? "bold " : ""}10px sans-serif`;
        const wText = ctx.measureText(text).width + 10;
        ctx.beginPath();
        ctx.roundRect(q.x - wText / 2, q.y - 30, wText, 16, 7);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.fillText(text, q.x, q.y - 19);
      };
      const SHIP_ICONS: Record<string, string> = {
        fishing: "🎣", merchant: "⛵", ocean: "🚢", explorer: "🧭",
        warship: "⚔️",
      };
      if (layerNow === "transport" || layerNow === "globalecon") {
        // roads: width by quality, built from real traffic demand
        for (const road of s.roads ?? []) {
          const q = project((road.cell % W) + 0.5,
            Math.floor(road.cell / W) + 0.5, 0.02);
          if (q.z < 0.04) continue;
          ctx.fillStyle = road.q >= 3 ? "rgba(242,193,78,0.95)"
            : road.q === 2 ? "rgba(238,214,160,0.85)"
            : "rgba(210,190,150,0.6)";
          ctx.beginPath();
          ctx.arc(q.x, q.y, 1.6 + road.q * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
        for (const caravan of s.caravans ?? []) {
          if (caravan.bySea) continue;
          if (caravan.path?.length) {
            drawPath(caravan.path, "rgba(242,193,78,0.55)", 1.6, [5, 4]);
          }
          const q = project(caravan.x + 0.5, caravan.y + 0.5, 0.03);
          if (q.z >= 0.05) {
            ctx.font = "12px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("🐫", q.x, q.y - 4);
          }
        }
      }
      if (layerNow === "searoutes" || layerNow === "ports" ||
          layerNow === "globalecon") {
        for (const caravan of s.caravans ?? []) {
          if (caravan.bySea && caravan.path?.length) {
            drawPath(caravan.path, "rgba(63,224,197,0.5)", 1.6, [5, 4]);
          }
        }
        for (const ship of s.ships ?? []) {
          if (ship.phase === "wrecked") continue;
          if (layerNow === "searoutes" && ship.path?.length) {
            drawPath(ship.path,
              ship.mission === "explore"
                ? "rgba(163,230,53,0.65)" : "rgba(63,224,197,0.6)",
              1.8, [6, 4]);
          }
          const q = project(ship.x + 0.5, ship.y + 0.5, 0.035);
          if (q.z < 0.05) continue;
          ctx.font = ship.kind === "ocean" ? "16px sans-serif"
            : "13px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(SHIP_ICONS[ship.kind] ?? "⛵", q.x, q.y - 4);
          if (layerNow === "ports" && v.zoom > 1.35) {
            label(ship.x, ship.y,
              `${ship.name} · ${ship.captainName ?? "无船长"}`,
              "rgba(190,240,230,0.96)", false);
          }
        }
      }
      if (layerNow === "ports" || layerNow === "globalecon" ||
          layerNow === "transport") {
        for (const tribe of tribeAlive) {
          const isPort = (tribe.urban?.buildings.port ?? 0) > 0;
          if (!isPort && layerNow !== "transport") continue;
          if (!isPort) continue;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          ctx.font = "15px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("⚓", q.x, q.y - 12);
          label(tribe.x, tribe.y,
            `${tribe.cityName}港 · 市场${Math.round(tribe.market ?? 0)}`,
            "rgba(190,240,230,0.96)", false);
        }
      }
      if (layerNow === "military") {
        const perTribe = new Map<number, number>();
        for (const army of s.armies ?? []) {
          if (army.size <= 0) continue;
          const home = tribeMap.get(army.homeTribeId);
          if (!home) continue;
          const idx = perTribe.get(army.homeTribeId) ?? 0;
          perTribe.set(army.homeTribeId, idx + 1);
          const ox = (idx % 3 - 1) * 0.55, oy = Math.floor(idx / 3) * 0.5;
          const q = project(home.x + 0.5 + ox, home.y + 0.5 + oy, 0.04);
          if (q.z < 0.05) continue;
          ctx.font = army.kind === "standing" ? "15px sans-serif"
            : "12px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(army.kind === "navy" ? "⚓"
            : army.kind === "garrison" ? "🏰"
            : army.kind === "militia" ? "🛡️" : "⚔️", q.x, q.y - 6);
          if (v.zoom > 1.3 || army.kind === "standing") {
            label(home.x + ox, home.y + oy,
              `${army.name} ${army.size}人`,
              "rgba(255,200,180,0.96)", false);
          }
        }
        for (const war of s.stateWars ?? []) {
          if (war.phase !== "war") continue;
          const na = nationMap.get(war.a), nb = nationMap.get(war.b);
          const ca = na ? tribeMap.get(na.capitalTribeId) : null;
          const cb = nb ? tribeMap.get(nb.capitalTribeId) : null;
          if (ca && cb) {
            ctx.strokeStyle = "rgba(228,87,46,0.75)";
            ctx.lineWidth = 2.2;
            ctx.setLineDash([4, 5]);
            ctx.lineDashOffset = -now / 60;
            arc(ca.x + 0.5, ca.y + 0.5, cb.x + 0.5, cb.y + 0.5, 0.05);
            ctx.setLineDash([]);
          }
          label(war.x, war.y,
            `⚔ ${na?.name ?? "?"} × ${nb?.name ?? "?"}`,
            "rgba(255,170,150,0.98)");
        }
      }
      if (layerNow === "empire") {
        for (const p of s.provinces ?? []) {
          if (p.dissolvedYear != null) continue;
          const cap = tribeMap.get(p.capitalTribeId);
          if (!cap) continue;
          const nation = nationMap.get(p.nationId);
          label(cap.x, cap.y,
            `${p.kind === "core" ? "👑 " : ""}${p.name}` +
            `${p.governorName ? ` · ${p.governorName}` : ""}` +
            `${nation?.isEmpire && p.kind === "core" ? "（帝国）" : ""}`,
            p.kind === "overseas" ? "rgba(163,230,53,0.97)"
              : "rgba(238,240,255,0.96)", p.kind === "core");
        }
      }
      if (layerNow === "overseas") {
        for (const o of s.overseas ?? []) {
          if (!o.alive) continue;
          const tribe = tribeMap.get(o.tribeId);
          if (!tribe) continue;
          const q = project(tribe.x + 0.5, tribe.y + 0.5, 0.045);
          if (q.z < 0.05) continue;
          ctx.font = "16px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(o.kind === "portCity" ? "🏙️"
            : o.kind === "tradingPost" ? "🏪"
            : o.kind === "autonomous" ? "🕊️" : "🌱", q.x, q.y - 8);
          label(tribe.x, tribe.y,
            `${o.name} · 认同${Math.round(o.identity)} 自治${Math.round(o.autonomy)}`,
            "rgba(200,245,190,0.97)");
        }
      }
      if (layerNow === "influence") {
        for (const nation of nationMap.values()) {
          const cap = tribeMap.get(nation.capitalTribeId);
          if (!cap) continue;
          label(cap.x, cap.y,
            `${nation.isEmpire ? "👑" : ""}${nation.name} ` +
            `国力${Math.round(nation.powerScore ?? 0)} ` +
            `影响${Math.round(nation.influence ?? 0)}` +
            `${nation.powerTags?.length
              ? ` · ${nation.powerTags.join("/")}` : ""}`,
            "rgba(255,232,180,0.97)");
        }
      }
      if (layerNow === "globalecon") {
        for (const company of s.companies ?? []) {
          if (!company.alive) continue;
          const home = tribeMap.get(company.homeTribeId);
          if (!home) continue;
          const q = project(home.x + 0.5, home.y + 0.5, 0.04);
          if (q.z < 0.05) continue;
          ctx.font = "13px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(company.kind === "bank" ? "🏦"
            : company.kind === "company" ? "🏢" : "🤝", q.x, q.y - 10);
          if (v.zoom > 1.45) {
            label(home.x, home.y,
              `${company.name} 资产${Math.round(company.assets)}`,
              "rgba(255,232,180,0.95)", false);
          }
        }
        for (const crisis of s.crises ?? []) {
          if (crisis.endedYear != null) continue;
          const nation = crisis.nationId != null ? nationMap.get(crisis.nationId) : null;
          const cap = nation ? tribeMap.get(nation.capitalTribeId) : null;
          if (cap) {
            label(cap.x, cap.y, `📉 ${crisis.name}`,
              "rgba(255,170,150,0.98)");
          }
        }
      }
      if (layerNow === "known" && knownCiv) {
        ctx.fillStyle = "rgba(242,193,78,0.95)";
        ctx.font = "bold 13px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(
          `${knownCiv.name}的已知世界 ${Math.round(
            (knownCiv.knownCells ?? 0) / (W * H) * 100)}%` +
          `（已接触${(knownCiv.contactCivs ?? []).length}个文明）`,
          sizeRef.current.w / 2, 24);
      }
      for (const hazard of s.hazards ?? []) {
        const q = project(hazard.x + 0.5, hazard.y + 0.5, 0.03);
        if (q.z < 0.05) continue;
        const pulse = 0.65 + 0.35 * Math.sin(now / 380 + hazard.id);
        ctx.strokeStyle = hazard.kind === "epidemic" ? `rgba(163,230,53,${pulse})`
          : hazard.kind === "flood" ? `rgba(56,189,248,${pulse})`
          : `rgba(228,87,46,${pulse})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(q.x, q.y, (10 + hazard.radius * 2.2) * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "rgba(238,240,255,0.95)";
        ctx.font = "bold 11px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(HAZARD_LABELS[hazard.kind], q.x, q.y - 14 - hazard.radius * 2);
      }

      // ---- mountain peaks + trees (sorted far -> near) ----
      const unit = Math.max(4, R * 0.028);
      interface Deco { x: number; y: number; z: number; kind: "peak" | "tree"; s: number; snow: boolean }
      const decos: Deco[] = [];
      for (let y = 5; y < H - 5; y++) for (let x = 0; x < W; x++) {
        const biome = CODE_BIOME[s.biomes[y * W + x] ?? "D"];
        if (biome !== "mountain" && biome !== "snow") continue;
        if (hash2(x, y, 41) < 0.35) continue;
        const q = project(x + 0.5, y + 0.62, 0.02);
        if (q.z < 0.05) continue;
        decos.push({ x: q.x, y: q.y, z: q.z, kind: "peak", s: 0.8 + ((s.elev[y * W + x] ?? 0.8) - 0.7) * 1.6, snow: true });
      }
      for (const t of d.trees) {
        if (t.y < 5 || t.y > H - 5) continue; // keep the ice caps bare
        const q = project(t.x, t.y, 0.012);
        if (q.z < 0.05) continue;
        decos.push({ x: q.x, y: q.y, z: q.z, kind: "tree", s: t.s, snow: season === 3 });
      }
      decos.sort((a, b) => a.z - b.z);
      for (const deco of decos) {
        const day = daylightAt((deco.x - cx) / R, -(deco.y - cy) / R, deco.z);
        const night = 1 - day;
        if (deco.kind === "peak") {
          const pw = unit * 1.15 * deco.s, ph = unit * 1.7 * deco.s;
          ctx.fillStyle = shade("#6e6259", 0.45 + 0.65 * day, night, 0);
          ctx.beginPath();
          ctx.moveTo(deco.x - pw / 2, deco.y); ctx.lineTo(deco.x, deco.y - ph); ctx.lineTo(deco.x + pw / 2, deco.y);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = shade("#8a7d72", 0.45 + 0.65 * day, night, 0);
          ctx.beginPath();
          ctx.moveTo(deco.x, deco.y - ph); ctx.lineTo(deco.x + pw / 2, deco.y); ctx.lineTo(deco.x, deco.y);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = shade("#f4f8fb", 0.5 + 0.6 * day, night, 0);
          ctx.beginPath();
          ctx.moveTo(deco.x - pw * 0.18, deco.y - ph * 0.66);
          ctx.lineTo(deco.x, deco.y - ph);
          ctx.lineTo(deco.x + pw * 0.18, deco.y - ph * 0.66);
          ctx.lineTo(deco.x + pw * 0.05, deco.y - ph * 0.58);
          ctx.lineTo(deco.x - pw * 0.06, deco.y - ph * 0.62);
          ctx.closePath(); ctx.fill();
        } else {
          const tw = unit * 0.62 * deco.s, th = unit * 1.05 * deco.s;
          ctx.fillStyle = shade("#5b4230", 0.45 + 0.6 * day, night, 0);
          ctx.fillRect(deco.x - tw * 0.07, deco.y - th * 0.22, tw * 0.14, th * 0.22);
          ctx.fillStyle = shade(season === 2 ? "#b07a2e" : "#256b3a", 0.45 + 0.68 * day, night, 0);
          ctx.beginPath();
          ctx.moveTo(deco.x - tw / 2, deco.y - th * 0.16);
          ctx.lineTo(deco.x, deco.y - th);
          ctx.lineTo(deco.x + tw / 2, deco.y - th * 0.16);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = shade(season === 2 ? "#c98d3a" : "#2f8550", 0.45 + 0.68 * day, night, 0);
          ctx.beginPath();
          ctx.moveTo(deco.x - tw * 0.34, deco.y - th * 0.44);
          ctx.lineTo(deco.x, deco.y - th * 1.08);
          ctx.lineTo(deco.x + tw * 0.34, deco.y - th * 0.44);
          ctx.closePath(); ctx.fill();
          if (deco.snow) {
            ctx.fillStyle = `rgba(240,246,252,${0.35 + day * 0.5})`;
            ctx.beginPath();
            ctx.moveTo(deco.x - tw * 0.14, deco.y - th * 0.82);
            ctx.lineTo(deco.x, deco.y - th * 1.08);
            ctx.lineTo(deco.x + tw * 0.14, deco.y - th * 0.82);
            ctx.closePath(); ctx.fill();
          }
        }
      }

      // ---- resource crystals, ruins, creatures ----
      for (const r of s.resources) {
        const q = project(r.x + 0.5, r.y + 0.5, 0.02);
        if (q.z < 0.06) continue;
        const sparkle = 0.7 + 0.3 * Math.sin(now / 420 + r.x * 2 + r.y);
        const cs = unit * 0.34 * sparkle;
        ctx.fillStyle = "rgba(242,193,78,0.95)";
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - cs); ctx.lineTo(q.x + cs * 0.6, q.y);
        ctx.lineTo(q.x, q.y + cs); ctx.lineTo(q.x - cs * 0.6, q.y);
        ctx.closePath(); ctx.fill();
      }
      for (const ruin of s.ruins) {
        if (!ruin.discovered) continue;
        const q = project(ruin.x + 0.5, ruin.y + 0.6, 0.02);
        if (q.z < 0.06) continue;
        ctx.fillStyle = "#cbbfa5";
        for (const dx of [-0.5, 0, 0.5]) {
          ctx.fillRect(q.x + dx * unit - unit * 0.09, q.y - unit * (dx === 0 ? 0.95 : 0.7), unit * 0.18, unit * (dx === 0 ? 0.95 : 0.7));
        }
        ctx.fillRect(q.x - unit * 0.68, q.y - unit * 1.12, unit * 1.36, unit * 0.18);
      }
      for (const creature of s.creatures) {
        const q = project(creature.x + 0.5, creature.y + 0.5, 0.05);
        if (q.z < 0.06) continue;
        const bob = Math.sin(now / 700 + creature.id) * unit * 0.16;
        ctx.font = `${unit * 1.5}px serif`;
        ctx.textAlign = "center";
        ctx.fillText("🐉", q.x, q.y + bob);
      }

      // ---- miniature cities ----
      interface CityDraw { civ: Civ; x: number; y: number; z: number; capital: boolean; pop: number; name: string; id: number; night: number }
      const cities: CityDraw[] = [];
      for (const civ of s.civs) {
        for (const city of civ.cities) {
          const q = project(city.x + 0.5, city.y + 0.58, 0.018);
          if (q.z < 0.05) continue;
          cities.push({
            civ, x: q.x, y: q.y, z: q.z, capital: city.capital, pop: city.pop,
            name: city.name, id: city.id, night: 1 - daylightAt(q.nx, q.ny, q.nz),
          });
        }
      }
      cities.sort((a, b) => a.z - b.z);
      const labels: CityDraw[] = [];
      for (const city of cities) {
        drawCity(ctx, city, unit * 1.5, now);
        if (city.capital || v.zoom > 1.55) labels.push(city);
      }

      // ---- resource nodes (known ones, when zoomed in) ----
      if (v.zoom > 1.28) {
        const nodeColor: Record<string, string> = {
          food: "#a3e635", game: "#f59e0b", fish: "#38bdf8", water: "#60a5fa",
          wood: "#4ade80", stone: "#cbd5e1", ore: "#f2c14e",
        };
        for (const nd of s.nodes ?? []) {
          if (!nd.known) continue;
          const q = project(nd.x + 0.5, nd.y + 0.5, 0.02);
          if (q.z < 0.06) continue;
          const frac = Math.max(0.12, Math.min(1, nd.amount / Math.max(nd.capacity, 1)));
          const nr = (2 + frac * 3.4) * Math.min(1.6, v.zoom * 0.72);
          ctx.fillStyle = nodeColor[nd.kind] ?? "#fff";
          ctx.globalAlpha = 0.35 + frac * 0.55;
          ctx.beginPath();
          ctx.moveTo(q.x, q.y - nr); ctx.lineTo(q.x + nr * 0.72, q.y);
          ctx.lineTo(q.x, q.y + nr); ctx.lineTo(q.x - nr * 0.72, q.y);
          ctx.closePath(); ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // ---- tribe camps: huts, campfire, name ----
      const tribeById = new Map((s.tribes ?? []).map((t) => [t.id, t]));
      const civById = new Map(s.civs.map((c) => [c.id, c]));
      const tribePts: { id: number; x: number; y: number }[] = [];
      for (const tribe of s.tribes ?? []) {
        if (!tribe.alive) continue;
        const q = project(tribe.x + 0.5, tribe.y + 0.55, 0.02);
        if (q.z < 0.05) continue;
        tribePts.push({ id: tribe.id, x: q.x, y: q.y });
        const civ = civById.get(tribe.civId);
        // hut ring
        const hutCount = Math.min(11, Math.max(2, Math.round(tribe.buildings.huts / 4)));
        for (let i = 0; i < hutCount; i++) {
          const a = (i / hutCount) * Math.PI * 2 + tribe.id;
          const hx = q.x + Math.cos(a) * unit * 1.05;
          const hy = q.y + Math.sin(a) * unit * 0.42;
          const hw = unit * 0.34;
          ctx.fillStyle = "rgba(122,90,56,0.95)";
          ctx.beginPath();
          ctx.moveTo(hx - hw, hy); ctx.lineTo(hx, hy - hw * 1.25); ctx.lineTo(hx + hw, hy);
          ctx.closePath(); ctx.fill();
        }
        if (tribe.buildings.campfire > 0) {
          const flicker = 0.75 + 0.25 * Math.sin(now / 130 + tribe.id * 3);
          const glow = ctx.createRadialGradient(q.x, q.y - unit * 0.2, 0, q.x, q.y - unit * 0.2, unit * 1.5 * flicker);
          glow.addColorStop(0, "rgba(255,166,60,0.75)");
          glow.addColorStop(1, "rgba(255,120,40,0)");
          ctx.fillStyle = glow;
          ctx.beginPath(); ctx.arc(q.x, q.y - unit * 0.2, unit * 1.5 * flicker, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#ffb84d";
          ctx.beginPath(); ctx.arc(q.x, q.y - unit * 0.22, unit * 0.17 * flicker, 0, Math.PI * 2); ctx.fill();
        }
        if (tribe.id === selRef.current.selectedTribeId) {
          ctx.strokeStyle = "rgba(242,193,78,0.95)";
          ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.arc(q.x, q.y - unit * 0.2, unit * 1.75, 0, Math.PI * 2); ctx.stroke();
        }
        if (v.zoom > 1.55 || tribe.id === selRef.current.selectedTribeId) {
          const pop = (s.residents ?? []).filter((pp) => pp.tribeId === tribe.id)
            .reduce((acc, pp) => acc + pp.n, 0);
          const label = `${tribe.name} · ${Math.round(pop)}人`;
          ctx.font = "600 11px sans-serif";
          const tw = ctx.measureText(label).width;
          const lx = Math.max(6, Math.min(w - tw - 30, q.x - tw / 2 - 9));
          const ly = q.y + unit * 0.85;
          ctx.fillStyle = "rgba(10,12,38,0.8)";
          ctx.beginPath(); ctx.roundRect(lx, ly, tw + 18, 19, 9); ctx.fill();
          ctx.fillStyle = civ?.color ?? "#fff";
          ctx.beginPath(); ctx.arc(lx + 10, ly + 9.5, 4.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.textAlign = "left";
          ctx.fillText(label, lx + 18, ly + 13.5);
        }
      }

      // ---- residents: animated along their real labour routes ----
      const residentPts: { id: number; x: number; y: number }[] = [];
      const campActions = new Set(["build", "craft", "teach", "social", "learn", "care", "rest", "research", "farm", "herd"]);
      for (const person of s.residents ?? []) {
        const tribe = person.tribeId != null ? tribeById.get(person.tribeId) : undefined;
        const homeX = tribe ? tribe.x + 0.5 : person.x;
        const homeY = tribe ? tribe.y + 0.5 : person.y;
        let wx = person.act.x + 0.5, wy = person.act.y + 0.5;
        if (campActions.has(person.act.kind)) {
          wx += Math.sin(now / 2600 + person.id * 1.7) * 0.55;
          wy += Math.cos(now / 3100 + person.id * 2.3) * 0.34;
        } else {
          // walk camp -> work site -> camp, phase offset per resident
          let dx = wx - homeX;
          if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
          const dy = wy - homeY;
          const dist = Math.hypot(dx, dy);
          const period = 5200 + dist * 1500;
          const phase = ((now / period) + (person.id % 97) / 97) % 1;
          const t = phase < 0.5 ? phase * 2 : 2 - phase * 2;
          const eased = t * t * (3 - 2 * t);
          wx = homeX + dx * eased;
          wy = homeY + dy * eased + Math.sin(now / 240 + person.id) * 0.03;
        }
        const q = project(((wx % W) + W) % W, Math.max(0.2, Math.min(H - 0.2, wy)), 0.028);
        if (q.z < 0.05) continue;
        residentPts.push({ id: person.id, x: q.x, y: q.y });
        const civ = civById.get(person.civId);
        const stage = stageOf(person.age);
        const rr = (1.5 + v.zoom * 0.85) * (stage === "婴儿" ? 0.55 : stage === "儿童" ? 0.72 : 1) *
          (person.n > 1.01 ? 1.3 : 1);
        ctx.fillStyle = civ?.color ?? "#e2e8f0";
        ctx.strokeStyle = person.id === selRef.current.selectedResidentId
          ? "#ffffff" : "rgba(8,10,30,0.75)";
        ctx.lineWidth = person.id === selRef.current.selectedResidentId ? 2 : 0.8;
        ctx.beginPath(); ctx.arc(q.x, q.y - rr * 0.6, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        if (person.id === selRef.current.selectedResidentId) {
          const label = `${person.name} · ${ACTION_LABELS[person.act.kind]}`;
          ctx.font = "700 12px sans-serif";
          const tw = ctx.measureText(label).width;
          const lx = Math.max(6, Math.min(w - tw - 24, q.x - tw / 2 - 9));
          const ly = Math.max(6, q.y - rr * 2 - 30);
          ctx.fillStyle = "rgba(10,12,38,0.88)";
          ctx.beginPath(); ctx.roundRect(lx, ly, tw + 18, 21, 10); ctx.fill();
          ctx.fillStyle = "#f2c14e";
          ctx.textAlign = "left";
          ctx.fillText(label, lx + 9, ly + 15);
        }
      }
      pickRef.current = { residents: residentPts, tribes: tribePts };

      // selected tile marker
      const selTile = selRef.current.tile;
      if (selTile) {
        const corners = [
          project(selTile.x, selTile.y, 0.03), project(selTile.x + 1, selTile.y, 0.03),
          project(selTile.x + 1, selTile.y + 1, 0.03), project(selTile.x, selTile.y + 1, 0.03),
        ];
        if ((corners[0]?.z ?? 0) > 0.02) {
          const pulse = 0.65 + 0.35 * Math.sin(now / 300);
          ctx.strokeStyle = `rgba(242,193,78,${pulse})`;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          corners.forEach((c, i) => { if (i === 0) ctx.moveTo(c.x, c.y); else ctx.lineTo(c.x, c.y); });
          ctx.closePath(); ctx.stroke();
        }
      }

      // ---- drifting clouds (with soft shadows on the surface) ----
      for (let i = 0; i < 8; i++) {
        const speed = 6 + i * 1.7;
        const cloudX = cx - R * 1.15 + ((now / 1000 * speed + i * R * 0.42) % (R * 2.3));
        const cloudY = cy - R * 0.72 + (hash2(i, 9, 55) * R * 1.25);
        const cs = (0.55 + hash2(i, 4, 56) * 0.8) * Math.max(16, R * 0.085);
        if (Math.hypot(cloudX - cx, cloudY - cy) > R * 1.02) continue;
        ctx.fillStyle = "rgba(10,10,40,0.16)";
        for (const [dx, dy, r] of [[0, 0, 1], [0.85, 0.16, 0.72], [-0.85, 0.18, 0.66]] as const) {
          ctx.beginPath();
          ctx.ellipse(cloudX + dx * cs + cs * 0.35, cloudY + dy * cs + cs * 0.55, r * cs, r * cs * 0.34, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "rgba(255,255,255,0.24)";
        for (const [dx, dy, r] of [[0, 0, 1], [0.85, 0.16, 0.72], [-0.85, 0.18, 0.66], [0.3, -0.3, 0.62]] as const) {
          ctx.beginPath();
          ctx.ellipse(cloudX + dx * cs, cloudY + dy * cs, r * cs, r * cs * 0.42, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // night-side deepening + rim light (inside the disc)
      const term = ctx.createLinearGradient(cx - sunX * R, cy + sunY * R, cx + sunX * R, cy - sunY * R);
      term.addColorStop(0, "rgba(16,14,58,0.42)");
      term.addColorStop(0.52, "rgba(16,14,58,0)");
      term.addColorStop(1, "rgba(255,214,140,0.10)");
      ctx.fillStyle = term;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
      ctx.restore();

      // atmosphere rim
      ctx.strokeStyle = "rgba(140,240,225,0.55)";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(cx, cy, R + 0.8, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = "rgba(167,139,250,0.30)";
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, R + 4, 0, Math.PI * 2); ctx.stroke();

      // ---- city labels (above everything, de-overlapped) ----
      ctx.textAlign = "left";
      const drawnLabels: { x: number; y: number; w: number }[] = [];
      for (const city of labels) {
        const label = city.civ.alive ? `${city.civ.name} · ${city.name}` : `${city.name}（遗迹）`;
        ctx.font = `600 ${city.capital ? 12 : 11}px sans-serif`;
        const tw = ctx.measureText(label).width;
        const ly = Math.max(8, city.y - unit * 4.3 - 16);
        // keep labels clear of the zoom / rotate controls on the right
        const maxLx = ly < 270 ? w - tw - 86 : w - tw - 26;
        const lx = Math.max(6, Math.min(maxLx, city.x - tw / 2 - 10));
        if (drawnLabels.some((d) => Math.abs(d.y - ly) < 22 && lx < d.x + d.w && d.x < lx + tw + 24)) continue;
        drawnLabels.push({ x: lx, y: ly, w: tw + 24 });
        ctx.fillStyle = "rgba(10,12,38,0.78)";
        ctx.beginPath();
        ctx.roundRect(lx, ly, tw + 24, 20, 10);
        ctx.fill();
        ctx.fillStyle = city.civ.alive ? city.civ.color : "#5a6a75";
        ctx.beginPath(); ctx.arc(lx + 11, ly + 10, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = `600 ${city.capital ? 12 : 11}px sans-serif`;
        ctx.fillText(label, lx + 20, ly + 14);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toTile = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { w, h, fitR } = sizeRef.current;
    const v = viewRef.current;
    const R = fitR * v.zoom;
    const nx = (clientX - rect.left - w / 2) / R;
    const ny = -(clientY - rect.top - h * 0.5) / R;
    const r2 = nx * nx + ny * ny;
    if (r2 > 1) return null;
    const pz = Math.sqrt(1 - r2);
    // inverse-rotate the view point back into world coordinates
    const m = qMatrix(v.q);
    const wx = (m[0] as number) * nx + (m[3] as number) * ny + (m[6] as number) * pz;
    const wy = (m[1] as number) * nx + (m[4] as number) * ny + (m[7] as number) * pz;
    const wz = (m[2] as number) * nx + (m[5] as number) * ny + (m[8] as number) * pz;
    const lat = Math.asin(Math.max(-1, Math.min(1, wy)));
    const lon = Math.atan2(wx, wz);
    const x = ((Math.floor((lon / LON_RANGE + 0.5) * W) % W) + W) % W;
    const y = Math.max(0, Math.min(H - 1, Math.floor((0.5 - lat / LAT_RANGE) * H)));
    return { x, y };
  };

  const zoomBy = (factor: number) => {
    const v = viewRef.current;
    const base = targetRef.current ?? { q: v.q, zoom: v.zoom };
    targetRef.current = { ...base, zoom: Math.max(0.85, Math.min(3.4, base.zoom * factor)) };
  };

  const btnCls = "flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-[#12163a]/80 text-base text-white shadow-lg backdrop-blur lg:h-10 lg:w-10";

  return (
    <div className="relative h-full w-full">
      <canvas ref={canvasRef} aria-label="微缩星球地图，可360度任意拖动旋转、缩放，点击居民、部落或土地查看详情"
        className="h-full w-full touch-none"
        onWheel={(e) => zoomBy(e.deltaY < 0 ? 1.16 : 0.86)}
        onPointerDown={(e) => {
          (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          dragRef.current = { moved: 0, pinch: 0, lastT: e.timeStamp };
          targetRef.current = null;
          velRef.current = { vx: 0, vy: 0 };
        }}
        onPointerMove={(e) => {
          const prev = pointers.current.get(e.pointerId);
          if (!prev || !dragRef.current) return;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const v = viewRef.current;
          const R = Math.max(60, sizeRef.current.fitR * v.zoom);
          if (pointers.current.size === 2) {
            const pts = [...pointers.current.values()];
            const dist = Math.hypot((pts[0]?.x ?? 0) - (pts[1]?.x ?? 0), (pts[0]?.y ?? 0) - (pts[1]?.y ?? 0));
            if (dragRef.current.pinch > 0) {
              v.zoom = Math.max(0.85, Math.min(3.4, v.zoom * (dist / dragRef.current.pinch)));
            }
            dragRef.current.pinch = dist;
            dragRef.current.moved += 10;
            velRef.current = { vx: 0, vy: 0 };
          } else {
            const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
            // free trackball: surface follows the finger, no angle limits —
            // drag sideways to circle the planet, vertically over the poles
            const yaw = dx / R, pitch = dy / R;
            const angle = Math.hypot(yaw, pitch);
            if (angle > 0) {
              v.q = qNorm(qMul(qAxis(pitch / angle, yaw / angle, 0, angle), v.q));
            }
            const dt = Math.max(1, e.timeStamp - dragRef.current.lastT) / 1000;
            const vel = velRef.current;
            vel.vx = vel.vx * 0.65 + (pitch / dt) * 0.35;
            vel.vy = vel.vy * 0.65 + (yaw / dt) * 0.35;
            dragRef.current.moved += Math.abs(dx) + Math.abs(dy);
          }
          dragRef.current.lastT = e.timeStamp;
        }}
        onPointerUp={(e) => {
          const wasDrag = (dragRef.current?.moved ?? 0) > 7;
          pointers.current.delete(e.pointerId);
          if (!wasDrag) {
            velRef.current = { vx: 0, vy: 0 };
            const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
            const px = e.clientX - rect.left, py = e.clientY - rect.top;
            const nearest = (pts: { id: number; x: number; y: number }[]) =>
              pts.reduce<{ id: number; d: number } | null>((best, pt) => {
                const d = Math.hypot(pt.x - px, pt.y - py);
                return !best || d < best.d ? { id: pt.id, d } : best;
              }, null);
            const nearResident = nearest(pickRef.current.residents);
            const nearTribe = nearest(pickRef.current.tribes);
            if (nearResident && nearResident.d <= 13) onSelectResident(nearResident.id);
            else if (nearTribe && nearTribe.d <= 20) onSelectTribe(nearTribe.id);
            else {
              const t = toTile(e.clientX, e.clientY);
              if (t) onSelect(t.x, t.y);
            }
          } else {
            // flick inertia, capped so a hard swipe stays graceful
            const vel = velRef.current;
            const speed = Math.hypot(vel.vx, vel.vy);
            if (speed < 0.25) velRef.current = { vx: 0, vy: 0 };
            else if (speed > 5) { vel.vx *= 5 / speed; vel.vy *= 5 / speed; }
          }
          dragRef.current = null;
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          dragRef.current = null;
          velRef.current = { vx: 0, vy: 0 };
        }}
      />
      <div className="absolute left-3 top-3 flex flex-col items-start gap-1.5 lg:bottom-3 lg:top-auto" role="group" aria-label="地图图层">
        <button type="button" aria-label={layersOpen ? "收起地图图层" : "展开地图图层"}
          aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}
          className="rounded-full border border-[var(--border)] bg-[#12163a]/85 px-3 text-xs text-white shadow-lg backdrop-blur lg:hidden">
          图层 · <b className="text-[var(--accent)]">{LAYERS.find(([k]) => k === layer)?.[1] ?? "地形"}</b> {layersOpen ? "⌃" : "⌄"}
        </button>
        <div className={`max-w-[calc(100vw-6rem)] grid-cols-4 gap-1 rounded-2xl bg-[#12163a]/85 p-1.5 backdrop-blur lg:grid lg:bg-transparent lg:p-0 ${layersOpen ? "grid" : "hidden"}`}>
        {LAYERS.map(([key, label]) => (
          <button key={key} type="button" aria-label={`切换到${label}地图图层`}
            aria-pressed={layer === key}
            onClick={() => { setLayer(key); if (window.innerWidth < 1024) setLayersOpen(false); }}
            className={`rounded-full border px-2 py-1 text-xs backdrop-blur ${
              layer === key
                ? "border-[var(--accent)] bg-[var(--accent)] font-bold text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[#12163a]/80 text-[var(--dim)]"}`}>
            {label}
          </button>
        ))}
        </div>
        <p className={`max-w-[9.5rem] rounded-xl bg-black/45 px-2 py-1 text-left text-[10px] leading-snug text-white/80 lg:block ${layersOpen ? "block" : "hidden"}`}>
          {layer === "terrain" && "部落领地以淡色标示，边界随聚落与人口变化"}
          {layer === "power" && "势力范围与聚落：格数为实际控制土地"}
          {layer === "diplomacy" && "青绿联盟 · 绿友好 · 灰中立 · 橙竞争 · 红敌对"}
          {layer === "trade" && "金线为商路，商队在途，⚖ 为集市"}
          {layer === "culture" && "同色为同一文化谱系，标签为图腾与语言"}
          {layer === "state" && "国家势力范围与国旗，灰色为尚未建国的部落"}
          {layer === "city" && "聚落→村庄→城镇→城市→都城，标签含产业定位"}
          {layer === "density" && "人口密度热力：越红越稠密，数字为实际人口"}
          {layer === "era" && "科技时代分布：颜色与标签为综合判定时代"}
          {layer === "religion" && "同色为同一主导宗教，标签含信徒占比"}
          {layer === "language" && "同色为同一语言，标签含文字阶段"}
          {layer === "education" && "颜色越暖识字率越高，标签含入学率"}
          {layer === "academia" && "颜色越暖学术水平越高，标签含学者数"}
          {layer === "wonders" && "奇观真实坐标与施工进度，建成后长久矗立"}
          {layer === "ruins" && "遗迹与考古进度，未探索者只露痕迹"}
          {layer === "history" && "拖动下方滑杆回顾历代势力范围"}
          {layer === "empire" && "行省/封地/自治领/边疆/海外领地与地方长官，👑为京畿"}
          {layer === "military" && "常备军/民兵/守备/海军真实驻地，红线为国家战争前线"}
          {layer === "transport" && "道路由真实交通需求建成，虚线为商队实际陆路路径"}
          {layer === "searoutes" && "船只沿真实海路航行，绿线为探险航线"}
          {layer === "ports" && "⚓港口与船队，放大查看船名与船长"}
          {layer === "known" && "选中文明（或最博学者）眼中的世界，未探索处一片黑暗"}
          {layer === "overseas" && "海外贸易站/港口城市/移民聚落与当地认同自治"}
          {layer === "influence" && "综合国力与影响力：霸权、地区强国与中心城市"}
          {layer === "globalecon" && "商会/贸易公司/银行、港口枢纽与经济危机"}
        </p>
        {layer === "history" && (state.powerHistory ?? []).length > 0 && (
          <div className="w-44 rounded-xl bg-black/50 px-2 py-1.5">
            <label className="text-[10px] text-white/85" htmlFor="history-year">
              {(state.powerHistory[Math.min(histIdx ?? state.powerHistory.length - 1, state.powerHistory.length - 1)]?.year ?? state.year)}年
            </label>
            <input id="history-year" aria-label="历史势力年份"
              type="range" min={0} max={state.powerHistory.length - 1}
              value={Math.min(histIdx ?? state.powerHistory.length - 1, state.powerHistory.length - 1)}
              onChange={(e) => setHistIdx(Number(e.target.value))}
              className="w-full" />
          </div>
        )}
      </div>
      <div className="absolute right-3 top-3 flex flex-col gap-2 lg:top-14">
        <button type="button" aria-label="放大星球" className={btnCls} onClick={() => zoomBy(1.3)}>＋</button>
        <button type="button" aria-label="缩小星球" className={btnCls} onClick={() => zoomBy(0.77)}>－</button>
        <button type="button" aria-label="回到星球全景" className={btnCls}
          onClick={() => { velRef.current = { vx: 0, vy: 0 }; targetRef.current = homeView(stateRef.current); }}>⌂</button>
        <button type="button" aria-label={autoRotate ? "停止星球自转" : "星球缓慢自转"}
          aria-pressed={autoRotate}
          className={`${btnCls} ${autoRotate ? "!border-[var(--accent)] text-[var(--accent)]" : ""}`}
          onClick={() => setAutoRotate(!autoRotate)}>⟳</button>
      </div>
    </div>
  );
}

// ---------------- miniature buildings ----------------
function drawCity(
  ctx: CanvasRenderingContext2D,
  city: { civ: Civ; x: number; y: number; capital: boolean; pop: number; id: number; night: number },
  unit: number,
  now: number,
) {
  const { civ } = city;
  const era = [0, 1, 3, 4, 5, 5, 5, 5][civ.eraIdx ?? 0] as number; // judged era -> building style
  const scale = (city.capital ? 1.3 : 0.92) * (0.82 + Math.min(city.pop, 9000) / 9000 * 0.55);
  const u = unit * scale;
  const night = city.night;

  // ground shadow + night glow
  ctx.fillStyle = "rgba(8,8,32,0.30)";
  ctx.beginPath();
  ctx.ellipse(city.x, city.y + u * 0.12, u * 1.25, u * 0.34, 0, 0, Math.PI * 2);
  ctx.fill();
  if (civ.alive && night > 0.12) {
    const glow = ctx.createRadialGradient(city.x, city.y - u * 0.4, 0, city.x, city.y - u * 0.4, u * 2.6);
    glow.addColorStop(0, `rgba(255,205,90,${0.5 * night})`);
    glow.addColorStop(1, "rgba(255,205,90,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(city.x, city.y - u * 0.4, u * 2.6, 0, Math.PI * 2); ctx.fill();
  }

  if (!civ.alive) {
    // ruined columns
    ctx.fillStyle = "#8d99a3";
    for (const [dx, hh] of [[-0.55, 0.7], [-0.15, 1.05], [0.3, 0.5], [0.62, 0.85]] as const) {
      ctx.fillRect(city.x + dx * u - u * 0.09, city.y - hh * u, u * 0.18, hh * u);
    }
    return;
  }

  const count = city.capital ? 9 : 6;
  interface B { dx: number; dy: number; w: number; h: number; seed: number }
  const buildings: B[] = [];
  for (let i = 0; i < count; i++) {
    const a = hash2(city.id, i, 61) * Math.PI * 2;
    const dist = (i === 0 ? 0 : 0.45 + hash2(city.id, i, 62) * 0.75);
    buildings.push({
      dx: Math.cos(a) * dist * u * 1.05,
      dy: Math.sin(a) * dist * u * 0.34,
      w: u * (0.34 + hash2(city.id, i, 63) * 0.3) * (i === 0 ? 1.35 : 1),
      h: u * (0.5 + hash2(city.id, i, 64) * 0.85) * (i === 0 ? 1.7 : 1) * (1 + era * 0.13),
      seed: i,
    });
  }
  buildings.sort((a, b) => a.dy - b.dy);

  for (const b of buildings) {
    const bx = city.x + b.dx, by = city.y + b.dy;
    const day = 1 - night;
    if (era <= 1) {
      // huts with cone roofs
      ctx.fillStyle = shade("#c9a876", 0.5 + 0.6 * day, night, 0);
      ctx.fillRect(bx - b.w / 2, by - b.h * 0.55, b.w, b.h * 0.55);
      ctx.fillStyle = shade(era === 0 ? "#7a5a38" : "#9c6b3f", 0.5 + 0.6 * day, night, 0);
      ctx.beginPath();
      ctx.moveTo(bx - b.w * 0.68, by - b.h * 0.52);
      ctx.lineTo(bx, by - b.h * 1.15);
      ctx.lineTo(bx + b.w * 0.68, by - b.h * 0.52);
      ctx.closePath(); ctx.fill();
    } else if (era <= 4) {
      // houses / castle towers with pitched roofs in civ colour
      ctx.fillStyle = shade("#efe3c8", 0.5 + 0.6 * day, night, 0);
      ctx.fillRect(bx - b.w / 2, by - b.h * 0.72, b.w, b.h * 0.72);
      ctx.fillStyle = shade("#d8c9a8", 0.42 + 0.55 * day, night, 0);
      ctx.fillRect(bx + b.w * 0.18, by - b.h * 0.72, b.w * 0.32, b.h * 0.72);
      ctx.fillStyle = shade(civ.color, 0.55 + 0.6 * day, night, 0);
      ctx.beginPath();
      ctx.moveTo(bx - b.w * 0.62, by - b.h * 0.7);
      ctx.lineTo(bx, by - b.h * 1.18);
      ctx.lineTo(bx + b.w * 0.62, by - b.h * 0.7);
      ctx.closePath(); ctx.fill();
      if (night > 0.15) {
        ctx.fillStyle = `rgba(255,214,120,${0.35 + night * 0.6})`;
        ctx.fillRect(bx - b.w * 0.12, by - b.h * 0.5, b.w * 0.24, b.h * 0.22);
      }
    } else if (era <= 6) {
      // dense city blocks with lit windows (Islanders night city)
      const wall = ["#8d7fc4", "#6f7fc9", "#a08cc0", "#7d8fc9"][b.seed % 4] as string;
      ctx.fillStyle = shade(wall, 0.5 + 0.62 * day, night, 0);
      ctx.fillRect(bx - b.w / 2, by - b.h, b.w, b.h);
      ctx.fillStyle = shade(wall, 0.38 + 0.5 * day, night, 0);
      ctx.fillRect(bx + b.w * 0.16, by - b.h, b.w * 0.34, b.h);
      ctx.fillStyle = shade("#4a4470", 0.5 + 0.55 * day, night, 0);
      ctx.fillRect(bx - b.w * 0.56, by - b.h - u * 0.07, b.w * 1.12, u * 0.09);
      const cols = 2, rows = Math.max(2, Math.floor(b.h / (u * 0.34)));
      for (let rI = 0; rI < rows; rI++) for (let cI = 0; cI < cols; cI++) {
        const lit = hash2(city.id * 10 + b.seed, rI * 3 + cI, 71) < 0.35 + night * 0.55;
        ctx.fillStyle = lit
          ? `rgba(255,216,130,${0.35 + night * 0.65})`
          : `rgba(190,220,255,${0.25 + day * 0.4})`;
        ctx.fillRect(
          bx - b.w * 0.32 + cI * b.w * 0.36,
          by - b.h + u * 0.14 + rI * u * 0.34,
          b.w * 0.2, u * 0.17);
      }
    } else {
      // futuristic spires with glowing edges
      ctx.fillStyle = shade("#5d6fb8", 0.5 + 0.6 * day, night, 0);
      ctx.beginPath();
      ctx.moveTo(bx - b.w / 2, by);
      ctx.lineTo(bx - b.w * 0.2, by - b.h);
      ctx.lineTo(bx + b.w * 0.2, by - b.h);
      ctx.lineTo(bx + b.w / 2, by);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = `rgba(94,234,212,${0.35 + night * 0.6})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(bx, by - b.h); ctx.lineTo(bx, by);
      ctx.stroke();
      const pulse = 0.6 + 0.4 * Math.sin(now / 500 + b.seed * 2);
      ctx.fillStyle = `rgba(140,240,225,${pulse})`;
      ctx.beginPath(); ctx.arc(bx, by - b.h - u * 0.08, u * 0.07, 0, Math.PI * 2); ctx.fill();
      if (night > 0.15) {
        ctx.fillStyle = `rgba(255,216,130,${night * 0.85})`;
        for (let rI = 0; rI < 3; rI++) {
          ctx.fillRect(bx - b.w * 0.14, by - b.h * (0.3 + rI * 0.22), b.w * 0.28, u * 0.08);
        }
      }
    }
  }

  // capital flag / dome / orbital ring
  if (city.capital) {
    const topY = city.y - u * (1.55 + era * 0.16);
    if (era >= 8) {
      ctx.strokeStyle = "rgba(140,240,225,0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(city.x, topY, u * 0.95, u * 0.3, -0.35, 0, Math.PI * 2);
      ctx.stroke();
    } else if (era >= 7) {
      ctx.strokeStyle = "rgba(167,139,250,0.8)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(city.x, city.y - u * 0.2, u * 1.05, Math.PI, 0);
      ctx.stroke();
    } else {
      ctx.strokeStyle = "#e8eef2";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(city.x, city.y - u * 0.9);
      ctx.lineTo(city.x, topY);
      ctx.stroke();
      const wave = Math.sin(now / 260 + city.id) * u * 0.08;
      ctx.fillStyle = civ.color;
      ctx.beginPath();
      ctx.moveTo(city.x, topY);
      ctx.lineTo(city.x + u * 0.62, topY + u * 0.16 + wave);
      ctx.lineTo(city.x, topY + u * 0.34);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = `${Math.max(8, u * 0.3)}px serif`;
      ctx.textAlign = "center";
      ctx.fillText(civ.symbol, city.x + u * 0.22, topY + u * 0.26 + wave * 0.5);
    }
  }
}
