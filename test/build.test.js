import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyPlan,
  isBuilt,
  isUpToDate,
  planBuild,
  planRestore,
} from "../src/build.js";
import { outlineSignature } from "../src/geometry/compatible.js";
import { coverTheSame } from "../src/geometry/whole.js";
import { strokeGlyph } from "../src/glyph-strokes.js";
import {
  BUILT_KEY,
  STROKE_KEY,
  setGlyphStroke,
  setSourceDefaults,
} from "../src/stroke-data.js";
import { fakePath, fakePositionedGlyph } from "./fakes.js";
import { bounds, off, on } from "./helpers.js";

const withId = (point, identifier) => ({ ...point, attrs: { identifier } });
const open = (...points) => ({ points, isClosed: false });
const loop = (...points) => ({ points, isClosed: true });
const box = (x, y, size) =>
  loop(on(x, y), on(x + size, y), on(x + size, y + size), on(x, y + size));

const stroked = (defaults, points) => ({
  customData: { [STROKE_KEY]: { defaults, ...(points ? { points } : {}) } },
});

// A closed outline, a stem, and a bowl
const contoursAt = (wide) => [
  box(-200, 0, 50),
  open(withId(on(0, 0), "s0"), withId(on(0, 500), "s1")),
  open(
    on(0, 450),
    off(180 + wide, 450, "cubic"),
    off(180 + wide, 100, "cubic"),
    withId(on(0, 100), "b1")
  ),
];

/** A glyph with a light and a bold source. */
function makeGlyph(options = {}) {
  return fakePositionedGlyph({
    sources: [
      { name: "Light", ...stroked({ width: 30, cap: "butt" }) },
      { name: "Bold", ...stroked({ width: 110 }, { s1: { width: 140 } }) },
    ],
    sourceContours: [contoursAt(0), contoursAt(60)],
    ...options,
  }).varGlyph;
}

const contoursOf = (path) =>
  path.contourInfo.map((_, index) => path.getUnpackedContour(index));
const layerPath = (varGlyph, layerName) => varGlyph.layers[layerName].glyph.path;
const contoursIn = (varGlyph, layerName) => contoursOf(layerPath(varGlyph, layerName));
const setContours = (varGlyph, layerName, contours) => {
  varGlyph.layers[layerName].glyph.path = fakePath(contours);
};
const LAYERS = ["layer0", "layer1"];
const contoursPerLayer = (varGlyph) =>
  LAYERS.map((layerName) => contoursIn(varGlyph, layerName));

const moved = (contour, dx, dy) => ({
  ...contour,
  points: contour.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
});

/** What the preview shows of a source: its outlines, and its strokes. */
function previewOf(varGlyph, sourceIndex) {
  const { layerName } = varGlyph.sources[sourceIndex];
  const path = layerPath(varGlyph, layerName);
  const { outlines, strokedClosed } = strokeGlyph(
    {
      glyphName: "a",
      varGlyph,
      glyph: { path, sourceIndex, varGlyph, components: [] },
    },
    {}
  );
  const plain = contoursOf(path).filter(
    (contour, i) => contour.isClosed && !strokedClosed.own.has(i)
  );
  return [...plain, ...outlines];
}

/** Carry out a plan that has something to change. */
function carryOut(varGlyph, plan) {
  assert.equal(plan.state, "ready");
  applyPlan(varGlyph.glyph, plan);
  return plan;
}
const build = (varGlyph, options) => carryOut(varGlyph, planBuild(varGlyph, options));
const restore = (varGlyph, options) =>
  carryOut(varGlyph, planRestore(varGlyph, options));

test("a glyph without centerlines has nothing to build, and nothing to go back to", () => {
  for (const contours of [[], [box(0, 0, 100)]]) {
    const varGlyph = makeGlyph({ sourceContours: [contours, contours] });
    assert.equal(planBuild(varGlyph).state, "none");
    assert.equal(planRestore(varGlyph).state, "none");
    assert.equal(isBuilt(varGlyph), false);
  }
  assert.equal(isBuilt(undefined), false);
});

