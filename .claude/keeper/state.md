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

- The match filter goes by file: what is outside the percentages is left out and the rest of the group stays, because a person who filters is after the pictures, not the group. Files that are only like each other go on as a group of their own. A run never touches what the filter leaves out; ignoring or removing a group is about all of it (cut in ui/js/state.js).

- Setting a group aside means "look at this later", which is another need than a mark. It always has a way back, under Exceptions.

- A clip is part of a longer video and not a copy of it. The two are shown together in a group of its own kind, or mentioned at the group of copies one of them is in. Nothing there is marked for removal by itself, and choices that keep one file skip it, except Best: it marks clips as long as their longer video stays (Kuno, 2026-12-26: "Clips are just to compare right? They can be removed."). Looking for clips takes the longest of a big scan with many videos, because every possible place opens both videos again; so only the likeliest longer video and places many details point to are checked (worthChecking in src/core/clips.js), and the scan page shows how many and how long. Changes to finding clips are measured on real videos first (the clip proof in tests/proof).

- The finding comes first and has to be trusted: a picture is in a group only when it resembles the whole group, and one that also fits elsewhere is shown there, never settled silently. A change to the matching is measured on the large proof before it lands, because small sets hide big wrong groups.

- A file that can't be opened is looked at by its bytes: when it is the rest of a whole file it belongs to that file's group, and no rule keeps it beside a file that opens. Damaged files can be hidden from the groups; then they are out of a run as well. Without a whole copy it is no group but stands in a list of its own, because it may be all that is left of the picture (remains in src/core/matcher.js).

- A scan saves what every check found, and everything about the checks is set on the results: which must agree, which count and which are off, the number each has to reach, how many must agree. "Must agree" instead of a first and second place, because with places two weak checks still outvote a strong one. The big slider moves all those numbers together, so it shows what it adjusts. Marks a user gave go by the standard settings, so they never wander.

- Best keeps the file that holds the most of the picture, measured in the scan, not the most pixels. A change to it is measured on versions of public pictures first (the quality proof in tests/proof). It can't tell an enlargement by AI from a picture that really has that detail; that is accepted. A file that shows only a part of the picture loses to the whole one, by how much is missing: the saved pairs know that. Of moving pictures a shorter one loses in the same way; how smoothly it moves doesn't count. Length says nothing between a moving and a still one.

- A scan can always go on later, whatever ended it: a stop, a crash, the computer shut off. Every finished step is kept (reading, comparing, clips, file scans), the scan stays in sight with Continue until it is continued or discarded, and the outcome is the same as without the break. No picture is ever opened inside the app itself: readers (src/core/readers.js) are processes of their own, one file at a time. A file that crashes its reader twice, or takes longer than three minutes, is named and only matched as an exact copy, and the scan goes on. What a scan saved also survives an update of the app: it is only thrown away when a change makes the outcome different, which is decided by hand (MADE_BY in src/core/matcher.js, watched by tests/unit/steps.test.js). A result opens again at the same group with the same sorting and filters. Everything a user chose is written so that a crash halfway leaves the old version whole (src/core/safeFile.js); new files with user data go through it too.

- The way of working the interface serves (the user, 2026-12-26): "see a portion of the results, find what to do and run something on them and refilter." So filters, selection tools and Run are always in sight, and Run works on the portion shown.

- Selecting is layered. Rules such as Best lie underneath, what the user sets by file, folder or name lies on top. Lock means keep, and nothing gets past it. Best itself is good as it is; only between identical files the name decides, because nothing else differs.

- Folders can be turned off in the results, because a big scan is worked through in subsets. Off means out of the results and out of reach of every button and Run; nothing is lost. Folders are the ones the user scanned, subfolders included. What is hidden that way is always told at the group and before removing one-file groups. Comparing folders against each other is a view to call, never the start (within, pairs in ui/js/state.js).

- A button does what it says and no more. Taking Keep off a file never keeps another one. A folder is that folder alone. Buttons for the whole portion leave alone what is filtered out or collapsed. Keep on a folder or name means "these are the ones", so a rule keeps nothing beside them, before or after; Keep on a single file adds that file.

- The time left counts the work ahead by size and only what still has to be read, looking through the videos included, at the speed of the last while; pauses don't count (src/core/timeLeft.js).

