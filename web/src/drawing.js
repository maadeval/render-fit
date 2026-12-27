import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

/** Flat CAD drawings: 16-bit steps of their box, x y z of both ends of each line. */
export function drawing(buffer, { origin, size }) {
  const steps = new Uint16Array(buffer);
  const points = new Float32Array(steps.length);
  for (let i = 0; i < steps.length; i++) points[i] = origin[i % 3] + (steps[i] / 65535) * size;
  const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(points), new LineMaterial({ color: 0x2a2521, linewidth: 1.4 }));
  lines.position.y = 0.004;
  return lines;
}
