// Whole outlines: a stroke as one closed contour (two for a loop: the outer one
// and the hole), as a type designer would draw it, instead of the overlapping
// parts that sweep.js makes. For building the strokes in the editor. No Fontra
// or DOM dependencies.
//
// The contour runs along the right edge of the stroke, around the end, back
// along the left edge, and around the start. At a corner it goes around the
// join on the outer side. On the inner side the two edges cross, and are cut
// where they do. Where they do not (a segment shorter than the stroke is wide),
// the contour goes by way of the corner point: it then covers exactly what the
// parts cover together, but with a small loop inside the stroke.
//
// The outlines are made for all sources of a glyph at once and stay compatible:
// whatever is cut or left out is so in every source, or in none.
//
// The parts are what the preview shows, and the two can differ: a round cap is
// a whole circle, for example, which sticks out behind the end of a stroke that
// quickly gets narrower. So the outlines are compared with the parts, and when
// they do not cover the same, there are no whole outlines.

import {
  add,
  cross,
  derivativeAt,
  distance,
  dot,
  endTangent,
  leftNormal,
  lerp,
  normalize,
  pointAt,
  scale,
  startTangent,
  sub,
} from "./bezier.js";
import { linePieces, offCurve, onCurve } from "./shapes.js";
import { copyPiece, meetHalfway, reversePieces } from "./sweep.js";

const SIDES = Object.freeze(["left", "right"]);
// Points closer than this (font units) are the same
const SAME_POINT = 0.01;
// Where two pieces meet at less than this angle (radians), the point is smooth
// (as in fontTools' GuessSmoothPointPen, which Fontra uses)
const SMOOTH_ANGLE = 0.05;
// How far a corner may move (font units) to do without a short piece next to it
const SPARE = 0.75;

/**
 * The stroke of one centerline as whole outlines, in every source.
 * @param {{contours: object[], sweep: object|null}[]} strokes what
 *   strokeContour() returned for each source, all with the same layout
 * @returns {{points: object[], isClosed: true}[][]|null} the contours of each
 *   source, compatible, with smooth points marked; null when the stroke cannot
 *   be drawn as whole outlines
 */
export function wholeOutlines(strokes) {
  const sweeps = strokes.map((stroke) => stroke.sweep);
  const count = sweeps[0]?.parts.length;
  if (!count || sweeps.some((sweep) => sweep?.parts.length !== count)) {
    return null;
  }
  for (const cutsCorners of [true, false]) {
    for (const spare of [SPARE, 0]) {
      const outlines = joinParts(sweeps, cutsCorners, spare);
      if (
        outlines?.every((contours, s) => coverTheSame(contours, strokes[s].contours))
      ) {
        return outlines;
      }
    }
  }
  return null;
}

// --- Joining the parts ----------------------------------------------------------

function joinParts(sweeps, cutsCorners, spare) {
  const { isClosed } = sweeps[0];
  const count = sweeps[0].parts.length;
  // The edges of every part, per source; cutting corners shortens them
  const edges = sweeps.map((sweep) =>
    sweep.parts.map(({ left, right }) => ({
      left: left.map(copyPiece),
      right: right.map(copyPiece),
    }))
  );
  // The pieces between a part and the next one, per source
  const links = [];
  for (let k = 0; k < (isClosed ? count : count - 1); k++) {
    const link = linkParts(sweeps, edges, k, (k + 1) % count, cutsCorners);
    if (!link) {
      return null;
    }
    links.push(link);
  }
  const alongSide = (s, side) =>
    edges[s].flatMap((edge, k) => [...edge[side], ...(links[k]?.[s][side] ?? [])]);

  // Per contour and source, its pieces
  let contours;
  if (isClosed) {
    contours = [
      sweeps.map((sweep, s) => alongSide(s, "right")),
      sweeps.map((sweep, s) => reversePieces(alongSide(s, "left"))),
    ];
  } else {
    const caps = (atEnd) =>
      sameKinds(
        sweeps.map(({ parts, method }) => method.cap(parts.at(atEnd ? -1 : 0), atEnd))
      );
    const start = caps(false);
    const end = caps(true);
    if (!start || !end) {
      return null;
    }
    contours = [
      sweeps.map((sweep, s) => [
        ...alongSide(s, "right"),
        ...end[s],
        ...reversePieces(alongSide(s, "left")),
        ...start[s],
      ]),
    ];
  }
  const outlines = contours.map((sources) => contoursFromPieces(sources, spare));
  return outlines.every(Boolean)
    ? sweeps.map((sweep, s) => outlines.map((perSource) => perSource[s]))
    : null;
}