test("building puts the outlines of the strokes in the place of the centerlines", () => {
  const varGlyph = makeGlyph();
  const previews = [previewOf(varGlyph, 0), previewOf(varGlyph, 1)];
  const plan = build(varGlyph);
  assert.equal(plan.interpolates, true);
  assert.equal(plan.twistsDiffer, false);
  assert.equal(isBuilt(varGlyph), true);
  const built = contoursPerLayer(varGlyph);
  assert.equal(outlineSignature(built[0]), outlineSignature(built[1]));
  for (const [i, contours] of built.entries()) {
    // One outline per stroke, after the outline that was there already
    assert.equal(contours.length, 3);
    assert.deepEqual(contours[0], box(-200, 0, 50));
    assert.ok(contours.every((contour) => contour.isClosed));
    assert.ok(coverTheSame(contours, previews[i]), `source ${i} is what was shown`);
    for (const { x, y } of contours.flatMap((contour) => contour.points)) {
      assert.ok(Number.isInteger(x) && Number.isInteger(y));
    }
  }
  // Nothing is left to stroke
  assert.deepEqual(previewOf(varGlyph, 1), built[1]);
});

test("going back gives the glyph as it was", () => {
  const varGlyph = makeGlyph({ glyphCustomData: { "some.other.key": 1 } });
  const before = structuredClone(contoursPerLayer(varGlyph));
  const sourceData = structuredClone(varGlyph.sources.map((s) => s.customData));
  build(varGlyph);
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), before);
  assert.deepEqual(varGlyph.glyph.customData, { "some.other.key": 1 });
  assert.deepEqual(
    varGlyph.sources.map((s) => s.customData),
    sourceData
  );
  assert.equal(isBuilt(varGlyph), false);
  assert.equal(planRestore(varGlyph).state, "none");
});

test("a glyph without any custom data can be built", () => {
  const varGlyph = makeGlyph();
  delete varGlyph.glyph.customData;
  build(varGlyph);
  assert.equal(isBuilt(varGlyph), true);
});

test("building again changes nothing while the strokes stay the same", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  assert.equal(planBuild(varGlyph).state, "same");
});

test("building again uses the values as they are now", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const kept = structuredClone(
    LAYERS.map((name) => varGlyph.glyph.customData[BUILT_KEY][name].contours)
  );
  // Of a source, and of a point of the kept centerline
  setSourceDefaults(varGlyph.sources[0].customData, { width: 50 });
  varGlyph.sources[1].customData[STROKE_KEY].points.s0 = { width: 200 };
  build(varGlyph);
  const [light, bold] = contoursPerLayer(varGlyph);
  assert.deepEqual(bounds([light[1]]), { xMin: -25, yMin: 0, xMax: 25, yMax: 500 });
  assert.deepEqual(bounds([bold[1]]), { xMin: -100, yMin: 0, xMax: 100, yMax: 500 });
  assert.deepEqual(
    LAYERS.map((name) => varGlyph.glyph.customData[BUILT_KEY][name].contours),
    kept
  );
});

test("a built glyph can get another stroke method", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const customData = varGlyph.glyph.customData;
  setGlyphStroke(customData, "nib", "rect");
  for (const source of varGlyph.sources) {
    setSourceDefaults(source.customData, { major: 100, minor: 20, angle: 0 });
  }
  build(varGlyph);
  const [, stem] = contoursIn(varGlyph, "layer0");
  assert.deepEqual(bounds([stem]), { xMin: -50, yMin: -10, xMax: 50, yMax: 510 });
  // Going back to the offset method keeps the centerlines too
  setGlyphStroke(customData, "offset");
  assert.equal(isBuilt(varGlyph), true);
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [contoursAt(0), contoursAt(60)]);
});

