import assert from "node:assert/strict";
import { test } from "node:test";

import { isBuilt } from "../src/build.js";
import { StrokeBuilder, describeReport } from "../src/builder.js";
import { STROKE_KEY } from "../src/stroke-data.js";
import { fakePath, fakePositionedGlyph } from "./fakes.js";
import { on } from "./helpers.js";

const open = (...points) => ({ points, isClosed: false });
const box = { points: [on(0, 0), on(50, 0), on(50, 50), on(0, 50)], isClosed: true };
const stem = open(on(0, 0), on(0, 500));
const bar = open(on(0, 0), on(300, 0));

const stroked = (width) => ({
  name: "Regular",
  customData: { [STROKE_KEY]: { defaults: { width, cap: "butt" } } },
});

const glyphOf = (options) =>
  fakePositionedGlyph({ sources: [stroked(40)], ...options }).varGlyph;
const pathOf = (varGlyph) => varGlyph.layers.layer0.glyph.path;

/**
 * As Fontra's editor: a font that loads its glyphs one by one, and edits a glyph
 * in a function that gets it. Notes what was loaded, edited and selected.
 */
class FakeEditor {
  constructor(glyphs, { selectedGlyphName, readOnly = false } = {}) {
    this.glyphs = glyphs;
    this.loaded = [];
    this.undoLabels = [];
    this.fontController = {
      readOnly,
      glyphMap: Object.fromEntries(Object.keys(glyphs).map((name) => [name, []])),
      getGlyph: async (name) => {
        this.loaded.push(name);
        const glyph = glyphs[name];
        if (glyph instanceof Error) {
          throw glyph;
        }
        return glyph;
      },
    };
    this.sceneController = {
      selection: new Set(["point/1"]),
      sceneModel: {
        getSelectedPositionedGlyph: () =>
          selectedGlyphName && { glyphName: selectedGlyphName },
      },
      editNamedGlyphAndRecordChanges: async (name, editFunc) => {
        this.beforeEdit?.(name);
        const label = editFunc(glyphs[name].glyph);
        if (label) {
          this.undoLabels.push([name, label]);
        }
      },
    };
  }

  run(action, glyphNames = Object.keys(this.glyphs), options) {
    return new StrokeBuilder(this).run(action, glyphNames, options);
  }
}

/** The lists of a report that have something in them. */
const filled = (report) =>
  Object.fromEntries(
    Object.entries(report).filter(([, value]) => Array.isArray(value) && value.length)
  );

test("all glyphs of a font are built, each in an undo step of its own", async () => {
  const editor = new FakeEditor({
    a: glyphOf({ contours: [stem, bar] }),
    b: glyphOf({ contours: [bar] }),
    period: glyphOf({ contours: [box] }),
    space: glyphOf({}),
  });
  const builder = new StrokeBuilder(editor);
  assert.deepEqual(builder.glyphNames, ["a", "b", "period", "space"]);
  assert.equal(builder.isReadOnly, false);
  const report = await editor.run("build");
  assert.equal(report.total, 4);
  assert.equal(report.isStopped, false);
  assert.deepEqual(filled(report), { done: ["a", "b"], none: ["period", "space"] });
  assert.deepEqual(editor.undoLabels, [
    ["a", "Build outlines"],
    ["b", "Build outlines"],
  ]);
  assert.ok(isBuilt(editor.glyphs.a) && isBuilt(editor.glyphs.b));
  assert.equal(isBuilt(editor.glyphs.period), false);
  // Again: nothing to do
  assert.deepEqual(filled(await editor.run("build")), {
    same: ["a", "b"],
    none: ["period", "space"],
  });
  // And back
  const back = await editor.run("restore");
  assert.deepEqual(filled(back), { done: ["a", "b"], none: ["period", "space"] });
  assert.deepEqual(editor.undoLabels.slice(2), [
    ["a", "Go back to centerlines"],
    ["b", "Go back to centerlines"],
  ]);
  assert.deepEqual(pathOf(editor.glyphs.b).getUnpackedContour(0), bar);
});

test("locked glyphs, and those that cannot be loaded or edited, are left and named", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const locked = { "fontra.glyph.locked": true };
  const editor = new FakeEditor({
    a: glyphOf({ contours: [stem], glyphCustomData: { ...locked } }),
    b: new Error("not there"),
    c: glyphOf({ contours: [stem] }),
    d: glyphOf({ contours: [stem] }),
    // Nothing to build: that it is locked does not matter
    e: glyphOf({ glyphCustomData: { ...locked } }),
    f: undefined,
  });
  editor.beforeEdit = (name) => {
    if (name === "c") {
      throw new Error("no connection");
    }
  };
  const report = await editor.run("build");
  assert.deepEqual(filled(report), {
    done: ["d"],
    none: ["e", "f"],
    locked: ["a"],
    failed: ["b", "c"],
  });
  assert.equal(errors.mock.callCount(), 2);
  assert.deepEqual(editor.glyphs.a.glyph.customData, locked);
  assert.equal(pathOf(editor.glyphs.a).contourInfo[0].isClosed, false);
});

