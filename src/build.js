// Building the strokes of a glyph: in every source, its centerlines are
// replaced by the outlines of their strokes, in the font itself, so that
// Fontra and whatever exports the font see ordinary outlines.
//
// The glyph keeps the contours it was built from in its customData, for every
// layer (see stroke-data.js): it can be built again from them, and go back to
// them. Their points keep their identifiers, so the values of the points still
// belong to them. (In background layers they could be seen, but Fontra mixes up
// new background layers of different sources until the font is opened again.)
//
// It also notes what was built. That tells whether the outlines were changed by
// hand since, and how far they were moved (when the spacing was changed), which
// the kept contours then follow. What was drawn since comes after the outlines
// that were built, and is stroked with the rest.
//
// Works on Fontra's glyph objects, but needs nothing else from Fontra. What to
// write is planned first: Fontra changes a glyph in one synchronous step.

import { defaultSourceIndex, sourcePointValues } from "./current-source.js";
import { strokeCompatibly } from "./geometry/compatible.js";
import {
  getBuilt,
  getGlyphStroke,
  isCenterlineContour,
  nibStyleInGlyph,
  offsetStyleInGlyph,
  setBuilt,
} from "./stroke-data.js";

/** Whether the strokes of a glyph were built into outlines. */
export function isBuilt(varGlyph) {
  return !!getBuilt(varGlyph?.glyph?.customData);
}

/**
 * What building the strokes of a glyph changes.
 *
 * @param {object} varGlyph Fontra's VariableGlyphController
 * @param {{replaceEdited?: boolean}} [options] whether to replace outlines that
 *   were changed by hand after they were built
 * @returns {{state: "none"|"same"|"edited"|"ready", interpolates: boolean,
 *   twistsDiffer: boolean, layers?: object[], built?: object, basis?: string}}
 *   state: "none" for a glyph without centerlines, "same" when its outlines are
 *   those of its centerlines already, "edited" when they were changed by hand
 *   and replaceEdited is not set, else "ready", with the rest for applyPlan();
 *   interpolates: whether the outlines match in all sources; twistsDiffer:
 *   whether a stroke twists in some sources only
 */
export function planBuild(varGlyph, options) {
  const sources = readSources(varGlyph);
  const { paths, hasCenterlines, twistsDiffer } = strokeSources(varGlyph, sources);
  const plan = { interpolates: doMatch(sources, paths), twistsDiffer };
  if (!hasCenterlines && !isBuilt(varGlyph)) {
    return { ...plan, state: "none" };
  }
  if (sources.every(({ path }, i) => samePath(path, paths[i]))) {
    return { ...plan, state: "same" };
  }
  const built = Object.fromEntries(
    sources.map(({ layerName, centerlines }, i) => [
      layerName,
      {
        // As plain data
        contours: JSON.parse(JSON.stringify(unpack(centerlines))),
        outlines: describeContours(unpack(paths[i])),
      },
    ])
  );
  return finishPlan(varGlyph, sources, { ...plan, paths, built }, options);
}

/**
 * What going back to the centerlines of a built glyph changes: they take the
 * place of the outlines again, moved as far as the outlines were.
 * @param {object} varGlyph Fontra's VariableGlyphController
 * @param {{replaceEdited?: boolean}} [options] see planBuild()
 * @returns {object} as planBuild(); state is "none" for a glyph that is not
 *   built
 */
export function planRestore(varGlyph, options) {
  const sources = readSources(varGlyph);
  const paths = sources.map((source) => source.centerlines);
  const plan = { interpolates: doMatch(sources, paths), twistsDiffer: false };
  return isBuilt(varGlyph)
    ? finishPlan(varGlyph, sources, { ...plan, paths, built: undefined }, options)
    : { ...plan, state: "none" };
}

function finishPlan(varGlyph, sources, { paths, ...plan }, options) {
  if (sources.some((source) => source.isEdited) && !options?.replaceEdited) {
    return { ...plan, state: "edited" };
  }
  const layers = sources.map(({ layerName, path }, i) => ({
    layerName,
    path: paths[i],
    isChanged: !samePath(path, paths[i]),
  }));
  return {
    ...plan,
    state: "ready",
    layers,
    basis: describeBasis(varGlyph.glyph, layers),
  };
}

/** Whether a glyph is still as it was when a plan was made for it. */
export function isUpToDate(glyph, plan) {
  return describeBasis(glyph, plan.layers) === plan.basis;
}

/**
 * Make the changes of a plan, in place: Fontra's VariableGlyph, inside
 * editGlyph / recordChanges.
 */
export function applyPlan(glyph, { layers, built }) {
  for (const { layerName, path, isChanged } of layers) {
    if (isChanged) {
      glyph.layers[layerName].glyph.path = path;
    }
  }
  if (!glyph.customData) {
    glyph.customData = {};
  }
  setBuilt(glyph.customData, built);
}