/**
 * How the outlines go from part k to the next part: per source, the pieces to
 * add on each side. Cuts the edges where they cross on the inner side of a
 * corner. Null when the sources do not turn the same way there.
 */
function linkParts(sweeps, edges, k, next, cutsCorners) {
  // Where an edge arrives at the point between the parts, and where it leaves
  const ends = (s, side) => [
    edges[s][k][side].at(-1).points.at(-1),
    edges[s][next][side][0].points[0],
  ];
  const meets = sweeps.map((sweep, s) =>
    SIDES.every((side) => distance(...ends(s, side)) <= SAME_POINT)
  );
  if (
    sweeps.every(
      (sweep, s) => meets[s] || sweep.continues(sweep.parts[k], sweep.parts[next])
    )
  ) {
    for (const edge of edges) {
      for (const side of SIDES) {
        meetHalfway(edge[k][side].at(-1), edge[next][side][0]);
      }
    }
    return sweeps.map(() => ({ left: [], right: [] }));
  }

  // A source that does not turn there does as the others, without any length
  const corners = sweeps.map((sweep, s) =>
    meets[s] ? { around: [] } : sweep.method.corner(sweep.parts[k], sweep.parts[next])
  );
  const outer = corners.find((corner) => corner?.outer)?.outer;
  if (!corners.every((corner) => corner && (corner.outer ?? outer) === outer)) {
    return null;
  }
  const inner = outer === "left" ? "right" : "left";
  const around = sameKinds(
    corners.map((corner) => corner.around),
    sweeps.map((sweep, s) => ends(s, outer)[0])
  );
  if (!around) {
    return null;
  }
  const crossings = sweeps.map((sweep, s) => {
    const before = edges[s][k][inner];
    return meets[s]
      ? { i: before.length - 1, t: 1, j: 0, u: 0 }
      : cutsCorners && findCrossing(before, edges[s][next][inner]);
  });
  const cuts = crossings.every(
    (hit) => hit && hit.i === crossings[0].i && hit.j === crossings[0].j
  );
  return sweeps.map((sweep, s) => {
    let across = [];
    if (cuts) {
      cutCorner(edges[s][k][inner], edges[s][next][inner], crossings[s]);
    } else {
      const [from, to] = ends(s, inner);
      across = linePieces([from, corners[s].point ?? from, to]);
    }
    return { [outer]: around[s], [inner]: across };
  });
}

/**
 * What goes around a corner or an end, as pieces of the same kinds in every
 * source: a shorter list gets pieces without length at its start. The pieces
 * are marked (isAround, see isNeedless()).
 * @param {(object[]|null)[]} lists per source
 * @param {object[]} [starts] per source, where the list starts; needed for
 *   empty lists only
 * @returns {object[][]|null} null when a list is missing, or the kinds differ
 */
function sameKinds(lists, starts) {
  if (!lists.every(Boolean)) {
    return null;
  }
  const longest = lists.reduce((a, b) => (b.length > a.length ? b : a));
  const result = lists.map((list, s) => {
    const start = list[0]?.points[0] ?? starts?.[s];
    const missing = longest.slice(0, longest.length - list.length);
    return [
      ...missing.map(({ type, points }) => ({ type, points: points.map(() => start) })),
      ...list,
    ].map((piece) => ({ ...piece, isAround: true }));
  });
  return result.every((list) =>
    list.every((piece, i) => piece.type === longest[i].type)
  )
    ? result
    : null;
}

// --- Contours from pieces ---------------------------------------------------------

/**
 * One contour in every source, from its pieces. Pieces without length, points
 * on a straight line, and short pieces next to a corner that no source needs
 * are left out. Null when nothing is left.
 * @param {object[][]} sources per source, the pieces around the contour
 * @param {number} spare how far a corner may move for that
 */