test("outlines changed by hand are replaced only when asked to", async () => {
  const editor = new FakeEditor({ a: glyphOf({ contours: [stem] }) });
  await editor.run("build");
  const path = pathOf(editor.glyphs.a);
  const x = path.coordinates[0];
  path.coordinates[0] += 9;
  assert.deepEqual(filled(await editor.run("build")), { edited: ["a"] });
  assert.equal(pathOf(editor.glyphs.a).coordinates[0], x + 9);
  const report = await editor.run("build", ["a"], { replaceEdited: true });
  assert.deepEqual(filled(report), { done: ["a"] });
  assert.equal(pathOf(editor.glyphs.a).coordinates[0], x);
});

test("going back in all glyphs leaves outlines changed by hand", async () => {
  const editor = new FakeEditor({
    a: glyphOf({ contours: [stem] }),
    b: glyphOf({ contours: [stem] }),
  });
  await editor.run("build");
  const path = pathOf(editor.glyphs.a);
  path.coordinates[0] += 9;
  const coordinates = [...path.coordinates];
  assert.deepEqual(filled(await editor.run("restore")), { done: ["b"], edited: ["a"] });
  assert.deepEqual([...pathOf(editor.glyphs.a).coordinates], coordinates);
  assert.ok(isBuilt(editor.glyphs.a));
  assert.deepEqual(pathOf(editor.glyphs.b).getUnpackedContour(0), stem);
});

test("a glyph that changes while its outlines are made is planned again", async () => {
  const editor = new FakeEditor({ a: glyphOf({ contours: [stem] }) });
  let changes = 1;
  // As another user of the same font
  editor.beforeEdit = () => {
    if (changes-- > 0) {
      editor.glyphs.a.layers.layer0.glyph.path = fakePath([open(on(9, 0), on(9, 700))]);
    }
  };
  assert.deepEqual(filled(await editor.run("build")), { done: ["a"] });
  assert.deepEqual(
    [...new Set(pathOf(editor.glyphs.a).coordinates)].sort((a, b) => a - b),
    [-11, 0, 29, 700]
  );
  assert.deepEqual(editor.undoLabels, [["a", "Build outlines"]]);

  // When it never stands still, it is left as it is
  const restless = new FakeEditor({ a: glyphOf({ contours: [stem] }) });
  let height = 500;
  restless.beforeEdit = () => {
    height += 10;
    restless.glyphs.a.layers.layer0.glyph.path = fakePath([
      open(on(0, 0), on(0, height)),
    ]);
  };
  assert.deepEqual(filled(await restless.run("build")), { failed: ["a"] });
  assert.deepEqual(restless.undoLabels, []);
  assert.equal(isBuilt(restless.glyphs.a), false);
});

test("a run can be stopped, and tells how far it is", async () => {
  const names = ["a", "b", "c", "d"];
  const editor = new FakeEditor(
    Object.fromEntries(names.map((name) => [name, glyphOf({ contours: [stem] })]))
  );
  const controller = new AbortController();
  const progress = [];
  const report = await editor.run("build", names, {
    signal: controller.signal,
    onProgress: (count, total) => {
      progress.push([count, total]);
      if (count === 1) {
        controller.abort();
      }
    },
  });
  // The glyph it was at is finished
  assert.deepEqual(progress, [
    [0, 4],
    [1, 4],
  ]);
  assert.equal(report.isStopped, true);
  assert.deepEqual(filled(report), { done: ["a", "b"] });
  assert.equal(isBuilt(editor.glyphs.c), false);
});

test("a glyph that only has strokes in its components names the glyphs to build", async () => {
  const withComponents = (...names) => {
    const varGlyph = glyphOf({});
    varGlyph.layers.layer0.glyph.components = names.map((name) => ({ name }));
    return varGlyph;
  };
  const editor = new FakeEditor({
    aacute: withComponents("a", "accents", "gone"),
    // Components in components, also when they go round
    accents: withComponents("acute", "aacute", "dot"),
    a: glyphOf({ contours: [stem] }),
    acute: glyphOf({ contours: [bar] }),
    dot: glyphOf({ contours: [box] }),
  });
  const report = await editor.run("build", ["aacute"]);
  assert.deepEqual(filled(report), { none: ["aacute"], components: ["a", "acute"] });
  assert.deepEqual(describeReport("build", report), [
    "The strokes come from components. Build their glyphs: a, acute",
  ]);
  // Not while building them all, or when they are built
  const all = await editor.run("build");
  assert.deepEqual(all.components, []);
  const again = await editor.run("build", ["aacute"]);
  assert.deepEqual(filled(again), { none: ["aacute"] });
});

