# Spec: the model view when going to an issue

Decided by Mahdi in an interview on 2026-11-10. This replaces earlier one-line
requests about the section box and the plan section. Change the viewer only
against this list, one check at a time.

## Changed 2026-12-22 (this wins over the list below)

Mahdi asked for a viewer that feels like Model Coordination, where the elements
of the clash are visible and **the view can be edited with clip planes**, fast to
load and exact in where it puts issues. That replaces rule 5, rule 3's box is now
editable, and rule 4's standard view is closer.

**The app follows up clashes that already have an issue. It never looks for
clashes** (Mahdi, 2026-12-22). It shows the elements the issue names, in the
newest light model, so that a person can judge whether the clash is resolved.

- **Elements:** red and green, with a yellow line where they meet. They shine
  through what is in front. The surroundings are shown, faded (default) or hidden.
- **The card** says whether the two elements still go into each other, only touch,
  or are apart (with the distance), or that one is gone. It also shows the version
  and date of each model file and whether it is newer than the issue.
- **Which elements:** from the issue's clash group in Model Coordination
  (`tests/:id/resources`, `issues-krock.js`), or from a BCF file. Otherwise only
  the element the pin sits on. No partner is ever guessed.
- **BCF file** (`issues-bcf.js`, "Öppna BCF"): works without the Issues and Model
  Coordination services. The file is read in the browser and never sent or saved.
  The place comes from the elements' own surfaces. The file's camera and cuts are
  used only if the coordinates check out against the elements. "Kontroll" reports
  counts only.
- **Cuts:** a section box (six arrows and a rotate ring) and free planes (move and
  tilt), dragged in the view (`issues-snitt.js`). A new issue resets them.
- **Controls:** toolbar, view cube, right-click menu and a full-window view with
  the issue list (`issues-kontroller.js`).
- **Loading:** the issue's own models first, the rest afterwards. A clash between
  Revit files loads the IFC with the same file name first; the right IFC is
  remembered in the browser once an element has been found.
- **Autodesk refuses (403 or 429):** the card says so and offers a retry. The app
  waits three minutes before it asks again by itself. "Capacity exceeded" pauses
  every request to that service, also when the issue list is read.
- **Fewer requests:** the latest comment per issue is kept in the browser and only
  read again when the issue has changed. Clash groups are read at the first click,
  not when the model loads.

Tested 2026-12-22 with a made-up building in a local copy, with made-up answers
from ACC: 33 of 33 clashes landed within about 1 mm across the element, also
when one file had another map position and was turned 30°. With 24 models and
93,528 elements the first clash showed with 3 models loaded.
**Not tested against real clash groups.** The names inside the result files and
whether the browser may fetch them come from Autodesk's documentation.
- **When the answer is "unknown":** an element without its own shape (a storey, a
  building), a removed element, or a Revit number that is found in another file than
  the issue's gives no verdict. A wrong verdict is worse than none.
- **Map position:** files are placed by their map position (IfcMapConversion), in a
  frame that does not depend on which file loads first. No verdict is given when one
  of the two files has none and the others differ, or when they lie over 100 km apart.
  If all other files share one map position, the file without is assumed to share
  their zero point. Then only "still overlap" is given, with the assumption stated;
  "apart" is never said.
- **"Still overlap" or "touch":** the elements overlap when the surfaces cross by at
  least 2 mm (`ISKR_DJUP_M`) or a 2 mm ball fits inside both. Independent of how the
  elements are rotated. Less than that is shown as touching.
  Material thinner than 2 mm overlaps when it shares at least 90 % of its thickness.
  An open surface without thickness has no inside, and a calculation over 3 s stops:
  both give "cannot be decided".
- A BCF issue with 3 to 6 elements shows every pair. With more than 6 all elements are
  shown without a verdict: which ones belong together is not known.

**Not tested against a real BCF export from ACC.** Autodesk documents that it holds
comments, pictures, selected elements and the camera, for RVT and IFC models, but
not the BCF version, the coordinates or whether both elements are included.

