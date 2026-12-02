'use strict';

// Pure top-right placement math. The widget keeps its top and right edges
// pinned where possible; x/right are re-anchored only when the work area
// forces a clamp.
function computePlacement(options) {
  const anchorRight = options.anchorRight;
  const anchorTop = options.anchorTop;
  const workArea = options.workArea;
  const margin = Number.isFinite(options.margin) ? options.margin : 16;
  const minWidth = Number.isFinite(options.minWidth) ? options.minWidth : 164;
  const maxWidth = Number.isFinite(options.maxWidth) ? options.maxWidth : 340;
  const minHeight = Number.isFinite(options.minHeight) ? options.minHeight : 38;
  const maxHeight = Number.isFinite(options.maxHeight) ? options.maxHeight : 420;

  const areaX = workArea.x;
  const areaY = workArea.y;
  const areaRight = workArea.x + workArea.width;
  const areaBottom = workArea.y + workArea.height;

  const requestedWidth = Number.isFinite(options.width)
    ? Math.round(options.width)
    : minWidth;
  const width = Math.min(Math.max(requestedWidth, minWidth), maxWidth);

  let x = anchorRight - width;
  const maxX = areaRight - width;
  if (x < areaX) x = areaX;
  if (x > maxX) x = Math.max(areaX, maxX);

  let top = Number.isFinite(anchorTop) ? anchorTop : areaY;
  if (top < areaY) top = areaY;
  const maxTop = areaBottom - minHeight;
  if (top > maxTop) top = Math.max(areaY, maxTop);

  let available = areaBottom - margin - top;
  let height;
  if (available < minHeight) {
    top = Math.max(areaY, areaBottom - margin - minHeight);
    height = Math.min(minHeight, maxHeight);
  } else {
    const requestedHeight = Number.isFinite(options.height)
      ? Math.round(options.height)
      : minHeight;
    height = Math.min(requestedHeight, maxHeight, available);
    height = Math.max(height, minHeight);
  }

  return {
    x,
    y: top,
    width,
    height,
    right: x + width,
    top,
  };
}

module.exports = { computePlacement };
