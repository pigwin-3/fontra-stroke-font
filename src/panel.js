// The sidebar panel: preview visibility, the stroke method of the glyph, the
// stroke values of the source being edited, the values of the selected points,
// and building the strokes into outlines.

import { isBuilt } from "./build.js";
import { StrokeBuilder, describeReport } from "./builder.js";
import { describeStrokeSource } from "./current-source.js";
import {
  CLEARED_POINT_VALUES,
  closedContourPoints,
  describeSelectedPoints,
  editPointValues,
  editingSourceIndices,
  pointValuesForField,
  sameStructureSourceIndices,
  selectedPointIndices,
} from "./point-edit.js";
import { rebaseAngles } from "./nib-handles.js";
import {
  ANGLE_BASES,
  CAPS,
  JOINS,
  NIB_KEYS,
  NIB_SHAPES,
  SHARED_OFFSET_KEYS,
  sanitizeStrokeValue,
  setGlyphStroke,
  setSourceDefaults,
} from "./stroke-data.js";
import { FILL_OPACITY_MAX, FILL_OPACITY_MIN } from "./settings.js";
import { translate as t } from "./localization.js";

export const PANEL_IDENTIFIER = "stroke-font";
const ELEMENT_NAME = "fontra-stroke-font-panel";

const styles = `
  :host {
    display: block;
    height: 100%;
    overflow: hidden auto;
    color: var(--ui-element-foreground-color, inherit);
    font-family: fontra-ui-regular, sans-serif;
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.9em;
    padding: 1em;
  }
  .title {
    font-weight: bold;
  }
  .row {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.4em;
    align-items: center;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 0.5em;
  }
  .slider-row {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.6em;
    align-items: center;
  }
  .slider-row output {
    min-width: 3em;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  input[type="range"] {
    width: 100%;
    margin: 0;
  }
  input[type="range"]:disabled,
  input[type="checkbox"]:disabled {
    opacity: 0.5;
  }
  .fields {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.5em 0.8em;
    align-items: center;
  }
  .fields[aria-disabled="true"] label {
    opacity: 0.5;
  }
  input[type="number"],
  select {
    width: 100%;
    box-sizing: border-box;
    padding: 0.2em 0.4em;
    border-radius: 0.25em;
    border: 0.5px solid var(--horizontal-rule-color, #8884);
    background-color: var(--text-input-background-color, #fff);
    color: var(--text-input-foreground-color, inherit);
    font: inherit;
  }
  input:disabled,
  select:disabled {
    opacity: 0.5;
  }
  hr {
    width: 100%;
    border: none;
    border-top: 1px solid var(--horizontal-rule-color, #8884);
    margin: 0;
  }
  .source {
    font-weight: bold;
    overflow-wrap: anywhere;
  }
  .hint,
  .note {
    opacity: 0.7;
    font-size: 0.9em;
    line-height: 1.4;
  }
  .note:empty {
    display: none;
  }
  button {
    justify-self: start;
    padding: 0.2em 0.8em;
    border-radius: 0.25em;
    border: 0.5px solid var(--horizontal-rule-color, #8884);
    background-color: var(--text-input-background-color, #fff);
    color: inherit;
    font: inherit;
  }
  button:disabled {
    opacity: 0.5;
  }
  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5em;
    align-items: center;
  }
  .progress {
    font-variant-numeric: tabular-nums;
  }
  [hidden] {
    display: none !important;
  }
`;

