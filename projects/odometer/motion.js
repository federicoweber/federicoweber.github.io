// Gravity-compensated acceleration from DeviceMotionEvent. Rotation rate is
// angular velocity, not acceleration; never substitute it for G force.
export const STANDARD_GRAVITY = 9.80665;
export function accelerationG(acceleration) {
  if (!acceleration || ![acceleration.x, acceleration.y, acceleration.z].every(Number.isFinite)) return null;
  const magnitude = Math.hypot(acceleration.x, acceleration.y, acceleration.z) / STANDARD_GRAVITY;
  return magnitude <= 8 ? magnitude : null;
}
export class MotionTracker {
  constructor() { this.reset(); }
  reset() { this.previousAt = null; this.filtered = null; }
  ingest(acceleration, now) {
    const raw = accelerationG(acceleration);
    if (raw === null || !Number.isFinite(now)) { this.reset(); return null; }
    const delta = this.previousAt === null ? 0 : now - this.previousAt;
    const durationMs = delta > 0 && delta <= 250 ? delta : 0;
    const alpha = durationMs ? 1 - Math.exp(-durationMs / 150) : 1;
    const g = this.filtered === null ? raw : this.filtered + alpha * (raw - this.filtered);
    this.previousAt = now; this.filtered = g;
    return {g, durationMs};
  }
}