test("what is drawn after building is built with the rest", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const bar = open(on(-50, 250), on(100, 250));
  for (const layerName of LAYERS) {
    setContours(varGlyph, layerName, [...contoursIn(varGlyph, layerName), bar]);
  }
  build(varGlyph);
  for (const contours of contoursPerLayer(varGlyph)) {
    assert.equal(contours.length, 4);
    assert.ok(contours.every((contour) => contour.isClosed));
  }
  assert.equal(planBuild(varGlyph).state, "same");
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [
    [...contoursAt(0), bar],
    [...contoursAt(60), bar],
  ]);
});

test("centerlines follow outlines that were moved, as by a change of the spacing", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const moves = [
    [25, 0],
    [-12.5, 40],
  ];
  for (const [i, layerName] of LAYERS.entries()) {
    const contours = contoursIn(varGlyph, layerName);
    setContours(
      varGlyph,
      layerName,
      contours.map((contour) => moved(contour, ...moves[i]))
    );
  }
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [
    contoursAt(0).map((contour) => moved(contour, 25, 0)),
    contoursAt(60).map((contour) => moved(contour, -12.5, 40)),
  ]);
});

test("outlines moved by whole units need no building", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  for (const layerName of LAYERS) {
    const contours = contoursIn(varGlyph, layerName);
    setContours(
      varGlyph,
      layerName,
      contours.map((contour) => moved(contour, 30, -7))
    );
  }
  assert.equal(planBuild(varGlyph).state, "same");
});

test("outlines changed by hand are only replaced when asked to", () => {
  const changes = {
    "a point was moved": (contours) => {
      contours[1].points[2].x += 3;
      return contours;
    },
    "a point was removed": (contours) => {
      contours[1].points.splice(2, 1);
      return contours;
    },
    "a contour was removed": (contours) => contours.slice(0, 2),
    "a contour was moved": (contours) => [
      contours[0],
      moved(contours[1], 5, 0),
      contours[2],
    ],
    "a contour was put first": (contours) => [box(0, 700, 20), ...contours],
    "everything was removed": () => [],
  };
  for (const [name, change] of Object.entries(changes)) {
    const varGlyph = makeGlyph();
    build(varGlyph);
    const built = contoursPerLayer(varGlyph);
    // In one source only
    setContours(varGlyph, "layer1", change(contoursIn(varGlyph, "layer1")));
    assert.equal(planBuild(varGlyph).state, "edited", name);
    assert.equal(planRestore(varGlyph).state, "edited", name);
    build(varGlyph, { replaceEdited: true });
    assert.deepEqual(contoursPerLayer(varGlyph), built, name);
    setContours(varGlyph, "layer1", change(contoursIn(varGlyph, "layer1")));
    restore(varGlyph, { replaceEdited: true });
    assert.deepEqual(contoursPerLayer(varGlyph), [contoursAt(0), contoursAt(60)], name);
  }
});

test("centerlines drawn in outlines changed by hand are not lost", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const bar = open(on(-50, 250), on(100, 250));
  for (const layerName of LAYERS) {
    const contours = contoursIn(varGlyph, layerName);
    contours[1].points[0].y -= 8;
    setContours(varGlyph, layerName, [bar, ...contours]);
  }
  assert.equal(planRestore(varGlyph).state, "edited");
  restore(varGlyph, { replaceEdited: true });
  assert.deepEqual(contoursPerLayer(varGlyph), [
    [...contoursAt(0), bar],
    [...contoursAt(60), bar],
  ]);
});

test("centerlines that were put back by hand are not there twice", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  const built = contoursPerLayer(varGlyph);
  setContours(varGlyph, "layer0", contoursAt(0));
  setContours(varGlyph, "layer1", contoursAt(60));
  assert.equal(planBuild(varGlyph).state, "edited");
  build(varGlyph, { replaceEdited: true });
  assert.deepEqual(contoursPerLayer(varGlyph), built);
});

