import simplify from 'simplify-js';
import { makeCCW, quickDecomp, removeCollinearPoints } from 'poly-decomp-es';

export interface Vec2 {
  x: number;
  y: number;
}

export interface ProcessedShape {
  /** World-space centroid of the polygon */
  centroid: Vec2;
  /** Local-space outline vertices (relative to centroid) for rendering */
  outline: Vec2[];
  /** Local-space convex polygons (each an array of Vec2) for Rapier2D colliders */
  convexPolys: Vec2[][];
  /** Area in square pixels */
  areaPx: number;
  /** Calculated ink cost */
  inkCost: number;
}

const STROKE_HALF_WIDTH = 9;
const CLOSE_DISTANCE_PX = 36;
const MIN_AREA_PX = 180;
const INK_PER_SQ_PX = 0.015;

export function estimateStrokeInkCost(points: Vec2[], inkMultiplier: number): number {
  if (points.length < 2) return 0;
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    length += Math.hypot(dx, dy);
  }
  const approxArea = length * STROKE_HALF_WIDTH * 2;
  return Math.max(5, Math.round(approxArea * INK_PER_SQ_PX * inkMultiplier));
}

function computePolygonAreaAndCentroid(pts: Vec2[]): { area: number; centroid: Vec2 } {
  let signedArea = 0;
  let cx = 0;
  let cy = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const cross = p0.x * p1.y - p1.x * p0.y;
    signedArea += cross;
    cx += (p0.x + p1.x) * cross;
    cy += (p0.y + p1.y) * cross;
  }
  signedArea *= 0.5;
  if (Math.abs(signedArea) < 1e-4) {
    const avgX = pts.reduce((s, p) => s + p.x, 0) / n;
    const avgY = pts.reduce((s, p) => s + p.y, 0) / n;
    return { area: 0, centroid: { x: avgX, y: avgY } };
  }
  return {
    area: Math.abs(signedArea),
    centroid: {
      x: cx / (6 * signedArea),
      y: cy / (6 * signedArea),
    },
  };
}

function thickenPolyline(pts: Vec2[], halfWidth: number): Vec2[] {
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  const n = pts.length;

  for (let i = 0; i < n; i++) {
    let dx = 0;
    let dy = 0;
    if (i === 0) {
      dx = pts[1].x - pts[0].x;
      dy = pts[1].y - pts[0].y;
    } else if (i === n - 1) {
      dx = pts[n - 1].x - pts[n - 2].x;
      dy = pts[n - 1].y - pts[n - 2].y;
    } else {
      const dx1 = pts[i].x - pts[i - 1].x;
      const dy1 = pts[i].y - pts[i - 1].y;
      const l1 = Math.hypot(dx1, dy1) || 1;
      const dx2 = pts[i + 1].x - pts[i].x;
      const dy2 = pts[i + 1].y - pts[i].y;
      const l2 = Math.hypot(dx2, dy2) || 1;
      dx = dx1 / l1 + dx2 / l2;
      dy = dy1 / l1 + dy2 / l2;
    }

    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const nx = -dy / len;
    const ny = dx / len;

    left.push({ x: pts[i].x + nx * halfWidth, y: pts[i].y + ny * halfWidth });
    right.push({ x: pts[i].x - nx * halfWidth, y: pts[i].y - ny * halfWidth });
  }

  right.reverse();
  return [...left, ...right];
}

export function processStrokeToShape(
  rawPoints: Vec2[],
  inkMultiplier: number
): ProcessedShape | null {
  if (rawPoints.length < 2) return null;

  const simplified = simplify(rawPoints, 4, true);
  if (simplified.length < 2) return null;

  const first = simplified[0];
  const last = simplified[simplified.length - 1];
  const closeDist = Math.hypot(last.x - first.x, last.y - first.y);
  const isClosed = simplified.length >= 4 && closeDist <= CLOSE_DISTANCE_PX;

  let polygon: Vec2[];
  if (isClosed) {
    polygon = simplified.slice(0, -1);
  } else {
    polygon = thickenPolyline(simplified, STROKE_HALF_WIDTH);
  }

  if (polygon.length < 3) return null;

  const { area, centroid } = computePolygonAreaAndCentroid(polygon);
  if (area < MIN_AREA_PX) return null;

  const localOutline: Vec2[] = polygon.map((p) => ({
    x: p.x - centroid.x,
    y: p.y - centroid.y,
  }));

  // Convert to [number, number][] for poly-decomp-es
  const decompInput: [number, number][] = localOutline.map((p) => [p.x, p.y]);
  makeCCW(decompInput);
  removeCollinearPoints(decompInput, 0.05);

  let convexPolys: Vec2[][] = [];
  try {
    const rawConvex = quickDecomp(decompInput);
    if (rawConvex && rawConvex.length > 0) {
      convexPolys = rawConvex
        .filter((poly) => poly.length >= 3)
        .map((poly) => poly.map(([x, y]) => ({ x, y })));
    }
  } catch {
    // Fallback to single convex hull from outline if decomposition fails on self-intersections
    convexPolys = [localOutline];
  }

  if (convexPolys.length === 0) {
    convexPolys = [localOutline];
  }

  const inkCost = Math.max(8, Math.round(area * INK_PER_SQ_PX * inkMultiplier));

  return {
    centroid,
    outline: localOutline,
    convexPolys,
    areaPx: area,
    inkCost,
  };
}
