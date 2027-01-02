// Pure GPS processing. GPS values are stored in SI units.
const R = 6371008.8;
const rad = degrees => degrees * Math.PI / 180;
export const METERS_PER_MILE = 1609.344;
export const toDistance = (meters, unit) => meters / (unit === "mi" ? METERS_PER_MILE : 1000);
export const fromDistance = (value, unit) => value * (unit === "mi" ? METERS_PER_MILE : 1000);
export const toSpeed = (metersPerSecond, unit) => metersPerSecond * (unit === "mi" ? 3600 / METERS_PER_MILE : 3.6);

export function distanceBetween(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

export const TRACKING = Object.freeze({
  maxAccuracy: 35,
  maxGapSeconds: 20,
  maxSpeedMps: 120,
  maxAgeMs: 10000,
  stationaryMps: 0.65
});

export function toFix(position) {
  const { latitude, longitude, accuracy, speed, heading } = position.coords;
  return { latitude, longitude, accuracy, speed, heading, timestamp: position.timestamp };
}
export function validFix(fix) {
  return Number.isFinite(fix.latitude) && Math.abs(fix.latitude) <= 90
    && Number.isFinite(fix.longitude) && Math.abs(fix.longitude) <= 180
    && Number.isFinite(fix.accuracy) && fix.accuracy >= 0
    && Number.isFinite(fix.timestamp);
}

export class GPSTracker {
  constructor() { this.reset(); }
  reset() { this.previous = null; this.anchor = null; this.previousSpeed = null; }

  ingest(fix, now = Date.now()) {
    const result = (status, speed = null, meters = 0, drivingMs = 0, runMs = 0) => ({ status, speed, meters, drivingMs, runMs });
    if (!validFix(fix) || now - fix.timestamp > TRACKING.maxAgeMs || fix.timestamp - now > 2000) {
      this.reset();
      return result("stale");
    }
    if (fix.accuracy > TRACKING.maxAccuracy) {
      this.reset();
      return result("weak");
    }
    const measured = Number.isFinite(fix.speed) && fix.speed >= 0 && fix.speed <= TRACKING.maxSpeedMps ? fix.speed : null;
    if (this.previous && fix.timestamp <= this.previous.timestamp) return result("duplicate");
    if (!this.previous || (fix.timestamp - this.previous.timestamp) / 1000 > TRACKING.maxGapSeconds) {
      this.previous = this.anchor = fix;
      this.previousSpeed = measured === null ? null : measured < TRACKING.stationaryMps ? 0 : measured;
      return result("locked", this.previousSpeed);
    }
    const elapsed = (fix.timestamp - this.previous.timestamp) / 1000;
    const step = distanceBetween(this.previous, fix);
    const noise = Math.max(3, Math.hypot(this.previous.accuracy, fix.accuracy) * 0.65);
    if (step > TRACKING.maxSpeedMps * elapsed + noise) {
      this.reset();
      return result("suspect");
    }
    // GPS hardware speed is preferable. Coordinate-derived speed is withheld
    // until displacement exceeds expected uncertainty.
    const anchorDistance = distanceBetween(this.anchor, fix);
    const anchorElapsed = (fix.timestamp - this.anchor.timestamp) / 1000;
    const threshold = Math.max(4, Math.hypot(this.anchor.accuracy, fix.accuracy) * 0.65);
    if (anchorElapsed > TRACKING.maxGapSeconds) this.anchor = this.previous;
    const distance = distanceBetween(this.anchor, fix);
    const duration = (fix.timestamp - this.anchor.timestamp) / 1000;
    const reliableMovement = distance >= Math.max(4, Math.hypot(this.anchor.accuracy, fix.accuracy) * 0.65);
    let speed = measured === null ? (reliableMovement && duration > 0 ? distance / duration : 0) : measured;
    if (speed < TRACKING.stationaryMps) speed = 0;
    const stationary = measured !== null && measured < TRACKING.stationaryMps;
    // Use only the interval between consecutive acceptable fixes. Estimate transitions
    // from rest to motion (or vice versa) at the interval midpoint.
    const wasMoving = this.previousSpeed !== null && this.previousSpeed > 0;
    const isMoving = speed > 0;
    const drivingMs = elapsed * 1000 * (wasMoving && isMoving ? 1 : wasMoving || isMoving ? 0.5 : 0);
    this.previous = fix;
    this.previousSpeed = speed;
    if (stationary) {
      // A stopped receiver can wander around a point; never accrue drift.
      this.anchor = fix;
      return result("locked", 0, 0, drivingMs, elapsed * 1000);
    }
    if (reliableMovement && speed > 0 && duration > 0 && distance <= TRACKING.maxSpeedMps * duration) {
      this.anchor = fix;
      return result("locked", speed, distance, drivingMs, elapsed * 1000);
    }
    // Refresh a genuinely stationary anchor rather than combining old drift.
    if (anchorElapsed > 12 && anchorDistance < threshold && speed === 0) this.anchor = fix;
    return result("locked", speed, 0, drivingMs, elapsed * 1000);
  }
}