- In the compare view every side has the whole group in a strip under it, so any two files can be put beside each other in plain sight. The fourth verdict is remove both. Nothing is kept or removed without a verdict: one swapped away undecided comes back, and the last file after remove both comes up alone. Videos and GIFs follow one clock and wait for each other (ui/js/player.js); the scan knows the start of a clip only to about a second, so the app lines the pictures up itself (lineUp in src/core/playing.js) and leaves the offset alone where nothing stands out. They play without sound.

- A video is gone through once, while it is read: its exact-copy code, the pictures it is compared by and what finding clips needs come out of that one time (lookThrough in src/core/clips.js). Every change there has to give byte for byte the same pictures, or what earlier scans kept is of no use any more. A file that can't be read while many others are is tried again after them, alone.

- Words in the app are the normal ones of an application: Restore, Invert, Exceptions. Nothing clever, literal or wordy.

- Looks: grey, green with blue buttons, and dark grey blue. What can be pressed and what is selected must stand out by colour, not by a shade of the same grey. Pictures are whole, at one height, with nothing over them.

- Before a screen is replaced, the old one is gone through control by control; each is kept, moved or dropped on purpose. In 2.8 Home, Recent scans, Skip, "Check for updates" and the search timeout were dropped; the last two did nothing.

- A run is undone as a whole, and takes exactly the files the page showed: the page sends them. The server only refuses: a locked file, or the last copy when the file to keep is gone from the disk.

- One scan runs at a time, because each uses the whole processor; others wait in a queue and start by themselves, for a user who is away. A failed scan stays with its reason and the next one starts. The queue is never out of sight: the top bar counts what waits, and the scan page and the page of all scans list it with the same rows, a scan's own button always at the right end of its row. A pause, a stop and a closed app hold the queue, so nothing starts behind the user's back. Only a crash of the app doesn't: the user is away and wants it all done, so the next ones go first and the scan that was running goes on after them, until it crashes twice at the same point (tests/integration/crash.test.js). A waiting or new scan can go first, for a quick look at something in between large ones: the running one is stopped and put right behind it, which frees its memory too, and goes on by itself (src/core/scanManager.js, tests/unit/queue.test.js).

- Being continuable is a state a scan is in, not a way of ending it: there is one Stop, which saves the results so far to work in, and Continue stays.

- A scan can run in the background, for someone who uses the computer meanwhile (video calls, a browser). Processor priority alone is not enough, because reading fills the disk and memory: so fewer files at once, and on Windows low disk and memory priority too (src/core/background.js, tested on Windows by GitHub).

- Saved scans are managed on a page of their own (ui/js/manage.js), because one set of folders is scanned in many combinations and the list fills up; the list above the results is for opening one quickly. The page checks by itself which files are still on the disk and changes no result by looking. Empty means nothing left to do; files on a drive that isn't connected never count as gone. Scanned again means a later finished scan covers all its folders with the same kind of files (src/core/scanCheck.js). Deleting a scan asks nothing, because it can be brought back for 30 days (src/core/deleted.js). A click on a scan gives its results, also while it runs.

- A scan is easy to get back to: the top bar shows it on every page, and the app opens on the running scan, or else on the result that was open or the scan that broke off, whichever was last.

- A new version waits beside the installed one and goes in by itself when the user starts or restarts the app, never after a crash and never with a question. Only program files are swapped; one that is damaged or doesn't start leaves the old version running (launch.js, tests/integration/update.test.js). How to put one on the user's computer: `project.md`.

- File names never decide that two pictures are the same: cameras use names again, and a burst has several pictures in one second. They serve where the pictures can't be compared yet: New scan names folders left out of the scan that seem to hold copies, by name only, and adds nothing by itself (src/core/leftOut.js). Whole drives are not searched.

## Noticed, not yet raised or settled

- The size and quality of a Photoshop file are taken from the small preview inside it, so it can lose from a smaller copy in Auto-select best. Not fixed; ask Kuno first.

- Auto-rename can't give a kept file the name of a removed one in the same folder before the run, because that name is still taken. It says so.

- Running the integration tests overwrites the app's own saved folders and settings in data/ (they point it at temp test folders).

- Every scan progress message over the WebSocket carries the whole log (up to 2000 lines); fine so far, heavy on very long scans.
