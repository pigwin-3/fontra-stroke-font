# Building fonts

A font is made of outlines, so the strokes have to be turned into outlines before it is exported. The buttons in the panel do that in the font itself. A command-line tool does it in a copy of the font.

## In Fontra

Open the **Stroke font** panel. Under **Build outlines**:

- **Build this glyph** and **Build all glyphs** replace the centerlines with the outlines of their strokes, in every source. Closed contours that are outlines already stay as they are, and so do components: a glyph made of components needs the glyphs of its components built
- **Back to centerlines** and **All back to centerlines** put the centerlines back exactly as they were

Then export the font as any other, for example in Fontra Pak with **File → Export as**.

**The outlines.** Each stroke becomes one closed outline, as you would draw it yourself, and a loop two: its outer edge and its hole. The points have whole coordinates and are the same in all sources, so the font can be variable. In rare cases one outline would not have quite the shape of the stroke; such a stroke is built from overlapping parts instead.

**Changes after building.** The font keeps the centerlines, with their points and values, along with the outlines:

- After changing a width, a cap or a nib, build again: that starts from the centerlines, not from the outlines
- Contours that you draw in a built glyph are built with the rest the next time
- When you change the spacing, the centerlines move along with the outlines
- To change the shape of a centerline, go back to the centerlines first
- Outlines that you changed by hand are not replaced without asking. **Build all glyphs** and **All back to centerlines** leave such glyphs as they are and list them
- Every glyph has its own undo step

**What the panel reports.** After building all glyphs, it lists the glyphs that are locked, those that were changed by hand, those whose sources will not interpolate (for example because a centerline has more points in one source), and those that twist in some sources only (see [Twists](how-it-works.md#twists)).

**Overlaps.** Strokes that cross (as in +, x or t) stay separate outlines that overlap, because the points of a merged outline would differ between the sources. Fontra's exports remove the overlaps of static fonts. A variable font keeps them, as variable fonts usually do. If you build a variable TrueType font with a [fontra-workflow](https://github.com/fontra/fontra) of your own, add `setOverlapSimpleFlag: true` to its `compile-fontmake` step, so that the overlaps are drawn correctly everywhere.

## On the command line

The command-line tool makes a copy of the font in which the centerlines are replaced by their outlines, and leaves the font itself alone. That suits automated builds:

```plaintext
npx --yes github:dg4-dev/fontra-stroke-font expand MyFamily.designspace -o build/expanded
```

To use a released version rather than the latest code on `main`, add its tag: `github:dg4-dev/fontra-stroke-font#v0.3.1`. This needs [Node.js](https://nodejs.org/) 22 or later; nothing else is installed. It copies the designspace and its UFOs into `build/expanded` and, in every glyph, replaces each centerline (each open contour, and each closed contour marked as a centerline) with its stroked outline (the other closed contours and components stay as they are, and so do glyphs that were built in Fontra). The input files are not changed. The output folder must not be the folder of the designspace. Options: `--tolerance N` (the largest distance in font units between a stroked edge and the exact one, default 0.5) and `--quiet`.

It prints:

- `twist:` lines: where strokes twist, by glyph, source and contour
- `warning:` lines: glyphs whose outlines will not interpolate (for example when a centerline has a different number of points in some sources), glyphs that twist in some sources only (see [Twists](how-it-works.md#twists)), and glyphs it leaves as they are

Then build with fontmake, for example a variable font:

```plaintext
fontmake -m build/expanded/MyFamily.designspace -o variable --output-dir build/fonts
```

or static fonts of the instances defined in the designspace:

```plaintext
fontmake -m build/expanded/MyFamily.designspace -i -o ttf otf --output-dir build/fonts
```

The outlines that this tool makes are separate overlapping contours (a band, plus the shapes of caps and joins). fontmake removes the overlaps of static fonts by default (add `--overlaps-backend pathops` to use skia-pathops, `pip install skia-pathops`, instead of the default booleanOperations). A variable font keeps its overlapping contours, as variable fonts usually do; the CLI sets `public.truetype.overlap` in the lib of every glyph it changes, so that the TrueType outlines are flagged as overlapping and render correctly.

[fontra-workflow](https://github.com/fontra/fontra) can read the copy as well (`input: fontra-read` with `source: build/expanded/MyFamily.designspace`). Its `remove-overlaps` filter works per source, so use it only for static fonts: in a variable font, removing overlaps can leave the sources with different points.

Only the sources listed in the designspace are expanded. Glyphs that have axes or sources of their own in Fontra (a local design space) are reported and expanded only in the designspace sources.
