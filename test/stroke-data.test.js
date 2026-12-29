import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BUILT_KEY,
  DEFAULT_OFFSET_STYLE,
  STROKE_KEY,
  getBuilt,
  getGlyphStroke,
  getSourceStroke,
  isCenterline,
  keptIdentifiers,
  normalizeNibAngle,
  resolveOffsetStyle,
  setBuilt,
  setGlyphStroke,
  setSourceDefaults,
} from "../src/stroke-data.js";

test("glyphs without stroke settings use the offset method", () => {
  assert.deepEqual(getGlyphStroke(undefined), { type: "offset" });
  assert.deepEqual(getGlyphStroke({}), { type: "offset" });
  assert.deepEqual(getGlyphStroke({ [STROKE_KEY]: { type: "bogus" } }), {
    type: "offset",
  });
});

test("nib glyphs get a valid shape", () => {
  assert.deepEqual(getGlyphStroke({ [STROKE_KEY]: { type: "nib", shape: "rect" } }), {
    type: "nib",
    shape: "rect",
  });
  assert.deepEqual(getGlyphStroke({ [STROKE_KEY]: { type: "nib" } }), {
    type: "nib",
    shape: "ellipse",
  });
});

test("source stroke data is returned as stored", () => {
  const customData = {
    [STROKE_KEY]: {
      defaults: { width: 50 },
      points: { abc: { left: 10 } },
    },
  };
  assert.deepEqual(getSourceStroke(customData), {
    defaults: { width: 50 },
    points: { abc: { left: 10 } },
  });
  assert.deepEqual(getSourceStroke({}), { defaults: {}, points: {} });
  assert.deepEqual(getSourceStroke({ [STROKE_KEY]: "junk" }), {
    defaults: {},
    points: {},
  });
});

test("the offset style falls back to the built-in defaults", () => {
  assert.deepEqual(resolveOffsetStyle({}), DEFAULT_OFFSET_STYLE);
  assert.deepEqual(
    resolveOffsetStyle({
      [STROKE_KEY]: { defaults: { width: "120", cap: "square", join: "nope" } },
    }),
    { ...DEFAULT_OFFSET_STYLE, width: 120, cap: "square" }
  );
});

test("invalid numbers are clamped or ignored", () => {
  const style = resolveOffsetStyle({
    [STROKE_KEY]: { defaults: { width: -5, miterLimit: 0.2 } },
  });
  assert.equal(style.width, 0);
  assert.equal(style.miterLimit, 1);
  const fallback = resolveOffsetStyle({
    [STROKE_KEY]: { defaults: { width: "abc", miterLimit: null } },
  });
  assert.equal(fallback.width, DEFAULT_OFFSET_STYLE.width);
  assert.equal(fallback.miterLimit, DEFAULT_OFFSET_STYLE.miterLimit);
});

test("setSourceDefaults sets and removes values and keeps the rest", () => {
  const customData = {
    other: 1,
    [STROKE_KEY]: { defaults: { width: 50 }, points: { abc: { left: 10 } } },
  };
  setSourceDefaults(customData, { cap: "butt", width: 60 });
  assert.deepEqual(customData[STROKE_KEY], {
    defaults: { width: 60, cap: "butt" },
    points: { abc: { left: 10 } },
  });
  setSourceDefaults(customData, { cap: undefined, width: undefined });
  assert.deepEqual(customData[STROKE_KEY], { points: { abc: { left: 10 } } });
  assert.equal(customData.other, 1);
});

test("setSourceDefaults removes the key when nothing is left", () => {
  const customData = {};
  setSourceDefaults(customData, { width: 70 });
  assert.deepEqual(customData, { [STROKE_KEY]: { defaults: { width: 70 } } });
  setSourceDefaults(customData, { width: undefined });
  assert.deepEqual(customData, {});
});

test("setSourceDefaults only touches the keys that change", () => {
  // Record what a change-recording proxy would see
  const log = [];
  const record = (target, path) =>
    new Proxy(target, {
      get(obj, prop) {
        const value = obj[prop];
        return value && typeof value === "object"
          ? record(value, [...path, prop])
          : value;
      },
      set(obj, prop, value) {
        log.push(["=", [...path, prop].join("/"), value]);
        obj[prop] = value;
        return true;
      },
      deleteProperty(obj, prop) {
        log.push(["d", [...path, prop].join("/")]);
        delete obj[prop];
        return true;
      },
    });
  const customData = {
    [STROKE_KEY]: {
      defaults: { width: 50, cap: "round" },
      points: { abc: { left: 10 } },
    },
  };
  setSourceDefaults(record(customData, []), {
    width: 60,
    cap: "round",
    join: undefined,
  });
  assert.deepEqual(log, [["=", `${STROKE_KEY}/defaults/width`, 60]]);
  log.length = 0;
  setSourceDefaults(record(customData, []), { width: undefined, cap: undefined });
  assert.deepEqual(log, [
    ["d", `${STROKE_KEY}/defaults/width`],
    ["d", `${STROKE_KEY}/defaults/cap`],
    ["d", `${STROKE_KEY}/defaults`],
  ]);
  assert.deepEqual(customData, { [STROKE_KEY]: { points: { abc: { left: 10 } } } });
});

test("what a glyph was built from has a key of its own", () => {
  const built = {
    foreground: {
      contours: [
        {
          points: [
            { x: 0, y: 0, attrs: { identifier: "a" } },
            { x: 9, y: 0 },
          ],
          isClosed: false,
        },
      ],
      outlines: { count: 1, x: 0, y: -5, shape: "0a1b2c3d" },
    },
  };
  const customData = { other: 1 };
  assert.equal(getBuilt(undefined), undefined);
  assert.equal(getBuilt(customData), undefined);
  assert.deepEqual(keptIdentifiers(customData), []);
  setBuilt(customData, built);
  assert.deepEqual(getBuilt(customData), built);
  assert.deepEqual(keptIdentifiers(customData), ["a"]);
  // Another stroke method leaves it alone
  setGlyphStroke(customData, "nib", "rect");
  setGlyphStroke(customData, "offset");
  assert.deepEqual(getBuilt(customData), built);
  setBuilt(customData, undefined);
  assert.deepEqual(customData, { other: 1 });
});

test("malformed data of built glyphs is ignored", () => {
  const contours = [{ points: [{ x: 0, y: 0 }], isClosed: false }];
  const outlines = { count: 1 };
  for (const junk of [
    "junk",
    null,
    [],
    { foreground: null },
    { foreground: { contours } },
    { foreground: { outlines } },
    { foreground: { contours: [null], outlines } },
    { foreground: { contours: [{ points: 3 }], outlines } },
    { foreground: { contours, outlines: { count: "1" } } },
  ]) {
    assert.equal(getBuilt({ [BUILT_KEY]: junk }), undefined);
    assert.deepEqual(keptIdentifiers({ [BUILT_KEY]: junk }), []);
  }
  // The other layers count
  const kept = { contours, outlines };
  assert.deepEqual(getBuilt({ [BUILT_KEY]: { bold: kept, light: 1 } }), { bold: kept });
});

test("nib angles are kept in [0, 180)", () => {
  assert.equal(normalizeNibAngle(45), 45);
  assert.equal(normalizeNibAngle(180), 0);
  assert.equal(normalizeNibAngle(225), 45);
  assert.equal(normalizeNibAngle(-30), 150);
  assert.ok(Object.is(normalizeNibAngle(-180), 0));
});

test("only open contours are centerlines", () => {
  assert.equal(isCenterline({ points: [], isClosed: false }), true);
  assert.equal(isCenterline({ points: [], isClosed: true }), false);
});
