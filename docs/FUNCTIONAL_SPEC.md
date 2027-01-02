# DupeNoMore — Complete Functional Specification

**Purpose:** Find and remove duplicate images and files across large personal libraries.

**The problem:** Over years of downloading, copying, backing up, and reorganizing, the same image ends up in multiple folders — sometimes identical, sometimes resized, recompressed, or renamed. This wastes disk space and makes it impossible to know which copy is the "best" version. Manually comparing thousands of files is not realistic.

**The user:** Someone with thousands to hundreds of thousands of images and videos scattered across multiple drives and folders, who wants to clean up without accidentally deleting something irreplaceable.

---

## How to read this document

Each feature follows this structure:

- **User Story** — what the user needs and why
- **Why** — the problem this solves (included where the motivation isn't obvious from the story)
- **Acceptance Criteria** — how you know the feature works (testable, describes WHAT must be true, not HOW)
- **Solution** — the specific design choices made (bullet points; could be changed without breaking the criteria)

Terms are explained in plain language on first use. Technical terms that appear in the application interface are introduced with a brief definition.

---

## 1. TELLING THE APP WHERE TO LOOK

### US-001: Choosing folders to scan

**Story:** As a user, I want to tell the application which folders contain my images, so that it only looks where I want it to.

**Acceptance Criteria:**
- New scan has one list of folders, which stays the way I leave it. I add and remove folders, one or several at a time, by typing or with the Windows folder dialog
- A folder shows how many files it holds, how many no earlier scan has read, and some of its pictures. The previews can be hidden per folder, on this page, in the running scan and in the scan list
- "Use folders from an earlier scan" only switches folders in the list on and off. A folder that isn't in the list yet is added
- Folders that are not in the scan but seem to hold copies of what is, are named under the list with how many. I can add one, or turn the suggestion down and bring it back later. Nothing is added by itself

**Solution:**
- Left-out folders are found by file name alone, without opening a picture: in folders of earlier scans, in folders of the list that are off, in the ones next to the chosen folders, and in the subfolders of one chosen without them. Files the scan would leave out by size, date or type don't count. A date and time or a long number in a name is enough; a name such as IMG_0001 only counts with the same file size
- At most a minute and a half is spent on those other folders. The ones that were too large to go through completely are named

**Known limits:**
- A folder that was never scanned and isn't next to a chosen one is not found, because whole drives are not searched
- The same picture under another name is not recognised here; the scan itself does that

---

### US-002: Enabling and disabling folders

**Story:** As a user, I want to temporarily disable specific folders without removing them, so that I can skip them in the next scan without losing my configuration.

**Acceptance Criteria:**
- I can toggle each folder between enabled and disabled
- Disabled folders are visually distinct but remain in the list
- Disabled folders are skipped during scanning

**Solution:**
- Per-folder switch: Active

---

### US-003: Including or excluding subfolders

**Story:** As a user, I want to choose per folder whether its subfolders are also scanned, so that I can control scan depth.

**Acceptance Criteria:**
- I can toggle per folder whether subfolders are included
- The setting is remembered per folder

**Solution:**
- Per-folder switch: Subfolders

---

### US-004: Prioritizing folders

**Story:** As a user, I want to set a priority order on my folders, so that when duplicates are found, the application prefers keeping files from my most important locations.

**Why:** A photo in "My Photos/2023" is probably more important to keep than the same photo in "Downloads/temp". The user's folder structure reflects their organizational intent.

**Acceptance Criteria:**
- I can order my folders from most important to least important
- When the application suggests which file to keep, files in higher-priority folders are preferred (as a tiebreaker after quality metrics like resolution and file size)
- Priority order is saved and persists

**Solution:**
- Drag-and-drop folder reordering
- Priority is the last criterion in auto-selection (after quality, camera date and age)

---

## 2. CONFIGURING HOW THE SCAN WORKS

### US-010: Choosing how alike is a duplicate, while looking at the groups

**Story:** As a user, I want to decide how alike two files must be while I look at the groups, so that I never have to guess settings before a scan.

**Why:** What counts as a duplicate differs per collection and per moment, and nobody can tell from a number in a form what a scan will find. Earlier versions had profiles, thresholds and algorithm switches to set before a scan; they were guesswork and are gone.

**Acceptance Criteria:**
- There is nothing to set about matching before a scan
- One slider on the results goes from identical files to loosely alike
- Every file in a group resembles every other file in it, however large the scan
- A file that is like one in another group, but not like all of them, is shown at that group, so I can decide
- The groups change while I drag it, without a new scan
- Marked stops explain in plain words what each place on the slider means
- The place I leave it at is remembered per result
- Files I marked keep their mark when the groups change
- Under the slider are the four checks behind it. Each has three positions (must agree, counts, off), has its own number that moves along with the slider, and can be shown by itself; how many must agree is set there too. A card shows what every check found
- Moving any of these never marks a file for removal that is not a byte-identical copy, and never leaves a group with everything marked for removal
- A file that a rule set to Keep stays kept when its group joins another one; a group that falls apart keeps a file in every part

**Solution:**
- Four stops: Identical files, Sure (where a new result opens), Less sure, Slightly sure
- Four checks compare each pair: overall look, fine details, matching spots, colors. The percentage is the strictest level at which three of them agree, never the best one alone
- A check set to "must agree" can't be outvoted: without it a pair doesn't match, however many others agree. When it can't tell (a plain picture has no matching spots), all the other checks must agree. At least as many checks must agree as are set to must
- "only this" is a look at one check; "all again" brings back the settings from before it
- A scan stores what each check found per pair; the groups follow from that
- Clean-up acts on the groups as they are on screen
- Results from older versions have fixed groups; the page says so and asks for a new scan

---

### US-013: Finding every kind of copy

**Story:** As a user, I want a scan to find copies whatever was done to them, so that no kind of copy needs its own switch.

**Acceptance Criteria:**
- One scan finds copies that were resized, re-saved, converted, recolored, turned, mirrored, cropped, stretched, or given a border or text, and pictures that are only drawn or shot alike
- The same method works for drawings, photos and videos
- iPhone photos (HEIC), BMP and camera RAW files are compared like any other picture
- A file that could not be opened while many others were is tried again after them, on its own
- Files that could not be opened are counted and named after the scan; exact copies of them are still found
- A damaged file that lost its start is recognised as the rest of a whole one, also when its name differs, and stands in the group of that whole one

**Solution:**
- Every picture gets one fingerprint: a small grey version plus up to 128 described details. Shared details tell how one picture lies on top of another; what overlaps is compared and gives the score
- A video is compared as twelve pictures spread over its length (needs ffmpeg)

**Known limits:**
- A damaged file is only recognised when what is left of it is the same, byte for byte, as the end of the whole file. A whole copy that was saved again doesn't count
- Nearly plain pictures and soft gradients have too little detail to recognise after a strong crop

---

### US-015: Finding short clips inside longer videos

**Story:** As a user, I want to see which short videos are a piece of a longer one I also have, so that I can decide what to do with them.

**Why:** A clip is not a copy. The longer video holds more, so the clip can go and the longer video can't.

**Acceptance Criteria:**
- A clip is found when it was only cut, and also when it was saved smaller, cropped, mirrored, recolored, or given bars or text
- A longer video and its clips are shown together, each clip with the place it comes from and both pictures at that same moment
- When the longer video is already in a group of copies, its clips get a group of their own and are mentioned at the copies, each once; a clip that has copies itself stays with those and is mentioned; no file is in two groups
- Nothing in a group of clips is marked for removal by itself. Best keeps the longer video and marks its clips, and the copies of those clips, as long as the longer video or a copy of it stays. Other choices that keep one file skip these groups
- Two videos of clearly different length are never called copies of each other

**Solution:**
- Every video is looked at over its whole length and more closely in a few stretches, in the same go as it is read; this is kept, so a next scan is fast
- Videos that share details at the same distance in time are laid side by side: they must show the same picture, and what moves must move the same way at the same moment
- Needs ffmpeg and "Include video files"

**Known limits:**
- A clip that was sped up or slowed down is not found
- A clip in which nothing changes can't be told from another moment of the same scene, so it is not shown

---

### US-014: Filtering which files to scan

**Story:** As a user, I want to control which files are included in the scan, so that I can skip irrelevant files and focus on what matters.

**Acceptance Criteria:**
- One line on New scan says which files are scanned. "Change" opens the rules: pictures, videos or both, types, size, date of the file or of the photo, patterns to exclude, and Windows folders
- "Only groups with new files" leaves out groups of which every file was in an earlier scan
- "Read known files again" reads every file afresh, also those an earlier scan has read. It holds for one scan
- "Reset" brings back the standard rules

---

## 3. RUNNING THE SCAN

### US-020: Starting and following a scan

**Story:** As a user, I want to start a scan and see its progress, so that I know it's working and can start on what it found.

**Acceptance Criteria:**
- While scanning I see the step (finding files, reading, comparing, saving), files read, groups found, time, speed, what is left, the last pictures read, and the full log: every line in the order it happened, the newest at the bottom. The log can be narrowed to warnings and copied
- "View results so far" opens what is found up to now, and I can choose and run there while the scan goes on. New groups come in when I ask for them. What I chose and cleaned up meanwhile holds in the final result
- The top bar shows the scan on every page

---

### US-021: Not losing progress on interruption

**Story:** As a user, I want to go on with a scan that was interrupted (crash, restart, power loss, or because I shut the computer down), so that I don't lose hours of work.

**Acceptance Criteria:**
- Every finished step is kept. The scan stays in sight with Continue and Discard, and its outcome is the same as without the break
- Files are opened outside the app itself, so one that can't be handled never stops the scan; it is named in the log and only matched as an exact copy
- An open page says that the app is not running, and goes on when it is back

---

### US-022: Controlling a running scan

**Story:** As a user, I want to pause or stop a scan, so that I can free up my computer or stop a scan I no longer need.

**Acceptance Criteria:**
- Pause and resume
- "Stop" saves what was found up to now as results I can work in. The scan can be continued whenever I like
- "In the background" lets other programs go first, for the processor, the disk and memory, and reads fewer files at once. It can be changed during a scan and is remembered. Without a scan the application has its normal priority
- "Discard" deletes the scan and its results, after a question

---

### US-023: Letting scans wait for each other

**Story:** As a user, I want to line up scans while one is running, so that I can leave and find all of them done.

**Acceptance Criteria:**
- While a scan runs or is paused, New scan adds to the queue. The scan keeps the folders and rules it was given then
- The page of the running scan shows what waits and how the scans before it ended. Waiting scans can be dragged into another order or removed
- The top bar says how many scans wait, such as "Queue, 2 waiting", and opens that page. The page with all scans lists them at the top too, each with "Start now" where the other scans have "Open" or "Continue"
- When the application was closed on the page of the scan with scans left to do, it opens there again
- When a scan is done, fails or is discarded, the next one starts by itself. A failed one stays in sight with its reason and Continue
- Nothing starts while a scan is paused, after "Stop", or when the application was closed: continuing a scan, adding to the queue, or "Start queue" sets it going again. Starting another scan meanwhile doesn't
- When the application itself crashes during a scan, the queue goes on by itself: first the scans that waited, then the one that was running, from where it was. If it crashes that scan again without getting further, the scan stays in sight with the reason and Continue
- "Start now" on a waiting scan, or "Scan now" for a new one, lets it go first. The running scan, paused or not, steps aside with its progress and results saved, and goes on right after it
- A scan whose folder was there when it was queued and is away when its turn comes fails, and can be continued when the folder is back

**Solution:**
- One scan at a time, because each uses the whole processor

---

## 4. MANAGING RESULTS

### US-030: Earlier scans

**Story:** As a user, I want to go back to an earlier scan, so that I can finish it.

**Acceptance Criteria:**
- The scan name above the results opens a list of all scans, with their date, folders, groups and some pictures. There I open, export or delete one
- A result opens where I left it: the same group, sorting, filters and folded groups
- The app opens where the work is: the running scan, or else the result that was open or the scan that broke off, whichever was last
- Results of file scans and of older versions open with groups that can't be changed

---

### US-031: Exporting and importing results

**Story:** As a user, I want to take scan results out of the app and back in, so that I can keep them or read them elsewhere.

**Acceptance Criteria:**
- Export per scan as a web page, spreadsheet, text, data file or archive
- Settings imports a scan that was exported as a data file

---

### US-034: How alike, recorded in results

**Story:** As a user, I want each result to remember how alike I asked for, so that I find it back the way I left it.

**Acceptance Criteria:**
- Each result remembers its place on the slider and its check settings
- The results show it in words and as a percentage, with the number of groups and files

---

## 5. THE RESULTS

The way of working: filter to a portion of the groups, decide what to do with them, run it on that portion, and go to the next one.

### US-040: Seeing the groups

**Acceptance Criteria:**
- Pictures are shown whole and at one height, in four sizes. Nothing lies over them
- Under a picture: its name, pixels, file size, and how its quality compares with the best of the group. The best one says in a word or two what it has over the next: longer, shows more, larger or more detail. The best value in the group is bold. "Details" adds the folder, the match, the date and what each check found
- Groups that hold similar pictures stand together and can be viewed as one. Six other ways to sort
- 25, 50, 100 or 250 groups a page, or all
- A video shows a still and its length. A clip shows the moment it has in the longer video
- A damaged file stands last in its group and says how much of its start is missing
- "View group" shows one group alone, and the button on similar groups shows only those. Both have "Back to all groups" at the top, and Esc; the filters are as they were before
- With several scanned folders, each group says which folder it is in or how many, and each picture says in which. Subfolders count as part of the folder that was scanned
- The button on similar groups opens a box with those groups in it. There they can be viewed together, marked, or compared. Similar files that are in no group, and clips, have their own row

### US-041: Narrowing down

**Acceptance Criteria:**
- Filters on kind (identical files, similar, clips), match, number of files, name or folder (* and ? work), size, type, known variants, and large files with few pixels
- The match filter goes by file: a file outside the percentages is left out, and the group stays with its other files as long as two are left. Files that are like each other but not like the first go on as a group of their own. The group says how many files are left out and can show them. What is left out is never in a run; ignoring or removing a group is about all of it
- The kinds, "Same folder" and "Different folders" are always in sight. Checks, Folders and More filters fold open in the panel under their own name, several at once. None closes another, and they stay how I left them, also after a restart. What doesn't fit scrolls; the kinds, the group count and Run stay where they are
- The scanned folders are listed in the panel and can be folded away. Turning one off takes its files out of the results: they are not shown, counted, selected or in a run. The selection they had comes back with the folder
- A group that has files in a folder that is off says how many and where. Groups with one file left because of that stand at the end
- "Overview" shows how many groups each two folders share, and how many lie within one folder. A number opens those groups, with the next pair one click away, and the way back leaves filters and folders as they were
- "Damaged images" under the kinds shows them with their group, hides them, or shows only the groups that have one. It is there when a group has a damaged file. A hidden file is never in a run, the group says it is left out, and a group with one other file goes out of sight with it
- "Can't be opened" lists the files that could not be opened and have no whole copy in the scan. They stand apart from the groups and are in no run unless this list is open
- Filters on what is selected: nothing, anything, all kept, all removed, more than one kept
- Every filter shows how many groups it would leave, and what is on can be taken off one by one or all together
- Marking a file doesn't make its group disappear; the portion changes when a filter does

### US-042: Selecting

**Why:** Selections are layers. They add to what is there instead of replacing it.

**Acceptance Criteria:**
- Best, Largest file, Most pixels, Newest, Oldest, Shortest name, Priority folder, Taken first and Taken last keep one file per group shown and set the others to Remove. They leave alone what I set myself
- Best and the other rules never keep a damaged file beside one that opens. A group where only damaged files would stay is named before a run, like a group where nothing stays
- Taking Keep off a file changes that file only. Nothing else is kept in its place until I use a rule again
- Of identical files, the one whose name says something is kept, before one that is named with a code or numbers. A date counts as a good name
- Keep, Remove, Unselect, Invert, Lock and Unlock work on all files shown, or on those in a folder or with a name. A folder is that folder alone, not the ones above or in it. \* and ? work in names and in folders, also in a part of a path; a folder with \\\* behind it takes in what is below it
- Keep on a folder or name makes those the files to keep: what a rule keeps beside them in the same group is set to Remove, whichever came first. What I kept or locked myself stays
- The buttons for the whole portion, Run included, work on what is shown, on all its pages. Groups that are filtered out or collapsed are left alone
- Lock sets a file to Keep and holds it there: no rule, button or run touches it
- Identical copies are selected from the start. What I unselect stays unselected until I use a rule on it
- The same scan open in two windows can't overwrite each other's selection: the older one loads it again and says so
- The same per group and per file, with the mouse or the keyboard. Picked files can come from several groups
- The last selections can be undone, 200 steps back
- Identical files are selected from the start: one stays. Everything else waits for me

### US-043: Comparing

**Acceptance Criteria:**
- Two or three pictures of a group fill the screen. They zoom and move together and show the same part at the same scale, whatever their size in pixels. 1:1 shows real pixels, Overlay lays one over the other
- "This one is better" keeps that one, removes the other and brings the next. "Keep both" keeps all
- The same view opens for the trash, exceptions and search results, without the choices

### US-044: Names

**Acceptance Criteria:**
- A file can be renamed, also with the name of another file in its group
- Auto-rename lists kept files for which a removed file has a better name. I choose which to do and which name. A name that is a date, such as 20261201_224519, is good as it is
- A rename never takes the name of another file. It is in the run history and can be undone there. A locked file is only in Auto-rename when I tick it

### US-045: Taking groups out of a scan

**Acceptance Criteria:**
- Empty and one-file groups: the panel counts them and removes them in one go, and each has its own "Remove group". When some have files in folders that are off it says so first, and I choose: remove all, or skip those
- Remove a group, a folder or all groups shown from this scan. They are listed under Exceptions and can be restored
- "Check files on disk" takes out files that were deleted or moved outside the app. When a whole drive is missing it changes nothing and says so

---

## 9. EXCEPTIONS

### US-090: Ignoring a group or a picture

**Story:** As a user, I want to ignore a group until I want to look at it again, so that it is out of my way now and I can find it again.

**Why:** Some groups need another look at another moment. Until then they should not be in the results or be touched by clean-up, and they should never be lost from sight for good.

**Acceptance Criteria:**
- "Ignore group", or "Ignore these groups" for all groups the filters show, takes whole groups out of this result and later ones. Run doesn't touch them
- What can be done with all groups the filters show is one menu in the bar above the pictures, named after them ("All 55 groups"). It is about every page and leaves collapsed groups out
- "Exceptions" lists every ignored group with its pictures. "Restore" returns it to the results
- A picture can be ignored in every scan. It is listed under Exceptions too
- A file that was moved or renamed is found again by what is in it after the next scan. A copy elsewhere doesn't count as the file set aside while that file is still there
- Groups and pictures ignored in an older version are listed as well

### US-091: What pictures are to each other

**Story:** As a user, I want to say once that pictures are duplicates, variants or not related, so that every later scan knows it, whatever job I'm doing.

**Why:** The same pictures come by when cleaning a folder, when collecting variants and when sorting. What they are to each other stays the same; how strict to be, and which one is the best, doesn't.

**Acceptance Criteria:**
- "Mark all as" says it for all files of a group. For picked files it says it for those with each other; they can come from several groups
- Not related: never in one group again, at any strictness, and not pointed out as alike either
- Duplicates and variants: in one group at every strictness, also when the finding sees no likeness. This doesn't bring in or push out other files
- Variants are numbered. Every rule that keeps one file keeps one of each variant, and so does Auto-rename
- Known variants in the results: Show, Hide (groups with one file of each variant stay out, and Run doesn't touch them) or Only. A group with a new file or a second copy in it still shows
- A mark never says which file is better or what was cleaned up before, and the app never makes one itself
- Marks go by what is in a file. The same picture saved differently, at Sure or higher, follows the marks of the one it is most alike. When clean-up removes a marked file and such a copy stays, that copy goes on with the mark
- The last mark counts. Marks can be removed on the group or under Exceptions

---

## 10. RUNNING THE CLEAN-UP

### US-100: What happens to files

**Acceptance Criteria:**
- Removed files go to the app's trash, to a folder, are deleted permanently, or stay where they are; for all, or set per match type. Kept files stay, or move to a folder for this one run. Folder structure can be recreated there
- Rules protect files from every run: in a folder, outside a folder, by name, by size
- Next to the Run button stands what will happen, how many files and how much space. "Preview and all options" shows the files
- A run works on the groups shown, and on request on all of them. It does exactly what the page showed
- Without groups that lose all their files and without permanent deletion, Run asks nothing. Otherwise it says so first
- Files with one name never overwrite each other. A file that is gone already is skipped
- After a run the page offers the next portion

### US-103: Undoing a run

**Acceptance Criteria:**
- A run is undone as a whole: files, groups and selections come back, also after a restart. An undo never overwrites a file and says what it couldn't bring back
- When the file that has to stay is no longer on the disk, the others of its group are not removed, and the app says so
- A picture that is no longer where the scan found it says "Not found on disk". A line above the results says how many there are, with a button to remove them from the results. When a drive is not connected it says that instead
- The history lists earlier runs and can be saved as text. Files that were deleted permanently can't come back

### US-104: Trash

**Acceptance Criteria:**
- The trash shows its files, their size and where they came from, and can be emptied after a question

---

## 11. KEYBOARD AND SAVING

### US-110: Keyboard

**Acceptance Criteria:**
- Comparing shows two or three files large, each with the whole group in a strip under it: a click there puts that file in that place. One shown already trades places
- The verdicts are left is better, right is better, keep both and remove both. After one, the next files come up; a file swapped away without a verdict comes back at the end. When one file is left after remove both, it comes up alone and waits for its own verdict. Nothing is kept or removed by itself
- Videos and GIFs play at the same moment on one line, silent. The app lines them up to the picture, also when one starts later or is a part of the other, and the offset can be changed. Where the picture doesn't tell, the offset stays as it was
- A video the browser can't play is made playable in pieces while it plays (needs ffmpeg). The stills before playing show the same moment too
- Everything needed to go through the groups and to compare has a key. "Shortcuts" lists them

### US-112: Saving

**Acceptance Criteria:**
- Every choice is saved by itself within a second, written so that a crash halfway leaves the old version whole. While the app is down the page keeps the choices and saves them when it is back

---

## 12. SEMANTIC IMAGE SEARCH (OPTIONAL)

### US-120: Setting up semantic search

**Story:** As a user, I want to set up AI-powered image search so that I can find images by describing them in words.

**Why:** With thousands of images, finding "that photo of a sunset on the beach" requires either perfect folder organization or visual AI that understands image content.

**Acceptance Criteria:**
- I can download the required AI model (one-time setup)
- I can see download progress and status
- I can choose which folders to index for search
- I can see how many images have been indexed
- The model and index persist between sessions
- I can configure authentication for model downloads (if required by the model provider)

**Solution:**
- CLIP model (~350MB one-time download) provides text-to-image and image-to-image understanding
- Download progress bar and status display on the Search page
- Folder selector with "include subfolders" toggle for indexing
- Index progress bar and image count
- Authentication token under the options of Search (for faster downloads)

---

### US-121: Searching by text and by image

**Story:** As a user, I want to search my library by typing a description OR by selecting a reference image, so that I can find specific content flexibly.

**Acceptance Criteria:**
- I can type a text description and get matching images ranked by relevance
- I can select an image and find visually similar images in my indexed library
- I can control how many results to show

**Solution:**
- Text search: finds images that match the description
- Image similarity search: finds images that look like the selected one
- Max results control
- Results displayed as ranked thumbnail grid

---

## 13. APPLICATION SETTINGS

### US-130: Settings

**Acceptance Criteria:**
- Colours: grey, green or grey blue, each light or dark
- Scan results and the scan cache each have their own folder. Changing it moves the files along
- How much the results, the cache and the trash hold. The cache can be cleared after a question; results and selections stay
- Back up and restore, and import a scan
- The version, whether video support is there, and a restart

---

## 14. APPLICATION SHELL AND INFRASTRUCTURE

### US-140: Getting around

**Acceptance Criteria:**
- Review and New scan on the left, the running or unfinished scan next to them; Exceptions, Search and Settings on the right
- The Review button says how many groups are left
- Review also works while a scan runs: without an open result it opens the last one, or else what the running scan has found so far
- Light or dark with one button

---

### US-141: Always-fresh files after updates

**Story:** As a user, I want the application to always load the latest version after I update, without needing to manually clear my browser cache.

**Acceptance Criteria:**
- After extracting a new version, the browser loads fresh files immediately on next visit
- No manual cache clearing or hard-refresh needed

**Solution:**
- All static files served with headers that instruct the browser not to cache them

---

### US-142: Auto-restart on crash

**Story:** As a user, I want the server to restart automatically if it crashes, so that I don't need to manually relaunch it.

**Acceptance Criteria:**
- If the server process exits unexpectedly, it relaunches automatically after a brief delay
- I can stop the restart loop permanently by closing the server window

**Solution:**
- A small starter runs the server, opens the page once it answers, and starts the server again 3 seconds after a crash
- Closing the terminal window stops both

---

### US-143: Error visibility

**Story:** As a user, I want to see application errors clearly, so that I can report them or understand what went wrong.

**Acceptance Criteria:**
- Errors are displayed visibly in the interface, not just hidden in browser developer tools
- I can copy error details for reporting
- I can dismiss error messages

**Solution:**
- Error bar at the top of the page showing the error message
- Copy button to copy error details to clipboard
- Dismiss button to close the error bar

---

### US-144: Confirmation for destructive actions

**Story:** As a user, I want to be asked for confirmation before any action that can't be easily undone, so that I don't accidentally lose data.

**Acceptance Criteria:**
- All permanently destructive actions require confirmation before proceeding
- The confirmation clearly states what will happen and that it cannot be undone
- I can cancel at the confirmation step

**Solution:**
- Confirmation dialog for: permanent group removal, trash emptying, permanent file deletion, cache clearing, and result file deletion
- Dialog shows the specific action and its consequences
- OK/Cancel buttons with the destructive option visually distinct

---

## 15. BACKUP AND PORTABILITY

### US-150: Full state export and import

**Story:** As a user, I want to export and import my complete application state, so that I can back it up or transfer everything to another machine.

**Acceptance Criteria:**
- I can export a single file containing all settings, scan results, selections and exceptions
- I can import from that file to restore the full state
- The export does not include actual images — only application metadata and decisions

**Solution:**
- Export as a single compressed archive containing all configuration and data files
- Import restores the full state from that archive
- Available in Settings

---

### US-151: Updates that go in by themselves

**Story:** As a user, I want a new version to go in by itself the next time I start the application, so that I always have the latest one without doing anything or losing anything.

**Acceptance Criteria:**
- A new version waits next to the running one and changes nothing until I start or restart the application
- After a crash the same version comes back; an update never goes in then
- Settings, results, decisions, unfinished scans, the trash and the fingerprint cache are never touched
- An update that is damaged, or not copied completely, is left out and the version I have starts
- An update that doesn't start is taken out again and the version I had is put back; so is one that was cut short by a power loss
- A page that was still open loads again by itself when the version changed

**Solution:**
- One update file waits in its own folder; the starter unpacks it beside the program, checks it, and swaps only the program's own files
- The version before is kept until the next update
- New packages the version needs are fetched before anything is swapped; without internet the old version starts and the update waits
- Every step is written to a small log beside the update

---

*Each story has testable acceptance criteria (describing what, not how) and a documented solution (describing current design choices).*
