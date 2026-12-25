# Where the product stands

The overview every conversation starts from. One screen; what is no longer true is removed.

## Strong

## Weak

- The flow through the app was janky, above all getting back to a running scan. Bugs are fixed and a new flow is built (see Settled); whether it is better now has to show in use.

## What comes next, most important first

## Open questions


## Settled

- Scan flow, so a running scan is easy to get back to: the top-bar pill shows a running scan, turns into "Review N groups" when it finishes until opened; reopening the app mid-scan lands on that scan; the Run page shows only the live scan (or the last finished one when idle), older scans live under Recent scans.

## Noticed, not yet raised or settled

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- The real-images integration test "MD5 identical pairs are CERTAIN groups" fails on main (its scan result is undefined); not looked into yet.
- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
