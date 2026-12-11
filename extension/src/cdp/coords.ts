/**
 * Screenshot pixels -> CSS viewport pixels. Phase 1 screenshots return `scale`
 * (image px per CSS px, at most 1). CSS x = image x / scale.
 *
 * Phase 4, step 4.1. Pure; tests in tests/unit/coords.test.ts.
 */

export interface Point {
  x: number;
  y: number;
}

/** Divide by scale. Throws if scale is not finite or <= 0. */
export function toViewport(image: Point, scale: number): Point {
  if (scale <= 0 || !Number.isFinite(scale)) {
    throw new Error(`Invalid scale: ${scale}`);
  }
  return {
    x: image.x / scale,
    y: image.y / scale,
  };
}

/** Throws a clear error when the point is outside 0..width / 0..height (CSS pixels). */
export function assertInViewport(point: Point, width: number, height: number): void {
  // Written as "not inside" so NaN (every comparison false) counts as outside.
  if (!(point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height)) {
    throw new Error(`Point ${point.x},${point.y} is outside viewport ${width}x${height}`);
  }
}
