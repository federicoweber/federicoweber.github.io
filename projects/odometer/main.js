import { GPSTracker, toFix, toDistance, fromDistance, toSpeed, distanceBetween, TRACKING } from "./tracker.js?v=11348213071b8de6";
import { activeVehicle, addVehicle, averageG, averageSpeed, emptyState, exportData, importData, loadState, makeVehicle, recordMotion, recordSample, resetStats, saveState, selectVehicle, STAT_KEYS, STORAGE_KEY, DEFAULT_UNIT, updateVehicle, setOdometer } from "./store.js?v=11348213071b8de6";
import { lookupRoadArea, matchRoad, ROAD_AREA_RADIUS, LOOKUP_INTERVAL_MS, parseSpeedLimit, parseSpeedLimitMps, roadStillCurrent, speedSeverity } from "./road.js?v=11348213071b8de6";

import { emptyReminder, localDate, reminderStatus, HOUR_MS, reminderFromDraft, maintenanceCycle, maintenanceAlerts, odometerMeters } from "./maintenance.js?v=11348213071b8de6";
import { drawMiniMap } from "./minimap.js?v=11348213071b8de6";
import { MotionTracker } from "./motion.js?v=11348213071b8de6";
import { viewportDimensions, PANELS, wrapPanel, readPanel, savePanel } from "./viewport.js?v=11348213071b8de6";

const $ = id => document.getElementById(id);
const tracker = new GPSTracker();
const motionTracker = new MotionTracker();
let motionG = null, motionAt = 0, motionDisplayAt = 0, motionListening = false;
let motionBatch = {gSampleMs:0,gIntegral:0,peakG:0};
let maintenanceVehicleId = null, legacyMaintenanceDays = 0, markMaintenanceServiced = false;
let state = emptyState(), storageBlocked = false;
let watchId = null, tracking = false, paused = false, generation = 0, lastFix = null, lastGoodAt = 0, speed = null;
let gpsStatus = "standby", gpsDetail = "Add a vehicle from the menu to begin.";
let road = null, roadArea = null, roadFix = null, roadTime = 0, roadStatus = "disabled", pendingRoad = null, requestedAt = 0;
let wakeLock = null, deferredInstall = null, editingId = null, odometerEdited = false, editorUnit = DEFAULT_UNIT;
let confirmCallback = null;
let notice = "";
try { state = loadState(localStorage); } catch {
  storageBlocked = true; notice = "Local data could not be loaded. Existing data has not been overwritten. Check browser storage or export the raw data before clearing anything.";
}
if (activeVehicle(state)) gpsDetail = "Ready to track. Start GPS when you are ready.";
const segments = Array.from({ length: 32 }, () => {
  const el = document.createElement("i"); el.style.setProperty("--i", $("segments").children.length); $("segments").append(el); return el;
});
const selectedUnit = () => activeVehicle(state)?.unit ?? DEFAULT_UNIT;
const speedUnit = () => selectedUnit() === "mi" ? "mph" : "km/h";
const formatDistance = (meters, unit = selectedUnit()) => toDistance(meters, unit).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatInput = meters => String(Number(toDistance(meters, selectedUnit()).toFixed(6)));
const formatTime = ms => {
  const sec = Math.floor(ms / 1000);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(n => String(n).padStart(2, "0")).join(":");
};
const formatSpeed = mps => mps === null ? "—" : String(Math.round(toSpeed(mps, selectedUnit())));
function renderStats(vehicle) {
  for (const key of STAT_KEYS) {
    const stats = vehicle?.[key];
    $(key + "-average").textContent = stats ? formatSpeed(averageSpeed(stats)) : "—";
    $(key + "-top").textContent = stats ? formatSpeed(stats.topSpeedMps) : "—";
    $(key + "-distance").textContent = stats ? formatDistance(stats.distanceMeters) : "—";
    $(key + "-time").textContent = stats ? formatTime(stats.drivingMs) : "—";
    const gAvg = stats ? averageG(stats) : null;
    $(key + "-g-average").textContent = gAvg === null ? "—" : gAvg.toFixed(2);
    $(key + "-g-peak").textContent = stats?.peakG == null ? "—" : stats.peakG.toFixed(2);
    $("reset-" + key).disabled = !stats || storageBlocked || (stats.distanceMeters === 0 && stats.drivingMs === 0 && stats.topSpeedMps === null && stats.peakG === null);
  }
  document.querySelectorAll(".stat-distance-unit").forEach(el => el.textContent = selectedUnit());
  document.querySelectorAll(".stat-speed-unit").forEach(el => el.textContent = speedUnit());
}

