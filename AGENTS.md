# Loves MBz — project guardrails

These notes are for anyone, human or agent, changing Tag from MusicBrainz, the
write engine, or extended-tag handling.

## 0.5.0: one write path, nothing inside MediaMonkey's dialogs

0.4.x wrote through MediaMonkey's Track Properties dialog and relied on its
group save. That does not work: in group mode `btnOkPressed` rebuilds `modified`
and `tagModified` from its own checked controls, the group save commits a proxy
that holds one value per field, and each track was flushed as the loop walked
it. Per-track titles, composers, disc numbers and recording IDs could not be
expressed at all, and an abort could leave the selection half written.

0.5.0 removed the tab and moved the whole job into `dialogs/dlgMBzTag.js`.

The contract:

1. **One write path.** Every write goes through
   `mbzApply.applySelectionAsync`. No other module writes tags or native fields,
   and the window never calls `commitAsync` or `setExtendedTagsAsync` itself.
2. **Stage, then commit.** Per track: native fields, then one read and one
   merged `ExtendedTags` write, then `commitAsync()`. One commit per track, and
   the tag write happens once even when a fill and a tag edit touch the same
   track.
3. **Nothing runs inside MediaMonkey's dialogs.** The add-on registers no
   `propertiesTabs` tab, never stages track, tag or native-field values into a
   MediaMonkey dialog, and never relies on MediaMonkey's group save.

   The one exception is the add-on's **configuration page** (`info.json`'s
   `config`, `config.js`): MediaMonkey draws it inside its Addons dialog, so
   the page runs there. It may stage exactly three settings — the field set,
   `lovesMBzFieldSet`; whether the Tag from MusicBrainz toolbar button is drawn,
   `lovesMBzToolbarButton`; and whether the optional release-page icon beside it
   is drawn, `lovesMBzReleaseLinkButton` — written when the host's OK is pressed. It loads none of
   the add-on's modules: MediaMonkey evaluates it inside the Addons dialog,
   where `localRequirejs` resolves against MediaMonkey's own scripts, so asking
   for `mbzApply` raises the host's exception dialog before the page exists
   (that was rc1). The package writes the field list into the page from the
   engine's own tables, so the page carries no list of its own and the guard
   fails when that list is stale; the page keeps only the set rule, which the
   guard holds to the engine's fixture by fixture. Where the engine is on that
   window the page uses it. It reads no track and writes no tag, native field or
   file: `applySelectionAsync` is still the only writer. A page that cannot draw
   its list says why on the panel and saves nothing.
4. **One album at a time.** `resolveTagScope` is the only place that decides the
   scope. A selection spanning more than one album ID is refused unless the user
   insists; then the first album's release is used and tracks are matched by
   disc and track number. A selection with no album row — files outside the
   library — is scoped by **album name**: every selected track must carry the
   same one, and all of them carrying none is allowed. That scope is `tagOnly`:
   the files' own tags are all Apply may write, nothing may touch `Albums` or
   `Artists` (there is no row to touch), and the ID field says **Load** because
   it loads a release instead of saving a column.
5. **Field work belongs in the engine.** Fix field problems in
   `buildPendingAsync`, `aggregateFields`, `mergeTags` or `tagValue` — never in
   the dialog.
6. Disc # is written as `discNumberInt` with `kind: 'int'`, and `SCRIPT` is
   never offered or written.

Keep `applySelectionAsync` in that order. The failure handling is per track, so
one bad track is reported and the rest still commit. Do not add a second
`setExtendedTagsAsync` call, a per-field commit loop, or a `Promise.all` over
tracks.

## 0.9.0: cover art is a second write path, beside the first

Tags and covers are different records, written through different host APIs,
with different failure modes. They stay apart on purpose, and the window gives
each its own button.

The contract:

1. **One writer.** `mbzArt.applyCoverAsync` is the only code that adds, moves
   or commits a cover. Nothing else calls `addCoverAsync`, `move2TagAsync` or
   `applyCovers2AlbumAsync`, and nothing calls `saveToFileFolder` at all: a size
   sent to the folder is a download into that folder, not a cover on a track.
2. **Its own button.** **Save cover art** calls it. **Apply** never writes
   artwork, and `saveCoverArt` never calls `applySelectionAsync`; neither runs
   the other's work or reports the other's failure.
3. **No tags, no library rows.** `mbzArt.js` writes no native field, no
   `ExtendedTags`, no `Albums` or `Artists` row, and never calls
   `setAlbumGuidAsync` or `setArtistGuidAsync`. Covers are written per selected
   track — the album-wide cover API is never called — so a selection outside the
   library gets its art in its own file and nowhere else.

   A size sent to the folder only saves a file and embeds nothing: no track's
   cover list is touched and no track is committed. The image is downloaded
   straight into the file the size names, with the album folder's own path, so
   no `Cover` is made at all — a `Cover` belongs to a track's list, and every
   way of getting one for `saveToFileFolder` put its bytes in that track's tag
   (rc12), or an artwork record on every track (rc14). That add → save →
   take-it-back-off sequence also stalled the second size of a press, which is
   what rc15 shipped. No code adds a cover unless it is going into a tag.