test("the points selected are not those of the new outlines", async () => {
  const editor = new FakeEditor(
    { a: glyphOf({ contours: [stem] }) },
    { selectedGlyphName: "a" }
  );
  const { sceneController } = editor;
  editor.beforeEdit = () => {
    sceneController.selection = new Set(["point/0"]);
  };
  await editor.run("build");
  assert.deepEqual([...sceneController.selection], []);
});

test("sources that do not match, or twist in some sources only, are told", async () => {
  const bend = open(on(0, 0), { ...on(0, 160), type: "cubic" }, on(140, 0));
  bend.points.splice(2, 0, { ...on(140, 160), type: "cubic" });
  const sources = () => [
    { ...stroked(20), name: "Light" },
    { ...stroked(200), name: "Bold" },
  ];
  const editor = new FakeEditor({
    a: glyphOf({ sources: sources(), sourceContours: [[stem], [stem, bar]] }),
    b: glyphOf({ sources: sources(), sourceContours: [[bend], [bend]] }),
    c: glyphOf({ sources: sources(), sourceContours: [[stem], [stem]] }),
  });
  const report = await editor.run("build");
  assert.deepEqual(filled(report), {
    done: ["a", "b", "c"],
    mismatched: ["a"],
    twisted: ["b"],
  });
});

test("the browser gets to draw while many glyphs are built", async (t) => {
  // Every look at the clock is 20 ms later
  let time = 0;
  t.mock.method(performance, "now", () => (time += 20));
  const names = ["a", "b", "c", "d", "e", "f"];
  const editor = new FakeEditor(
    Object.fromEntries(names.map((name) => [name, glyphOf({ contours: [stem] })]))
  );
  const drawn = [];
  const draw = () => {
    drawn.push(names.filter((name) => isBuilt(editor.glyphs[name])).length);
    if (drawn.at(-1) < names.length) {
      setTimeout(draw);
    }
  };
  setTimeout(draw);
  await editor.run("build", names);
  assert.ok(drawn.some((count) => count > 0 && count < names.length));
});

test("glyphs are loaded ahead", async () => {
  const names = Array.from({ length: 14 }, (_, i) => `g${i}`);
  const editor = new FakeEditor(
    Object.fromEntries(names.map((name) => [name, glyphOf({ contours: [stem] })]))
  );
  let loadedAtFirst;
  editor.beforeEdit = (name) => {
    if (name === "g0") {
      loadedAtFirst = [...editor.loaded];
    }
  };
  const report = await editor.run("build", names);
  assert.equal(report.done.length, 14);
  assert.deepEqual(loadedAtFirst, ["g10", "g0"]);
});

test("a read-only font is known", () => {
  assert.equal(
    new StrokeBuilder(new FakeEditor({}, { readOnly: true })).isReadOnly,
    true
  );
});

test("a report says what a run did, line by line", () => {
  const report = (total, lists = {}, isStopped = false) => ({
    total,
    ...Object.fromEntries(
      [
        "done",
        "same",
        "none",
        "edited",
        "locked",
        "failed",
        "mismatched",
        "twisted",
        "components",
      ].map((key) => [key, lists[key] ?? []])
    ),
    isStopped,
  });
  // One glyph: what was done shows
  assert.deepEqual(describeReport("build", report(1, { done: ["a"] })), []);
  assert.deepEqual(describeReport("build", report(1, { same: ["a"] })), [
    "Nothing to change: the outlines are up to date.",
  ]);
  assert.deepEqual(describeReport("build", report(1, { none: ["a"] })), [
    "No centerlines found.",
  ]);
  assert.deepEqual(describeReport("restore", report(1, { none: ["a"] })), [
    "No built glyphs found.",
  ]);
  assert.deepEqual(describeReport("build", report(1, { edited: ["a"] })), [
    "The outlines were changed by hand after building. Replacing them discards those changes.",
  ]);
  // All glyphs: how many, and the names of those that need a look
  const names = Array.from({ length: 60 }, (_, i) => `g${i}`);
  const lines = describeReport(
    "build",
    report(90, { done: names, edited: ["x", "y"], locked: names, mismatched: ["z"] })
  );
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "Glyphs built: 60");
  assert.match(lines[1], /: z$/);
  assert.match(lines[2], /^Not replaced, .*: x, y$/);
  assert.match(lines[3], /^Locked, .*: g0, g1, .*, g49, …$/);
  assert.deepEqual(describeReport("restore", report(3, { done: ["a", "b"] })), [
    "Glyphs back to centerlines: 2",
  ]);
  // Stopped before the first one
  assert.deepEqual(describeReport("build", report(5, {}, true)), []);
});