## What the view is for

When Mahdi clicks an issue he needs to see two things: **where in the building
it is**, and **which elements clash**. Closing issues and showing them in
meetings are not the goal of this view.

## Typical real project

- 10–30 IFC files in the light model.
- Issues are pinned on a mix of IFC and Revit models. Revit-pinned issues can
  only be placed approximately and have no reliable saved camera.

## Behaviour

1. **First view is the issue's saved camera**: the same position and angle the
   issue was created with in Model Coordination, not a recalculated distance.
2. **Cuts and hidden elements are exactly as saved in ACC** with the issue.
3. **No cut saved** (the common case): cut to a room-sized box, about 10–15 m
   around the issue, so walls and slabs in front do not block the view.
4. **Saved camera cannot be used** (for example a Revit-pinned issue): a
   standard view from above at an angle, room-sized box, with the note that the
   placement is approximate. The issue is not greyed out.
5. **Elements keep their model colours.** No highlight colour on the clashing
   elements and no fading of the surroundings by default. Only the marker shows
   the spot.
6. **Marker**: a circle with a white border, filled with the issue's ACC status
   colour, the same size on screen at any distance.
7. **Plan on a button**: one button switches to the plan section seen from
   above and back to the saved camera. The plan is never the first view.
8. **Stepping** (Nästa, Föregående, arrow keys): a short glide to the next
   issue's own view. Any cut, zoom or angle changed by hand is reset.

## Checks (yes or no, in a real project)

- [ ] Clicking an IFC-pinned issue shows the same picture as its thumbnail.
- [ ] An issue with a saved cut in ACC shows that cut and nothing more.
- [ ] An issue without a saved cut shows about 10–15 m around it, and I can
      tell which room or zone it is in.
- [ ] A Revit-pinned issue opens in an angled view with "approximate" shown.
- [ ] No element changes colour and nothing is faded when I click an issue.
- [ ] The marker has the status colour and a white border.
- [ ] The plan button goes to the view from above; pressing it again returns
      to the saved camera.
- [ ] Nästa glides to the next issue and resets what I changed by hand.
- [ ] Stepping between issues takes under a second once the model is loaded.

9. **The camera starts moving at the click** (added by Mahdi while building).
   The cut, marker and fading follow while it glides.

## Built 2026-11-10 (`isfGaTillArende` in `tools/issues/issues-frag.js`)

Tested signed in on the live site in R&D BIM ENGINE, with the new code loaded
into the page before publishing:

- #19 and #20 (IFC-pinned): the camera lands exactly on the saved position
  (0 m off) with the saved field of view, and the picture matches the issue's
  thumbnail. The camera starts moving 11–46 ms after the click.
- No element is highlighted, nothing is faded, and the marker shows.
- No saved cut: six planes form a 12 m box around the issue (`ISF_RUM_M`).
- Plan button: one horizontal cut 1.2 m above the issue, seen from straight
  above, about 15 m around it (`ISF_PLAN_RADIE_M`); zoom out for the storey.
  A new issue always opens in its own view again.
- "Tona ner omgivningen" still exists as a checkbox, now off from the start.

Tested only by faking the data in the page, because R&D has no such issue:

- A saved cut: a made-up horizontal cut on #19 was converted to the right
  place and cut the roof away. Which side Autodesk keeps is taken from how its
  viewer works, not from a real issue. If a converted cut would hide the
  issue's own point, the saved cuts are ignored and the room box is used.
- No usable camera: an angled view of the room box with the "approximate" note.

Not built:

- Hidden or isolated elements saved in ACC. They are stored as Autodesk's
  element numbers, which the light model does not have.
- A saved camera without perspective (one R&D issue, #17, has that) uses its
  direction only, at room distance.

## Test data needed in R&D BIM ENGINE before building

R&D today has three tiny sample models and four pinned issues, so "works in
R&D" says little. Needed: a multi-storey IFC set from several disciplines, and
about 20 pinned issues: some with a saved cut, some without, some on Revit.