4. **The setting belongs to the configuration page.** `lovesMBzCoverArt` is read
   by the engine and the tab and written by `config.js` alone. A name typed in
   the tab applies to that window's press and is gone with it.
5. **The archive is asked like MusicBrainz.** Through `mbzFetch.enqueueAsync`
   and `awaitSlotAsync`, with its own errors. The release's own archive is asked
   unless the release lookup says `cover-art-archive.artwork: false`; either
   way the release group's archive (`release-group/{id}/`) stands in when the
   release has no approved image, and the tab names the release the image came
   from. The group ID is the loaded release's, with the album's native
   release-group ID behind it.
6. **Nothing is replaced by default.** A track with a front cover is kept unless
   the tab's replace tick is set, and that tick is never stored. A file of that
   name in the album folder is kept too — the new one is written beside it as
   `cover_2.jpg`, numbered by the add-on itself and named that way in the report
   — unless the tab's overwrite tick is set, which deletes that file before the
   download and refuses the size when the file will not go. With the replace
   tick set the front cover that is there is taken off the track through the
   list's own `removeAsync`, once the new picture is on: replacing leaves one
   cover, it does not join two. A size the archive
   answers with a picture no bigger than one this press already wrote is that
   picture: nothing is downloaded for it again and nothing is written, and the
   report names the size and the file that hold it.
7. **The bytes are never kept.** A size for the tag is downloaded into
   `getTempFilePathAsync` and deleted on the window's next open; the preview's
   file is the file the write uses. A folder size is downloaded into the album
   folder, which is the file it was asked for.    Every download is bounded
   (`boundedAsync`), so a transfer that stops answering is a sentence in the
   status line rather than a ring that turns for ever. What a size really is,
   is read from the image's own header (`imageDimensions`, over a ranged
   request), because the archive lists a `1200` thumbnail for a 500 px image
   and answers that URL with the 500 px bytes; a probe that cannot say (`null`)
   leaves the size to be written as it always was. **The tag's copy is the
   host's picture, not the file's.** MediaMonkey writes its own store into the
   tag, so a press measures what the host says it stored (`getSizeInfoAsync`,
   `pictureType`) against the file the size downloaded (`getFileSizeAsync`) and
   the track's growth, and says all three in the status line; never report a
   tag copy as the file it was given when the host was the one that wrote it.
   The file handed over is named for the image it holds (`typedTempPath`):
   MediaMonkey reads the picture's type from that name, and a temp name that
   said nothing came back as a PNG (rc18). A track's covers are the host's list,
   not an array: it is read through the `CoverList`'s own length and indexes
   (`listCovers`), and the picture a press measures is the cover it added
   (`addedCoverAsync`), never the first front cover the list happens to report
   (rc20). **The replace tick reads the list again after the add.** The list
   read before it is stale, and a cover taken off through it answered `0` and
   stayed: the tag kept two front covers, and the report went on measuring the
   picture that was there. The report carries the number of front covers the
   tag holds and, when there is more than one, says the old cover could not be
   taken off instead of naming a format. MediaMonkey's own Artwork tab keeps a
   JPEG at its own size, so a stored format is never reported as a conversion
   the add-on cannot fix (rc22). **The commit puts the picture in the tag.**
   MediaMonkey's own Artwork tab adds a picture and saves the track; it never
   calls `move2TagAsync`, and a JPEG added there stays a JPEG at its own size.
   This add-on moved the picture in first, and on this host that move answered
   a 55.8 kB JPEG with its own 293.0 kB PNG. So the press commits first and
   only moves the picture in when the commit left it a file the tag points at
   (`pictureInTag`), with a second commit to write it; the report says which of
   the two put it there (rc23).
   The close only lists what
   is left — see the next rule.
8. **The close calls no host object.** `window.closeWindow`, `deleteFileAsync`
   and every other host API are for a window that is alive. Calling one from the
   page's `unload` handler raised *Application throw an exception: Invalid
   pointer operation* on the main window at the next library action (0.9.0-rc9).
   `cleanUpWindow` steps the ring, clears the page's state and hands the temp
   files to `sweepCoverTemps`, which deletes them when the window opens again;
   nothing else may run from `unload`. Timers check `window._cleanUpCalled`
   before they touch the page.

## Run the guards

```bash
node tests/tag-path.test.js
node tests/cover-path.test.js
```

The test checks the source shape (one write path, no `propertiesTabs`, the
action and toolbar wiring), scope resolution, field aggregation, the native →
tags → commit order, one tag write per track, per-track failure isolation, tag
edits, and the 0.4.x invariants (`discNumberInt`, no `SCRIPT`, alias collapse).
The tag guard checks the tag path; the cover guard checks the artwork path, the
setting, the generated configuration list and the split between the two. The
packager runs both before building, and refuses to package when either fails.