function contoursFromPieces(sources, spare) {
  // An edge that twists at its end is closer to the centerline there than the
  // join or cap: a straight piece goes from one to the other
  const joined = sources.map((list) =>
    list.flatMap((piece, i) => [
      { type: "line", points: [list.at(i - 1).points.at(-1), piece.points[0]] },
      piece,
    ])
  );
  let pieces = joined.map((list) =>
    list.filter((piece, i) => !joined.every((other) => isPoint(other[i])))
  );
  if (!pieces[0].length) {
    return null;
  }
  for (let i = 0; i < pieces[0].length;) {
    const corners = pieces[0].length > 3 ? cornersWithout(pieces, i, spare) : null;
    if (corners) {
      pieces = pieces.map((list, s) => leaveOut(list, i, corners[s]));
      continue;
    }
    if (pieces[0].length < 3 || !isNeedless(pieces, i)) {
      i++;
      continue;
    }
    pieces = pieces.map((list) => {
      const merged = [...list];
      const [start] = list.at(i - 1).points;
      merged[(i - 1 + list.length) % list.length] = {
        type: "line",
        points: [start, list[i].points[1]],
        isAround: list.at(i - 1).isAround && list[i].isAround,
      };
      merged.splice(i, 1);
      return merged;
    });
  }
  const smooth = pieces[0].map((piece, i) =>
    pieces.every((list) => goesOnSmoothly(list.at(i - 1), list[i]))
  );
  return pieces.map((list) => ({
    points: list.flatMap(({ points: [start, ...rest] }, i) => [
      smooth[i] ? { ...onCurve(start), smooth: true } : onCurve(start),
      ...rest.slice(0, -1).map(offCurve),
    ]),
    isClosed: true,
  }));
}

function isPoint(piece) {
  return piece.points.every((point) => distance(point, piece.points[0]) <= SAME_POINT);
}

// Whether the point where piece i starts lies on the straight line between its
// neighbors in every source. A point of the centerline also has to be equally
// far along the line in every source: otherwise it can leave the line between
// the sources. Where a straight edge goes on into a miter or a square end, the
// line stays straight.
function isNeedless(sources, i) {
  let share;
  return sources.every((pieces) => {
    const before = pieces.at(i - 1);
    const after = pieces[i];
    if (before.type !== "line" || after.type !== "line") {
      return false;
    }
    const [from, middle] = before.points;
    const to = after.points[1];
    const length = distance(from, middle) + distance(middle, to);
    const own = length > 0 ? distance(from, middle) / length : 0;
    if (share === undefined || !!before.isAround !== !!after.isAround) {
      share = own;
    }
    return distance(middle, lerp(from, to, share)) <= SAME_POINT;
  });
}

/**
 * Where the straight pieces before and after piece i meet when it is left out,
 * per source. That is for a straight piece that goes around a corner or an
 * end: a miter goes on in the direction of the centerline, and where the stroke
 * gets wider or narrower, its edge does not quite. Null when a source needs the
 * piece.
 */
function cornersWithout(sources, i, spare) {
  const corners = sources.map((pieces) => {
    const before = pieces.at(i - 1);
    const piece = pieces[i];
    const after = pieces[(i + 1) % pieces.length];
    if (
      !piece.isAround ||
      ![before, piece, after].every(({ type }) => type === "line")
    ) {
      return null;
    }
    const [from, to] = piece.points;
    if (isPoint(piece)) {
      return from;
    }
    const crossing = lineCrossing(before, after);
    const corner = crossing && lerp(...before.points, crossing.t);
    const [start] = before.points;
    const end = after.points[1];
    // Neither what is added nor what is cut off may stick out further
    return corner &&
      distanceToLine(corner, from, to) <= spare &&
      [from, to].every(
        (point) =>
          Math.min(
            distanceToLine(point, start, corner),
            distanceToLine(point, corner, end)
          ) <= spare
      )
      ? corner
      : null;
  });
  return corners.every(Boolean) ? corners : null;
}

// The pieces without piece i: those before and after it meet at the corner
function leaveOut(pieces, i, corner) {
  const { length } = pieces;
  const kept = [...pieces];
  const before = (i - 1 + length) % length;
  const after = (i + 1) % length;
  kept[before] = { ...pieces[before], points: [pieces[before].points[0], corner] };
  kept[after] = { ...pieces[after], points: [corner, pieces[after].points[1]] };
  kept.splice(i, 1);
  return kept;
}

// The distance of a point from the straight line between two others
function distanceToLine(point, from, to) {
  const along = sub(to, from);
  const length = dot(along, along);
  const t = length ? dot(sub(point, from), along) / length : 0;
  return distance(point, lerp(from, to, Math.min(1, Math.max(0, t))));
}

