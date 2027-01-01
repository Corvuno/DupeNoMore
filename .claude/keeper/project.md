# The Keeper — this product

## The areas

Name each area of the product, what belongs to it, and the notes a builder reads for it.

## What else to read, and when

List the product's own files (how it looks, its craft rules, its build rules) and where the
record of what is settled is kept.

## The backlog

Where it lives, its labels, and anything particular to this product.

## Putting a version on the user's computer

After a change to the app landed on main and its checks are green:

1. The version in `package.json` and `package-lock.json` was raised with the change (2.9.MMDD.HHMM in 2027; the second number goes up each year, so a version is always higher than the one before).
2. From a clean main: `node tools/make-update.js <file>`.
3. Copy that one file to `update/DupeNoMore.update` in the installed copy, over one that still waits there. Touch nothing else in that copy, whether the app runs or not, and don't ask: the user agreed to this once and for all.
4. It goes in at the user's next start. `update/log.txt` there tells what happened; `DupeNoMore.failed` is a version that didn't start.

A new program folder or file at the top level has to be named in `PARTS` in `launch.js` one version before it is used, because the installed starter decides what may go in.
