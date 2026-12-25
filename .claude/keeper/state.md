# Where the product stands

The overview every conversation starts from. One screen; what is no longer true is removed.

## Strong

- Finds copies whatever was done to them (resized, turned, mirrored, cropped, recolored, bordered), in drawings, photos, iPhone photos and videos, and lets the user choose how alike while looking at the groups.

## Weak

- A short clip out of a longer video is not found, and very strong crops of nearly plain pictures can be missed.

- The flow through the app was janky, above all getting back to a running scan. Bugs are fixed and a new flow is built (see Settled); whether it is better now has to show in use.

## What comes next, most important first

## Open questions


## Settled

- Matching has no settings before a scan. One method finds every kind of copy; one slider on the Review page, from exact copies to same pose, regroups live. The user rejected fixing options one by one ("Make a solution that works for all situations"), so don't bring back profiles, thresholds, switches per kind of copy, or add-on checks.

- Scan flow, so a running scan is easy to get back to: the top-bar pill shows a running scan, turns into "Review N groups" when it finishes until opened; reopening the app mid-scan lands on that scan; the Run page shows only the live scan (or the last finished one when idle), older scans live under Recent scans.

## Noticed, not yet raised or settled

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
