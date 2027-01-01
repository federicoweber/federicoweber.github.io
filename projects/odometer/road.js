// Optional road enrichment. A request sends current coordinates to Overpass;
// no coordinates, map history, or responses are persisted by this app.
import { distanceBetween, toSpeed } from "./tracker.js?v=75795e9a244000fc";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
export const LOOKUP_INTERVAL_MS = 20000;
export const ROAD_MAX_AGE_MS = 45000;
export const ROAD_AREA_RADIUS = 550;
const allowedHighways = "motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|road";

export function parseSpeedLimitMps(value) {
  if (typeof value !== "string") return null;
  const match = /^\s*(\d{1,3}(?:\.\d+)?)\s*(mph|km\/h|kph)?\s*$/i.exec(value);
  if (!match) return null; // Never invent country defaults, conditional or symbolic limits.
  const number = Number(match[1]);
  if (number <= 0 || number > 300) return null;
  const mps = (match[2]?.toLowerCase() === "mph" ? number * 1609.344 : number * 1000) / 3600;
  return mps;
}
export function parseSpeedLimit(value, unit) {
  const mps = parseSpeedLimitMps(value);
  return mps === null ? null : Math.round(toSpeed(mps, unit));
}
export function speedSeverity(speedMps, limitMps) {
  if (!Number.isFinite(speedMps) || !Number.isFinite(limitMps)) return "normal";
  const overMph = toSpeed(speedMps - limitMps, "mi");
  return overMph + 1e-9 >= 20 ? "danger" : overMph + 1e-9 >= 10 ? "warning" : "normal";
}
function project(origin, p) {
  const longitude = ((p.lon - origin.longitude + 540) % 360) - 180;
  return [longitude * 111195 * Math.cos(origin.latitude * Math.PI / 180), (p.lat - origin.latitude) * 111195];
}
function wayDistance(fix, geometry) {
  let best = Infinity;
  if (!Array.isArray(geometry)) return best;
  for (let i = 1; i < geometry.length; i++) {
    const [ax, ay] = project(fix, geometry[i - 1]), [bx, by] = project(fix, geometry[i]);
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, (-(ax * dx + ay * dy)) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
export function matchRoad(fix, elements) {
  const ranked = (elements ?? []).filter(e => e.type === "way" && e.tags?.highway && e.geometry)
    .map(e => ({ e, distance: wayDistance(fix, e.geometry) })).filter(r => Number.isFinite(r.distance))
    .sort((a, b) => a.distance - b.distance);
  const closest = ranked[0];
  if (!closest || closest.distance > Math.min(35, Math.max(14, fix.accuracy + 8))) return null;
  const tags = closest.e.tags;
  const name = tags.name || tags.ref || null;
  const limit = tags.maxspeed ?? null;
  // At junctions/parallel ways, suppress conflicting metadata instead of claiming certainty.
  const rival = ranked.find(r => r.distance <= closest.distance + Math.max(6, Math.min(15, fix.accuracy)) &&
    ((r.e.tags.name || r.e.tags.ref || null) !== name || (r.e.tags.maxspeed ?? null) !== limit));
  if (rival) return null;
  const directionDependent = tags["maxspeed:forward"] || tags["maxspeed:backward"] || tags["maxspeed:conditional"] ||
    Object.keys(tags).some(key => key.startsWith("maxspeed:lanes") || key.includes("maxspeed:") && key.includes("conditional"));
  return { name, limit: directionDependent ? null : limit };
}
export async function lookupRoadArea(fix, signal, fetcher = fetch, radius = ROAD_AREA_RADIUS) {
  const query = '[out:json][timeout:8][maxsize:8388608];way(around:' + radius + ',' + fix.latitude.toFixed(5) + ',' + fix.longitude.toFixed(5) + ')["highway"~"^(' + allowedHighways + ')$"];out tags geom;';
  const response = await fetcher(OVERPASS_URL + "?data=" + encodeURIComponent(query), { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Map service unavailable");
  const data = await response.json();
  if (!Array.isArray(data.elements)) throw new Error("Invalid map data");
  return data.elements;
}
export async function lookupRoad(fix, signal, fetcher = fetch) {
  return matchRoad(fix, await lookupRoadArea(fix, signal, fetcher, 45));
}
export function roadStillCurrent(previousFix, fix, previousTime, now, radius = 70) {
  return !!previousFix && now - previousTime < ROAD_MAX_AGE_MS && distanceBetween(previousFix, fix) <= radius;
}
