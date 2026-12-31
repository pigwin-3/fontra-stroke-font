# Building fonts

A font is made of outlines, so the strokes have to be turned into outlines before it is exported. The buttons in the panel do that in the font itself.

Open the **Stroke font** panel. Under **Build outlines**:

- **Build this glyph** and **Build all glyphs** replace the centerlines with the outlines of their strokes, in every source. Closed contours that are outlines already stay as they are, and so do components: a glyph made of components needs the glyphs of its components built
- **Back to centerlines** and **All back to centerlines** put the centerlines back exactly as they were. **All back to centerlines** asks first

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