test("a closed centerline is built into its outer edge and its hole", () => {
  const ring = loop(
    withId(on(0, 0), "r0"),
    withId(on(300, 0), "r1"),
    withId(on(300, 300), "r2"),
    withId(on(0, 300), "r3")
  );
  const marks = Object.fromEntries(
    ["r0", "r1", "r2", "r3"].map((id) => [id, { centerline: true }])
  );
  const varGlyph = makeGlyph({
    sources: [stroked({ width: 40 }, marks), stroked({ width: 80 })],
    sourceContours: [[ring], [ring]],
  });
  build(varGlyph);
  const [light, bold] = contoursPerLayer(varGlyph);
  assert.equal(light.length, 2);
  assert.equal(outlineSignature(light), outlineSignature(bold));
  assert.deepEqual(bounds([bold[0]]), { xMin: -40, yMin: -40, xMax: 340, yMax: 340 });
  assert.deepEqual(bounds([bold[1]]), { xMin: 40, yMin: 40, xMax: 260, yMax: 260 });
  // The outlines are no centerlines
  assert.equal(planBuild(varGlyph).state, "same");
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [[ring], [ring]]);
});

test("a dot that has no shape can be brought back", () => {
  // Butt caps draw nothing at a lone point
  const dot = open(on(100, 600));
  const varGlyph = makeGlyph({ sourceContours: [[dot], [dot]] });
  build(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [[], []]);
  assert.equal(planBuild(varGlyph).state, "same");
  restore(varGlyph);
  assert.deepEqual(contoursPerLayer(varGlyph), [[dot], [dot]]);
});

test("sources with different contours are built all the same, and that is told", () => {
  const short = [contoursAt(0)[1]];
  const varGlyph = makeGlyph({ sourceContours: [contoursAt(0), short] });
  const previews = [previewOf(varGlyph, 0), previewOf(varGlyph, 1)];
  const plan = build(varGlyph);
  assert.equal(plan.interpolates, false);
  const built = contoursPerLayer(varGlyph);
  assert.ok(built.every((contours, i) => coverTheSame(contours, previews[i])));
  assert.deepEqual(
    built.map((contours) => contours.length),
    [3, 1]
  );
  // A source that is switched off does not have to match
  const other = makeGlyph({
    sources: [stroked({ width: 30 }), { ...stroked({ width: 110 }), inactive: true }],
    sourceContours: [contoursAt(0), short],
  });
  assert.equal(build(other).interpolates, true);
  assert.equal(contoursIn(other, "layer1").length, 1);
});

test("the same contours with other points are built whole, but do not match", () => {
  const varGlyph = makeGlyph({
    sourceContours: [
      [open(on(0, 0), on(0, 300), on(200, 300))],
      [open(on(0, 0), on(200, 300))],
    ],
  });
  assert.equal(build(varGlyph).interpolates, false);
  for (const contours of contoursPerLayer(varGlyph)) {
    assert.equal(contours.length, 1);
  }
});

test("a stroke that twists in some sources only is told", () => {
  const bend = [open(on(0, 0), off(0, 160), off(140, 160), on(140, 0))];
  const at = (bold) =>
    makeGlyph({
      sources: [stroked({ width: 20 }), stroked({ width: bold })],
      sourceContours: [bend, bend],
    });
  assert.equal(planBuild(at(200)).twistsDiffer, true);
  assert.equal(planBuild(at(30)).twistsDiffer, false);
});

test("a layer that several sources use is built once, with the default source's values", () => {
  const varGlyph = makeGlyph({
    sources: [
      { ...stroked({ width: 30, cap: "butt" }), layerName: "shared" },
      { ...stroked({ width: 90, cap: "butt" }), layerName: "shared" },
    ],
    sourceContours: [contoursAt(0), contoursAt(0)],
  });
  // The second source is the default one
  varGlyph.findNearestSourceForSourceLocation = () => 1;
  const plan = build(varGlyph);
  assert.deepEqual(
    plan.layers.map((layer) => layer.layerName),
    ["shared"]
  );
  const [, stem] = contoursIn(varGlyph, "shared");
  assert.deepEqual(bounds([stem]), { xMin: -45, yMin: 0, xMax: 45, yMax: 500 });
});

