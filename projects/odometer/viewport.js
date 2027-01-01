// A mobile browser's layout viewport can differ from the usable viewport when
// its toolbars appear, rotate, or a keyboard opens. Do not counteract pinch zoom.
export function viewportDimensions(layoutWidth, layoutHeight, visual) {
  const positive = value => Number.isFinite(value) && value > 0;
  if (positive(visual?.scale) && Math.abs(visual.scale - 1) > .015) return null;
  const bounded = (layout, visible) => {
    const value = positive(visible) ? (positive(layout) ? Math.min(layout, visible) : visible) : layout;
    return positive(value) ? Math.floor(value) : null;
  };
  const width = bounded(layoutWidth, visual?.width);
  const height = bounded(layoutHeight, visual?.height);
  return width && height ? { width, height } : null;
}

// Store the selected panel independently of the vehicle records and exports.
export const PANELS = ["ODOMETER", "TRIP A", "TRIP B"];
export const PANEL_STORAGE_KEY = "fwd.odometer.panel.v1";
export function wrapPanel(index) {
  return Number.isInteger(index) ? ((index % PANELS.length) + PANELS.length) % PANELS.length : 0;
}
export function readPanel(storage) {
  try { return Math.max(0, PANELS.indexOf(storage.getItem(PANEL_STORAGE_KEY))); }
  catch { return 0; }
}
export function savePanel(storage, index) {
  try { storage.setItem(PANEL_STORAGE_KEY, PANELS[wrapPanel(index)]); }
  catch { /* A preference must never prevent GPS recording. */ }
}
