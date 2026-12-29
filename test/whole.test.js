import assert from "node:assert/strict";
import { test } from "node:test";

import { outlineSignature, strokeCompatibly } from "../src/geometry/compatible.js";
import { signedArea } from "../src/geometry/offset.js";
import { coverTheSame } from "../src/geometry/whole.js";
import { off, on, winding } from "./helpers.js";

const open = (...points) => ({ points, isClosed: false });
const loop = (...points) => ({ points, isClosed: true });
const style = (overrides = {}) => ({
  width: 40,
  cap: "butt",
  join: "miter",
  miterLimit: 4,
  ...overrides,
});
const nib = (overrides = {}) => ({
  type: "nib",
  shape: "ellipse",
  major: 80,
  minor: 20,
  angle: 30,
  ...overrides,
});

const sCurve = open(
  on(0, 0),
  off(0, 120),
  off(100, 120),
  on(100, 60, true),
  off(100, 0),
  off(200, 0),
  on(200, 120)
);
// A stem and an arch, with a corner between them
const arch = open(
  on(0, 0),
  on(0, 400),
  on(0, 300),
  off(0, 420),
  off(200, 420),
  on(200, 300, true),
  on(200, 0)
);
const corner = open(on(0, 0), on(200, 0), on(200, 200));

/** Stroke a centerline as overlapping parts and as whole outlines. */
function strokeBoth(inputs) {
  const parts = strokeCompatibly(inputs);
  const whole = strokeCompatibly(inputs, { whole: true });
  assert.equal(whole.compatible, parts.compatible);
  return {
    parts: parts.results.map((result) => result.contours),
    whole: whole.results.map((result) => result.contours),
  };
}

const alone = (contour, style) => {
  const { parts, whole } = strokeBoth([{ contour, style }]);
  return { parts: parts[0], whole: whole[0] };
};

const pointsOf = (contour) => contour.points.map(({ x, y }) => [x, y]);

// The points of a contour, rounded, starting at the lowest and leftmost one
function normalized(contour) {
  const points = pointsOf(contour).map((p) =>
    p.map((v) => Math.round(v * 100) / 100 + 0)
  );
  const start = points.reduce(
    (best, p, i) =>
      p[0] < points[best][0] || (p[0] === points[best][0] && p[1] < points[best][1])
        ? i
        : best,
    0
  );
  return [...points.slice(start), ...points.slice(0, start)];
}

test("an open stroke becomes one outline that covers what its parts cover", () => {
  const styles = [
    style(),
    style({ cap: "round", join: "round" }),
    style({ cap: "square", join: "bevel" }),
    nib(),
    nib({ shape: "rect" }),
  ];
  for (const contour of [sCurve, arch, corner]) {
    for (const each of styles) {
      const { parts, whole } = alone(contour, each);
      assert.ok(parts.length > 1 || each.cap === "butt");
      assert.equal(whole.length, 1);
      assert.equal(whole[0].isClosed, true);
      assert.ok(signedArea(whole[0]) > 0, "counter-clockwise, as the parts");
      assert.ok(coverTheSame(whole, parts));
    }
  }
});

test("a loop becomes its outer edge and its hole", () => {
  const shapes = [
    loop(on(0, 0), on(400, 0), on(200, 300)),
    // A bowl on a straight stem
    loop(on(0, 0), off(260, 0), off(260, 300), on(0, 300)),
  ];
  for (const contour of shapes) {
    for (const each of [style(), style({ join: "round" }), nib()]) {
      const { parts, whole } = alone(contour, each);
      assert.equal(whole.length, 2);
      assert.ok(signedArea(whole[0]) * signedArea(whole[1]) < 0);
      assert.ok(coverTheSame(whole, parts));
      assert.equal(winding({ x: 100, y: 100 }, whole), 0);
    }
  }
});

test("a corner has one point on either side", () => {
  const { whole } = alone(corner, style());
  assert.deepEqual(normalized(whole[0]), [
    [0, -20],
    [220, -20],
    [220, 200],
    [180, 200],
    [180, 20],
    [0, 20],
  ]);
  // Beveled, two on the outside
  const { whole: beveled } = alone(corner, style({ join: "bevel" }));
  assert.deepEqual(normalized(beveled[0]), [
    [0, -20],
    [200, -20],
    [220, 0],
    [220, 200],
    [180, 200],
    [180, 20],
    [0, 20],
  ]);
});

test("a point on a straight line is left out when all sources have it at the same place", () => {
  const line = (x) => open(on(0, 0), on(x, 0), on(200, 0));
  const counts = (...places) =>
    strokeBoth(places.map((x) => ({ contour: line(x), style: style() }))).whole.map(
      (contours) => contours[0].points.length
    );
  assert.deepEqual(counts(80), [4]);
  assert.deepEqual(counts(80, 80), [4, 4]);
  // Otherwise it could leave the line between the sources
  assert.deepEqual(counts(80, 120), [6, 6]);
});

test("where the edges do not cross at a corner, nothing of the stroke is lost", () => {
  // The last part is shorter than the stroke is wide
  const hook = open(on(0, 0), on(200, 0), on(200, 12));
  const { parts, whole } = alone(hook, style({ width: 60 }));
  assert.equal(whole.length, 1);
  assert.ok(coverTheSame(whole, parts));
  assert.notEqual(winding({ x: 172, y: 28 }, whole), 0);
});