function showNotice(message) {
  notice = message;
  $("notice").textContent = notice;
  $("notice").hidden = !notice;
}
function commit(next) {
  if (storageBlocked) { showNotice("Local storage is unavailable. Existing data has not been changed."); return false; }
  try {
    saveState(localStorage, next);
    state = next;
    return true;
  } catch {
    // Do not silently show unsaved odometer increments.
    showNotice("Unable to save vehicle data. Tracking paused to prevent unsaved distance.");
    stopGPS("storage", "Local storage error");
    return false;
  }
}
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
function setTheme(theme = "system") {
  const dark = theme === "dark" || (theme === "system" && systemTheme.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#25241f" : "#6e6a63";
}
const onThemeChange = () => { if (!state.theme || state.theme === "system") render(); };
if (systemTheme.addEventListener) systemTheme.addEventListener("change",onThemeChange);
else systemTheme.addListener(onThemeChange);
function renderStatus() {
  const online = navigator.onLine;
  $("network").classList.toggle("online", online);
  $("network-text").textContent = online ? "ONLINE" : "OFFLINE";
  $("gps-state").className = "gps-state " + gpsStatus;
  const labels = { standby: "STANDBY", paused: "PAUSED", searching: "ACQUIRING", locked: "LOCKED", weak: "WEAK SIGNAL", stale: "NO FIX", suspect: "NO FIX", denied: "DENIED", error: "NO FIX", storage: "ERROR" };
  $("gps-text").textContent = labels[gpsStatus] || "STANDBY";
  $("gps-accuracy").textContent = lastFix && gpsStatus === "locked" ? "±" + Math.round(lastFix.accuracy) + " m" : "—";
  $("gps-detail").textContent = gpsDetail;
  document.querySelector(".signal-symbol").classList.toggle("locked", gpsStatus === "locked");
}
function renderRoad() {
  $("road-enable").hidden = state.roadLookup;
  $("road-inline").hidden = !state.roadLookup;
  $("limit-readout").hidden = !state.roadLookup;
  $("road-attribution").hidden = !state.roadLookup;
  let status = !state.roadLookup ? "disabled" : !navigator.onLine ? "offline" : roadStatus === "disabled" ? "waiting" : roadStatus;
  let limit = status === "available" ? parseSpeedLimit(road?.limit, selectedUnit()) : null;
  let roadName = status === "available" ? road?.name : null;
  const labels = { disabled: "DISABLED", offline: "OFFLINE", waiting: "WAITING FOR GPS", loading: "LOOKING UP", available: "MAP ESTIMATE", unknown: "NO MATCH", error: "UNAVAILABLE" };
  $("road-status").textContent = labels[status] || "WAITING FOR GPS";
  $("road-limit").textContent = limit ?? "—";
  $("limit-readout").setAttribute("aria-label", limit === null ? "Mapped speed limit unavailable" : "Mapped speed limit " + limit + " " + speedUnit());
  $("road-name").textContent = roadName || "—";
  $("road-detail").textContent = {
    disabled: "Optional online lookup", offline: "GPS tracking still works offline",
    waiting: "Waiting for an accurate GPS fix", loading: "Checking OpenStreetMap",
    available: limit === null ? "Speed limit not mapped" : "Check posted signs",
    unknown: "No confident road match", error: "Map service unavailable"
  }[status] || "Waiting for GPS";
  return { limit, limitMps: status === "available" ? parseSpeedLimitMps(road?.limit) : null };
}
function renderMaintenance(vehicle) {
  const status = reminderStatus(vehicle);
  const badge = $("maintenance-badge");
  const indicator = $("maintenance-indicator");
  indicator.hidden = !status || !(status.soon || status.due);
  indicator.classList.toggle("due", !!status?.due);
  indicator.setAttribute("aria-label", status?.due ? "Service due. Review reminder" : "Service approaching. Review reminder");
  indicator.title=status?.due?"Service due":"Service approaching";
  badge.hidden = !status;
  if (!status) return;
  badge.classList.toggle("soon", status.soon);
  badge.classList.toggle("due", status.due);
  const labels = [];
  if (status.remainingMeters !== null) labels.push(formatDistance(Math.abs(status.remainingMeters)) + " " + selectedUnit() + (status.remainingMeters <= 0 ? " overdue" : " remaining"));
  if (status.remainingDays !== null) labels.push(Math.abs(status.remainingDays) + " d" + (status.remainingDays <= 0 ? " overdue" : " remaining"));
  if (status.remainingRunMs !== null) labels.push((Math.abs(status.remainingRunMs) / HOUR_MS).toFixed(1) + " h " + (status.remainingRunMs <= 0 ? "overdue" : "remaining"));
  badge.textContent = (status.due ? "SERVICE DUE · " : status.soon ? "SERVICE SOON · " : "SERVICE · ") + labels.join(" / ");
}
const MAINTENANCE_ALERT_KEY = "fwd.maintenance.alerts.v1";
const maintenanceNotificationSupported = isSecureContext && "Notification" in window && "serviceWorker" in navigator;
let maintenanceNotificationBusy = false;
function readMaintenanceAlerts() {
  try { return Object.assign(Object.create(null),JSON.parse(localStorage.getItem(MAINTENANCE_ALERT_KEY) || "{}")); }
  catch { return Object.create(null); }
}
function updateMaintenanceNotificationUI() {
  const permission = maintenanceNotificationSupported ? Notification.permission : "unavailable";
  $("maintenance-notifications").disabled = permission !== "default";
  $("maintenance-notifications").textContent = permission === "granted" ? "Notifications enabled" : "Enable notifications";
  $("maintenance-notification-status").textContent = ({
    unavailable:"System notifications are unavailable here. On iPhone, install Odometer to the Home Screen. In-app reminders still work.",
    denied:"Notifications are blocked. On iPhone, install Odometer to the Home Screen and check notification permissions in Settings.",
    granted:"Service alerts appear while Odometer is running. Closed web apps cannot schedule offline notifications.",
    default:"Allow device notifications for service reminders while Odometer is running."
  })[permission];
}
async function checkMaintenanceNotifications() {
  if (!maintenanceNotificationSupported || Notification.permission !== "granted" || maintenanceNotificationBusy || storageBlocked) return;
  const sent = readMaintenanceAlerts();
  const active = new Map(state.vehicles.map(v=>[v.id,maintenanceCycle(v)]));
  const obsolete = Object.keys(sent).filter(id => !active.get(id) || active.get(id) !== sent[id]);
  const alerts = maintenanceAlerts(state.vehicles,sent);
  if (!obsolete.length && !alerts.length) return;
  maintenanceNotificationBusy = true;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.active) return;
    for (const id of obsolete) {
      // Dismiss a stale delivered alert after servicing, disabling or deleting.
      if (typeof reg.getNotifications === "function") {
        for (const n of await reg.getNotifications({tag:"fwd-maintenance:"+id})) n.close();
      }
      delete sent[id];
    }
    for (const alert of alerts) {
      const v=state.vehicles.find(item=>item.id===alert.id);
      if (!v || maintenanceCycle(v)!==alert.cycle || !reminderStatus(v)?.due) continue;
      // Check again immediately before display in case another open tab sent it.
      if (readMaintenanceAlerts()[alert.id]===alert.cycle) continue;
      await reg.showNotification("Service due · "+v.name,{
        body:"A maintenance interval has been reached. Open Odometer to review the reminder.",
        tag:"fwd-maintenance:"+alert.id, icon:new URL("./assets/icon-192.png",document.baseURI).href
      });
      sent[alert.id]=alert.cycle;
      localStorage.setItem(MAINTENANCE_ALERT_KEY,JSON.stringify(sent));
    }
    localStorage.setItem(MAINTENANCE_ALERT_KEY,JSON.stringify(sent));
  } catch { /* The in-app due indicator remains available if OS delivery fails. */ }
  finally { maintenanceNotificationBusy=false; }
}
async function enableMaintenanceNotifications() {
  if (maintenanceNotificationSupported && Notification.permission==="default") {
    try { await Notification.requestPermission(); } catch {}
  }
  updateMaintenanceNotificationUI();
  void checkMaintenanceNotifications();
}
function renderMotion() {
  $("g-value").textContent = motionG !== null && Date.now() - motionAt < 1500 ? motionG.toFixed(2) : "—";
}
function render() {
  const v = activeVehicle(state);
  setTheme(state.theme);
  $("vehicle-name").textContent = v ? v.name : "Select vehicle";
  $("vehicle-name").title = v?.name ?? "Select vehicle";
  renderMaintenance(v); renderMotion(); void checkMaintenanceNotifications();
  $("speed-display-unit").textContent = speedUnit();
  $("distance-unit").textContent = selectedUnit().toUpperCase();
  $("odometer-value").textContent = v ? formatDistance(odometerMeters(v)) : "—";
  $("odometer-value").style.setProperty("--digits", Math.max(5,$("odometer-value").textContent.length));
  $("odometer-detail").textContent = v ? formatDistance(v.trackedMeters) + " GPS recorded" + (v.manualAdjustmentMeters ? " · " + (v.manualAdjustmentMeters>0?"+":"−") + formatDistance(Math.abs(v.manualAdjustmentMeters)) + " manual" : "") : "Starting reading + distance recorded";
  renderStats(v);
  $("tracking-button").disabled = storageBlocked || !v;
  $("tracking-icon").textContent = tracking ? "Ⅱ" : "▶";
  $("tracking-label").textContent = tracking ? "Pause GPS" : paused ? "Resume GPS" : "Start GPS";

  renderStatus();
  const {limit, limitMps} = renderRoad();
  const numericSpeed = speed === null ? null : Math.round(toSpeed(speed, selectedUnit()));
  $("speed-value").textContent = numericSpeed ?? "—";
  const glyphWidth = value => [...String(value)].reduce((sum, digit) => sum + (digit === "1" ? .3 : digit === "—" ? 1 : 1.03), 0);
  const width = glyphWidth(numericSpeed ?? "—") + (state.roadLookup ? .36 * (glyphWidth(limit ?? "—") + .6) : .55);
  document.querySelector(".current-speed").style.setProperty("--readout-width", Math.max(1.45,width+.15));
  const scaleMax = selectedUnit() === "km" ? 240 : 160;
  for (let i = 0; i < 5; i++) $("scale-labels").children[i].textContent = Math.round(scaleMax * i / 4);
  for (let i = 0; i < segments.length; i++) {
    segments[i].classList.toggle("active", numericSpeed !== null && numericSpeed / scaleMax * segments.length >= i + 1);
    segments[i].classList.toggle("limit", limit !== null && i === Math.min(segments.length - 1, Math.floor(limit / scaleMax * segments.length)));
  }
  const severity = speedSeverity(speed, limitMps), panel = document.querySelector(".speed-panel");
  panel.classList.toggle("warning", severity === "warning");
  panel.classList.toggle("danger", severity === "danger");
  const visibleMap = !!(state.roadLookup && navigator.onLine && tracking && gpsStatus === "locked" && lastFix && roadArea?.length);
  $("mini-map").hidden = !visibleMap;
  if (visibleMap) drawMiniMap($("map-canvas"), lastFix, roadArea, document.documentElement.dataset.theme);
  else { const canvas = $("map-canvas"); canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height); }
  for (const el of document.querySelectorAll(".distance-value")) el.style.setProperty("--digits", Math.max(5, el.textContent.length));
  showNotice(notice);
}
function clearRoad(status = state.roadLookup ? "waiting" : "disabled") {
  pendingRoad?.controller.abort();
  pendingRoad = null; road = null; roadArea = null; roadFix = null; roadTime = 0; roadStatus = status;
}
function expireRoad(fix) {
  // Re-match each fresh GPS fix against the small in-memory road area, so
  // names/limits follow turns instead of reusing a stale nearest road.
  if (roadArea && roadStillCurrent(roadFix, fix, roadTime, Date.now(), ROAD_AREA_RADIUS-70)) {
    road=matchRoad(fix,roadArea);
    roadStatus=road?"available":"unknown";
  } else if (roadArea) {
    road=null; roadArea=null; roadStatus=pendingRoad?"loading":"waiting";
  }
}
async function updateRoad(fix) {
  if (!state.roadLookup || !navigator.onLine || !tracking || document.hidden) return;
  expireRoad(fix);
  const now=Date.now();
  if (pendingRoad || now-requestedAt<LOOKUP_INTERVAL_MS) return;
  if (roadArea && roadStillCurrent(roadFix,fix,roadTime,now,120) && now-roadTime<40000) return;
  requestedAt=now;
  const request={controller:new AbortController(),generation};
  pendingRoad=request;
  if(!road)roadStatus="loading";
  const timeout=setTimeout(()=>request.controller.abort(),12000);
  try {
    const elements=await lookupRoadArea(fix,request.controller.signal);
    if(pendingRoad!==request||request.generation!==generation||!tracking||!lastFix||!navigator.onLine||!state.roadLookup)return;
    if(!roadStillCurrent(fix,lastFix,now,Date.now(),ROAD_AREA_RADIUS-70)){road=null;roadArea=null;roadStatus="waiting";return;}
    roadFix=fix;roadTime=now;roadArea=elements;expireRoad(lastFix);
  } catch {
    if(pendingRoad===request&&!roadArea){road=null;roadStatus="error";}
  } finally {
    clearTimeout(timeout);if(pendingRoad===request){pendingRoad=null;render();}
  }
}
async function requestWakeLock() {
  if (!tracking || document.hidden || !navigator.wakeLock || wakeLock) return;
  const token = generation;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!tracking || token !== generation || document.hidden) { await lock.release(); return; }
    wakeLock = lock;
    lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = null; });
  } catch { /* Not supported or permitted; app still works. */ }
}
function flushMotion() {
  if (motionBatch.gSampleMs <= 0 || !activeVehicle(state) || storageBlocked) return;
  const batch = motionBatch; motionBatch = {gSampleMs:0,gIntegral:0,peakG:0};
  commit(recordMotion(state, state.selectedVehicleId, batch));
}
function motionEvent(event) {
  if (!tracking || document.hidden || !state.motionEnabled) return;
  const sample = motionTracker.ingest(event.acceleration, performance.now());
  if (!sample) { motionG = null; renderMotion(); return; }
  motionG = sample.g; motionAt = Date.now();
  if (motionAt - motionDisplayAt >= 100) { motionDisplayAt = motionAt; renderMotion(); }
  if (gpsStatus !== "locked" || speed === null || speed <= 0 || motionAt - lastGoodAt > TRACKING.maxAgeMs || sample.durationMs <= 0) return;
  motionBatch.gSampleMs += sample.durationMs;
  motionBatch.gIntegral += sample.g * sample.durationMs;
  motionBatch.peakG = Math.max(motionBatch.peakG,sample.g);
  if (motionBatch.gSampleMs >= 1000) { flushMotion(); renderStats(activeVehicle(state)); }
}
async function startMotion(token) {
  if (!state.motionEnabled || !isSecureContext || !("DeviceMotionEvent" in window)) return;
  try {
    if (typeof DeviceMotionEvent.requestPermission === "function" && await DeviceMotionEvent.requestPermission() !== "granted") return;
    if (!tracking || token !== generation || !state.motionEnabled) return;
    if (!motionListening) { window.addEventListener("devicemotion",motionEvent,{passive:true}); motionListening=true; }
  } catch { /* Motion access is optional. GPS continues. */ }
}
function endMotion(flush = true) {
  if (flush) flushMotion();
  if (motionListening) window.removeEventListener("devicemotion",motionEvent);
  motionListening=false; motionG=null; motionTracker.reset(); motionBatch={gSampleMs:0,gIntegral:0,peakG:0};
}
function playPowerOn() {
  const app=$("app"); app.classList.remove("power-on"); void app.offsetWidth; app.classList.add("power-on");
  setTimeout(()=>app.classList.remove("power-on"),1000);
}
function stopGPS(status = "paused", detail = "GPS paused. Your distance is saved.") {
  generation++;
  endMotion();
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null; tracking = false; tracker.reset(); lastFix = null; lastGoodAt = 0; speed = null;
  clearRoad();
  if (wakeLock) { void wakeLock.release(); wakeLock = null; }
  paused = status === "paused"; gpsStatus = status; gpsDetail = detail;
  render();
}
function acceptPosition(position, id, token) {
  if (token !== generation || !tracking || activeVehicle(state)?.id !== id || document.hidden) return;
  const fix = toFix(position), data = tracker.ingest(fix);
  if (data.status === "duplicate") return;
  if (data.status !== "locked") {
    gpsStatus = data.status; speed = null; lastFix = null; clearRoad();
    gpsDetail = data.status === "weak" ? "GPS accuracy too low. Distance not recorded." : "Waiting for a reliable GPS fix.";
    render(); return;
  }
  $("app").classList.remove("power-on");
  gpsStatus = "locked"; lastFix = fix; lastGoodAt = Date.now(); speed = data.speed;
  gpsDetail = speed === null ? "GPS locked. Waiting for movement." : "Recording distance";
  const v = activeVehicle(state);
  if (!v) return;
  const hasNewPeak = data.speed !== null && STAT_KEYS.some(key => v[key].topSpeedMps === null || data.speed > v[key].topSpeedMps);
  if ((data.meters > 0 || data.runMs > 0 || hasNewPeak) && !commit(recordSample(state, id, data))) return;
  void updateRoad(fix);
  render();
}
function startGPS() {
  const vehicle = activeVehicle(state);
  if (!vehicle || storageBlocked) return;
  if (!isSecureContext || !navigator.geolocation) {
    stopGPS("error", "GPS requires HTTPS or localhost and a supported browser."); return;
  }
  tracker.reset(); clearRoad(); requestedAt = 0;
  const token = ++generation;
  gpsStatus = "searching"; gpsDetail = "Waiting for a GPS fix…"; tracking = true; paused = false;
  playPowerOn(); void startMotion(token);
  try {
    watchId = navigator.geolocation.watchPosition(
      position => acceptPosition(position, vehicle.id, token),
      error => {
        if (!tracking || token !== generation) return;
        if (error.code === 1) { stopGPS("denied", "Location permission denied. Allow location access, then try again."); return; }
        gpsStatus = "searching"; gpsDetail = error.code === 3 ? "GPS timed out. Still waiting for a fix." : "Position unavailable. Waiting for GPS.";
        speed = null; tracker.reset(); lastFix = null; clearRoad(); render();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
    void requestWakeLock();
  } catch {
    stopGPS("error", "GPS could not start.");
  }
  render();
}

function openVehicleMenu() {
  closeVehicleDropdown(false);
  renderVehicleList();
  $("theme-select").value = state.theme || "system";
  $("motion-toggle").checked = state.motionEnabled; $("motion-toggle").disabled = storageBlocked;
  $("maintenance-settings").disabled = !activeVehicle(state) || storageBlocked;
  $("road-toggle").checked = state.roadLookup; $("road-toggle").disabled = storageBlocked;
  $("theme-select").disabled = storageBlocked;
  $("add-vehicle").disabled = storageBlocked; $("install-button").hidden = !deferredInstall;
  if (!$("menu-dialog").open) $("menu-dialog").showModal();
}
function closeMenu() { if ($("menu-dialog").open) $("menu-dialog").close(); }
function switchVehicle(id) {
  if (storageBlocked || !state.vehicles.some(v => v.id === id)) return false;
  if (id !== state.selectedVehicleId) {
    if (tracking) stopGPS("standby", "Vehicle changed. Start GPS to record this vehicle.");
    if (!commit(selectVehicle(state, id))) return false;
    paused = false; gpsStatus = "standby"; gpsDetail = "Ready to track. Start GPS when you are ready.";
  }
  render();
  return true;
}
function renderQuickVehicleList() {
  const list = $("quick-vehicle-list"); list.replaceChildren();
  for (const v of state.vehicles) {
    const select = document.createElement("button");
    const selected = v.id === state.selectedVehicleId;
    select.className = "button vehicle-select" + (selected ? " selected" : "");
    select.type = "button"; select.disabled = storageBlocked;
    select.setAttribute("aria-pressed", String(selected));
    const content = document.createElement("span");
    const name = document.createElement("span"); name.className = "quick-vehicle-name"; name.textContent = v.name;
    const meta = document.createElement("span"); meta.className = "vehicle-meta";
    meta.textContent = v.kind + " · " + formatDistance(odometerMeters(v), v.unit) + " " + v.unit;
    content.append(name, meta); select.append(content);
    if (selected) {
      const check = document.createElement("span"); check.className = "vehicle-check"; check.textContent = "✓"; check.setAttribute("aria-hidden", "true"); select.append(check);
    }
    select.addEventListener("click", () => { if (switchVehicle(v.id)) closeVehicleDropdown(); });
    list.append(select);
  }
  $("quick-add-vehicle").disabled = storageBlocked;
}
function closeVehicleDropdown(restoreFocus = true) {
  if ($("vehicle-dropdown").hidden) return;
  $("vehicle-dropdown").hidden = true;
  $("vehicle-button").setAttribute("aria-expanded", "false");
  if (restoreFocus) $("vehicle-button").focus();
}
function openVehicleDropdown() {
  renderQuickVehicleList();
  $("vehicle-dropdown").hidden = false;
  $("vehicle-button").setAttribute("aria-expanded", "true");
}
function renderVehicleList() {
  const list = $("vehicle-list"); list.replaceChildren();
  if (!state.vehicles.length) {
    const p = document.createElement("p"); p.className = "dialog-note"; p.textContent = "No vehicles yet. Add one to start recording."; list.append(p);
  }
  for (const v of state.vehicles) {
    const row = document.createElement("div"); row.className = "vehicle-row";
    const select = document.createElement("button"); select.className = "button vehicle-select" + (v.id === state.selectedVehicleId ? " selected" : "");
    select.type = "button"; select.disabled = storageBlocked;
    select.setAttribute("aria-pressed", String(v.id === state.selectedVehicleId));
    const title = document.createElement("span"); title.textContent = v.name;
    const meta = document.createElement("span"); meta.className = "vehicle-meta"; meta.textContent = v.kind + " · " + formatDistance(odometerMeters(v), v.unit) + " " + v.unit;
    select.append(title, meta);
    select.addEventListener("click", () => {
      if (switchVehicle(v.id)) closeMenu();
    });
    const edit = document.createElement("button"); edit.className = "button button-ghost"; edit.type = "button"; edit.textContent = "Edit"; edit.disabled = storageBlocked;
    edit.setAttribute("aria-label", "Edit " + v.name);
    edit.addEventListener("click", () => { closeMenu(); openVehicleForm(v.id); });
    row.append(select, edit); list.append(row);
  }
}
function openVehicleForm(id = null) {
  if (storageBlocked) return;
  editingId = id;
  const v = id ? state.vehicles.find(item => item.id === id) : null;
  $("vehicle-dialog-title").textContent = v ? "EDIT VEHICLE" : "ADD VEHICLE";
  $("vehicle-input").value = v ? v.name : "";
  $("kind-input").value = v ? v.kind : "Car";
  $("start-field").hidden = !!v; $("start-input").disabled = !!v;
  $("start-input").value = "0";
  $("vehicle-unit").value = v?.unit ?? DEFAULT_UNIT;
  $("form-distance-unit").textContent = $("vehicle-unit").value;
  $("start-note").textContent = "New GPS distance is added to this starting reading. The total can be corrected later.";
  editorUnit = v?.unit ?? DEFAULT_UNIT; odometerEdited=false;
  $("odometer-edit-field").hidden=!v;
  $("odometer-edit-input").disabled=!v || (tracking && state.selectedVehicleId===v.id);
  $("odometer-edit-input").value=v?Number(toDistance(odometerMeters(v),editorUnit).toFixed(6)):"";
  $("edit-distance-unit").textContent=editorUnit;
  $("odometer-edit-note").textContent=tracking && v?.id===state.selectedVehicleId
    ?"Pause GPS before correcting the odometer.":"Enter the actual vehicle reading to include untracked mileage. Recorded trip statistics stay unchanged.";
  $("form-error").hidden = true; $("delete-vehicle").hidden = !v;
  $("vehicle-dialog").showModal();
}
function askConfirm(title, message, action, callback) {
  $("confirm-title").textContent = title; $("confirm-message").textContent = message; $("confirm-ok").textContent = action;
  confirmCallback = callback;
  $("confirm-dialog").showModal();
}
function enableRoadLookup() {
  askConfirm("ONLINE ROAD DATA", "Nearby road geometry, road names and mapped limits require sharing your current coordinates with the OpenStreetMap Overpass service. No route history is stored. Enable optional lookup?", "Enable", () => {
    if (commit({ ...state, roadLookup: true })) {
      clearRoad("waiting"); requestedAt = 0; if (lastFix) void updateRoad(lastFix);
      $("road-toggle").checked = true; render();
    }
  });
}
function disableRoadLookup() {
  if (commit({ ...state, roadLookup: false })) { clearRoad("disabled"); render(); }
}
$("menu-button").addEventListener("click", openVehicleMenu);
$("vehicle-button").addEventListener("click", () => { if ($("vehicle-dropdown").hidden) openVehicleDropdown(); else closeVehicleDropdown(); });
$("quick-add-vehicle").addEventListener("click", () => { closeVehicleDropdown(); openVehicleForm(); });
document.addEventListener("pointerdown", e => {
  if (!e.target.closest("#vehicle-button,#vehicle-dropdown")) closeVehicleDropdown(false);
});
document.addEventListener("focusin", e => {
  if (!e.target.closest("#vehicle-button,#vehicle-dropdown")) closeVehicleDropdown(false);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("vehicle-dropdown").hidden) { e.preventDefault(); closeVehicleDropdown(); }
});
$("vehicle-unit").addEventListener("change", e => {
  const nextUnit=e.target.value;
  $("form-distance-unit").textContent=nextUnit; $("edit-distance-unit").textContent=nextUnit;
  const v=state.vehicles.find(item=>item.id===editingId);
  if(v) {
    const reading=$("odometer-edit-input").valueAsNumber;
    const meters=odometerEdited?fromDistance(reading,editorUnit):odometerMeters(v);
    if(Number.isFinite(meters)) $("odometer-edit-input").value=Number(toDistance(meters,nextUnit).toFixed(6));
  }
  editorUnit=nextUnit;
});
$("odometer-edit-input").addEventListener("input",()=>{odometerEdited=true;});
$("add-vehicle").addEventListener("click", () => { closeMenu(); openVehicleForm(); });
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => $(button.dataset.close).close()));
$("confirm-cancel").addEventListener("click", () => { confirmCallback = null; $("confirm-dialog").close(); });
$("confirm-ok").addEventListener("click", () => {
  const fn = confirmCallback; confirmCallback = null; $("confirm-dialog").close(); fn?.();
});
$("confirm-dialog").addEventListener("cancel", () => { confirmCallback = null; });
$("vehicle-form").addEventListener("submit", e => {
  e.preventDefault();
  try {
    const name = $("vehicle-input").value.trim(), start = editingId ? 0 : $("start-input").valueAsNumber, kind = $("kind-input").value;
    const draft = makeVehicle({ name, kind, start, unit: $("vehicle-unit").value });
    if (editingId) {
      const original = state.vehicles.find(v => v.id === editingId);
      if (!original) throw new Error("Vehicle no longer exists.");
      const id=editingId, reading=odometerEdited?fromDistance($("odometer-edit-input").valueAsNumber,draft.unit):null;
      const changes={name:draft.name,kind,unit:draft.unit};
      if (reading!==null) {
        if(tracking && state.selectedVehicleId===id) throw new Error("Pause GPS before correcting the odometer.");
        // Validate now and again on confirmation, in case local data changed.
        setOdometer(state,id,reading);
        askConfirm("UPDATE ODOMETER", "Set "+original.name+" to "+formatDistance(reading,draft.unit)+" "+draft.unit+"? This changes total mileage and service distance, not recorded trip statistics.", "Update", ()=>{
          try {
            if(tracking && state.selectedVehicleId===id) throw new Error("Pause GPS before correcting the odometer.");
            const next=setOdometer(updateVehicle(state,id,changes),id,reading);
            if(!commit(next)) throw new Error("Unable to save vehicle.");
            $("vehicle-dialog").close();render();
          } catch(err) { $("form-error").textContent=err.message; $("form-error").hidden=false; }
        });
        return;
      }
      if (!commit(updateVehicle(state,id,changes))) throw new Error("Unable to save vehicle.");
    } else {
      if (tracking) stopGPS("standby", "Vehicle changed. Start GPS to record this vehicle.");
      if (!commit(addVehicle(state, draft))) throw new Error("Unable to save vehicle.");
      paused = false; gpsStatus = "standby"; gpsDetail = "Ready to track. Start GPS when you are ready.";
    }
    $("vehicle-dialog").close(); render();
  } catch (e) { $("form-error").textContent = e.message; $("form-error").hidden = false; }
});
$("delete-vehicle").addEventListener("click", () => {
  const v = state.vehicles.find(v => v.id === editingId);
  if (!v) return;
  askConfirm("DELETE VEHICLE", "Delete " + v.name + " and its saved distance? This cannot be undone. Export your data first if needed.", "Delete", () => {
    if (tracking && state.selectedVehicleId === v.id) stopGPS();
    const vehicles = state.vehicles.filter(item => item.id !== v.id);
    const selectedVehicleId = state.selectedVehicleId === v.id ? vehicles[0]?.id ?? null : state.selectedVehicleId;
    if (commit({ ...state, vehicles, selectedVehicleId })) {
      paused = false; gpsStatus = "standby"; $("vehicle-dialog").close(); gpsDetail = selectedVehicleId ? "Ready to track. Start GPS when you are ready." : "Add a vehicle from the menu to begin.";
      render();
    }
  });
});
function openMaintenance() {
  const v=activeVehicle(state); if (!v || storageBlocked) return;
  maintenanceVehicleId=v.id; markMaintenanceServiced=false; closeMenu();
  const m=v.maintenance ?? emptyReminder(odometerMeters(v));
  $("maintenance-vehicle").textContent=v.name;
  $("maintenance-unit").textContent=$("maintenance-odo-unit").textContent=selectedUnit();
  $("maintenance-enabled").checked=m.enabled; $("maintenance-fields").hidden=!m.enabled;
  $("maintenance-distance").value=m.distanceIntervalMeters>0?formatInput(m.distanceIntervalMeters):"";
  $("maintenance-months").value=m.intervalMonths||"";
  legacyMaintenanceDays=m.intervalDays;
  renderLegacyMaintenance();
  $("maintenance-hours").value=m.runIntervalMs>0?m.runIntervalMs/HOUR_MS:"";
  $("maintenance-run-odo").value=m.runIntervalMs>0?m.lastServiceRunMs/HOUR_MS:"";
  $("maintenance-date").value=m.intervalMonths>0||m.intervalDays>0?m.lastServiceDate:"";
  $("maintenance-date").max=localDate();
  $("maintenance-odo").value=m.distanceIntervalMeters>0?formatInput(m.lastServiceMeters):"";
  $("maintenance-odo").max=formatInput(odometerMeters(v));
  $("maintenance-current").textContent="Current odometer: "+formatDistance(odometerMeters(v))+" "+selectedUnit()+" · "+(v.runTimeMs/HOUR_MS).toFixed(2)+" recorded hours";
  updateMaintenanceFields(); updateMaintenanceNotificationUI();
  $("maintenance-error").hidden=true; $("maintenance-dialog").showModal();
}
function updateMaintenanceFields() {
  const enabled=$("maintenance-enabled").checked;
  $("maintenance-fields").hidden=!enabled;
  for (const id of ["maintenance-distance","maintenance-months","maintenance-hours"]) $(id).disabled=!enabled;
  const pairs=[
    ["maintenance-odo-field","maintenance-odo",Number($("maintenance-distance").value)>0],
    ["maintenance-date-field","maintenance-date",Number($("maintenance-months").value)>0||legacyMaintenanceDays>0],
    ["maintenance-run-field","maintenance-run-odo",Number($("maintenance-hours").value)>0]
  ];
  for (const [field,input,on] of pairs) { $(field).hidden=!enabled||!on; $(input).disabled=!enabled||!on; }
}
function renderLegacyMaintenance() {
  $("maintenance-legacy").hidden = legacyMaintenanceDays === 0;
  $("maintenance-legacy-note").textContent = "Previous " + legacyMaintenanceDays + "-day interval retained. Set a month interval to replace it.";
}
$("maintenance-months").addEventListener("input",()=>{ legacyMaintenanceDays=0; renderLegacyMaintenance(); updateMaintenanceFields(); });
$("maintenance-remove-legacy").addEventListener("click",()=>{ legacyMaintenanceDays=0; renderLegacyMaintenance(); updateMaintenanceFields(); });
$("maintenance-settings").addEventListener("click",openMaintenance);
$("maintenance-badge").addEventListener("click",openMaintenance);
$("maintenance-indicator").addEventListener("click",openMaintenance);
$("maintenance-enabled").addEventListener("change",updateMaintenanceFields);
for (const id of ["maintenance-distance","maintenance-hours"]) $(id).addEventListener("input",updateMaintenanceFields);
$("maintenance-notifications").addEventListener("click",()=>void enableMaintenanceNotifications());
for (const id of ["maintenance-date","maintenance-odo","maintenance-run-odo"]) $(id).addEventListener("input",()=>{markMaintenanceServiced=false;});
$("maintenance-service").addEventListener("click",()=>{
  const v=state.vehicles.find(v=>v.id===maintenanceVehicleId); if(!v) return;
  askConfirm("MARK SERVICED","Set the last service date to today and the distance and runtime baselines to their current readings? Save the reminder to confirm.","Mark serviced",()=>{
    const current=state.vehicles.find(item=>item.id===maintenanceVehicleId); if(!current) return;
    markMaintenanceServiced=true;
    $("maintenance-date").value=localDate(); $("maintenance-odo").value=formatInput(odometerMeters(current));
    $("maintenance-odo").max=formatInput(odometerMeters(current));
    $("maintenance-run-odo").value=current.runTimeMs/HOUR_MS;
  });
});
$("maintenance-form").addEventListener("submit",e=>{
  e.preventDefault();
  const v=state.vehicles.find(v=>v.id===maintenanceVehicleId); if(!v) return;
  try {
    const enabled=$("maintenance-enabled").checked;
    const optional=(id,convert=x=>x)=>$(id).value===""?null:convert($(id).valueAsNumber);
    const m=reminderFromDraft(v,{
      enabled, distanceIntervalMeters:fromDistance(Number($("maintenance-distance").value||0),v.unit),
      intervalMonths:Number($("maintenance-months").value||0),intervalDays:legacyMaintenanceDays,
      runIntervalMs:Number($("maintenance-hours").value||0)*HOUR_MS,
      lastServiceRunMs:optional("maintenance-run-odo",x=>x*HOUR_MS),
      lastServiceMeters:optional("maintenance-odo",x=>fromDistance(x,v.unit)),
      lastServiceDate:$("maintenance-date").value,markServiced:markMaintenanceServiced
    });
    if(commit(updateVehicle(state,v.id,{maintenance:m}))) {
      if(enabled) void enableMaintenanceNotifications();
      $("maintenance-dialog").close();render();
    }
  } catch(err) {
    $("maintenance-error").textContent=err.message;
    $("maintenance-error").hidden=false;
  }
});
$("tracking-button").addEventListener("click", () => {
  if (!activeVehicle(state)) return;
  if (tracking) stopGPS();
  else startGPS();
});
document.querySelectorAll("[data-reset]").forEach(button => button.addEventListener("click", () => {
  const v = activeVehicle(state); if (!v) return;
  const key = button.dataset.reset;
  const name = key === "lifetime" ? "lifetime stats" : key === "tripA" ? "Trip A" : "Trip B";
  askConfirm("RESET " + name.toUpperCase(), "Reset " + name + " for " + v.name + "? The odometer and other counters will not change.", "Reset", () => {
    flushMotion();
    if (commit(resetStats(state, v.id, key))) { tracker.reset(); motionTracker.reset(); render(); }
  });
}));
$("theme-select").addEventListener("change", e => { if (commit({ ...state, theme: e.target.value })) render(); });
$("road-enable").addEventListener("click", enableRoadLookup);
$("motion-toggle").addEventListener("change",e=>{
  const enabled=e.target.checked;
  if (!enabled) endMotion();
  if (commit({...state,motionEnabled:enabled})) {
    if (enabled && tracking) void startMotion(generation);
    render();
  }
});
$("road-toggle").addEventListener("change", e => {
  if (e.target.checked && !state.roadLookup) { e.target.checked = false; enableRoadLookup(); }
  else if (!e.target.checked) disableRoadLookup();
});
$("export-button").addEventListener("click", () => {
  try {
    flushMotion();
    const raw = storageBlocked ? localStorage.getItem(STORAGE_KEY) : exportData(state);
    if (!raw) throw new Error("No data available.");
    const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = "fwd-odometer-" + new Date().toISOString().slice(0, 10) + ".json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { showNotice("Unable to export local data."); }
});
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferredInstall = e; $("install-button").hidden = false; });
$("install-button").addEventListener("click", async () => {
  if (!deferredInstall) return;
  const prompt = deferredInstall; deferredInstall = null; $("install-button").hidden = true; await prompt.prompt();
});
window.addEventListener("appinstalled", () => { deferredInstall = null; $("install-button").hidden = true; });
window.addEventListener("online", () => { requestedAt = 0; if (lastFix) void updateRoad(lastFix); render(); });
window.addEventListener("offline", () => { clearRoad("offline"); render(); });
document.addEventListener("visibilitychange", () => {
  // The browser may suspend GPS. Never bridge hidden time as distance.
  if (document.hidden && tracking) stopGPS("paused", "GPS paused while app was hidden. Tap Resume GPS to continue.");
  else if (tracking) void requestWakeLock();
  if (!document.hidden) { updateMaintenanceNotificationUI(); void checkMaintenanceNotifications(); }
});
window.addEventListener("storage", e => {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  if (tracking) { endMotion(false); stopGPS("standby", "Vehicle data changed in another tab. Start GPS again."); }
  try { state = loadState(localStorage); storageBlocked = false; clearRoad(); render(); if ($("menu-dialog").open) renderVehicleList(); closeVehicleDropdown(false); }
  catch { storageBlocked = true; showNotice("Vehicle data changed to an invalid format in another tab. Existing data has not been overwritten."); render(); }
});
setInterval(() => {
  if (!tracking) { renderMaintenance(activeVehicle(state)); void checkMaintenanceNotifications(); return; }
  renderMotion();
  if (lastGoodAt && Date.now() - lastGoodAt > TRACKING.maxAgeMs) {
    gpsStatus = "stale"; gpsDetail = "GPS fix lost. Distance not recorded."; speed = null; lastFix = null; tracker.reset(); lastGoodAt = 0; clearRoad(); render();
  } else if (lastFix) { expireRoad(lastFix); render(); }
}, 1000);
const pager=$("instrument-pager"), viewNames=PANELS;
let viewIndex=0, swipeStart=null;
try { viewIndex=readPanel(localStorage); } catch {}
const dashboard=$("dashboard");
function indicateView(index) {
  viewIndex=wrapPanel(index);
  try { savePanel(localStorage,viewIndex); } catch {}
  $("page-label").textContent=viewNames[viewIndex];
  document.querySelectorAll(".page-dots i").forEach((dot,i)=>dot.classList.toggle("active",i===viewIndex));
  Array.from(pager.children).forEach((page,i)=>{page.inert=i!==viewIndex;page.setAttribute("aria-hidden",String(i!==viewIndex));});
}
function goView(index) {
  const next=wrapPanel(index);
  const wraps=index!==next;
  // At the seam, jump to the matching panel instead of visibly traversing
  // the intervening panels in the wrong direction.
  pager.scrollTo({left:next*pager.clientWidth,behavior:wraps||window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  indicateView(next);
}
dashboard.addEventListener("keydown",e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();goView(viewIndex+(e.key==="ArrowRight"?1:-1));}});
$("app").addEventListener("pointerdown",e=>{
  if(!e.isPrimary || e.button!==0 || e.target.closest("button,a,input,select,dialog,#vehicle-dropdown"))return;
  swipeStart={x:e.clientX,y:e.clientY,id:e.pointerId};
  try { $("app").setPointerCapture(e.pointerId); } catch {}
});
$("app").addEventListener("pointerup",e=>{
  if(!swipeStart || e.pointerId!==swipeStart.id)return;
  const dx=swipeStart.x-e.clientX,dy=swipeStart.y-e.clientY;swipeStart=null;
  if(Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.35)goView(viewIndex+Math.sign(dx));
});
$("app").addEventListener("pointercancel",()=>{swipeStart=null;});
// Size the actual instrument cluster to the visible browser viewport. The
// toolbar and keyboard may change visualViewport without a window resize.
// Keep the current trip selected after all geometry changes.
let viewportFrame = 0;
function fitViewport() {
  const dimensions = viewportDimensions(document.documentElement.clientWidth || window.innerWidth, window.innerHeight, window.visualViewport);
  if (!dimensions) return false; // Respect user pinch zoom.
  const root = document.documentElement;
  root.style.setProperty("--viewport-width", dimensions.width + "px");
  root.style.setProperty("--viewport-height", dimensions.height + "px");
  root.dataset.compact = String(dimensions.height < 740);
  return true;
}
function scheduleViewportFit() {
  if (viewportFrame) cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(() => {
    viewportFrame = 0;
    if (!fitViewport()) return;
    pager.scrollTo({left:viewIndex*pager.clientWidth,behavior:"instant"});
    render();
  });
}
fitViewport();
window.addEventListener("resize", scheduleViewportFit, {passive:true});
window.visualViewport?.addEventListener("resize", scheduleViewportFit, {passive:true});
window.addEventListener("orientationchange", scheduleViewportFit, {passive:true});
window.addEventListener("pageshow", scheduleViewportFit, {passive:true});
indicateView(viewIndex);
pager.scrollTo({left:viewIndex*pager.clientWidth,behavior:"instant"});
playPowerOn();
const release = document.querySelector('meta[name="fwd-release"]')?.content || "dev-v1";
$("release-label").textContent = release === "dev-v1" ? "DEV" : release.slice(0,8);
let registration = null, newController = false;
async function checkUpdate(manual = false) {
  if (!registration || !navigator.onLine) {
    if (manual) showNotice("Connect to the internet to check for updates.");
    return;
  }
  if (manual && tracking) { showNotice("Pause GPS before refreshing the app."); closeMenu(); return; }
  try {
    await registration.update();
    if (manual) { closeMenu(); location.reload(); }
  } catch { if (manual) showNotice("Update check failed. Your saved data is unchanged."); }
}
$("update-button").addEventListener("click", () => void checkUpdate(true));
$("import-button").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async e => {
  const file = e.target.files?.[0]; e.target.value = "";
  if (!file) return;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error("Backup is too large.");
    const next = importData(await file.text());
    askConfirm("RESTORE BACKUP", "Replace all local vehicles and settings with this backup (" + next.vehicles.length + " vehicles)? Export current data first if needed.", "Restore", () => {
      if (tracking) stopGPS();
      try {
        saveState(localStorage, next); state = next; storageBlocked = false;
        paused = false; gpsStatus = "standby"; gpsDetail = "Backup restored. Start GPS when ready.";
        clearRoad(); closeMenu(); render();
      } catch { showNotice("Unable to restore backup. Existing data was not intentionally changed."); }
    });
  } catch (err) { showNotice("Invalid backup: " + err.message); closeMenu(); }
});
if ("serviceWorker" in navigator && isSecureContext) {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (newController) return;
    newController = true;
    // No reload while collecting data. Tap Check for Update after pausing.
    if (!tracking) location.reload();
    else showNotice("New version available. Pause GPS and use Check for Update to refresh.");
  });
  navigator.serviceWorker.register(new URL("./sw.js", import.meta.url), { updateViaCache: "none" })
    .then(r => { registration = r; if (navigator.onLine) void checkUpdate(); })
    .catch(() => showNotice("Offline cache unavailable. Use HTTPS or localhost and allow browser storage."));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void checkUpdate(); });
  window.addEventListener("online", () => void checkUpdate());
}
render();