// What a plan is made from, as text: the glyph's paths and stroke data
function describeBasis(glyph, layers) {
  return JSON.stringify([
    glyph.customData,
    glyph.sources.map((source) => source.customData),
    layers.map(({ layerName }) => {
      const path = glyph.layers[layerName]?.glyph?.path;
      return [
        path?.coordinates,
        path?.pointTypes,
        path?.contourInfo,
        path?.pointAttributes,
      ];
    }),
  ]);
}

// --- Reading the sources ----------------------------------------------------------

/**
 * The layers of a glyph's sources, with the centerlines to stroke: those of
 * the source, or for a built glyph those kept (moved as far as the outlines
 * were) and what was drawn since.
 * @returns {{sourceIndex: number, layerName: string, path: object,
 *   centerlines: object, isActive: boolean, isEdited: boolean}[]} one per layer;
 *   centerlines is a path, with the outlines that are not centerlines in it
 *   too; isEdited: whether the outlines were changed by hand after building
 */
function readSources(varGlyph) {
  const { sources: glyphSources, layers } = varGlyph;
  const defaultIndex = defaultSourceIndex(varGlyph);
  // A layer that several sources use is stroked with the values of one of them
  const rank = (index) =>
    index === defaultIndex ? 0 : glyphSources[index].inactive ? 2 : 1;
  const byLayer = new Map();
  for (const sourceIndex of [...glyphSources.keys()].sort(
    (a, b) => rank(a) - rank(b)
  )) {
    const { layerName, inactive } = glyphSources[sourceIndex];
    const path = layers[layerName]?.glyph?.path;
    if (path && !byLayer.has(layerName)) {
      byLayer.set(layerName, { sourceIndex, layerName, path, isActive: !inactive });
    }
  }
  const sources = [...byLayer.values()].sort((a, b) => a.sourceIndex - b.sourceIndex);

  const built = getBuilt(varGlyph.glyph?.customData) ?? {};
  // A layer can get another name when the font is saved: what was built in it
  // still tells which one it is
  const renamed = Object.keys(built)
    .filter((layerName) => !(layerName in layers))
    .map((layerName) => built[layerName]);
  const drawn = findCenterlines(
    varGlyph,
    sources,
    sources.map((source) => source.path)
  );
  return sources.map((source, i) => {
    const { layerName, path } = source;
    const contours = unpack(path);
    const describeNow = ({ outlines }) =>
      describeContours(contours.slice(0, outlines.count));
    const isAsBuilt = (kept) => {
      const now = describeNow(kept);
      return now.count === kept.outlines.count && now.shape === kept.outlines.shape;
    };
    const kept = built[layerName] ?? renamed.find(isAsBuilt);
    if (!kept) {
      return { ...source, centerlines: path, isEdited: false };
    }
    const isEdited = !isAsBuilt(kept);
    const now = describeNow(kept);
    const move = isEdited
      ? { x: 0, y: 0 }
      : { x: now.x - kept.outlines.x, y: now.y - kept.outlines.y };
    const before = kept.contours.map((contour) => moved(contour, move));
    const added = isEdited
      ? contours.filter(
          (contour, c) =>
            drawn[i].isCenterline[c] &&
            !before.some((other) => sameContour(other, contour))
        )
      : contours.slice(kept.outlines.count);
    return {
      ...source,
      centerlines: path.constructor.fromUnpackedContours([...before, ...added]),
      isEdited,
    };
  });
}

/**
 * Which contours of the sources' paths are centerlines, and the values of
 * their points, as the preview has them.
 * @param {object[]} paths a path per source
 * @returns {{isCenterline: boolean[], values: object[][]|undefined}[]}
 */
function findCenterlines(varGlyph, sources, paths) {
  // The same glyph with these paths in the layers of the sources
  const glyph = {
    sources: varGlyph.sources,
    layers: Object.fromEntries(
      sources.map(({ layerName }, i) => [layerName, { glyph: { path: paths[i] } }])
    ),
  };
  const defaultIndex = defaultSourceIndex(varGlyph);
  return sources.map(({ sourceIndex }, i) => {
    const values = sourcePointValues(glyph, sourceIndex, defaultIndex);
    return {
      values,
      isCenterline: paths[i].contourInfo.map(({ isClosed }, c) =>
        isCenterlineContour(isClosed, values?.[c])
      ),
    };
  });
}

// --- Stroking ---------------------------------------------------------------------

/**
 * The centerlines of all sources, stroked: the sources with the same contours
 * together, so that their outlines match where they can.
 * @returns {{paths: object[], hasCenterlines: boolean, twistsDiffer: boolean}}
 *   paths: a path per source
 */
