# Where the product stands

The overview every conversation starts from. One screen; what is no longer true is removed.

## Strong

- Finds the same picture saved differently and keeps unlike pictures apart, also in a large batch: measured by the matching proof (tests/proof), which hides copies among 23,000 public pictures. Not yet tried on the user's own batch.

## Weak

- Very strong crops of nearly plain pictures can be missed, and so can clips of a few seconds and clips that were sped up.

- The whole interface is new since 2026-12-28 (version 2.8), built after sketches the user clicked through. The user has not worked with it on their own batch yet.

## What comes next, most important first

## Open questions

- Should the log of a scan leave out names from folders whose previews are hidden? Asked, not answered.

## Settled

- What pictures are to each other (duplicate, variant, not related) is told once and holds in every scan, whatever the job. A mark never says which is better or what was thrown away: a picture can be the lesser in one batch and the keeper in the next. The app never sets one itself. Hidden known variants are out of Run's reach.

- Setting a group aside means "look at this later", which is another need than a mark. It always has a way back, under Exceptions.

- A clip is part of a longer video and not a copy of it. The two are shown together in a group of its own kind, or mentioned at the group of copies one of them is in. Nothing there is marked for removal by itself, and choices that keep one file skip it, except Best: it marks clips as long as their longer video stays (Kuno, 2026-12-26: "Clips are just to compare right? They can be removed."). Changes to finding clips are measured on real videos first (the clip proof in tests/proof).

- The finding comes first and has to be trusted: a picture is in a group only when it resembles the whole group, and one that also fits elsewhere is shown there, never settled silently. A change to the matching is measured on the large proof before it lands, because small sets hide big wrong groups.

- A scan saves what every check found, and everything about the checks is set on the results: which count, the number each has to reach, how many must agree. The big slider moves all those numbers together, so it shows what it adjusts. Marks a user gave go by the standard settings, so they never wander.

- Best keeps the file that holds the most of the picture, measured in the scan, not the most pixels. A change to it is measured on versions of public pictures first (the quality proof in tests/proof). It can't tell an enlargement by AI from a picture that really has that detail; that is accepted. A file that shows only a part of the picture loses to the whole one, by how much is missing: the saved pairs know that.

- A scan can always go on later, whatever ended it: a stop, a crash, the computer shut off. Every finished step is kept (reading, comparing, clips, file scans), the scan stays in sight with Continue until it is continued or discarded, and the outcome is the same as without the break. No picture is ever opened inside the app itself: readers (src/core/readers.js) are processes of their own, one file at a time. A file that crashes its reader twice, or takes longer than three minutes, is named and only matched as an exact copy, and the scan goes on. A result opens again at the same group with the same sorting and filters. Everything a user chose is written so that a crash halfway leaves the old version whole (src/core/safeFile.js); new files with user data go through it too.

- The way of working the interface serves (the user, 2026-12-26): "see a portion of the results, find what to do and run something on them and refilter." So filters, selection tools and Run are always in sight, and Run works on the portion shown.

- Selecting is layered. Rules such as Best lie underneath, what the user sets by file, folder or name lies on top, so the order makes no difference. Lock means keep, and nothing gets past it. Best itself is good as it is.

- The time left counts the work ahead by size and only what still has to be read, looking through the videos included, at the speed of the last while; pauses don't count (src/core/timeLeft.js).

- Words in the app are the normal ones of an application: Restore, Invert, Exceptions. Nothing clever, literal or wordy.

- Looks: grey, green with blue buttons, and dark grey blue. What can be pressed and what is selected must stand out by colour, not by a shade of the same grey. Pictures are whole, at one height, with nothing over them.

- Before a screen is replaced, the old one is gone through control by control; each is kept, moved or dropped on purpose. In 2.8 Home, Recent scans, Skip, "Check for updates" and the search timeout were dropped; the last two did nothing.

- A run is undone as a whole, and takes exactly the files the page showed: the page sends them. The server only refuses: a locked file, or the last copy when the file to keep is gone from the disk.

- One scan runs at a time, because each uses the whole processor; others wait in a queue and start by themselves, for a user who is away. A failed scan stays with its reason and the next one starts. A pause, "Stop and continue later" and a closed app hold the queue, so nothing starts behind the user's back. Letting a waiting scan go first in the middle of a running one was left out: not needed (src/core/scanManager.js, tests/unit/queue.test.js).

- A scan is easy to get back to: the top bar shows it on every page, and the app opens on the running scan, or else on the result that was open or the scan that broke off, whichever was last.

- A new version waits beside the installed one and goes in by itself when the user starts or restarts the app, never after a crash and never with a question. Only program files are swapped; one that is damaged or doesn't start leaves the old version running (launch.js, tests/integration/update.test.js). How to put one on the user's computer: `project.md`.

## Noticed, not yet raised or settled

- Reading videos is what makes a scan slow: each is opened some 14 to 20 times, and read twice in full. For videos up to a minute, one pass gives byte for byte the same pictures in 3 to 7 times less processor time (tried on four made-up videos). On a real scan the disk gave about 21 MB a second over 137 GB; how much of that is the many files read at once is not measured.

- A video can be skipped with "spawn UNKNOWN": ffmpeg could not be started, seen once among fifty 8K videos read 16 at a time, so probably out of memory. It is not tried again in that scan, and not matched as an exact copy either.

- The size and quality of a Photoshop file are taken from the small preview inside it, so it can lose from a smaller copy in Auto-select best. Not fixed; ask Kuno first.

- Auto-rename can't give a kept file the name of a removed one in the same folder before the run, because that name is still taken. It says so.

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
