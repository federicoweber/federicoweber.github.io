import { fromDistance } from "./tracker.js?v=11348213071b8de6";
import { emptyReminder, validateReminder, odometerMeters } from "./maintenance.js?v=11348213071b8de6";

export const STORAGE_KEY = "fwd.speedometer.v1";
export const SCHEMA_VERSION = 5;
export const vehicleKinds = ["Car", "Motorcycle", "Van", "Other"];
export const DEFAULT_UNIT = "mi";
export const STAT_KEYS = ["tripA", "tripB", "lifetime"];
const nonnegative = n => Number.isFinite(n) && n >= 0;
const iso = () => new Date().toISOString();

export function emptyStats() {
  return { distanceMeters: 0, drivingMs: 0, topSpeedMps: null, timedDistanceMeters: 0, gSampleMs: 0, gIntegral: 0, peakG: null };
}
export function averageG(stats) { return stats.gSampleMs > 0 ? stats.gIntegral / stats.gSampleMs : null; }
export function averageSpeed(stats) {
  return stats.drivingMs > 0 ? stats.timedDistanceMeters / (stats.drivingMs / 1000) : null;
}
export function makeVehicle({ name, kind = "Car", start = 0, unit = DEFAULT_UNIT }, id = crypto.randomUUID()) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40 || !vehicleKinds.includes(kind) || !nonnegative(start) || !["km", "mi"].includes(unit)) throw new Error("Enter a name and a valid starting odometer.");
  const startMeters = fromDistance(start, unit);
  if (!nonnegative(startMeters)) throw new Error("Starting odometer is too large.");
  return { id, name: trimmed, kind, unit, startMeters, trackedMeters: 0, manualAdjustmentMeters: 0, runTimeMs: 0, tripA: emptyStats(), tripB: emptyStats(), lifetime: emptyStats(), maintenance: emptyReminder(startMeters), createdAt: iso(), updatedAt: iso() };
}
export function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, selectedVehicleId: null, roadLookup: false, motionEnabled: true, theme: "system", vehicles: [] };
}
function validStats(stats) {
  return stats && [stats.distanceMeters, stats.drivingMs, stats.timedDistanceMeters].every(nonnegative)
    && stats.timedDistanceMeters <= stats.distanceMeters && (stats.topSpeedMps === null || nonnegative(stats.topSpeedMps))
    && [stats.gSampleMs, stats.gIntegral].every(nonnegative) && (stats.peakG === null || nonnegative(stats.peakG));
}
export function validateState(state) {
  if (!state || state.schemaVersion !== SCHEMA_VERSION
    || typeof state.roadLookup !== "boolean" || typeof state.motionEnabled !== "boolean" || (state.theme !== undefined && !["system", "light", "dark"].includes(state.theme)) || !Array.isArray(state.vehicles)) throw new Error("Unsupported or invalid local data format.");
  const ids = new Set();
  for (const v of state.vehicles) {
    if (!v || typeof v.id !== "string" || ids.has(v.id) || typeof v.name !== "string" || !v.name.trim()
      || v.name.length > 40 || !vehicleKinds.includes(v.kind) || !["km", "mi"].includes(v.unit) || ![v.startMeters, v.trackedMeters, v.runTimeMs].every(nonnegative)
      || !Number.isFinite(v.manualAdjustmentMeters) || !nonnegative(odometerMeters(v)) || !STAT_KEYS.every(key => validStats(v[key])) || !validateReminder(v.maintenance, odometerMeters(v), undefined, v.runTimeMs)) throw new Error("Invalid vehicle data.");
    ids.add(v.id);
  }
  if (state.selectedVehicleId !== null && !ids.has(state.selectedVehicleId)) throw new Error("Invalid selected vehicle.");
  return state;
}
export function migrateState(state) {
  if (state?.schemaVersion === 1) {
    if (!Array.isArray(state.vehicles)) throw new Error("Invalid legacy vehicle data.");
    state = { ...state, schemaVersion: 2, vehicles: state.vehicles.map(({tripMeters,...v}) => {
      if (!nonnegative(tripMeters)) throw new Error("Invalid legacy trip distance.");
      return { ...v, tripA: { ...emptyStats(), distanceMeters: tripMeters }, tripB: emptyStats(), lifetime: emptyStats() };
    }) };
  }
  if (state?.schemaVersion === 2) {
    if (!Array.isArray(state.vehicles)) throw new Error("Invalid legacy vehicle data.");
    state = { ...state, schemaVersion: 3, motionEnabled: true, vehicles: state.vehicles.map(v => ({
      ...v, ...Object.fromEntries(STAT_KEYS.map(key => [key, { ...emptyStats(), ...v[key] }])),
      maintenance: emptyReminder(v.startMeters + v.trackedMeters)
    })) };
  }
  if (state?.schemaVersion === 3) {
    if (!Array.isArray(state.vehicles) || !["km", "mi"].includes(state.unit)) throw new Error("Invalid legacy vehicle data.");
    const { unit, ...rest } = state;
    state = { ...rest, schemaVersion: 4, vehicles: state.vehicles.map(v => ({ ...v, unit })) };
  }
  if (state?.schemaVersion === 4 && Array.isArray(state.vehicles)) {
    state = { ...state, schemaVersion: 5, vehicles: state.vehicles.map(v => {
      if (!v || !v.maintenance) return v;
      // Older backups can only establish a lower bound from surviving driving counters.
      const runTimeMs = Object.hasOwn(v, "runTimeMs") ? v.runTimeMs : Math.max(...STAT_KEYS.map(key => v[key]?.drivingMs ?? 0));
      return { manualAdjustmentMeters: 0, ...v, runTimeMs, maintenance: { intervalMonths: 0, runIntervalMs: 0, lastServiceRunMs: runTimeMs, ...v.maintenance } };
    }) };
  }
  return state;
}
export function loadState(storage) {
  const raw = storage.getItem(STORAGE_KEY);
  return raw === null ? emptyState() : validateState(migrateState(JSON.parse(raw)));
}
export function saveState(storage, state) {
  storage.setItem(STORAGE_KEY, JSON.stringify(validateState(state)));
}
export function activeVehicle(state) { return state.vehicles.find(v => v.id === state.selectedVehicleId) ?? null; }
export function addVehicle(state, vehicle) {
  return validateState({ ...state, selectedVehicleId: vehicle.id, vehicles: [...state.vehicles, vehicle] });
}
export function selectVehicle(state, id) {
  if (!state.vehicles.some(v => v.id === id)) throw new Error("Vehicle does not exist.");
  return { ...state, selectedVehicleId: id };
}
export function updateVehicle(state, id, changes) {
  if (!state.vehicles.some(v => v.id === id)) throw new Error("Vehicle does not exist.");
  if (Object.hasOwn(changes, "startMeters")) throw new Error("Starting odometer cannot be changed after adding a vehicle.");
  return validateState({ ...state, vehicles: state.vehicles.map(v => v.id === id ? { ...v, ...changes, updatedAt: iso() } : v) });
}
export function setOdometer(state, id, readingMeters) {
  const v = state.vehicles.find(v => v.id === id);
  if (!v) throw new Error("Vehicle does not exist.");
  if (!nonnegative(readingMeters)) throw new Error("Enter a valid odometer reading.");
  // Do not erase a recorded service reading. The owner can edit the service
  // baseline separately if it was also incorrect.
  if (readingMeters < v.maintenance.lastServiceMeters - .01) throw new Error("The reading cannot be below the last service odometer. Review the maintenance reminder first.");
  return updateVehicle(state, id, { manualAdjustmentMeters: readingMeters - (v.startMeters + v.trackedMeters) });
}
export function recordSample(state, id, { meters = 0, drivingMs = 0, runMs = drivingMs, speed = null }) {
  if (![meters, drivingMs, runMs].every(nonnegative) || runMs < drivingMs || (speed !== null && !nonnegative(speed))) throw new Error("Invalid tracking sample.");
  const v = state.vehicles.find(v => v.id === id);
  if (!v) throw new Error("Vehicle does not exist.");
  const changes = { trackedMeters: v.trackedMeters + meters, runTimeMs: v.runTimeMs + runMs };
  for (const key of STAT_KEYS) {
    const stats = v[key];
    changes[key] = { ...stats, distanceMeters: stats.distanceMeters + meters, drivingMs: stats.drivingMs + drivingMs,
      timedDistanceMeters: stats.timedDistanceMeters + meters,
      topSpeedMps: speed === null ? stats.topSpeedMps : Math.max(stats.topSpeedMps ?? 0, speed) };
  }
  return updateVehicle(state, id, changes);
}
export function recordMotion(state, id, {gSampleMs, gIntegral, peakG}) {
  if (![gSampleMs, gIntegral, peakG].every(nonnegative)) throw new Error("Invalid motion sample.");
  const v = state.vehicles.find(v => v.id === id);
  if (!v) throw new Error("Vehicle does not exist.");
  const changes = Object.fromEntries(STAT_KEYS.map(key => [key, {...v[key], gSampleMs: v[key].gSampleMs + gSampleMs, gIntegral: v[key].gIntegral + gIntegral, peakG: Math.max(v[key].peakG ?? 0, peakG)}]));
  return updateVehicle(state, id, changes);
}
export function resetStats(state, id, key) {
  if (!STAT_KEYS.includes(key)) throw new Error("Invalid statistics counter.");
  return updateVehicle(state, id, { [key]: emptyStats() });
}
export function exportData(state, now = iso()) {
  return JSON.stringify({ app: "FWD Odometer", units: { distance: "meters", duration: "milliseconds", speed: "meters/second", acceleration: "g (gravity-compensated)" }, exportedAt: now, ...validateState(state) }, null, 2);
}

// Accept backups from either app (including earlier web schemas). Export
// metadata is intentionally not persisted. A malformed backup never replaces data.
export function importData(raw) {
  const data = validateState(migrateState(JSON.parse(raw)));
  return { schemaVersion: SCHEMA_VERSION, selectedVehicleId: data.selectedVehicleId,
    roadLookup: data.roadLookup, motionEnabled: data.motionEnabled, theme: data.theme ?? "system",
    vehicles: data.vehicles };
}
