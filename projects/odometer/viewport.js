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