test("a layer that got another name is found by its outlines", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  // As RoboCJK names the layer of the default source when it saves the font
  varGlyph.layers.foreground = varGlyph.layers.layer0;
  delete varGlyph.layers.layer0;
  varGlyph.sources[0].layerName = "foreground";
  assert.equal(planBuild(varGlyph).state, "same");
  restore(varGlyph);
  assert.deepEqual(contoursIn(varGlyph, "foreground"), contoursAt(0));
  assert.deepEqual(contoursIn(varGlyph, "layer1"), contoursAt(60));
});

test("a source added after building has outlines only", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  // Fontra gives a new source the outlines in between
  const [light, bold] = contoursPerLayer(varGlyph);
  const between = light.map((contour, c) => ({
    ...contour,
    points: contour.points.map((p, i) => ({
      ...p,
      x: Math.round((p.x + bold[c].points[i].x) / 2),
      y: Math.round((p.y + bold[c].points[i].y) / 2),
    })),
  }));
  varGlyph.sources.push({ layerName: "layer2", ...stroked({ width: 70 }) });
  varGlyph.layers.layer2 = { glyph: { path: fakePath(between) } };
  assert.equal(planBuild(varGlyph).state, "same");
  assert.equal(planBuild(varGlyph).interpolates, true);
  // It has no centerlines to go back to
  assert.equal(restore(varGlyph).interpolates, false);
  assert.deepEqual(contoursIn(varGlyph, "layer2"), between);
  assert.deepEqual(contoursPerLayer(varGlyph), [contoursAt(0), contoursAt(60)]);
});

test("a plan is out of date when the glyph changes", () => {
  const varGlyph = makeGlyph();
  const plan = planBuild(varGlyph);
  const { glyph } = varGlyph;
  assert.equal(isUpToDate(glyph, plan), true);
  const changes = [
    () => {
      layerPath(varGlyph, "layer1").coordinates[0] += 1;
      return () => (layerPath(varGlyph, "layer1").coordinates[0] -= 1);
    },
    () => {
      setSourceDefaults(glyph.sources[0].customData, { width: 31 });
      return () => setSourceDefaults(glyph.sources[0].customData, { width: 30 });
    },
    () => {
      setGlyphStroke(glyph.customData, "nib");
      return () => setGlyphStroke(glyph.customData, "offset");
    },
    () => {
      const layer = glyph.layers.layer1;
      delete glyph.layers.layer1;
      return () => (glyph.layers.layer1 = layer);
    },
  ];
  for (const change of changes) {
    const undo = change();
    assert.equal(isUpToDate(glyph, plan), false, change.toString());
    undo();
    assert.equal(isUpToDate(glyph, plan), true);
  }
});

test("what is kept is plain data of its own", () => {
  const varGlyph = makeGlyph();
  const path = layerPath(varGlyph, "layer0");
  build(varGlyph);
  const kept = varGlyph.glyph.customData[BUILT_KEY];
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), kept);
  assert.deepEqual(kept.layer0.contours, contoursAt(0));
  // Changing the path that was built from changes nothing in it
  path.pointAttributes[4].identifier = "changed";
  path.coordinates[8] = 999;
  assert.deepEqual(kept.layer0.contours, contoursAt(0));
});

test("only layers that change are written", () => {
  const varGlyph = makeGlyph();
  build(varGlyph);
  setSourceDefaults(varGlyph.sources[1].customData, { width: 100 });
  const paths = LAYERS.map((layerName) => layerPath(varGlyph, layerName));
  const plan = build(varGlyph);
  assert.deepEqual(
    plan.layers.map((layer) => layer.isChanged),
    [false, true]
  );
  assert.equal(layerPath(varGlyph, "layer0"), paths[0]);
  assert.notEqual(layerPath(varGlyph, "layer1"), paths[1]);
});