function goesOnSmoothly(before, after) {
  if (before.type === "line" && after.type === "line") {
    return false;
  }
  const from = endTangent(before);
  const to = startTangent(after);
  return (
    !!from &&
    !!to &&
    Math.abs(Math.atan2(cross(from, to), dot(from, to))) < SMOOTH_ANGLE
  );
}

// --- Cutting corners ----------------------------------------------------------------

/**
 * Where two edges cross at the inner side of a corner, closest to it.
 * @param {object[]} before the pieces of the edge arriving at the corner
 * @param {object[]} after those of the edge leaving it (the same list for a
 *   loop of one part)
 * @returns {{i: number, t: number, j: number, u: number}|null} the piece of
 *   before and the place on it, and those of after
 */
function findCrossing(before, after) {
  for (let far = 0; far < before.length + after.length - 1; far++) {
    for (let j = 0; j <= Math.min(far, after.length - 1); j++) {
      const i = before.length - 1 - (far - j);
      if (i < 0 || (before === after && j >= i)) {
        continue;
      }
      const hit = piecesCross(before[i], after[j]);
      if (hit) {
        return { i, j, ...hit };
      }
    }
  }
  return null;
}

/** Cut two edges at their crossing (see findCrossing()), in place. */
function cutCorner(before, after, { i, t, j, u }) {
  const [kept] = splitPiece(before[i], t);
  const [, rest] = splitPiece(after[j], u);
  meetHalfway(kept, rest);
  before.splice(i, before.length - i, kept);
  after.splice(0, j + 1, rest);
}

/** Where two pieces cross: {t, u} on the first and on the second, or null. */
function piecesCross(first, second) {
  // Halve the pieces as long as they may cross, down to where they are straight
  let tries = 4000;
  const search = (a, b, t, u, size) => {
    if (tries-- <= 0 || !boxesTouch(a, b)) {
      return null;
    }
    const isStraight = (piece) => piece.type === "line" || size < 1e-3;
    if (isStraight(a) && isStraight(b)) {
      const hit = lineCrossing(a, b);
      // A crossing right between two halves counts for both
      const isOn = (value) => value >= -1e-3 && value <= 1 + 1e-3;
      return (
        hit &&
        isOn(hit.t) &&
        isOn(hit.u) && {
          t: t + hit.t * (a.type === "line" ? 1 : size),
          u: u + hit.u * (b.type === "line" ? 1 : size),
        }
      );
    }
    const half = size / 2;
    // Closest to the corner first: the end of the first, the start of the second
    const halves = (piece, from) => {
      if (piece.type === "line") {
        return [[piece, from]];
      }
      const [start, end] = splitPiece(piece, 0.5);
      return [
        [start, from],
        [end, from + half],
      ];
    };
    for (const [pieceA, fromA] of halves(a, t).toReversed()) {
      for (const [pieceB, fromB] of halves(b, u)) {
        const hit = search(pieceA, pieceB, fromA, fromB, half);
        if (hit) {
          return hit;
        }
      }
    }
    return null;
  };
  const hit = search(first, second, 0, 0, 1);
  if (!hit) {
    return null;
  }
  // Closer: Newton's method on the distance between the two points
  let { t, u } = hit;
  for (let step = 0; step < 5; step++) {
    const gap = sub(pointAt(second, u), pointAt(first, t));
    const a = derivativeAt(first, t);
    const b = derivativeAt(second, u);
    const det = cross(a, b);
    if (!det) {
      break;
    }
    t += cross(gap, b) / det;
    u += cross(gap, a) / det;
  }
  const inside = (value) => Math.min(1, Math.max(0, value));
  t = inside(t);
  u = inside(u);
  return distance(pointAt(first, t), pointAt(second, u)) <= SAME_POINT
    ? { t, u }
    : null;
}

// Where the lines through the ends of two pieces cross, also beyond the ends:
// {t, u} on the first and on the second, or null
function lineCrossing(a, b) {
  const [from, to] = [a.points[0], a.points.at(-1)];
  const [start, end] = [b.points[0], b.points.at(-1)];
  const along = sub(to, from);
  const other = sub(end, start);
  const det = cross(along, other);
  if (!det) {
    return null;
  }
  const between = sub(start, from);
  return { t: cross(between, other) / det, u: cross(between, along) / det };
}

