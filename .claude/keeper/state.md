# Where the product stands

The overview every conversation starts from. One screen; what is no longer true is removed.

## Strong

- Finds the same picture saved differently and keeps unlike pictures apart, also in a large batch: measured by the matching proof (tests/proof), which hides copies among 23,000 public pictures. Not yet tried on the user's own batch.

## Weak

- Very strong crops of nearly plain pictures can be missed, and so can clips of a few seconds and clips that were sped up.

- The flow through the app was janky, above all getting back to a running scan. Bugs are fixed and a new flow is built (see Settled); whether it is better now has to show in use.

## What comes next, most important first

- Remember what pictures are to each other, across scans. Agreed; waits until the finding is found right on the user's own batch.
  - Marks: duplicate, variant or not related, on a whole group or on picked pictures, always changeable. The app never sets one itself.
  - Not related: never in one group again at any strictness. Variant: always belong together, also when the finding misses it; the results can hide known variants (cleaning up) or show them (collecting), and Run never touches hidden ones. Choosing the best picks one per variant.
  - A mark says what pictures are to each other, never which is better or what was thrown away: a picture can be the lesser in one batch and the keeper in the next.
  - Marks go by what is in the file, so they survive moving and renaming. A surely identical picture saved differently takes over the mark; this still has to be tested.
  - "Ignore group" is a different need and stays: it sets a group aside to look at later. What it lacks is the way back, so it gets a place where groups set aside can be opened again and taken off, those ignored earlier included, and it too has to survive moving and renaming.

## Open questions


## Settled

- A clip is part of a longer video and not a copy of it. The two are shown together in a group of its own kind, or mentioned at the group of copies one of them is in. Nothing there is marked for removal by itself, and choices that keep one file skip it, except Auto-select best: it marks clips as long as their longer video stays (Kuno, 2026-12-26: "Clips are just to compare right? They can be removed."). Changes to finding clips are measured on real videos first (the clip proof in tests/proof).

- The finding comes first and has to be trusted: a picture is in a group only when it resembles the whole group, and one that also fits elsewhere is shown there, never settled silently. A change to the matching is measured on the large proof before it lands, because small sets hide big wrong groups.

- A scan saves what every check found. Choosing checks, their strictness and how many must agree happens on the results and is still to be built, after the finding is approved. So is a really good automatic choice of the best version.

- Scan flow, so a running scan is easy to get back to: the top-bar pill shows a running scan, turns into "Review N groups" when it finishes until opened; reopening the app mid-scan lands on that scan; the Run page shows only the live scan (or the last finished one when idle), older scans live under Recent scans.

## Noticed, not yet raised or settled

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