test("a stroke that gets wider has one point at the outside of a corner", () => {
  const values = [{ width: 30 }, { width: 36 }, { width: 42 }];
  // Turning left, and turning right
  for (const side of [1, -1]) {
    const contour = {
      ...corner,
      points: corner.points.map((p, i) => ({
        ...on(p.x, side * p.y),
        values: values[i],
      })),
    };
    const { parts, whole } = alone(contour, style());
    assert.equal(whole[0].points.length, 6);
    assert.ok(coverTheSame(whole, parts));
  }
});

test("a corner that would move too far keeps its points", () => {
  const values = [{ width: 10 }, { width: 60 }, { width: 10 }];
  const contour = {
    ...corner,
    points: corner.points.map((point, i) => ({ ...point, values: values[i] })),
  };
  const { parts, whole } = alone(contour, style());
  assert.equal(whole.length, 1);
  assert.ok(whole[0].points.length > 6);
  assert.ok(coverTheSame(whole, parts));
});

test("the outlines of all sources have the same points", () => {
  const wider = open(...sCurve.points.map((p) => ({ ...p, x: p.x * 1.3 })));
  const cases = [
    // Twists in the bold source only
    [
      { contour: sCurve, style: style({ width: 30 }) },
      { contour: wider, style: style({ width: 130 }) },
    ],
    // The miter limit is passed in one source only
    [
      { contour: corner, style: style({ miterLimit: 10 }) },
      { contour: corner, style: style({ miterLimit: 1.2 }) },
    ],
    // One stem is tapered, the other is not
    [
      { contour: arch, style: style({ width: 30 }) },
      {
        contour: {
          ...arch,
          points: arch.points.map((p, i) => (i ? p : { ...p, values: { width: 60 } })),
        },
        style: style({ width: 90 }),
      },
    ],
    [
      { contour: sCurve, style: nib({ major: 60 }) },
      { contour: wider, style: nib({ major: 140, minor: 40, angle: 40 }) },
    ],
  ];
  for (const inputs of cases) {
    const { parts, whole } = strokeBoth(inputs);
    assert.equal(outlineSignature(whole[0]), outlineSignature(whole[1]));
    for (const [i, contours] of whole.entries()) {
      assert.equal(contours.length, 1);
      assert.ok(coverTheSame(contours, parts[i]));
    }
    // Smooth points are smooth in every source
    const smooth = whole.map(([{ points }]) => points.map((p) => !!p.smooth));
    assert.deepEqual(smooth[0], smooth[1]);
  }
});

test("between sources, straight strokes are what the widths in between give", () => {
  const zigzag = (bend) => open(on(0, 0), on(200, bend), on(400, 0), on(400, 300));
  const at = (f) => ({ contour: zigzag(40 + 60 * f), style: style({ width: 40 }) });
  const { whole } = strokeBoth([at(0), at(1)]);
  const between = whole[0].map((contour, c) => ({
    isClosed: true,
    points: contour.points.map((p, i) => ({
      x: (p.x + whole[1][c].points[i].x) / 2,
      y: (p.y + whole[1][c].points[i].y) / 2,
    })),
  }));
  assert.ok(coverTheSame(between, alone(zigzag(70), style()).whole));
});

test("smooth points are marked, corners are not", () => {
  const { whole } = alone(arch, style());
  const byPlace = new Map(whole[0].points.map((p) => [`${p.x} ${p.y}`, p]));
  // Where the arch goes on into the straight part
  assert.equal(byPlace.get("220 300")?.smooth, true);
  assert.equal(byPlace.get("180 300")?.smooth, true);
  assert.equal(byPlace.get("220 0")?.smooth, undefined);
  assert.equal(byPlace.get("-20 0")?.smooth, undefined);
});

test("a stroke that a whole outline would change keeps its parts", () => {
  // The round cap is a circle that sticks out behind the end of the stroke,
  // which is much narrower there
  const contour = open(
    { ...on(0, 0), values: { width: 120 } },
    { ...on(20, 0), values: { width: 4 } },
    on(300, 0)
  );
  const { parts, whole } = alone(contour, style({ width: 4, cap: "round" }));
  assert.ok(parts.length > 1);
  assert.deepEqual(whole, parts);
});

test("a dot is one shape already", () => {
  for (const each of [style({ cap: "round" }), style({ cap: "square" }), nib()]) {
    const { parts, whole } = alone(open(on(10, 20)), each);
    assert.equal(whole.length, 1);
    assert.deepEqual(whole, parts);
  }
  assert.deepEqual(alone(open(on(10, 20)), style()).whole, []);
});

test("shapes are told apart by what they cover, not by how", () => {
  const box = (x0, y0, x1, y1) => loop(on(x0, y0), on(x1, y0), on(x1, y1), on(x0, y1));
  const whole = [box(0, 0, 100, 40)];
  // Overlapping parts, and another start point
  assert.ok(coverTheSame(whole, [box(0, 0, 60, 40), box(40, 0, 100, 40)]));
  assert.ok(coverTheSame(whole, [loop(on(100, 40), on(0, 40), on(0, 0), on(100, 0))]));
  // A gap, a hole, a bump, and another width
  assert.ok(!coverTheSame(whole, [box(0, 0, 48, 40), box(52, 0, 100, 40)]));
  const hole = loop(...box(40, 10, 60, 30).points.toReversed());
  assert.ok(!coverTheSame(whole, [box(0, 0, 100, 40), hole]));
  assert.ok(!coverTheSame(whole, [box(0, 0, 100, 40), box(40, 30, 60, 45)]));
  assert.ok(!coverTheSame(whole, [box(0, 0, 100, 43)]));
  // Less than half a unit is no difference
  assert.ok(coverTheSame(whole, [box(0, 0, 100, 40.4)]));
});