function boxesTouch(a, b) {
  return ["x", "y"].every((axis) => {
    const [first, second] = [a, b].map(({ points }) => points.map((p) => p[axis]));
    return (
      Math.min(...first) <= Math.max(...second) + SAME_POINT &&
      Math.min(...second) <= Math.max(...first) + SAME_POINT
    );
  });
}

function splitPiece({ type, points }, t) {
  if (type === "line") {
    const middle = lerp(points[0], points[1], t);
    return [
      { type, points: [points[0], middle] },
      { type, points: [middle, points[1]] },
    ];
  }
  const [p0, p1, p2, p3] = points;
  const a = lerp(p0, p1, t);
  const b = lerp(p1, p2, t);
  const c = lerp(p2, p3, t);
  const d = lerp(a, b, t);
  const e = lerp(b, c, t);
  const middle = lerp(d, e, t);
  return [
    { type, points: [p0, a, d, middle] },
    { type, points: [middle, e, c, p3] },
  ];
}

// --- Comparing shapes ---------------------------------------------------------------

// How far beside the edges to look (font units), and how much wider than this
// a place has to be to count
const LOOK_BESIDE = 0.75;
const LOOK_AROUND = 0.25;
// The largest distance along an edge between two places
const LOOK_EVERY = 12;
// The lines of a shape are kept by height, in strips this high
const STRIP = 8;

/**
 * Whether two sets of closed contours, filled with the nonzero rule, cover the
 * same, up to about one font unit: looks on both sides of all their edges.
 */
export function coverTheSame(first, second) {
  const shapes = [first, second].map((contours) => contours.flatMap(flatten));
  const strips = shapes.map(byHeight);
  const differ = (point) => isInside(strips[0], point) !== isInside(strips[1], point);
  const around = [-1, 1].flatMap((d) => [
    { x: d * LOOK_AROUND, y: 0 },
    { x: 0, y: d * LOOK_AROUND },
  ]);
  return shapes.every((lines) =>
    lines.every(([from, to]) => {
      const direction = normalize(sub(to, from));
      if (!direction) {
        return true;
      }
      const beside = scale(leftNormal(direction), LOOK_BESIDE);
      const steps = Math.ceil(distance(from, to) / LOOK_EVERY);
      for (let i = 0; i < steps; i++) {
        const point = lerp(from, to, (i + 0.5) / steps);
        for (const place of [add(point, beside), sub(point, beside)]) {
          if (differ(place) && around.every((d) => differ(add(place, d)))) {
            return false;
          }
        }
      }
      return true;
    })
  );
}

// A closed contour as straight lines, close enough to its curves
function flatten({ points }) {
  const lines = [];
  const start = points.findIndex((point) => !point.type);
  let from = points[start];
  let handles = [];
  for (let k = 1; k <= points.length; k++) {
    const point = points[(start + k) % points.length];
    if (point.type) {
      handles.push(point);
      continue;
    }
    const piece = {
      type: handles.length ? "cubic" : "line",
      points: [from, ...handles, point],
    };
    const length = piece.points
      .slice(1)
      .reduce((sum, p, i) => sum + distance(p, piece.points[i]), 0);
    const steps = handles.length ? Math.ceil(Math.sqrt(2 * length)) : 1;
    let previous = from;
    for (let i = 1; i <= steps; i++) {
      const next = i === steps ? point : pointAt(piece, i / steps);
      lines.push([previous, next]);
      previous = next;
    }
    from = point;
    handles = [];
  }
  return lines;
}

function byHeight(lines) {
  const strips = new Map();
  for (const line of lines) {
    const heights = line.map((point) => Math.floor(point.y / STRIP));
    for (let i = Math.min(...heights); i <= Math.max(...heights); i++) {
      if (!strips.has(i)) {
        strips.set(i, []);
      }
      strips.get(i).push(line);
    }
  }
  return strips;
}

// Whether the winding number of the lines around a point is not zero
function isInside(strips, { x, y }) {
  let winding = 0;
  for (const [a, b] of strips.get(Math.floor(y / STRIP)) ?? []) {
    if (a.y <= y !== b.y <= y) {
      const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
      if (a.y <= y ? side > 0 : side < 0) {
        winding += a.y <= y ? 1 : -1;
      }
    }
  }
  return winding !== 0;
}
