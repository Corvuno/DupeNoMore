# Where the product stands

The overview every conversation starts from. One screen; what is no longer true is removed.

## Strong

- Finds the same picture saved differently and keeps unlike pictures apart, also in a large batch: measured by the matching proof (tests/proof), which hides copies among 23,000 public pictures. Not yet tried on the user's own batch.

## Weak

- Very strong crops of nearly plain pictures can be missed, and so can clips of a few seconds and clips that were sped up.

- The flow through the app was janky, above all getting back to a running scan. Bugs are fixed and a new flow is built (see Settled); whether it is better now has to show in use.

- The review page serves the controls better than the pictures: 84 controls above the first group, thumbnails cut square with a bar over them, and no working side by side view. Choices under Actions that pick a file ignore the marks on the cards.

## What comes next, most important first

## Open questions

- How the review page is built up. Proposed, not agreed: one slim bar (slider, Auto-select best, Remembered, Clean up), checks and filters in a side panel, whole pictures with nothing over them, a compare view, "Only these" for ticked pictures, and a clean-up that follows the marks and says first what will happen.


## Settled

- What pictures are to each other (duplicate, variant, not related) is told once and holds in every scan, whatever the job. A mark never says which is better or what was thrown away: a picture can be the lesser in one batch and the keeper in the next. The app never sets one itself. Hidden known variants are out of Run's reach.

- Setting a group aside means "look at this later", which is another need than a mark. It always has a way back, under Remembered.

- A clip is part of a longer video and not a copy of it. The two are shown together in a group of its own kind, or mentioned at the group of copies one of them is in. Nothing there is marked for removal by itself, and choices that keep one file skip it, except Auto-select best: it marks clips as long as their longer video stays (Kuno, 2026-12-26: "Clips are just to compare right? They can be removed."). Changes to finding clips are measured on real videos first (the clip proof in tests/proof).

- The finding comes first and has to be trusted: a picture is in a group only when it resembles the whole group, and one that also fits elsewhere is shown there, never settled silently. A change to the matching is measured on the large proof before it lands, because small sets hide big wrong groups.

- A scan saves what every check found, and everything about the checks is set on the results: which count, the number each has to reach, how many must agree. The big slider moves all those numbers together, so it shows what it adjusts. Marks a user gave go by the standard settings, so they never wander.

- Auto-select best keeps the file that holds the most of the picture, measured in the scan, not the most pixels. A change to it is measured on versions of public pictures first (the quality proof in tests/proof). It can't tell an enlargement by AI from a picture that really has that detail; that is accepted. A file that shows only a part of the picture loses to the whole one, by how much is missing: the saved pairs know that.

- A scan can always go on later, whatever ended it: a stop, a crash, the computer shut off. Every finished step is kept (reading, comparing, clips, file scans), the scan stays in sight with Continue until it is continued or discarded, and the outcome is the same as without the break. A file that is open when the app goes down twice is left out and named. A result opens again at the same group with the same sorting and filters. Everything a user chose is written so that a crash halfway leaves the old version whole (src/core/safeFile.js); new files with user data go through it too.

- Scan flow, so a running scan is easy to get back to: the top-bar pill shows a running scan, turns into "Review N groups" when it finishes until opened; reopening the app mid-scan lands on that scan, and otherwise on the result that was open or the scan that broke off, whichever was last; the Run page shows only the live scan (when idle: scans that can be continued, and the last finished one), older scans live under Recent scans.

## Noticed, not yet raised or settled

- Big scans sometimes crash for Kuno; the cause is not known. Memory stays flat while reading 1,500 pictures, and 29,000 went through on GitHub. The next crash leaves its trace in data/checkpoints (*.busy) and data/app.log.

- Undo last brings back one file at a time, also after a run of many. "Set visible aside" takes all shown groups without saying how many, and they come back one by one.

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
