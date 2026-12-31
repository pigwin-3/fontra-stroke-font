// Building the strokes (see build.js) in Fontra's editor: of one glyph, or of
// all glyphs of the font, one after the other. Every glyph is one undoable
// change of that glyph.

import { applyPlan, isUpToDate, planBuild, planRestore } from "./build.js";
import { translate as t } from "./localization.js";

// Fontra refuses to edit a glyph with this in its customData
const LOCKED_KEY = "fontra.glyph.locked";
// How many glyphs to have Fontra load ahead, and how long to work before
// letting the browser draw (milliseconds)
const LOAD_AHEAD = 10;
const WORK_TIME = 30;
// A glyph that changes between planning and writing is planned again
const MAX_TRIES = 3;
// How many glyph names to list in a text
const MAX_NAMES = 50;

const ACTIONS = Object.freeze({
  build: {
    makePlan: planBuild,
    undoLabel: "undo.build",
    done: "build.done",
    none: "build.none",
  },
  restore: {
    makePlan: planRestore,
    undoLabel: "undo.restore",
    done: "build.restored",
    none: "build.noneBuilt",
  },
});

export class StrokeBuilder {
  /** @param {object} editor Fontra's editor */
  constructor(editor) {
    this.sceneController = editor.sceneController;
    this.fontController = editor.fontController;
  }

  get isReadOnly() {
    return !!this.fontController?.readOnly;
  }

  /** The names of all glyphs of the font. */
  get glyphNames() {
    return Object.keys(this.fontController?.glyphMap ?? {});
  }

  /**
   * Build the strokes of glyphs, or go back to their centerlines.
   * @param {"build"|"restore"} action
   * @param {string[]} glyphNames
   * @param {{replaceEdited?: boolean,
   *   onProgress?: (count: number, total: number) => void,
   *   signal?: AbortSignal}} [options] replaceEdited: see planBuild(); without
   *   it, glyphs whose outlines were changed by hand are left as they are
   * @returns {Promise<{total: number, done: string[], same: string[],
   *   none: string[], edited: string[], locked: string[], failed: string[],
   *   mismatched: string[], twisted: string[], components: string[],
   *   isStopped: boolean}>} how many glyphs were asked for, and the names of
   *   those changed, up to date, without strokes, and left as they are (changed
   *   by hand, locked, or because of an error). Of those changed: whose sources
   *   do not match, or twist in some sources only. For a single glyph without
   *   strokes of its own: the glyphs of its components that have some. And
   *   whether the signal stopped the run
   */
  async run(action, glyphNames, { replaceEdited, onProgress, signal } = {}) {
    const report = {
      total: glyphNames.length,
      done: [],
      same: [],
      none: [],
      edited: [],
      locked: [],
      failed: [],
      mismatched: [],
      twisted: [],
      components: [],
      isStopped: false,
    };
    // Undoing the change of a glyph brings back the selection there was then,
    // which must not be that of another glyph
    this.sceneController.selection = new Set();
    let started = performance.now();
    for (const [i, glyphName] of glyphNames.entries()) {
      if (signal?.aborted) {
        report.isStopped = true;
        break;
      }
      onProgress?.(i, glyphNames.length);
      const ahead = glyphNames[i + LOAD_AHEAD];
      if (ahead !== undefined) {
        // An error comes up when it is the glyph's turn
        Promise.resolve(this.fontController.getGlyph(ahead)).catch(() => {});
      }
      let state = "failed";
      try {
        const result = await this._runGlyph(action, glyphName, { replaceEdited });
        state = result.state;
        if (state === "done") {
          if (!result.interpolates) {
            report.mismatched.push(glyphName);
          }
          if (result.twistsDiffer) {
            report.twisted.push(glyphName);
          }
        } else if (state === "none" && action === "build" && glyphNames.length === 1) {
          report.components = await this._strokedComponents(glyphName);
        }
      } catch (e) {
        console.error(`[stroke-font] could not change ${glyphName}`, e);
      }
      report[state].push(glyphName);
      if (performance.now() - started > WORK_TIME) {
        await new Promise((resolve) => setTimeout(resolve));
        started = performance.now();
      }
    }
    return report;
  }

  // The plan of a glyph (see planBuild()), with the state "done" when it was
  // carried out, "locked" when Fontra does not let the glyph change, or "failed"
  async _runGlyph(action, glyphName, options) {
    const { makePlan, undoLabel } = ACTIONS[action];
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const varGlyph = await this.fontController.getGlyph(glyphName);
      if (!varGlyph) {
        return { state: "none" };
      }
      const plan = makePlan(varGlyph, options);
      if (plan.state !== "ready") {
        return plan;
      }
      if (varGlyph.glyph.customData?.[LOCKED_KEY]) {
        return { ...plan, state: "locked" };
      }
      let isDone = false;
      await this.sceneController.editNamedGlyphAndRecordChanges(glyphName, (glyph) => {
        if (!isUpToDate(glyph, plan)) {
          return undefined;
        }
        applyPlan(glyph, plan);
        isDone = true;
        if (glyphName === this._selectedGlyphName()) {
          // Its points are others now
          this.sceneController.selection = new Set();
        }
        return t(undoLabel);
      });
      if (isDone) {
        return { ...plan, state: "done" };
      }
    }
    return { state: "failed" };
  }

  // The glyphs of a glyph's components, and of the components of those, that
  // have strokes to build
  async _strokedComponents(glyphName) {
    const stroked = [];
    const names = new Set([glyphName]);
    // A set can grow while going through it
    for (const name of names) {
      const varGlyph = await this.fontController.getGlyph(name);
      if (!varGlyph) {
        continue;
      }
      if (name !== glyphName && planBuild(varGlyph).state === "ready") {
        stroked.push(name);
      }
      for (const { layerName } of varGlyph.sources) {
        for (const component of varGlyph.layers[layerName]?.glyph.components ?? []) {
          names.add(component.name);
        }
      }
    }
    return stroked;
  }

  _selectedGlyphName() {
    return this.sceneController.sceneModel?.getSelectedPositionedGlyph?.()?.glyphName;
  }
}

/**
 * What to tell about a run, line by line. Nothing for a single glyph that was
 * changed as asked, which shows.
 * @param {"build"|"restore"} action
 * @param {object} report from StrokeBuilder.run()
 * @returns {string[]}
 */
export function describeReport(action, report) {
  const { done, none: noneText } = ACTIONS[action];
  const isSingle = report.total === 1;
  const lines = [];
  if (report.done.length && !isSingle) {
    lines.push(t(done, report.done.length));
  }
  for (const [key, names] of [
    ["build.components", report.components],
    ["build.mismatch", report.mismatched],
    ["build.twists", report.twisted],
    [isSingle ? "build.askReplace" : "build.edited", report.edited],
    ["build.locked", report.locked],
    ["build.failed", report.failed],
  ]) {
    if (names.length) {
      lines.push(t(key, listNames(names)));
    }
  }
  if (!lines.length && !report.done.length && !report.isStopped) {
    lines.push(t(report.same.length ? "build.same" : noneText));
  }
  return lines;
}

function listNames(names) {
  const listed = names.slice(0, MAX_NAMES).join(", ");
  return names.length > MAX_NAMES ? `${listed}, …` : listed;
}
