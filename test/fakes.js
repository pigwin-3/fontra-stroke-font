// Minimal stand-ins for the Fontra objects the plugin reads.

/** A path with the parts of Fontra's VarPackedPath that the plugin uses. */
class FakePath {
  constructor(contours) {
    let endPoint = -1;
    this.contourInfo = contours.map((c) => {
      endPoint += c.points.length;
      return { isClosed: c.isClosed, endPoint };
    });
    const points = contours.flatMap((c) => c.points);
    this.coordinates = points.flatMap((p) => [p.x, p.y]);
    // As VarPackedPath: 0 on-curve, 1 quadratic, 2 cubic, 8 smooth flag
    this.pointTypes = points.map((p) =>
      p.type === "cubic" ? 2 : p.type === "quad" ? 1 : p.smooth ? 8 : 0
    );
    this.pointAttributes = points.some((p) => p.attrs)
      ? points.map((p) => p.attrs ?? null)
      : null;
  }

  static fromUnpackedContours(contours) {
    return new FakePath(contours);
  }

  get numContours() {
    return this.contourInfo.length;
  }

  // Bound, so that a test can put another in its place and still call it
  getUnpackedContour = (index) => {
    const { isClosed, endPoint } = this.contourInfo[index];
    const points = [];
    for (
      let i = (this.contourInfo[index - 1]?.endPoint ?? -1) + 1;
      i <= endPoint;
      i++
    ) {
      const point = { x: this.coordinates[2 * i], y: this.coordinates[2 * i + 1] };
      const type = this.pointTypes[i];
      if (type === 8) {
        point.smooth = true;
      } else if (type) {
        point.type = type === 2 ? "cubic" : "quad";
      }
      const attrs = this.pointAttributes?.[i];
      if (attrs) {
        point.attrs = attrs;
      }
      points.push(point);
    }
    return { points, isClosed };
  };

  drawContourToPath2d(path2d, index) {
    const [first, ...rest] = this.getUnpackedContour(index).points;
    path2d.moveTo(first.x, first.y);
    for (const p of rest) {
      path2d.lineTo(p.x, p.y);
    }
    path2d.closePath();
  }
}

export function fakePath(contours) {
  return FakePath.fromUnpackedContours(contours);
}

/**
 * A positioned glyph: { glyph: StaticGlyphController, varGlyph:
 * VariableGlyphController, glyphName }.
 */
export function fakePositionedGlyph(options) {
  const {
    contours = [],
    components = [],
    glyphCustomData = {},
    sources = [{ name: "Regular", customData: {} }],
    nearestSourceIndex = 0,
    // The contours of each source's layer (named by the source's layerName,
    // or "layer<index>"); by default every source has the glyph's contours
    sourceContours = sources.map(() => contours),
  } = options;
  const layers = Object.fromEntries(
    sources.map((source, i) => {
      source.layerName ??= `layer${i}`;
      return [source.layerName, { glyph: { path: fakePath(sourceContours[i]) } }];
    })
  );
  // Explicitly passing undefined means "not at a source"
  const sourceIndex = "sourceIndex" in options ? options.sourceIndex : 0;
  const varGlyph = {
    glyph: { customData: glyphCustomData, sources, layers },
    sources,
    layers,
    findNearestSourceForSourceLocation: (location) =>
      location?.isDefault ? 0 : nearestSourceIndex,
    getDenseDefaultSourceLocation: () => ({ isDefault: true }),
    // Sources at wght 300, 700, ... in order; values interpolated linearly
    model: {
      getDeltas: (values) => values,
      interpolateFromDeltas(location, values) {
        const position = ((location.wght ?? 300) - 300) / 400;
        const i = Math.min(values.length - 2, Math.max(0, Math.floor(position)));
        const f = position - i;
        if (values.length === 1) {
          return { instance: values[0] };
        }
        return {
          instance: values[i].map((v, k) => v + (values[i + 1][k] - v) * f),
        };
      },
    },
  };
  return {
    glyphName: options.glyphName ?? "a",
    varGlyph,
    glyph: {
      path: fakePath(contours),
      sourceIndex,
      varGlyph,
      // [{ name, contours, location? }] as Fontra's ComponentController
      components: components.map(
        ({ name, contours, location = {}, transformation }) => ({
          compo: { name, location, transformation },
          path: fakePath(contours),
        })
      ),
    },
  };
}

/** Records canvas path calls. */
export class FakeContext {
  constructor() {
    this.calls = [];
    this.fillStyle = null;
  }
  beginPath() {
    this.calls.push(["beginPath"]);
  }
  moveTo(x, y) {
    this.calls.push(["moveTo", x, y]);
  }
  lineTo(x, y) {
    this.calls.push(["lineTo", x, y]);
  }
  bezierCurveTo(...args) {
    this.calls.push(["bezierCurveTo", ...args]);
  }
  closePath() {
    this.calls.push(["closePath"]);
  }
  fill(rule) {
    this.calls.push(["fill", rule, this.fillStyle]);
  }
  arc(x, y, radius, start, end) {
    this.calls.push(["arc", x, y, radius]);
  }
  stroke() {
    this.calls.push(["stroke", this.strokeStyle, this.lineWidth]);
  }
}

/** Records Path2D calls. */
export class FakePath2D {
  constructor() {
    this.calls = [];
  }
  moveTo(x, y) {
    this.calls.push(["moveTo", x, y]);
  }
  lineTo(x, y) {
    this.calls.push(["lineTo", x, y]);
  }
  bezierCurveTo(...args) {
    this.calls.push(["bezierCurveTo", ...args]);
  }
  closePath() {
    this.calls.push(["closePath"]);
  }
}