function strokeSources(varGlyph, sources) {
  const paths = sources.map((source) => source.centerlines);
  const found = findCenterlines(varGlyph, sources, paths);
  const outlines = paths.map(unpack);
  const defaultIndex = defaultSourceIndex(varGlyph);
  const customData = varGlyph.glyph?.customData;
  const defaultData = varGlyph.sources[defaultIndex]?.customData;
  const styles = sources.map(({ sourceIndex }) => {
    const own = varGlyph.sources[sourceIndex].customData;
    return getGlyphStroke(customData).type === "nib"
      ? nibStyleInGlyph(own, customData)
      : offsetStyleInGlyph(own, defaultData);
  });

  const groups = new Map();
  for (const [i, { isCenterline }] of found.entries()) {
    const key = isCenterline.join();
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  let twistsDiffer = false;
  for (const members of groups.values()) {
    const referenceIndex = Math.max(
      0,
      members.findIndex((i) => sources[i].sourceIndex === defaultIndex)
    );
    for (const [c, isCenterline] of found[members[0]].isCenterline.entries()) {
      if (!isCenterline) {
        continue;
      }
      const inputs = members.map((i) => ({
        contour: withValues(outlines[i][c], found[i].values?.[c]),
        style: styles[i],
      }));
      const together = strokeCompatibly(inputs, { whole: true, referenceIndex });
      // Outlines that cannot match can at least be whole
      const results = together.compatible
        ? together.results
        : inputs.map((input) => strokeCompatibly([input], { whole: true }).results[0]);
      for (const [k, i] of members.entries()) {
        outlines[i][c] = results[k].contours.map(rounded);
      }
      const twists = results
        .filter((result, k) => sources[members[k]].isActive)
        .map((result) => result.twists.length > 0);
      twistsDiffer ||= twists.some((twist) => twist !== twists[0]);
    }
  }
  return {
    paths: outlines.map((contours, i) =>
      paths[i].constructor.fromUnpackedContours(contours.flat())
    ),
    hasCenterlines: found.some(({ isCenterline }) => isCenterline.includes(true)),
    twistsDiffer,
  };
}

function withValues(contour, values) {
  return values
    ? {
        ...contour,
        points: contour.points.map((p, i) => ({ ...p, values: values[i] })),
      }
    : contour;
}

// Whole units, like the outlines Fontra makes itself, and as exported fonts
// have them; + 0 turns -0 into 0
function rounded({ points, isClosed }) {
  return {
    points: points.map((point) => ({
      ...point,
      x: Math.round(point.x) + 0,
      y: Math.round(point.y) + 0,
    })),
    isClosed,
  };
}

// --- Paths ------------------------------------------------------------------------

function unpack(path) {
  return path.contourInfo.map((info, index) => path.getUnpackedContour(index));
}

function moved({ points, isClosed }, { x, y }) {
  return {
    points: points.map((point) => ({ ...point, x: point.x + x, y: point.y + y })),
    isClosed,
  };
}

/**
 * What a built glyph notes about its outlines: how many contours there are,
 * where their first point is, and a number for their shape, which stays the
 * same when they are moved.
 */
function describeContours(contours) {
  const { x = 0, y = 0 } = contours[0]?.points[0] ?? {};
  // Without the noise of adding and subtracting
  const from = (value, origin) => Math.round((value - origin) * 1000) / 1000 + 0;
  const text = contours
    .map(
      ({ points, isClosed }) =>
        (isClosed ? "closed" : "open") +
        points.map((p) => `${p.type ?? ""} ${from(p.x, x)} ${from(p.y, y)}`).join()
    )
    .join(";");
  return { count: contours.length, x, y, shape: hash(text) };
}

// FNV-1a, 32 bits
function hash(text) {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  }
  return (value >>> 0).toString(16).padStart(8, "0");
}

// Whether the paths of the active sources have the same kinds of points, which
// outlines need to interpolate
function doMatch(sources, paths) {
  const kinds = paths
    .filter((path, i) => sources[i].isActive)
    .map((path) =>
      unpack(path)
        .map(
          ({ points, isClosed }) =>
            (isClosed ? "closed" : "open") + points.map((p) => p.type ?? "on").join()
        )
        .join(";")
    );
  return kinds.every((kind) => kind === kinds[0]);
}

function samePath(a, b) {
  return (
    a === b ||
    (sameItems(a.coordinates, b.coordinates) &&
      sameItems(a.pointTypes, b.pointTypes) &&
      a.contourInfo.length === b.contourInfo.length &&
      a.contourInfo.every(
        (info, i) =>
          info.endPoint === b.contourInfo[i].endPoint &&
          info.isClosed === b.contourInfo[i].isClosed
      ))
  );
}

function sameItems(a, b) {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameContour(a, b) {
  return (
    a.isClosed === b.isClosed &&
    a.points.length === b.points.length &&
    a.points.every(
      (p, i) =>
        p.type === b.points[i].type &&
        Math.hypot(p.x - b.points[i].x, p.y - b.points[i].y) < 1e-3
    )
  );
}
