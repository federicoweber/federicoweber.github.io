const DAY_MS = 86400000;
export const HOUR_MS = 3600000;
// Manual corrections are kept separate from GPS-recorded mileage and stats.
export const odometerMeters = vehicle => vehicle.startMeters + vehicle.trackedMeters + (vehicle.manualAdjustmentMeters ?? 0);
export function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
}
export function dateMillis(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const result = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(result) && new Date(result).toISOString().slice(0,10) === value ? result : NaN;
}
// Calendar months, not fixed 30-day blocks. Clamp to the last day of the
// destination month (January 31 + one month = February 28/29).
export function monthDueDate(value, months) {
  if (!Number.isFinite(dateMillis(value)) || !Number.isInteger(months) || months < 0 || months > 1200) return null;
  const date = new Date(dateMillis(value));
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.toISOString().slice(0,10);
}
export function emptyReminder(odometerMeters = 0, today = localDate(), runTimeMs = 0) {
  return { enabled: false, distanceIntervalMeters: 0, intervalDays: 0, intervalMonths: 0, runIntervalMs: 0, lastServiceMeters: odometerMeters, lastServiceDate: today, lastServiceRunMs: runTimeMs };
}
export function validateReminder(reminder, odometerMeters, today = localDate(), runTimeMs = 0) {
  if (!reminder) return false;
  const months = reminder.intervalMonths === undefined ? 0 : reminder.intervalMonths;
  const hours = reminder.runIntervalMs === undefined ? 0 : reminder.runIntervalMs;
  const serviceRun = reminder.lastServiceRunMs === undefined ? 0 : reminder.lastServiceRunMs;
  return typeof reminder.enabled === "boolean"
    && Number.isFinite(reminder.distanceIntervalMeters) && reminder.distanceIntervalMeters >= 0
    && Number.isInteger(reminder.intervalDays) && reminder.intervalDays >= 0
    && Number.isInteger(months) && months >= 0 && months <= 1200 && !(months > 0 && reminder.intervalDays > 0)
    && Number.isFinite(hours) && hours >= 0
    && Number.isFinite(serviceRun) && serviceRun >= 0 && serviceRun <= runTimeMs + 1
    && Number.isFinite(reminder.lastServiceMeters) && reminder.lastServiceMeters >= 0 && reminder.lastServiceMeters <= odometerMeters + .01
    && Number.isFinite(dateMillis(reminder.lastServiceDate))
    && (months === 0 || Number.isFinite(dateMillis(monthDueDate(reminder.lastServiceDate, months))))
    && (!reminder.enabled || reminder.distanceIntervalMeters > 0 || reminder.intervalDays > 0 || months > 0 || hours > 0);
}
export function reminderStatus(vehicle, today = localDate()) {
  const m = vehicle?.maintenance;
  if (!m?.enabled) return null;
  const odo = odometerMeters(vehicle);
  const remainingMeters = m.distanceIntervalMeters > 0 ? m.lastServiceMeters + m.distanceIntervalMeters - odo : null;
  const dueDate = m.intervalMonths > 0 ? monthDueDate(m.lastServiceDate, m.intervalMonths) : null;
  const remainingDays = dueDate ? Math.floor((dateMillis(dueDate) - dateMillis(today)) / DAY_MS)
    : m.intervalDays > 0 ? m.intervalDays - Math.floor((dateMillis(today) - dateMillis(m.lastServiceDate)) / DAY_MS) : null;
  const remainingRunMs = m.runIntervalMs > 0 ? m.lastServiceRunMs + m.runIntervalMs - vehicle.runTimeMs : null;
  const due = [remainingMeters, remainingDays, remainingRunMs].some(value => value !== null && value <= 0);
  const intervalDays = dueDate ? (dateMillis(dueDate) - dateMillis(m.lastServiceDate)) / DAY_MS : m.intervalDays;
  const soon = !due && (
    remainingMeters !== null && remainingMeters <= m.distanceIntervalMeters * .1 ||
    remainingRunMs !== null && remainingRunMs <= m.runIntervalMs * .1 ||
    remainingDays !== null && remainingDays <= Math.max(1, Math.ceil(intervalDays * .1))
  );
  return { remainingMeters, remainingDays, dueDate, remainingRunMs, due, soon };
}

// Normalize an editor draft. Only active reminders use their associated
// baseline. A missing active baseline starts at the current reading/date.
export function reminderFromDraft(vehicle, draft, today = localDate()) {
  const previous = vehicle.maintenance;
  if (!draft.enabled) return { ...previous, enabled: false };
  const { distanceIntervalMeters, intervalMonths, intervalDays, runIntervalMs } = draft;
  const odo = odometerMeters(vehicle);
  const reminder = {
    enabled: true, distanceIntervalMeters, intervalMonths, intervalDays, runIntervalMs,
    lastServiceMeters: distanceIntervalMeters > 0 ? draft.lastServiceMeters ?? odo : previous.lastServiceMeters,
    lastServiceDate: intervalMonths > 0 || intervalDays > 0 ? draft.lastServiceDate || today : previous.lastServiceDate,
    lastServiceRunMs: runIntervalMs > 0 ? draft.lastServiceRunMs ?? vehicle.runTimeMs : previous.lastServiceRunMs
  };
  if (draft.markServiced) {
    reminder.lastServiceMeters = odo; reminder.lastServiceDate = today; reminder.lastServiceRunMs = vehicle.runTimeMs;
  }
  if (!validateReminder(reminder, odo, today, vehicle.runTimeMs) || reminder.lastServiceDate > today) throw new Error("Enter at least one positive interval, and valid last-service readings for the intervals you use.");
  return reminder;
}
export function maintenanceCycle(vehicle) {
  const m = vehicle.maintenance;
  if (!m?.enabled) return null;
  return JSON.stringify([m.distanceIntervalMeters, m.intervalMonths, m.intervalDays, m.runIntervalMs,
    m.distanceIntervalMeters > 0 ? m.lastServiceMeters : null,
    m.intervalMonths > 0 || m.intervalDays > 0 ? m.lastServiceDate : null,
    m.runIntervalMs > 0 ? m.lastServiceRunMs : null]);
}
export function maintenanceAlerts(vehicles, sent, today = localDate()) {
  return vehicles.flatMap(v => {
    const cycle = maintenanceCycle(v);
    if (!cycle || !reminderStatus(v,today)?.due || sent[v.id] === cycle) return [];
    return [{ id: v.id, name: v.name, cycle }];
  });
}