export function definePanelElement() {
  const existing = customElements.get(ELEMENT_NAME);
  if (existing) {
    return existing;
  }

  class StrokeFontPanel extends HTMLElement {
    constructor(editor, settings, iconPath) {
      super();
      this.identifier = PANEL_IDENTIFIER;
      this.iconPath = iconPath;
      this.editor = editor;
      this.sceneController = editor.sceneController;
      this.settings = settings;
      this.builder = new StrokeBuilder(editor);
      this._state = null;
      this._pointState = null;
      this._isBuilt = false;
      // While building, and for a run over all glyphs also what stops it
      this._isBuilding = false;
      this._stopBuilding = null;
      // The glyph that the shown report is about, if it is about one
      this._reportedGlyph = undefined;
      this.attachShadow({ mode: "open" });
      this._render();

      settings.addListener(() => this._syncSettings());
      const scheduleUpdate = () => this._scheduleUpdate();
      this.sceneController.sceneSettingsController?.addKeyListener(
        ["selectedGlyphName", "selectedGlyph", "positionedLines", "selection"],
        scheduleUpdate
      );
      this.sceneController.addCurrentGlyphChangeListener?.(() => {
        if (this._reportedGlyph && !this._isBuilding) {
          // What the report says may not be so any more
          this._showReport([]);
        }
        scheduleUpdate();
      });
      this.update();
    }

    // Called by Fontra when the sidebar tab is opened/closed
    async toggle(on, focus) {
      if (on) {
        this.update();
      }
    }

    _scheduleUpdate() {
      if (this._updateScheduled) {
        return;
      }
      this._updateScheduled = true;
      setTimeout(() => {
        this._updateScheduled = false;
        this.update();
      }, 50);
    }

    update() {
      const sceneModel = this.sceneController.sceneModel;
      const positionedGlyph = sceneModel?.getSelectedPositionedGlyph?.();
      const location = positionedGlyph
        ? sceneModel.getLocationForGlyph?.(positionedGlyph.glyphName)
        : undefined;
      this._state = describeStrokeSource(positionedGlyph, location);
      this._pointState = positionedGlyph
        ? describeSelectedPoints(
            positionedGlyph,
            location,
            this.sceneController.selection
          )
        : null;
      this._isBuilt = isBuilt(positionedGlyph?.varGlyph);
      this._syncValues();
      this._syncPointValues();
      this._syncBuild();
    }

    _render() {
      const root = this.shadowRoot;
      root.innerHTML = "";
      const style = document.createElement("style");
      style.textContent = styles;
      root.appendChild(style);

      this._sourceLabel = el("div", { class: "source" });
      this._note = el("div", { class: "note" });
      this._sharedNote = el("div", { class: "note" });
      this._methodSelect = el("select", {
        id: "stroke-font-method",
        onchange: (event) => this._changeMethod(event.target.value),
      });
      for (const method of ["offset", ...NIB_SHAPES]) {
        this._methodSelect.append(
          el("option", { value: method }, t(`method.${method}`))
        );
      }
      this._methodRow = el(
        "div",
        { class: "fields" },
        el("label", { for: "stroke-font-method" }, t("field.method")),
        this._methodSelect
      );
      this._nibFields = el(
        "div",
        { class: "fields" },
        ...NIB_KEYS.flatMap((key) => this._numberField(key, t(`field.${key}`)))
      );
      this._flatNote = el("div", { class: "note" });
      this._fields = el(
        "div",
        { class: "fields" },
        ...this._numberField("width", t("field.width")),
        ...this._selectField("cap", t("field.cap"), CAPS, "cap"),
        ...this._selectField("join", t("field.join"), JOINS, "join"),
        ...this._numberField("miterLimit", t("field.miterLimit"))
      );

      this._pointsLabel = el("div", { class: "source" });
      this._pointsNote = el("div", { class: "note" });
      this._nibPointFields = el(
        "div",
        { class: "fields" },
        ...NIB_KEYS.flatMap((key) =>
          this._numberField(key, t(`field.${key}`), "point")
        ),
        ...this._selectField(
          "angleBase",
          t("field.angleBase"),
          ["", ...ANGLE_BASES],
          "angleBase",
          "point"
        )
      );
      this._pointFields = el(
        "div",
        { class: "fields" },
        ...this._numberField("width", t("field.width"), "point"),
        ...this._numberField("left", t("field.left"), "point"),
        ...this._numberField("right", t("field.right"), "point"),
        ...this._selectField("join", t("field.join"), ["", ...JOINS], "join", "point"),
        ...this._numberField("miterLimit", t("field.miterLimit"), "point")
      );
      this._clearButton = el(
        "button",
        { type: "button", onclick: () => this._clearPointValues() },
        t("points.clear")
      );
      this._closedCheckbox = el("input", {
        type: "checkbox",
        id: "stroke-font-point-closedCenterline",
        onchange: (event) => this._setClosedCenterline(event.target.checked),
      });
      this._closedRow = el(
        "div",
        { class: "row" },
        this._closedCheckbox,
        el(
          "label",
          { for: "stroke-font-point-closedCenterline" },
          t("points.closedCenterline")
        )
      );

      this._builtNote = el("div", { class: "note" });
      const button = (onclick, label) =>
        el("button", { type: "button", onclick }, t(label));
      const buildButton = (action, allGlyphs, label) =>
        button(() => this._build(action, { allGlyphs }), label);
      this._buildButton = buildButton("build", false, "build.glyph");
      this._restoreButton = buildButton("restore", false, "build.restoreGlyph");
      this._buildAllButton = buildButton("build", true, "build.font");
      this._restoreAllButton = button(() => this._askRestoreAll(), "build.restoreFont");
      this._progress = el("span", { class: "progress" });
      this._progressRow = el(
        "div",
        { class: "buttons" },
        el(
          "button",
          { type: "button", onclick: () => this._stopBuilding?.abort() },
          t("build.stop")
        ),
        this._progress
      );
      this._report = el("div", { class: "group", role: "status" });

      const panel = el(
        "div",
        { class: "panel" },
        el("div", { class: "title" }, t("panel.title")),
        el(
          "div",
          { class: "group" },
          this._checkbox("visible", t("setting.visible")),
          this._checkbox("outlineOnly", t("setting.outlineOnly")),
          this._opacitySlider(),
          this._checkbox("otherGlyphs", t("setting.otherGlyphs")),
          this._checkbox("handles", t("setting.handles")),
          this._checkbox("nibs", t("setting.nibs"))
        ),
        el("hr"),
        this._methodRow,
        this._sourceLabel,
        this._note,
        this._fields,
        this._nibFields,
        this._flatNote,
        this._sharedNote,
        el("hr"),
        this._pointsLabel,
        this._pointsNote,
        this._closedRow,
        this._pointFields,
        this._nibPointFields,
        this._clearButton,
        el("hr"),
        el("div", { class: "source" }, t("build.title")),
        el("div", { class: "hint" }, t("build.hint")),
        this._builtNote,
        el("div", { class: "buttons" }, this._buildButton, this._restoreButton),
        el("div", { class: "buttons" }, this._buildAllButton, this._restoreAllButton),
        this._progressRow,
        this._report,
        el("hr"),
        el("div", { class: "hint" }, t("panel.hint"))
      );
      root.appendChild(panel);
      this._syncSettings();
      this._syncValues();
      this._syncPointValues();
      this._syncBuild();
    }

    _checkbox(key, label) {
      const id = `stroke-font-${key}`;
      const input = el("input", {
        "type": "checkbox",
        id,
        "data-setting": key,
        "onchange": (event) => this.settings.set(key, event.target.checked),
      });
      return el("div", { class: "row" }, input, el("label", { for: id }, label));
    }

    _opacitySlider() {
      const id = "stroke-font-fillOpacity";
      const output = el("output", { for: id });
      const input = el("input", {
        "type": "range",
        id,
        "min": Math.round(FILL_OPACITY_MIN * 100),
        "max": Math.round(FILL_OPACITY_MAX * 100),
        "step": 1,
        "data-range-setting": "fillOpacity",
        "oninput": (event) =>
          this.settings.set("fillOpacity", event.target.value / 100),
      });
      input._output = output;
      return el(
        "div",
        { class: "slider-row" },
        el("label", { for: id }, t("setting.fillOpacity")),
        input,
        output
      );
    }

    // target "source" changes the source's value, "point" the selected points'
    _numberField(key, label, target = "source") {
      const id = `stroke-font-${target}-${key}`;
      const input = el("input", {
        "type": "number",
        id,
        // No min or step: the values are checked by sanitizeStrokeValue(), and
        // with them the browser would flag values such as interpolated widths
        // as invalid, in the browser's language rather than Fontra's
        "step": "any",
        "data-key": key,
        // While typing, the field is not refreshed from the glyph
        "oninput": () => (input.dataset.typing = "true"),
        // "change" fires on Enter or when leaving the field, so that typing a
        // number makes one undo step rather than one per keystroke
        "onchange": (event) => {
          delete input.dataset.typing;
          this._onChange(target, key, event.target.value);
        },
        "onblur": () => {
          if (input.dataset.typing) {
            delete input.dataset.typing;
            this._syncValues();
            this._syncPointValues();
          }
        },
      });
      return [el("label", { for: id }, label), input];
    }

    _selectField(key, label, choices, stringPrefix, target = "source") {
      const id = `stroke-font-${target}-${key}`;
      const select = el("select", {
        id,
        "data-key": key,
        "onchange": (event) => this._onChange(target, key, event.target.value),
      });
      for (const choice of choices) {
        const text =
          choice === ""
            ? t(
                stringPrefix === "angleBase"
                  ? "angleBase.horizontal"
                  : "point.sourceValue"
              )
            : t(`${stringPrefix}.${choice}`);
        select.append(el("option", { value: choice }, text));
      }
      return [el("label", { for: id }, label), select];
    }

    _onChange(target, key, value) {
      if (target === "point") {
        this._changePointValue(key, value);
      } else {
        this._changeValue(key, value);
      }
    }

    _syncSettings() {
      for (const input of this.shadowRoot.querySelectorAll("input[data-setting]")) {
        input.checked = !!this.settings.get(input.dataset.setting);
      }
      const visible = this.settings.get("visible");
      const outlineOnly = this.settings.get("outlineOnly");
      this.shadowRoot.querySelector('[data-setting="outlineOnly"]').disabled = !visible;
      for (const input of this.shadowRoot.querySelectorAll(
        "input[data-range-setting]"
      )) {
        const percent = Math.round(this.settings.get(input.dataset.rangeSetting) * 100);
        input.value = String(percent);
        input._output.textContent = `${percent}%`;
        input.disabled = !visible || outlineOnly;
      }
    }

    _syncValues() {
      if (!this._fields) {
        return;
      }
      const state = this._state;
      const isNib = state?.method === "nib";
      const editable = !!state?.atSource;
      this._methodSelect.value = isNib ? state.shape : "offset";
      this._methodSelect.disabled = !state;
      if (!state) {
        this._sourceLabel.textContent = t("source.noGlyph");
        this._note.textContent = "";
      } else {
        this._sourceLabel.textContent = state.atSource
          ? t("source.current", state.sourceName)
          : t("source.between");
        this._note.textContent = state.atSource ? "" : t("source.notAtSource");
      }
      // Cap and join are written to the default source (see stroke-data.js)
      this._sharedNote.textContent =
        editable && !isNib && !state.isDefaultSource
          ? t("source.sharedStyle", state.defaultSourceName)
          : "";
      this._flatNote.textContent =
        isNib && state.shape === "rect" ? t("source.flatNib") : "";
      this._fields.hidden = isNib;
      this._nibFields.hidden = !isNib;
      for (const fields of [this._fields, this._nibFields]) {
        fields.setAttribute("aria-disabled", String(!editable));
        for (const input of fields.querySelectorAll("[data-key]")) {
          const key = input.dataset.key;
          const value = state?.style[key];
          const text = value === undefined ? "" : formatValue(value);
          // Leave a field alone while it is being typed into
          if (!input.dataset.typing && input.value !== text) {
            input.value = text;
          }
          input.disabled =
            !editable || (key === "miterLimit" && state.style.join !== "miter");
        }
      }
    }

    _syncPointValues() {
      if (!this._pointFields) {
        return;
      }
      const state = this._pointState;
      const sourceState = this._state;
      const editable = !!state?.editable;
      this._pointsLabel.textContent = state
        ? t("points.title", state.count)
        : t("points.noneTitle");
      // Between sources, the note above the source's values already says why
      // nothing can be changed
      const isNib = state?.method === "nib";
      this._pointsNote.textContent = !state
        ? t("points.none")
        : sourceState && !sourceState.isDefaultSource && state.editable && !isNib
          ? t("points.sharedJoin", sourceState.defaultSourceName)
          : "";
      this._pointFields.hidden = !state || isNib;
      this._nibPointFields.hidden = !state || !isNib;
      this._clearButton.hidden = !state;
      // Only for points on closed contours; mixed when some of those contours
      // are centerlines and some are not
      this._closedRow.hidden = state?.closedCenterline === undefined;
      this._closedCheckbox.checked = state?.closedCenterline === true;
      this._closedCheckbox.indeterminate = state?.closedCenterline === null;
      this._closedCheckbox.disabled = !editable;
      this._clearButton.disabled = !editable || !state.stored;
      const pointFields = isNib ? this._nibPointFields : this._pointFields;
      pointFields.setAttribute("aria-disabled", String(!editable));
      for (const input of pointFields.querySelectorAll("[data-key]")) {
        const key = input.dataset.key;
        const value = state?.fields[key];
        const text = value === undefined ? "" : formatValue(value);
        if (!input.dataset.typing && input.value !== text) {
          input.value = text;
        }
        if (input.tagName === "INPUT") {
          // Several points with different values, or the source's miter limit
          input.placeholder =
            value === undefined
              ? "—"
              : key === "miterLimit" && state
                ? formatValue(state.sourceStyle.miterLimit)
                : "";
        }
        input.disabled = !editable;
      }
    }

    _syncBuild() {
      if (!this._report) {
        return;
      }
      const isDisabled = this._isBuilding || this.builder.isReadOnly;
      this._builtNote.textContent = this._isBuilt ? t("build.isBuilt") : "";
      this._buildButton.disabled = isDisabled || !this._state;
      this._restoreButton.disabled = isDisabled || !this._isBuilt;
      this._buildAllButton.disabled = isDisabled;
      this._restoreAllButton.disabled = isDisabled;
      this._progressRow.hidden = !this._stopBuilding;
      if (this._reportedGlyph && this._reportedGlyph !== this._state?.glyphName) {
        this._showReport([]);
      }
      this._report.hidden = !this._report.childElementCount;
    }

    _showReport(lines, glyphName) {
      this._report.replaceChildren(
        ...lines.map((line) => el("div", { class: "note" }, line))
      );
      this._reportedGlyph = glyphName;
    }

    // Going back in all glyphs is many changes, each with an undo step of its
    // own, so ask first
    _askRestoreAll() {
      if (this._isBuilding) {
        return;
      }
      this._showReport([t("build.askRestoreFont")]);
      const cancelButton = el(
        "button",
        {
          type: "button",
          onclick: () => {
            this._showReport([]);
            this._syncBuild();
          },
        },
        t("build.cancel")
      );
      const continueButton = el(
        "button",
        { type: "button", onclick: () => this._build("restore", { allGlyphs: true }) },
        t("build.continue")
      );
      this._report.append(
        el("div", { class: "buttons" }, continueButton, cancelButton)
      );
      this._syncBuild();
      // Also scrolls the question into view
      cancelButton.focus();
    }

    // Build the strokes of the glyph or of all glyphs, or go back to their
    // centerlines. Outlines that were changed by hand are only replaced when
    // asked to, for one glyph.
    async _build(action, { allGlyphs = false, replaceEdited = false } = {}) {
      const glyphName = this._state?.glyphName;
      if (this._isBuilding || (!allGlyphs && !glyphName)) {
        return;
      }
      this._isBuilding = true;
      this._stopBuilding = allGlyphs ? new AbortController() : null;
      this._showReport([]);
      this._syncBuild();
      try {
        const report = await this.builder.run(
          action,
          allGlyphs ? this.builder.glyphNames : [glyphName],
          {
            replaceEdited,
            onProgress: (count, total) => {
              this._progress.textContent = t("build.progress", count + 1, total);
            },
            signal: this._stopBuilding?.signal,
          }
        );
        // Fontra tells about the change a moment later (see the constructor)
        await new Promise((resolve) => setTimeout(resolve));
        this._showReport(
          describeReport(action, report),
          allGlyphs ? undefined : glyphName
        );
        if (!allGlyphs && report.edited.length) {
          const button = el(
            "button",
            {
              type: "button",
              onclick: () => this._build(action, { replaceEdited: true }),
            },
            t("build.replace")
          );
          this._report.append(el("div", { class: "buttons" }, button));
        }
      } finally {
        this._isBuilding = false;
        this._stopBuilding = null;
        this.update();
      }
    }

    async _changePointValue(key, rawValue) {
      const state = this._pointState;
      const sourceState = this._state;
      if (!state?.editable || !sourceState?.atSource) {
        return;
      }
      let value;
      if (rawValue !== "") {
        value = sanitizeStrokeValue(key, rawValue);
        if (value === undefined) {
          this._syncPointValues();
          return;
        }
      }
      if (
        value === undefined &&
        key !== "join" &&
        key !== "miterLimit" &&
        key !== "angleBase"
      ) {
        // An emptied width or nib field: nothing to change
        this._syncPointValues();
        return;
      }
      const undoKey = [...NIB_KEYS, "angleBase"].includes(key)
        ? "undo.pointNib"
        : key === "join"
          ? "undo.pointJoin"
          : key === "miterLimit"
            ? "undo.pointMiterLimit"
            : "undo.pointWidth";
      if (key === "angleBase") {
        // Keep the nibs where they are, in every source
        const sceneModel = this.sceneController.sceneModel;
        const positionedGlyph = sceneModel?.getSelectedPositionedGlyph?.();
        await this._editPoints(
          rebaseAngles(
            positionedGlyph,
            sceneModel?.getLocationForGlyph?.(positionedGlyph?.glyphName),
            selectedPointIndices(this.sceneController.selection),
            value
          ),
          t(undoKey),
          undefined,
          { allSources: true }
        );
        return;
      }
      await this._editPoints(
        (stored) => pointValuesForField(stored, key, value),
        t(undoKey)
      );
    }

    async _clearPointValues() {
      await this._editPoints(() => CLEARED_POINT_VALUES, t("undo.pointClear"));
    }

    async _setClosedCenterline(on) {
      const path =
        this.sceneController.sceneModel?.getSelectedPositionedGlyph?.()?.glyph?.path;
      const pointIndices = closedContourPoints(
        path,
        selectedPointIndices(this.sceneController.selection)
      );
      await this._editPoints(
        () => ({ centerline: on ? true : undefined }),
        t("undo.closedCenterline"),
        pointIndices
      );
    }

    async _editPoints(makeValues, undoLabel, points, { allSources = false } = {}) {
      const sourceState = this._state;
      const pointIndices =
        points ?? selectedPointIndices(this.sceneController.selection);
      const varGlyph =
        this.sceneController.sceneModel?.getSelectedPositionedGlyph?.()?.varGlyph;
      const sourceIndices = allSources
        ? sameStructureSourceIndices(varGlyph, sourceState.sourceIndex)
        : editingSourceIndices(
            varGlyph,
            sourceState.sourceIndex,
            this.sceneController.editingLayerNames ?? []
          );
      try {
        await this.sceneController.editNamedGlyphAndRecordChanges(
          sourceState.glyphName,
          (glyph) => {
            editPointValues(glyph, sourceIndices, pointIndices, makeValues, {
              defaultIndex: sourceState.defaultSourceIndex,
            });
            return undoLabel;
          }
        );
      } catch (e) {
        console.error("[stroke-font] could not change the point values", e);
      }
      this.update();
    }

    async _changeMethod(choice) {
      const state = this._state;
      if (!state) {
        return;
      }
      const type = choice === "offset" ? "offset" : "nib";
      try {
        await this.sceneController.editNamedGlyphAndRecordChanges(
          state.glyphName,
          (glyph) => {
            if (!glyph.customData) {
              glyph.customData = {};
            }
            setGlyphStroke(glyph.customData, type, choice);
            return t("undo.method");
          }
        );
      } catch (e) {
        console.error("[stroke-font] could not change the stroke method", e);
      }
      this.update();
    }

    async _changeValue(key, rawValue) {
      const state = this._state;
      if (!state?.atSource) {
        return;
      }
      const value = sanitizeStrokeValue(key, rawValue);
      if (value === undefined || value === state.style[key]) {
        // Invalid input or no change: show the value in use again
        this._syncValues();
        return;
      }
      const { glyphName } = state;
      const sourceIndex = SHARED_OFFSET_KEYS.includes(key)
        ? state.defaultSourceIndex
        : state.sourceIndex;
      try {
        await this.sceneController.editNamedGlyphAndRecordChanges(
          glyphName,
          (glyph) => {
            const source = glyph.sources[sourceIndex];
            if (!source.customData) {
              source.customData = {};
            }
            setSourceDefaults(source.customData, { [key]: value });
            return t(NIB_KEYS.includes(key) ? "undo.nib" : `undo.${key}`);
          }
        );
      } catch (e) {
        console.error("[stroke-font] could not change the stroke value", e);
      }
      this.update();
    }
  }

  customElements.define(ELEMENT_NAME, StrokeFontPanel);
  return StrokeFontPanel;
}

// Interpolated numbers can have long fractions; two decimals are enough
function formatValue(value) {
  return typeof value === "number"
    ? String(Math.round(value * 100) / 100)
    : String(value);
}

function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key.startsWith("on") && typeof value === "function") {
      element.addEventListener(key.slice(2), value);
    } else {
      element.setAttribute(key, value);
    }
  }
  element.append(...children);
  return element;
}
