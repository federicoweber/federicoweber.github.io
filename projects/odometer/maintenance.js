const DAY_MS = 86400000;
export function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
}
export function dateMillis(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const result = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(result) && new Date(result).toISOString().slice(0,10) === value ? result : NaN;
}
export function emptyReminder(odometerMeters = 0, today = localDate()) {
  return { enabled: false, distanceIntervalMeters: 0, intervalDays: 0, lastServiceMeters: odometerMeters, lastServiceDate: today };
}
export function validateReminder(reminder, odometerMeters, today = localDate()) {
  return !!reminder && typeof reminder.enabled === "boolean"
    && Number.isFinite(reminder.distanceIntervalMeters) && reminder.distanceIntervalMeters >= 0
    && Number.isInteger(reminder.intervalDays) && reminder.intervalDays >= 0
    && Number.isFinite(reminder.lastServiceMeters) && reminder.lastServiceMeters >= 0 && reminder.lastServiceMeters <= odometerMeters + .01
    && Number.isFinite(dateMillis(reminder.lastServiceDate))
    && (!reminder.enabled || reminder.distanceIntervalMeters > 0 || reminder.intervalDays > 0);
}
export function reminderStatus(vehicle, today = localDate()) {
  const m = vehicle?.maintenance;
  if (!m?.enabled) return null;
  const odo = vehicle.startMeters + vehicle.trackedMeters;
  const remainingMeters = m.distanceIntervalMeters > 0 ? m.lastServiceMeters + m.distanceIntervalMeters - odo : null;
  const remainingDays = m.intervalDays > 0 ? m.intervalDays - Math.floor((dateMillis(today) - dateMillis(m.lastServiceDate)) / DAY_MS) : null;
  return { remainingMeters, remainingDays, due: remainingMeters !== null && remainingMeters <= 0 || remainingDays !== null && remainingDays <= 0 };
}