## Build the package

```bash
node tools/build-mmip.js
```

The packager runs both guards first and stops when either fails, then
copies the sources into a temporary folder, fills the `BUILD_TIME` slot in
`dialogs/dlgMBzTag.js` (in the copy and in the source, so a copied dialog reports
the same build), and writes the package — `LovesMBz.mmip`, or
`LovesMBz-<version>-<channel>.mmip` while the dialog names a channel — with
`info.json` at the archive root. It then reopens the archive and checks it entry by entry, so a package
that would install the dialog script without `dialogs/dlgMBzTag.html` is
refused instead of shipping. Use it instead of zipping by hand: a hand-made
archive has no build time and no such check, and the version alone cannot tell
two builds apart.

An `.mmip` replaces the files in `%APPDATA%\MediaMonkey5\Scripts\lovesMBz`
straight away, but MediaMonkey keeps the dialog page it loaded when the process
started: the script is read again on each open, the page is not. A change to
`dialogs/dlgMBzTag.html` therefore only shows after MediaMonkey is fully
restarted, which is why the notes and the card gap are pinned inline in
`dialogs/dlgMBzTag.js` as well as in the page, and why the busy ring and the
**Releases in this release group** card are created there when the page has
none. Anything new in the page that the window can draw itself belongs in that
fallback too, or installing the build appears to do nothing. The ring's size, border and animation are pinned
inline too, and it is rotated from script as well: the host applies its skin
sheet after the page's, so a ring styled only by the page draws nothing (that
is how rc4 happened), and an inline animation is only as good as the engine's
support for it.

## Report failures inside the window's promise chain

Every promise the window builds is handled where it is built: wrap the work in
`handledInWindow(work, onError)` and give `trackWork` only a promise that can no
longer reject. A handler attached after `trackWork` is too late — `trackWork`
adopts the promise through the native `Promise`, one microtask after the
rejection, and MediaMonkey's promise library has already opened its *Application
throw an exception* box by then. This covers **Apply**, **Save ID**, the group
pick and anything added later.

## Other invariants kept from 0.4.x

- Release country, status, and type are one logical field across Picard and
  canonical spellings; update the existing spelling and collapse duplicates.
- Fill does not offer or write `SCRIPT`. Existing values stay untouched.
- The **Releases in this release group** card is the first card in the column
  and opens with the **Album release ID** field, above the list, with no helper
  sentence under the list: `syncGroupCard` keeps it on screen
  while it has rows or that field, and `ensureGroupCard` builds the card and
  `relocateAlbumIdRow` moves the field into it on a page older than the move.
  Keep the field's markup and that move together: the release card holds the
  release's details only.
- The chooser's action column ends flush right: `use this` on every release
  that can be loaded, a single `✓` on the one already here. Both carry their
  sentence in the tooltip and `aria-label`. The load control is an anchor with
  the host's `hotlink` class, and `onGroupClick` consumes the press. Do not add
  a status column: the release block above the list already names it.
- Picking another release of the release group is a **load, not a write**: the
  window fetches it and rebuilds the comparison, and the **Album release ID**
  field shows the loaded release. `saveAlbumId` is still the only place that
  writes `Albums.MBGID`, and it compares the field with what the album row
  holds, so a picked release's ID can be saved. Nothing in the chooser may call
  `applySelectionAsync` or `setAlbumGuidAsync`.
- Library-side writes (`Albums.MBGID`, `Artists.MBGID`) never go through
  `applySelectionAsync`. The window's **Album release ID** field, the
  divergence strip's **Update library** and the **MusicBrainz IDs…** dialog all
  call `mbzMbgid.setAlbumGuidAsync` / `setArtistGuidAsync` directly. **Save ID**
  and **Update library** write straight away: the ID has already been picked out
  of the release group or read from the release, so the press is the
  confirmation. The **MusicBrainz IDs…** dialog keeps its own confirmation
  because it writes rows the user never looked at. The field is a lookup key:
  write it, then reload. **Update library** reports in the **Tags vs. Library**
  tab, with the busy ring beside the sentence: an artist's row can take seconds,
  and the line under the album release ID field belongs to **Save ID**.
- Host events are heard on the **container element**, never on the control
  object. `app.listen(tabsControl, 'selected', …)` is unlistened by way of the
  control's own `removeEventListener`, which unlistens its container for a
  function the container never heard: MediaMonkey then reports **listen was not
  called on this object** when the window is torn down. Register it with
  `window.localListen` on `UI.tabsHost`, once per page — MediaMonkey keeps the
  dialog page between opens, so `buildHostTabs()` adopts an existing `tabsHost`
  instead of adding a second `Tabs` control to the same page.
