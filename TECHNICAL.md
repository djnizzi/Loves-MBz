# Loves MBz — technical reference

Everything beyond the introduction in [README.md](README.md): what each part of
the add-on does in detail, how it is put together, how to build the package, and
what to do when something looks wrong.

- [Usage in detail](#usage-in-detail)
- [How it works](#how-it-works)
- [Development install](#development-install)
- [Building an `.mmip`](#building-an-mmip)
- [Troubleshooting](#troubleshooting)
- [Layout](#layout)

---

## Usage in detail

### Showing the columns

Right-click any column header in a track list and choose **Column settings**
(or use the view's column chooser), then pick from the new **MusicBrainz IDs**
group:

- MusicBrainz Release ID
- MusicBrainz Release Group ID
- MusicBrainz Artist ID

The columns are normal MediaMonkey columns: resize, reorder, hide and show them
like any other. They are read-only.

The identifier tables load in the background once per MediaMonkey session, so
cells can be empty for the first moment after start-up. They fill in when the
load finishes and the current view is refreshed. Tracks whose IDs are `''` or
`0` in the database — MediaMonkey's "not matched in MusicBrainz" value — show
as empty.

### Viewing and copying IDs

1. Select one or more tracks in any track list.
2. Run **Edit → Tag Tools → MusicBrainz IDs…**, or the same entry in the track
   list context menu.
3. The dialog lists Track, Album, Artist, and the three IDs for up to 1000
   selected tracks, with a count of how many have each ID.
4. **Copy table** puts a tab-separated table (with a header row) on the
   clipboard, ready to paste into a spreadsheet. **Reload** re-reads the
   database, which is useful after MediaMonkey has matched new releases.

The dialog queries `Albums` and `Artists` directly every time, so it is never
stale. Artist cells list every artist MBID for the track, separated by `; `.
This dialog shows the native MBGID columns, not `Songs.ExtendedTags`; use
**Tag from MusicBrainz** for the per-track extended tags.

The column cache rebuilds itself when MediaMonkey commits a change — re-reading
only the album rows, track links and artists that the event names — so releases
and artists matched through MediaMonkey's own MusicBrainz lookup show up in the
columns without a restart, even in a large library.

### Tag from MusicBrainz

**Edit → Tag Tools → Tag from MusicBrainz…**, the track-list context menu and
the toolbar button all open the same window on the current selection. It reads
the release behind the first selected track's album: artist credit, date,
country, status, type, label and catalogue number, barcode, the Discogs page
when the release or its release group links one, script/language, and every
medium's tracks with their number, title, length and artist credit. The
Discogs link is MusicBrainz's URL relationship; a master page usually lives on
the release group. Either way it is the value Picard stores as `discogs_url`.

Under the title, **Open in MusicBrainz** links the album's release, its release
group and its album artist straight to musicbrainz.org. Those three links are
also built from the album and artist rows when the album has no release ID, so
they are there even without a lookup.

**Releases in this release group** lists every release of the loaded release's
group — title, date, country and track count, oldest first — with the loaded one
marked `✓` and a **use this** link on the rest, both flush right. The release
status is not repeated there; the release block above already names it.
MediaMonkey often matches the group's best-known release; **use this** loads
another pressing in place
and the release block, the field comparison, the track table and **Apply** all
follow it. A group longer than five releases lists the first five and then a
**Show all N releases** link, because a group can run to dozens of rows and the
card is the first thing in the window; the link opens the rest, **Show fewer**
closes them again, and loading another release starts collapsed. Picking writes nothing: the album's `Albums.MBGID` still changes only
through **Save ID**, and the card is drawn only when the group has more than one
release. One `release?release-group={id}&inc=media` request supplies the list,
cached by group ID, and the plan does not wait for it.

Below the release block, **Album release ID** holds the album's `Albums.MBGID`
— the value the whole lookup is keyed on. Correct it there when the album points
at the wrong release: **Save ID** checks the value is a MusicBrainz UUID, writes
only that column, and reloads the window with the release behind the new ID. It
asks nothing first — the field exists to be saved, and the line under it reports
what was written (or why it was not). The field shows the release currently loaded, so after picking one
from the group it holds the picked ID; **Save ID** compares it with the album
row, so pressing it writes the new ID instead of reporting it as already set. An empty field clears the ID, and the window falls back to the
no-release-ID state with **Search MusicBrainz**. Like any library-side write,
MediaMonkey's own lookup can overwrite it later.

While anything is being read or written — the lookup **Save ID** starts, the
reload that follows it and **Apply**'s write — the window shows that it is busy:
a small ring turns beside the header sentence, **Save ID** is greyed, and the
pointer becomes the system's progress cursor. The ring is counted rather than
flagged, because saving an ID, the reload behind it and Apply's write can
overlap, so it stays up until the last of them has finished. It is built by the
script with its size, border and colour pinned inline, so it turns under
MediaMonkey's skin even when the host is still serving an older copy of the
dialog page.

The footer of the window shows the add-on version — `Loves MBz 0.6.1` for this
release, with a test build's channel appended — so you can tell which build is
running before trusting a screenshot or a report from an older one. The build
time follows it. The stamp reads first on the left; the sentence saying what
**Apply** would write sits beside it, and the two buttons close the row on the
right.

Every tab is padded by `1rem` on all four sides, so its cards and tables never
touch the tab strip, the window's edges or the footer.

Below that, **Fields to write** lists only the fields whose MusicBrainz value
differs from the library, one row and one checkbox each, with the current value,
the fetched value and `changes / total`. A value that differs per track reads
**per track** instead of listing every value. Everything starts ticked; untick
anything you want to keep, then press **Apply**. Nothing is written before that
click.

Beside **Apply**, the footer states exactly what that click writes — for example
`Will write 9 field changes on 5 tracks · 2 tag edits` — and it updates as you
tick fields, type a tag value or clear one. A field that differs on four tracks
counts as four field changes. With nothing staged the line reads
`Nothing to apply yet — tick a field or edit a tag.`

**Selected tracks** lists the tracks you selected, each with the release row it
matched — disc/track, library title and artist, release title and artist, and
length — and how many field changes it has. A track with no counterpart says
**no match** and is skipped. Only your selection is listed: the window does not
preview the rest of the release.

The window works on **one album at a time**. A selection that spans more than
one album ID does not open until you confirm a prompt that names the albums (and
the release ID when they share one); then the first album's release is used and
every selected track is matched by disc and track number. This matters for
multi-disc releases too: MediaMonkey gives each disc its own album row.

**Previous** and **Next**, in the header beside **Retry**, walk the list the
selected track is in — the main tracklist, not the album — exactly as the stock
Properties dialog's buttons do. They appear only for a single selected library
track. The list is asked of the main window, because a dialog's own `uitools`
knows only the dialog's DOM:
`app.dialogs.getMainWindow().getValue('uitools').getTracklist()`, the same
source the stock dialog receives as its `allTracks` parameter. A step moves the
library's selection with the list's own `modifyAsync` — `focusedIndex`,
`clearSelection()`, `setSelected()` — so the view highlights the neighbour and
the window follows it. Now Playing hands out a temporary copy of its list; the
step moves the parent list, which is the one that owns the selection.

rc1 read the album instead, with `app.db.getTracklist(… ORDER BY CDNumber,
TrackNumber, ID)`: `CDNumber` is not a column of `Songs`, and MediaMonkey raised
*no such column: CDNumber* as soon as one track was selected. No album is read
now.

A step is a **load, not a write**: the new track gets its own comparison and its
own ticks, exactly as if the window had been opened on it, and nothing is
written until Apply.

| Written to | Fields |
|---|---|
| Native track tags | title, artist, composer, lyricist, ISRC, disc number |
| Native album-level tags | album artist and artist as `; `-separated names, date, original date, all labels joined into `publisher` |
| Extended tags, album-wide | `MUSICBRAINZ_ALBUMID`, `MUSICBRAINZ_RELEASEGROUPID`, `MUSICBRAINZ_ALBUMARTISTID`, `ALBUMARTISTS`, `BARCODE`, `RELEASESTATUS`, `RELEASETYPE`, `RELEASECOUNTRY`, `CATALOGNUMBER`, `originaldate`, `discogs_url` |
| Extended tags, per track | `MUSICBRAINZ_TRACKID`, `MUSICBRAINZ_RELEASETRACKID`, `MUSICBRAINZ_ARTISTID`, `ARTISTS`, `WRITER`, `PRODUCER`, `REMIXER` |

Release status, type and country are matched across Picard's format-specific
names: `RELEASECOUNTRY` / `MusicBrainz Album Release Country`, `RELEASESTATUS`
/ `MusicBrainz Album Status`, and `RELEASETYPE` / `MusicBrainz Album Type`. The
window updates the spelling the track already has and collapses duplicates
instead of adding a second copy.

Composer and lyricist are native MediaMonkey fields; they come from the work
linked to each recording. A work with only generic writer relationships fills
Composer from those writers and also exposes them as the `WRITER` extended tag.
Producer and remixer are extended tags because MediaMonkey has no native
columns for them; they come from the release and recording relationships. All
of these are multivalues: names are deduplicated and joined with `; `.

Library tracks are matched to the release by disc and track number, never by
title. A library track with no counterpart in the release is left alone, and a
release track with no library counterpart is counted, so a partial match cannot
write the wrong title onto a track. Extended tags are merged into each track's
existing `Songs.ExtendedTags`: a tag already stored under another file-format
name is replaced in place, unrelated tags survive, and a field MusicBrainz has
no value for is not offered, so nothing is cleared. `discogs_url` stays a plain
extended tag, so it appears in MediaMonkey's **Custom** tab.

**Apply** writes the ticked fields track by track: that track's native fields,
then one read and one merged write of its `ExtendedTags` (the fill and any tag
changes together), then `commitAsync()`. A failing track is reported and the
rest still commit; the status line reads `Updated 12 of 15 tracks. Skipped 3
(no matching disc and track number). 0 failed.` While it runs it counts
`Writing 7 of 15…`, and when tracks do fail the report names each one with its
error. Every step — reading the extended tags, writing them, and the commit —
has a 30-second deadline, so one stuck track is reported instead of leaving the
window on **Writing…** with the rest of the selection unwritten. Both Apply
buttons are plain `.button` divs, built like **Retry**, and both carry
`data-default` — the host's own mark for a primary button, which the skin draws
in its highlight colour. Primary is a colour, never a size: the host's
`Buttons` control drew these at its dialog-button size, about twice a normal
button, and no inline pin brought that back, so the control is gone and the
box is the one every other button in the window uses. Apply is greyed out until
the release comparison has produced a plan, with a tooltip saying why. **Apply and close**
runs the same write and then closes the window through the host's
`closeWindow` — but only when no track failed, because a failure is a report to
read, not a window to close over. While it runs, the field checkboxes, tag values, **Add** row,
**Save ID**, the library suggestions and the disagreement strip's buttons are
locked, so an edit cannot
be typed into a write that has already read its inputs. The window
then re-reads the
library and lists whatever is still different. Applying never writes the
album's `MBGID`/`MBRGGID` or the artist rows: the release ID is the lookup key,
so a fill cannot overwrite it. The one library write in the window is the
**Album release ID** field, which touches `Albums.MBGID` only when you press
**Save ID**. In Party Mode the window still shows the release and the tags, but
the fields, **Apply** and the ID field are hidden.

The lookup is by release ID only. The album must already carry `Albums.MBGID`
(set it in the window's **Album release ID** field or in the IDs dialog, or let
MediaMonkey match the release); when that is
empty or `0` the window says so and **no request is made**. It also offers
**Search MusicBrainz**, which opens the website release search with
`release:"Album" AND artist:"Artist"`; the add-on does not choose a release or
write an ID from that search. There is no API search by artist or album name,
no AcoustID and no disc-ID lookup, so the add-on cannot pick the wrong release.
No API key is needed: the add-on identifies itself with a `User-Agent` and
keeps requests at least 1.1 s apart. A busy server (`503`/`429`) is retried
twice with a growing delay, and a request that never answers is retried once
the same way: the service sometimes sits silent through a whole timeout and
answers on the next try, so a silence takes the busy path rather than failing
the lookup on the first one. The first attempt waits 8 s and the retry the full
20 s — a request that has said nothing by eight seconds is usually not going to,
and one that is merely slow still gets its chance — so a dead server costs
about half a minute. The optional release-group lookup that exists for
`discogs_url` makes one attempt only: an outage must not be paid twice for a
field nobody is waiting for. While that retry waits, the window's summary says
*MusicBrainz did not answer; trying again…* (or *…is busy; trying again…*), and
the line it replaced is put back when the retry lands or the queue gives up — a
retry never leaves the window looking hung.

**Test MusicBrainz.** The window's top row carries a probe beside **Retry**:
three requests to one artist, spaced by the queue, each with the 8-second
patience and never retried — a probe that retried would measure its own retry.
A 404 counts as an answer, because the question is whether the service replies,
not whether it knows that ID. The verdict lands on the footer line: *answering:
3 of 3, 0.2–0.4 s*, *answering slowly*, *up but busy: 1 of 3 answered, and 2
said busy*, *did not answer: 0 of 3 answered, and 3 stayed silent*, or, when
connections fail, one of two: *not answering the add-on, not this computer*, and
*could not be reached* — the site, this computer's DNS, or a proxy, without
naming which. Slow means a median over 2 s. Nothing is written and the loaded album is
untouched: the probe exists so a release that failed can be told from a service
that is down before a reader spends another half-minute on **Retry**.

A request that fails without an HTTP status (`status 0`, what the reader sees as
"failed to connect") says only that no answer came back. The site refusing, a
broken resolver, a dropping proxy and the browser refusing the call all look
identical, and no XHR field separates them — so the sentence must not either.
When nothing at all reached MusicBrainz the probe makes one more request to the
CAA API, `https://coverartarchive.org/release/<all-zero MBID>` (run by the same
people): an answer there means their end is refusing the add-on, and no answer
there means the trip is. Any status counts, including the constant 404 the
all-zero ID earns, and so does a timeout — that means a connection was opened
and held. Only `network` leaves it in doubt.

The endpoint matters as much as the host. The site's front pages,
`https://coverartarchive.org/` and `https://musicbrainz.org/`, send no
`Access-Control-Allow-Origin`, so a call from the dialog's own origin would be
blocked by Chromium and reported as `status 0` — the exact symptom the control
exists to rule out. The CAA API sends `*` (measured on a 404). That control is
asked once, only in this case. The parsed release is
cached by ID for the session, so opening the same album again does not call the
API. When the lookup
still fails, the window says why. **Retry** sits beside the summary at all
times — not only after a failure — and repeats the lookup in place, so the tag
edits and every other value in the window stay; it then re-reads the release
group's list with the same button, which is why the card carries no second one
and points at this. When the release ID points at a release MusicBrainz does
not have, the message says to check the ID: retrying cannot help there.

A release that is loaded — at open, from a saved or pasted ID, from the group
picker, or by **Retry** — brings the first tab, **ID and changes**, to the
front, so the release and its tracks are what the reader sees; the field table
is one tab away, in **Fields to write**. The host's
`Tabs` control is moved with `selectedIndex`; the window's own bar calls
`showTab('changes')`.

### The field set and the three tabs

The window is three tabs over the one scrolling column the guard pins, and none
draws a card: one card per tab needs no card around it, so the tab title is the
heading.

- **ID and changes** holds the release group with its release ID field, the
  release and **Selected tracks**. **Fields to write** holds the one field
  table: the fields in `NATIVE_FIELDS` and
  `TAG_FIELDS` that the configuration page leaves on, each with its scope, the
  native column or Picard tag name it is written as, the library's value, the
  release's, and how many tracks it would change. The page decides which rows
  exist at all: a field turned off there has no row. The table is the catalogue,
  not the plan — a field whose value already matches is still listed, and the
  plan, which holds only the fields that **differ**, adds the tick. A row
  without a tick is a row with nothing to write, and says which of the two
  reasons it is: the plan does not carry it, so either the value matches or the
  release supplied nothing, and `mbzApply.suppliedFields(release)` — the release
  before any comparison — tells them apart. The album's title is a row like the
  album artist: `albumTitle` writes MediaMonkey's own **Album** field (`album`,
  the `Songs.Album` column that groups the `Albums` row), so it is keyed apart
  from `title`, the track's title, and the two rows never share a value.
- **Tags vs. Library** is the window's last tab (0.7.2; third on the strip
  until 0.9.0 put **Cover art** there). What is left of the
  old third tab is the disagreement strip, and it holds a panel of its own,
  after **Fields to write** and the cover tab. The tab title says what
  the rows are — the library's ID against the tag's — so there is no lead-in
  sentence: a row is the sentence, taking the tab's width and printing both IDs
  whole — a shortened ID cannot be checked against the field — with **Update
  library** under it at the tab's left edge, and anything that cannot be done
  there (a selection over several rows, the two releases' track counts) reads
  under the button. A tab is always on the strip, so it never hides itself:
  with nothing to reconcile it says the tags and the library agree, or that the
  tags could not be read. `ensureTabs()` calls `ensureDivergePanel()`, which
  builds the panel for a page that predates it, moves the strip and its line out
  of the old `divergeCard`, and drops that card, because the host keeps the page
  it loaded at start-up; the `panelTags` an installed page still carries is
  dropped the same way. The strip writes the tag's ID onto the album or artist
  row and nothing else — **Use library ID** went with the tag rows — and
  **Update library** writes on one press, without the confirmation it used to
  ask: the ID came from the release the window read, so the press is the
  confirmation. The tab carries the line: an artist's row can take seconds, so
  the ring turns beside *Updating the library…* while the write runs, the
  buttons wait for it, and the result — or the failure — stays there until the
  next load clears it. The line under the album release ID field belongs to
  **Save ID**.
- **The saved set** is one setting, `lovesMBzFieldSet`, written as JSON text,
  `{"version":1,"keys":[...]}`. `mbzApply.readFieldSet()` and
  `mbzApply.writeFieldSet()` are its only reader and writer. The text, not the
  object, is the shape: MediaMonkey's persistent store keeps an object written
  with `app.setValue` — it is in `persistent.json` — but `app.getValue` hands
  back only scalars and answers `undefined` for that object, so rc3's page read
  no set at all and drew the whole catalogue ticked on every open. The object
  shape earlier builds stored is still read where a host does hand it back, and
  text that will not parse is no set. The next OK in the configuration page
  rewrites the key as text. A missing setting,
  another version, or a key this build does not declare all fall back to the
  whole catalogue, so installing the build changes nothing until the set is
  edited. An empty list is a real answer: the window offers no field, and the
  footer says where to turn one on instead of asking for a tick that has
  nowhere to go.
- **Two levels, one table.** The saved set decides which rows the table offers.
  A tick on an offered row decides what *this* Apply writes, is created ticked by
  `renderFields()` and never touches the setting: the window has no **Save as
  default** or **Reset to saved**, and the configuration page is the only writer
  of `lovesMBzFieldSet`. Neither path writes a tag: `applySelectionAsync` is
  still the only writer.
- **The strip is the host's `Tabs` control.** `addTab(title, panel)` takes any
  content panel — the `load(track, dialog)` model belongs to the properties
  dialog's own tab list, not to the control — so the window hands it the two
  panels it already has, and the host draws the strip, the selection and the
  keyboard behaviour. The one scrolling column stays the only one, and the
  column is measured again for the panel that is shown. A host without the
  control gets the window's own `.mbzButton` bar instead, with `showTab` as its
  switch, so no panel is ever unreachable. The
  field table is not in the page at all: `panelTagSet` is a mount point and
  `buildFieldSetPanel()` draws the note and its one table into it, so a page
  installed before the tab gets the same panel and there is no second copy to
  drift from the first. The cards that are left — the release group, the
  release and **Selected tracks** — live in the first panel. A page that still carries the old **Fields to write**
  card has it dropped by `ensureTabs()`, so the table exists once. The tab bar and the first panel are built by
  `ensureTabs()` only when the page has neither, like the group card. Why not
  the host's `Tabs` control is recorded in ROADMAP's 0.7.1.
- **The configuration page.** `info.json` names `config.js`, so MediaMonkey
  gives the add-on a panel under **Tools → Addons**, opened once after install.
  `window.configInfo.load` draws two switches of its own — **Show Tag from
  MusicBrainz on the MediaMonkey toolbar**, on unless `lovesMBzToolbarButton`
  is `false`, and **Show the MusicBrainz release page of the first selected
  track on the MediaMonkey toolbar**, off unless `lovesMBzReleaseLinkButton` is
  `true`, both read by `init.js` when it adds the buttons — and a checkbox per
  field in two groups — album fields and track fields, each labelled with the
  native column or Picard tag it is written as and marked `MediaMonkey field`
  or `extended tag` — ticked from the saved set; `save` writes both switches and
  the ticked keys. The
  page cannot load `mbzApply`: MediaMonkey evaluates it from
  `dialogs/dlgAddonConfig.js`, where `localRequirejs` resolves against
  MediaMonkey's own scripts, so `localRequirejs('mbzApply')` asked for
  `//mediamonkey5/mbzApply.js` and raised the host's exception dialog before the
  page existed — rc1's crash. The page now calls no loader at all. It carries no
  field list: `tools/build-mmip.js` writes `fieldCatalogue()` into the page's
  `data-fields` when it builds — into the source page as well as the packed one,
  like `BUILD_TIME` — so the engine's tables are the only description of the
  fields and there is no second list to keep. The guard reads that list back and
  compares it with `fieldCatalogue()` entry by entry, so a stale page fails the
  build; the one rule the page keeps, which keys a stored set offers, is held to
  `readFieldSet()` for every stored shape, and where the engine is on that
  window the page asks it instead. `config.html` holds the note, the generated
  list and the mount point; the page draws the rows with the host's checkbox
  control, or a plain checkbox if the host will not make one. The page is settings only — no track, tag or native value is read or
  staged, and the host's OK writes `lovesMBzFieldSet`,
  `lovesMBzToolbarButton` and `lovesMBzReleaseLinkButton`, never a file — so the one write path is untouched. It is the single exception to *nothing runs inside
  MediaMonkey's dialogs*, stated in `AGENTS.md`. Writing each tick instead of
  staging would not narrow that — the page would still run in the host's dialog
  — and it would make Cancel claim to undo work it had already saved.

  The Addons panel is not the dialog: it carries the host's `Checkbox`, but not
  its `Dropdown`, and a control it will not make costs that control its skin,
  not the page its list. The checkbox is asked for inside one guarded helper
  with a plain one behind it; the destination is the page's own dropdown, a
  value line with a chevron and a list of the choices under it, because a
  native select's list is drawn by the browser — white panel, blue row, nothing
  a stylesheet can reach. The name is the page's own text field, and the rows
  are divs rather than a table, because rc2 and rc3 lost the whole group on the
  host's controls and table. The group has its own container, so a group that
  fails names the failure, and what the host refused, in its own place and
  leaves the field list above it alone. The page's field and list carry the
  skin's own text colour, one rule under the value line and a bordered panel for
  the list, because the panel paints a bare control white. A
  list that cannot be read or drawn at all still says so on the panel, and
  `save` writes only the two toolbar switches before returning, because an empty
  list is a real answer and must never be produced by a failure. The guards
  cover all of it.

### The toolbar button

The Tag from MusicBrainz action is a normal MediaMonkey action: it carries the
tag glyph (`lovesMBzTag`) from the icon set, a tooltip, and is greyed out when
nothing is selected. The add-on
places a button for it in the right-hand toolbar strip, beside MediaMonkey's own
tool buttons, when MediaMonkey starts: it is added with
`uitools.addToolButton('righttoolbuttons', …)`, the same call the host uses, so
it behaves like a built-in button and survives layout changes. The
configuration page can turn the button off (`lovesMBzToolbarButton`); only a
stored `false` hides it, so a missing or unreadable value leaves it where a
fresh install puts it. The button is added at start-up, so the switch takes
effect the next time MediaMonkey starts; the action itself stays in **Edit →
Tag Tools** and under **Options → Layout → Toolbar** either way.

A second button is optional: the MusicBrainz page of the release behind the
first selected track. It is added by the same call, with the icon
`lovesMBzRelease`, and only when `lovesMBzReleaseLinkButton` is a stored `true`
— read at start-up like the first setting, off otherwise, so an install never
grows an icon it did not ask for. It is a link, not an action: no menu entry, no
hotkey and no window. It takes the album id of the first selected track
(`firstSelected`, then `getAllValues('idalbum')`, then a read lock — MediaMonkey
2024 refuses a shared property read outside one), reads `releaseIdForAlbum` from
the column cache and calls `uitools.openWeb` on `musicBrainzUrl('release', …)`.
Nothing is fetched and nothing is written; with no id it says so on the status
line rather than opening the site's search, which would be a guess.

The button draws `lovesMBzTag`; the three **Edit → Tag Tools** entries draw
`lovesMBzIDs` (the ID bars), `lovesMBzRelease` (the link arrow, which is also
the optional button's glyph) and `lovesMBzTag`, so a button and the menu entry
that run the same action look the same. `skin/icon/lovesMBz.svg` stays the
stock glyph — the window, the configuration page and the add-on as a whole. All
four take the skin's colour through the `textColor` class, and their viewBoxes
are cropped to the glyph so they fill a square tool button at one size.

The action is also listed under **Options → Layout → Toolbar** and can be given
a hotkey there. A `toolbarItems` entry left by a 0.5.0 test build — which put
the button on the custom toolbar, on a row of its own — is removed on the next
start. The button also works when MediaMonkey has just started and tracks are
already selected: if the host has no "last focused" track list yet, the window
finds the selection in the main panel.

### Setting an ID

Click a row in the table to open the editor at the bottom of the dialog. It
shows which album and which artist that row writes to, and how many library
tracks each of them covers:

```
Album "Kind of Blue" — 5 tracks    •    Artist "Miles Davis" — 214 tracks
```

Then edit the field you want:

| Field | Writes to | Affects |
|---|---|---|
| Release ID | `Albums.MBGID` | every track on that album |
| Release group ID | `Albums.MBRGGID` | every track on that album |
| Artist ID | `Artists.MBGID` | every track by that artist |

**Save changes** applies only the fields you changed. Before anything is
written, a confirmation dialog repeats the album or artist, the track count it
covers, and the old and new value. **Clear these IDs** empties the three fields
— that is the album's two IDs and the ID of the artist currently chosen in the
dropdown, not every artist of a collaboration — and goes through the same
confirmation, so it is not a one-click delete.

Values must be MusicBrainz UUIDs (`8d1a1d1e-1c1a-4d1e-9c1a-1d1e1c1a4d1e`). The
bare 32-character hex form is accepted and stored in the dashed lower-case form.
Any other input is rejected before a query runs. An empty field clears the ID.

The editor is hidden when MediaMonkey is in Party Mode, where it refuses edits
elsewhere too; the table and **Copy table** keep working.

Edits here do not touch your files or tags, and they do not run a MusicBrainz
lookup — you are supplying the identifier yourself. MediaMonkey's own lookup
can overwrite it the next time it re-matches that release or artist, which is
also why the confirmation says so.

### The files' MusicBrainz tags in the window

The window reads the selection's `Songs.ExtendedTags` JSON (and, outside the
library, each file's own tags), but it no longer draws a list of them: 0.7.2
removed the extended-tag editor, because every one of those tags comes from the
release the window reads, so writing them by hand was a second path to the same
values. `applyTagEdits` and the `tagEdits` argument of `applySelectionAsync`
stay in the engine — the window simply passes none.

What the read is for, in order:

- **The lookup fallback.** An album row with no `Albums.MBGID` is looked up with
  the selection's `MUSICBRAINZ_ALBUMID` tag instead of being refused.
- **The reconciliation strip**, described below.
- **The links row**: the release, release-group and artist IDs, from the loaded
  release or, before one is loaded, from the rows and the tags.

Tag names are matched across file formats, so `MUSICBRAINZ_TRACKID`
(FLAC/Vorbis) and `MusicBrainz Track Id` (ID3 TXXX) are the same tag. A value
holding several IDs (`;`, `,`, `/` or whitespace separated) is compared only when
it holds exactly one: several artist IDs in one value say nothing about which
row the artist is.

### When the tag and the library disagree

The release, release-group and artist IDs exist twice: in the file's extended
tags and on the `Albums` or `Artists` row. When a single track's tag and its
library row hold different values, the **Tags vs. Library** tab says so:

```
Tags vs. Library
Release ID — library 3f6a1c2e…, tag 9b7e2d41…        [Update library]
```

- **Update library** writes the tag's value onto the album or artist row. It does
  not ask: the ID is the one the window read from the release those tags name,
  so the press is the confirmation, and the line under the release ID field
  reports the result. The tag keeps its value; MediaMonkey's own MusicBrainz
  lookup can overwrite that library value later.
- There is no reverse button. Writing the release's own tags is what **Apply**
  does, so the strip only ever pushes an ID into the library.

The strip works for a selection as well. The tag side is the value the selected
tracks share; the library side is what their own album and artist rows hold, and
it is compared only when those rows agree — a selection spread over albums with
different IDs has no single library value to compare, so it stays quiet.
**Update library** is offered only when the selection resolves to one album or
one artist; when it would touch several rows the strip says so instead of
copying one release ID onto unrelated albums.

The artist comparison needs exactly one artist row per selected track — a
featured or multi-artist credit has no unambiguous row and is left alone — and a
tag holding several IDs at once is not compared either. In Party Mode the strip
still reports the disagreement but shows no buttons.

## How it works

- **Columns** — `controls/trackListView_add.js` adds three field definitions to
  `uitools.tracklistFieldDefs` and a `MusicBrainz IDs` group to
  `uitools.tracklistFieldGroups`. Cells are rendered synchronously from the
  lookup tables below.
- **Lookup tables** — `mbzMbgid.js` preloads the album and artist IDs with
  paged SQL (`WHERE ID > lastId ORDER BY ID LIMIT 2000`), yielding between pages
  so a large library does not freeze the UI:

  ```sql
  SELECT ID, MBGID, MBRGGID FROM Albums WHERE ... ORDER BY ID LIMIT 2000
  ```

  and one row per song for artists:

  ```sql
  SELECT s.ID, group_concat(DISTINCT a.MBGID)
  FROM Songs s
  JOIN ArtistsSongs asg ON asg.IDSong = s.ID AND asg.PersonType = 1
  JOIN Artists a ON a.ID = asg.IDArtist
  WHERE a.MBGID IS NOT NULL AND a.MBGID <> '' AND a.MBGID <> '0'
  GROUP BY s.ID
  ```

- **Tag from MusicBrainz** — `dialogs/dlgMBzTag.js` asks `mbzFetch.js` for the
  release behind the scope's first album. `releaseIdForAlbumAsync` reads
  `SELECT MBGID FROM Albums WHERE ID = ?` and returns `''` without any HTTP
  request when the album has no ID; `previewAsync` then falls back to the
  release ID the selection's own tags carry, which the window passes as its
  second argument — read from the tags the **MusicBrainz tags** tab already
  loaded, so no file is read twice — and marks the result `fromTag`, while an ID
  on the album row always wins. Neither path writes anything: the window is a
  lookup here, and **Save ID** or **Update library** is what reaches the row.
  Only when the row and the tags both carry none is the lookup dropped.
  `fetchReleaseAsync` validates the UUID,
  serializes lookups through a queue (at least 1.1 s apart), sends a
  `User-Agent`, retries `503`/`429` with backoff, stops once the dialog has
  closed, and caches the parsed release by ID — in the window, and then in a
  cache that `init.js` puts on the main window (`window.lovesMBzFetchCache`,
  read here through `app.dialogs.getMainWindow().getValue`), the only object two
  dialog windows share. A dialog cannot install a value on the main window, so
  the container is created by the main window's script and filled in place. That
  shared copy is what makes reopening the window free: an entry is valid for **30
  minutes** and for the life of the MediaMonkey process, the store keeps at most
  8 releases and 4 group listings (oldest out), an expired entry is dropped on
  read, and a store written by another build is emptied instead of trusted. A
  build installed without restarting MediaMonkey has no container yet, so its
  windows cache separately until the restart — the same rule as the dialog
  page — and the window reports that once in the diagnostic log (`ODS`), so the
  sharing cannot look like it is working when it is not. `recording-level-rels`,
  `work-rels`, `work-level-rels` and `artist-rels` are part of the lookup, so
  work composers and lyricists and release/recording producers and remixers are
  available; `url-rels` supplies the release's Discogs page. When the release
  has none, `fetchReleaseAsync` makes one `release-group/{id}?inc=url-rels`
  follow-up for the group's Discogs master page and attaches it to the cached
  release; `discogsUrls` reads both.
- **The release group's other releases** — `fetchReleaseGroupReleasesAsync`
  makes one `release?release-group={id}&inc=media` request through the same
  queue and spacing, caches the parsed list by group ID, and hands it to the
  window's chooser. It browses releases instead of looking the group up: a
  `release-group?inc=releases` response lists the same releases but without
  their media, and the media is where each pressing's track count lives. `releaseGroupReleases` turns that response into rows (date, country, format,
  status, summed track counts, oldest first, ID-less and duplicate releases
  dropped); `releaseFormats` names each distinct medium format once, so a CD
  and a DVD in one box read `CD, DVD`; a chosen release is then loaded with the ordinary
  `fetchReleaseAsync` path, so its tags and matching are the ones already tested.
  The card itself is not only in the page: `ensureGroupCard` builds it in the
  window when the page is older than the script (the host keeps the page it
  loaded at start-up), and a listing that cannot be read leaves the card in
  place with the reason, so an install without a restart still shows the
  section. It is the first card in the column and holds the **Album release ID**
  field: `syncGroupCard` keeps it on screen while it has rows or that field, and
  `relocateAlbumIdRow` moves the row into the card on a page that predates the
  move.
- **Scope** — `mbzApply.resolveTagScope` is the only place that decides what the
  window works on: the selected tracks, their album IDs, each album's release
  ID, and whether the selection spans more than one album. The action and the
  window both call it, so they cannot disagree. A selection with no album row
  (files browsed from MediaMonkey's Folders node) is scoped by **album name**
  through `albumNameScope`: one name for every selected track, none at all is
  allowed, and a differing name refuses the window. That scope reports
  `tagOnly`, its release ID comes from the files' `MUSICBRAINZ_ALBUMID` tag,
  `loadFileTagsAsync` reads their tags from the tracks themselves, and the ID
  field's **Load** loads a release instead of writing an album row.
- **The plan** — `mbzApply.buildSelectionPlanAsync` calls `buildPendingAsync`
  per track, matching by disc and track number and reading the selection's
  `ExtendedTags` in one database query, so the library's current value is
  reported beside the fetched one. `aggregateFields` turns the per-track work
  into one row per field, collapsing values that differ per track.
- **Writing** — `mbzApply.applySelectionAsync` is the only write path. Per
  track: the ticked native fields (dates as `YYYYMMDD`, disc numbers as
  numbers, `discNumberInt` rather than the string property), then one read
  and one merged `ExtendedTags` write (`mergeTags` for the fill,
  `applyTagEdits` for the caller's tag edits), then `track.commitAsync()`. A failing
  track is collected and the rest still commit; at the end
  `app.db.clearCache()` and `uitools.refreshView()` run.
- **Tag positions** — `mergeTags` replaces a tag in place by normalized name,
  keeping the raw title the file already uses, and collapses duplicate aliases.
  `applyTagEdits` addresses a stored title and occurrence, removes a tag when
  the value is cleared, and never adds a second entry with the same name. The
  window passes no edits in 0.7.2 — it has no tag editor — so only the engine's
  own tests exercise that path now.
- **Library writes** — `setAlbumGuidAsync` / `setArtistGuidAsync` in
  `mbzMbgid.js` run one validated `UPDATE` against `Albums` or `Artists`, then
  `app.db.clearCache()` and `uitools.refreshView()` so MediaMonkey does not keep
  serving old values. An album write updates the in-memory tables directly; an
  artist write rebuilds them, because the artist column is keyed by song. The
  window's disagreement strip uses these; nothing else in the window writes
  those columns.
- **Toolbar** — `init.js` adds the button to `righttoolbuttons` with
  `uitools.addToolButton`, the call MediaMonkey uses for its own tool buttons,
  so it sits with the other icons on the right instead of on the custom toolbar.
  A stale `lovesMBzTag` entry in `toolbarItems` from the 0.5.0 test builds is
  removed on start-up.
- **Lifecycle** — the dialog uses `window.localPromise` / `window.localListen`,
  long loops check `window._cleanUpCalled`, and the cache is only built in the
  main window (`init.js`). A host event is heard on the control's **container
  element** (`UI.tabsHost`), never on the control object: `app.listen` on a
  control unlistens through the control's own `removeEventListener`, and the
  container is then asked to drop a listener it never had — MediaMonkey reports
  "listen was not called on this object" as the window closes. The page
  outlives an open, so the `selected` handler is kept on `window` and
  registered once, and `buildHostTabs()` adopts a `tabsHost` left by the
  previous open instead of building a second `Tabs` control in the same page. The add-on stores no settings of its own. Every
  promise the window starts is handled where it is built, through
  `handledInWindow(work, onError)`: a rejection reaching `trackWork` is reported
  by MediaMonkey's promise library as an unhandled exception, because
  `trackWork` adopts the promise through the native `Promise` one microtask
  after the rejection.

### Cover art

`mbzArt.js` owns the Cover Art Archive side: the setting, the archive index, the
size fallback, the folder proposal, the file names and the only cover write
path. `mbzFetch.js` supplies the queue (`enqueueAsync`), the spacing
(`awaitSlotAsync`), the `User-Agent` and the shared cache bags.

- **The gate is the release lookup's own answer.** `gateFor(release, groupId)`
  reads `cover-art-archive` from the release MusicBrainz already returned, so
  asking costs nothing, and returns which archive is asked first: `release` for
  the release's own, `group` for the release group that stands in.
  `artwork: false` drops the release's archive and asks the group alone — a
  group often carries the front a pressing never got — and with no group ID
  there is nothing left to ask. `front: false` is not a gate, because that flag
  is a community choice that can lag the archive, and an unreported release is
  asked about.
- **The index, and the release-group stand-in.** `fetchIndexAsync(releaseId,
  groupId)` asks `https://coverartarchive.org/release/{mbid}/` inside
  `enqueueAsync`, after `awaitSlotAsync`, so the archive takes the same
  one-request-at-a-time slot as MusicBrainz and no call site can bypass it. When
  the release has no approved image — a 404, or an index that lists none — the
  group's archive at `https://coverartarchive.org/release-group/{mbid}/` is
  asked once, and the tab names the release the image came from, which that
  payload carries as `release`. A borrowed index is cached under a `group:`
  key, so a later press still asks the release first, and the two failures — no
  art on either, or a busy or unreachable archive — are reported apart. The
  group ID is `release['release-group'].id` with `state.natives.releaseGroupId`
  behind it. `parseIndex` keeps **approved**
  images only (a pending image is not the cover the community accepted), folds
  the deprecated `small`/`large` aliases into 250/500, and records the original
  URL. `chooseImage` and `downloadSizeAsync` step 250 → 500 → 1200 → original
  when a size is absent, or when its thumbnail 404s — MusicBrainz documents a
  backlog in thumbnail derivation, so a missing file is a step, not an error.
  The parsed index joins `window.lovesMBzFetchCache` under `covers`
  (`CACHE_VERSION` 2, 8 entries, 30 minutes); image bytes never do.
- **The setting.** `lovesMBzCoverArt` is JSON text, because MediaMonkey's
  `getValue` hands back only scalars: `{ version: 1, sizes: { '500': { where,
  name }, … } }`, with `where` one of `off`, `tag`, `folder`, `both`. Defaults
  are 500
  into the tag and the rest off, named `cover-250`, `cover-500`, `cover-1200` and
  `cover-original`. A missing or other-versioned setting falls back to those
  defaults; a stored map is the user's answer, so a size it leaves out is off. A
  name that is not a file name (a separator, a drive letter, `..`) falls back to
  the default. The configuration page keeps the same rule in full — it cannot
  load the add-on's modules — and the cover guard holds the two to the same
  fixtures; the package writes `coverSizes()` into `config.html` as
  `data-covers`, so the page carries no list of its own.
- **The write.** `applyCoverAsync(plan, choices)` downloads each size once per
  call (`utils.web.getURLContentAsync` into `getTempFilePathAsync()`, with our
  `User-Agent`), so no image bytes pass through the dialog's JavaScript. The
  temp name is `typedTempPath`'s: the image's own extension from the URL
  (`.jpg` for the archive's thumbnails), because MediaMonkey writes the tag's
  picture from the file it is handed and a nameless temp file came back as a PNG
  (rc18: 55.8 kB given, 293 kB PNG kept). Every
  download is bounded (`boundedAsync`: 60 s, 180 s for the original), because
  `getURLContentAsync` has no timeout of its own and a stalled transfer left the
  tab on its ring with nothing said (rc15). Into
  the tag: `track.addCoverAsync(file)`, then `move2TagAsync()` when the host's
  global image location put it in the folder, then `commitAsync()`. Into the
  folder: `utils.web.getURLContentAsync(url, { filePath })` straight into
  `joinPath(folder, name)` — no `Cover` is made, so no track's cover list is
  touched and nothing is committed. `saveToFileFolder` was the only other way to
  make a file and it needs a `Cover`, which is a track's list: rc12 wrote those
  bytes into the tag on the commit that followed, rc14 pointed every track at the
  saved file, and the add → save → take-it-back-off round trip stalled the second
  size of a press (rc15). A file of that name already in the folder is kept and
  the image is written beside it, under the next free name the add-on counts
  (`cover_2.jpg`) with `app.filesystem.fileExistsAsync`; the cover tab's
  **Replace a file of that name already in the album folder** tick deletes that
  file first (`deleteFileAsync`), and a file that will not go is refused as
  `file-locked` before anything is downloaded. `both`
  is the two halves of one size, from that one download: every track gets the tag
  copy read from the file in the folder — a format that cannot hold an image
  keeps the folder half and is counted once in `skippedFormat`.
  `canFileStoreImages` false (WAV, some APE) is
  reported as skipped and never written somewhere else. A track with a front
  cover is kept unless `plan.replace`. Two folder sizes that resolve to one file
  name write the first and refuse the second, by name. A size whose picture is
  no bigger than one this press already wrote is that same picture: `measureAsync`
  asks the image the size would use for its pixel size first (`probeSizeAsync`: a
  `Range` request for 16 kB, answered `206` by the archive's storage across its
  redirects, read by `imageDimensions` from PNG's IHDR or JPEG's frame header),
  because the archive has no field for it — it lists a `1200` thumbnail for a
  500 px image and answers that URL with the 500 px bytes, and an older index
  has no `1200` at all, so the size steps up to a 500 px original. `pictures`
  keeps each picture the press wrote, and `repeatedSize` refuses the later one
  (`same-art`) before any of its work: no second download, no second file. A
  probe that cannot say (`null`: a refused range, a host without
  `responseType`, a timeout) leaves the size to be written as before. The
  tag's picture is the host's, not the module's: `addCoverAsync` hands the file
  to MediaMonkey's store and `commitAsync` writes that store into the tag, so
  what the tag holds is what the host kept, and nothing in this API promises it
  is the bytes downloaded. A press therefore measures both for the first track
  it writes — the file it was given (`getFileSizeAsync`), the picture the host
  names (`getSizeInfoAsync` and `pictureType`), and the growth of the track —
  and the report says them in one sentence, so a host that re-encodes an image
  is visible instead of assumed. A track's covers are the host's list, not an
  array: `loadCoverListAsync` answers with a `CoverList`, whose `length` and
  `getValue` are read under its `locked` (`listCovers`), and whose `removeAsync`
  deletes a cover — read as an array it held nothing, so a front cover that was
  already there was never seen (rc20). With `plan.replace` the front covers that
  were there are taken off after the new picture is on, so a replace leaves one
  cover, and what is measured is `addedCoverAsync`'s cover — a front cover that
  was not in the list before the add — with `givenType` (the file's own name)
  letting the report say when the host's copy is another format. **The replace
  tick reads the list again after the add.** The list read before it is stale,
  and a cover taken off through it answered `0` and stayed: the tag kept two
  front covers, and the report measured the picture that was there while
  MediaMonkey's own Artwork tab keeps a JPEG at its own size. So the tick reads
  the track's list once the new picture is on and takes off every front cover
  but this press's — `addedFrom` and `sameCover` name it by object or by the
  key the host gives it — and `addedCoverInfoAsync` carries the number of front
  covers the tag holds (`frontCovers`), which a press that could not take the
  old picture off reports instead of naming a format it cannot vouch for
  (rc22). **The commit is what puts the picture in the tag.** MediaMonkey's own
  Artwork tab adds the image and saves the track — `addCoverAsync`, then
  `commitAsync`, no separate move — and a JPEG added there stays a JPEG at its
  own size. The add-on called `move2TagAsync` before the commit, and on this
  host that move answered a 55.8 kB JPEG with the host's own 293.0 kB PNG. So
  the press commits first, and calls `move2TagAsync` only for a cover the
  commit left outside the tag (`pictureInTag`: storage 0 and no
  `picturePath`), followed by the commit that writes it; `movedIntoTag` says
  which of the two put the picture there, so the report places a format the
  host changed (rc23). **Which call changed it.** A host that re-encodes can do
  it at either call, and only the add's own answer — `coverAddedFactsAsync`,
  read before any commit: `pictureType`, the size `getSizeInfoAsync` names,
  `coverStorage` and `picturePath` — says which. The press keeps that answer
  (`addedType`, `addedBytes`) beside the tag's and the report says either that
  the add had already answered the PNG, or that the add had answered the JPEG
  and the commit is what re-encoded it. The format the host was *given* is the
  image's own, read from the first bytes the size probe already fetches
  (`imageFormat`), because the name a file was written under proves nothing: a
  PNG served for a `.jpg` URL is reported as a PNG (rc24). Failures are collected
  per track and per size, and the window reports them in one line per
  destination. Temp files are deleted on the window's next open, never from the
  close itself — a host call while MediaMonkey tears the page down (`unload`)
  raised *Invalid pointer operation* on the main window at the next library
  action in rc9, so `cleanUpWindow` only lists them and `sweepCoverTemps`
  deletes them once there is a live host to answer. A ring still turning at the
  close stops in its own tick; the file fetched
  for the preview is passed back as `plan.preloaded`, so it is the file the
  write uses.
- **The tab.** `buildCoverPanel` draws the panel in the window from the page's
  mount point, like the field table, so an installed page that predates the tab
  gets the same one. It shows the library's own cover line from the first
  selected track's `loadCoverListAsync()`, the size rows the setting leaves on,
  the folder proposal (`proposeFolder`: most frequent directory, ties in
  selection order, tracks with no path ignored), the replace tick and the
  overwrite tick — each press's answer, never stored. A redraw reads the ticks
  off the rows it is about to replace, because the preview landing redraws the
  tab after a click and a row rebuilt from the archive's own answer wrote a size
  the user had switched off (rc12). Nothing
  in the tab writes the setting.

  The tab's work runs on the engine's own promises and on the host's own `then`.
  `window.localPromise` adopts what it is given through MediaMonkey's promise
  methods, and handing it the archive's `async` result and the first track's
  cover list raised **promise.then1 is not a function** on the tab's first open
  (0.9.0-rc2). The index, the download and the write are read through their own
  `then`; the preview is started rather than returned into the index's chain, so
  no promise of the tab's is adopted by another; and a host that hands back no
  promise leaves the library line empty instead of taking the tab down.

### The release response, field by field

`fetchReleaseAsync` makes one `release/{mbid}` lookup. This table is the audit
of that response: every field it returns, whether the add-on reads it, and where
it could go. **read** means a row in `NATIVE_FIELDS` or `TAG_FIELDS`;
**dropped** means it arrives and nothing reads it; **needs `inc=`** means one
subquery away; **refused** means deliberately not offered, with the reason.

Audited on 2026-11-25 against five real lookups: Daft Punk *Random Access
Memories* (`1f1710cf…`, 13 tracks, digital), Glenn Gould *The Goldberg
Variations* (`fed9286f…`, 32 tracks on vinyl, track numbers like `A1`), Miles
Davis *Kind of Blue* (`e32a3f0b…`, CD with five disc IDs), Karajan/Beethoven 9
(`84462a15…`, conductor and orchestra credits) and The Beatles *Abbey Road*
(`cf754b8b…`, engineers).

#### The release

| Field | JSON path | Destination | State | Seen in a sample |
|---|---|---|---|---|
| Release title | `title` | native Album, `albumTitle` → `album` | read | every sample |
| Artist credit | `artist-credit[]` | native Album artist, `ALBUMARTISTS`, `MUSICBRAINZ_ALBUMARTISTID` | read | Daft Punk; Bach / Glenn Gould |
| Date | `date` | native Date (the year is its first four digits) | read | `2013-05`, `1982`, `2005` |
| Country | `country` | `RELEASECOUNTRY` | read | `KR`, `XE` |
| Every release event | `release-events[]` (area + date) | `RELEASECOUNTRY` as a list | dropped | one area per sample |
| Status, status ID | `status`, `status-id` | `RELEASESTATUS` (status only) | read | Official |
| Packaging, packaging ID | `packaging` | — no Picard tag, no column | refused | Jewel Case, Gatefold Cover |
| Quality | `quality` | — no destination | refused | normal |
| Barcode | `barcode` | `BARCODE` | read | `8803581120707` |
| ASIN | `asin` | `ASIN` | dropped | null in all five; field present |
| Release group ID | `release-group.id` | `MUSICBRAINZ_RELEASEGROUPID` | read | `aa997ea0…` |
| Release type | `release-group.primary-type`, `secondary-types` | `RELEASETYPE` | read | Album + none |
| Release group first date | `release-group.first-release-date` | native Original date, `originaldate` | read | `2013-05-17` |
| Release group title | `release-group.title` | — no Picard tag for it | refused | same as the release in samples |
| Release group comment | `release-group.disambiguation` | — | refused | `1981 recording` |
| Script | `text-representation.script` | — | refused: the contract never offers `SCRIPT` | Latn |
| Language | `text-representation.language` | native Language | dropped, no `inc=` needed | `eng`; null on the vinyl |
| Release comment | `disambiguation` | `comment` (Picard's name) | dropped | empty in all five |
| Cover art availability | `cover-art-archive.front`, `back`, `count` | — a header concern, not a tag | dropped | front true, count 6 |
| Label name | `label-info[].label.name` | native Labels (`publisher`) | read | Columbia, EMI Classics |
| Catalogue number | `label-info[].catalog-number` | `CATALOGNUMBER` | read | `CK 40579` |
| Label MBID | `label-info[].label.id` | `MUSICBRAINZ_LABELID` | dropped | `011d1192…` |
| Label sort name, code, type | `label-info[].label.*` | — no destination | refused | label-code 162 |
| Release relations | `relations[]` | Discogs URL, and the artist relations `PRODUCER` already reads | partly read | discogs, amazon asin, producer, mix, liner notes |
| Genres | `genres[]` | native Genre | needs `genres` | classical, symphony |
| Tags | `tags[]` | — | refused: folksonomy with counts, duplicates the genres | club/dance, dance music |
| Annotation | `annotation` | — | refused: long free text that changes under the user | null |
| Aliases | `aliases[]` | — | refused: releases carry none (the include is accepted) | empty |

#### The medium and the track

| Field | JSON path | Destination | State | Seen in a sample |
|---|---|---|---|---|
| Disc number | `media[].position` | native Disc # (`discNumberInt`) | read | 1 |
| Format | `media[].format` | `media` | dropped | CD, `12" Vinyl` |
| Medium title | `media[].title` | `discsubtitle` | dropped | empty in the samples |
| Disc ID | `media[].discs[].id` | `MUSICBRAINZ_DISCID` | dropped | `4kSYpFmYHKYLhncXgoJSsyaY488-` |
| Track count, offset | `media[].track-count`, `track-offset` | — read-only | refused | — |
| Track number | `tracks[].number` | matching by disc and track | read | `1`; `A1` on vinyl |
| Track position | `tracks[].position` | matching, when the number carries none | read | 1 |
| Track title | `tracks[].title` | native Title | read | The Goldberg Variations: Aria |
| Lengths | `tracks[].length`, `recording.length` | — read-only | refused | 274000 ms |
| Release track MBID | `tracks[].id` | `MUSICBRAINZ_RELEASETRACKID` | read | `80eabf52…` |
| Track artist credit | `tracks[].artist-credit[]` | native Artist, `ARTISTS`, `MUSICBRAINZ_ARTISTID` | read | every sample |

#### The recording, the work and their relations

| Field | JSON path | Destination | State | Seen in a sample |
|---|---|---|---|---|
| Recording MBID | `recording.id` | `MUSICBRAINZ_TRACKID` | read | every sample |
| ISRCs | `recording.isrcs[]` | native ISRC | read, **first only** | Goldberg carries 3 on one track |
| Recording comment | `recording.disambiguation` | `comment` | dropped | empty in the samples |
| Recording first release date | `recording.first-release-date` | — a Picard variable only | refused | `2013-05-17` |
| Video flag | `recording.video` | — no destination | refused | false |
| Recording genres | `recording.genres[]` | native Genre | needs `genres` | classical, romantic classical, symphony |
| Recording tags | `recording.tags[]` | — | refused | same reason as release tags |
| Producer | relation `producer` to artist | `PRODUCER` | read | George Martin; Thomas Bangalter |
| Remixer | relation `remixer` to artist | `REMIXER` | read | — |
| Instrument (performer) | relation `instrument` with `attributes[]` | native Involved people, `performer:instrument` | dropped | keyboard, bass guitar, piano |
| Vocal | relation `vocal` to artist | — no column | dropped | John Lennon, Paul McCartney |
| Performing orchestra | relation `performing orchestra` to artist | — no column | dropped | Wiener Philharmoniker |
| Conductor | relation `conductor` to artist | native Conductor | dropped | Herbert von Karajan, George Martin |
| Engineer | relation `engineer` to artist | `engineer` | dropped | Geoff Emerick, Phil McDonald |
| Mix | relation `mix` to artist | `mixer` | dropped | Kind of Blue, at release level |
| Balance | relation `balance` to artist | — Picard has no tag for it | dropped | Douglas Larter |
| Instrument arranger | relation `instrument arranger` to artist | `arranger` | dropped | George Martin |
| Arranger, DJ-mix | relations `arranger`, `DJ-mix` to artist | `arranger`, `djmixer` | dropped | documented type; not in these five |
| Phonographic copyright | relation `phonographic copyright` | — | refused | — |
| Liner notes | relation `liner notes` to artist | — | refused | Kind of Blue, at release level |
| Recording to recording | relations `mashes up`, `remix`, `edit` | — | refused | one dance track |
| Work ID, title, language, ISWC | `work.id`, `title`, `language`, `languages`, `iswcs` | `MUSICBRAINZ_WORKID`, `WORK`, native Language, `ISWC` | dropped (composer and lyricist are read) | work IDs and `zxx`/`eng` |
| Work relations | `work.relations[]` composer, lyricist, writer, arranger | native Composer, Lyricist, `WRITER`, `arranger` | partly read | Beethoven, Bach |
| Work genres | `work.genres` | — | **not delivered** by a release lookup, even with `genres` | absent in all five |
| Recorded at | relation `recorded at` to place | — no column | dropped | needs `place-rels` |
| Part of a series | release-group relation `part of` to series | — | refused | 18 series on one pop album |
| URL relations | release, group and recording `url-rels` | `discogs_url` only | partly read | official homepage, allmusic, wikidata, streaming |
| Artist sort name, type, country | `artist.*` | — no column | refused | `Beatles, The` |

#### What the audit says

- **One include adds a native field: `genres`.** The release's genres and the
  release group's genres arrive in the same request, because the group is a
  subquery of the release — no second request and no group lookup.
- **The relations the lookup already asks for carry far more than is read.**
  `instrument` (with the instrument in `attributes`), `vocal`, `performing
  orchestra`, `conductor`, `engineer`, `mix`, `balance`, `instrument arranger`
  and `phonographic copyright` were all in the base response. `place-rels` adds
  `recorded at`; `release-group-level-rels` adds the group's `part of` (series)
  and its web links.
- **Work genres are the exception:** they are not in a release response at all.
  A work ID, title, language and ISWC are.
- **Free fields nobody reads:** `asin`, `media[].format`, `media[].title`,
  `media[].discs[].id` (five on one CD), every ISRC after the first (three on
  one track), `release-events`, the label MBID, `recording.first-release-date`,
  the three comment fields, and `cover-art-archive`.
- **Cost:** 275,236 → 301,460 bytes (+10%) for an 11-track classical release
  with every extra include, one request, 0.55 s of server time. The queue's
  1.1 s spacing still dominates the wait.
- **Response shapes worth knowing:** `tracks[].number` is a string that may be
  `A1`; labels live under `label-info`, not `labels`; an absent value is `null`
  or `""`, never missing; relation types are link type names (`instrument`,
  `performing orchestra`, `phonographic copyright`), so matching by type name is
  stable but must be spelled exactly.

### Deliberately not included

- **Album Artist MBGID** — the album artist is a separate relation
  (`ArtistsAlbums`); the artist column is the track's Artist field.
- **Per-track MBIDs in the database** — MediaMonkey has no recording or work
  MBID column on `Songs`; Tag from MusicBrainz edits the per-track values in
  `Songs.ExtendedTags`, not the album/artist rows.
- **Per-track album overrides** — a release ID belongs to the `Albums` row. Two
  tracks of the same album cannot have different release IDs, and the window
  makes that explicit rather than pretending otherwise.
- **Batch editing IDs** — one row at a time, with one confirmation per row, so a
  mistyped ID cannot spread across a multi-select.
- **Works, labels, relationships as database columns** — not stored there.
  Their IDs can appear in `Songs.ExtendedTags` and are shown by Tag from
  MusicBrainz.

## Development install

MediaMonkey loads addons from a folder named after the addon id
(`lovesMBz`), so copy this folder under that name:

| Install for | Folder |
|---|---|
| Current user | `%APPDATA%\MediaMonkey5\Scripts\lovesMBz\` |
| All users | `%ProgramFiles%\MediaMonkey5\Scripts\lovesMBz\` |

The dialog script (`dialogs/dlgMBzTag.js`) is read again each time the window
opens, but its page (`dialogs/dlgMBzTag.html`) is not: MediaMonkey keeps the
page it loaded when the process started, so a change to the markup or CSS only
shows after MediaMonkey is fully restarted. `info.json`, `init.js`,
`actions_add.js` and `controls/trackListView_add.js` are read at startup too and
need the same restart. That is why the window's busy ring and the card gap are
pinned inline in the script as well as in the page.

## Building an `.mmip`

An `.mmip` is a ZIP with `info.json` at its **root** — zip the contents, not the
containing folder, and leave out the repository files.

```bash
node tools/build-mmip.js
```

The script copies the add-on into a temporary folder, writes the build time into
`dialogs/dlgMBzTag.js` (in the copy and in the source), and zips the contents to
`LovesMBz.mmip`, so the window footer reports the build it came from. It uses
`zip` when available and PowerShell's `Compress-Archive` otherwise. Do not zip
by hand: an archive built that way has no build time, and the version alone
cannot tell two builds apart.

The packager runs the save-path regression test first and refuses to build when
it fails. The same guard runs on its own with:

```bash
node tests/tag-path.test.js
```

It guards the 0.5.0 write path: one write path, native fields before the single
merged extended-tags write, one commit per track, per-track failure isolation,
and the 0.4.x invariants (`discNumberInt`, no `SCRIPT`). The contract is in
[AGENTS.md](AGENTS.md).

## Troubleshooting

- **The columns list is empty** — the cache has not loaded yet, or the library
  has no MusicBrainz matches. MediaMonkey only fills these fields when a
  release/artist is matched through its own MusicBrainz lookup.
- **IDs do not change after matching a release** — the columns are fed by a
  cache that rebuilds on MediaMonkey's change events. A match written straight
  into the database (by another tool, or with MediaMonkey closed) still needs a
  restart. The dialog always shows current values.
- **No MusicBrainz IDs group in the column chooser** — `controls/trackListView_add.js`
  failed to load. Check `debug.log` in the MediaMonkey program folder for lines
  starting with `Loves MBz:`.
- **Sorting** — these columns are computed values, not database columns, so
  MediaMonkey's auto-sort has no field to sort on. Use **Copy table** and sort
  in a spreadsheet.
- **An edit did not stick** — MediaMonkey re-matched the release or artist and
  wrote its own ID back. The dialog is not involved after the write; check the
  value again under **Reload**.
- **The editor is missing** — Party Mode is on (the dialog hides editing), or
  the track has no album or artist row in the database.
- **A cleared ID shows blank, not `0`** — clearing writes an empty string.
  Both `''` and `'0'` are treated as "not matched", here and by MediaMonkey.
- **Party mode / read-only views** — Edit → Tag Tools is hidden, same as the
  built-in tag tools; the columns themselves still display.
- **Saving reports "This is not a valid MusicBrainz ID"** — the field holds
  something other than a UUID. Use **Clear these IDs** to remove an ID, or paste
  the ID from a MusicBrainz release/artist page.
- **Only one artist lost its ID** — a track can credit several artists and each
  has its own `Artists` row. Choose the artist in the dropdown before saving or
  clearing; the dropdown appears whenever a row has more than one artist.
- **The MusicBrainz tags table is empty** — the selection has no MusicBrainz
  entries in `Songs.ExtendedTags`; the native album/artist MBIDs are not stored
  there. Use the IDs dialog or the columns for those.
- **A MusicBrainz tag has no link** — its value is not a UUID (the window marks
  it) or the tag has no entity page (album status/type/country/date, disc ID).
  Fix the value from a MusicBrainz page to get a link.
- **An extended-tag edit did not stick** — the file format may not support the
  tag, or Party Mode is on. Check the value after pressing **Apply** again.
- **Apply changed nothing** — every offered field already matched, or no library
  track matched the release by disc and track number. Nothing is matched by
  title.
- **Some tracks were skipped** — their disc/track numbers have no counterpart in
  the release. The window counts them; fix the numbering or apply to the release
  that matches.
- **The window says the album has no release ID** — `Albums.MBGID` is empty or
  `0`. Paste one into **Album release ID** and press **Save ID**, use the IDs
  dialog, or let MediaMonkey match the release. The **Search MusicBrainz** button
  opens a web search by album and artist, but does not choose a release or write
  an ID.
- **The window reports that MusicBrainz is busy** — three requests in a row
  were answered with `503`/`429`. Wait a moment and press **Retry** in the
  window: it repeats the lookup in place, so your tag edits stay.
- **The window says MusicBrainz did not answer** — the request sat silent for
  its 8-second first attempt and for the 20-second retry. Nothing was written;
  press **Retry**, which repeats the lookup in place so your tag edits stay.
  An album read in the last 30 minutes opens without a request at all, so a
  window that already worked keeps working while the service is down. When the
  album release ID points at a release MusicBrainz does not have, the message
  says so; **Retry** is there but cannot help — correct the ID or clear it and
  search.
- **The toolbar button is missing** — it is added to the right-hand strip at
  start-up; check `debug.log` for `Loves MBz: could not add the toolbar button`.
  The action is also listed under **Options → Layout → Toolbar**, so it can be
  placed on the custom toolbar or given a hotkey there.
- **Tag from MusicBrainz does not open** — `dialogs/dlgMBzTag.js` did not load;
  check `debug.log` for lines starting with `Loves MBz:`.

## Layout

```
info.json                          addon manifest (id, version, icon)
init.js                            startup: cache, change events, toolbar button
mbzMbgid.js                        database access, ID lookup tables, writes
mbzFetch.js                        throttled MusicBrainz release lookup
mbzApply.js                        scope, plan and the only tag write path
mbzArt.js                          cover art: setting, archive, the only cover write
actions_add.js                     Edit > Tag Tools and track-list menu actions
controls/trackListView_add.js      the three track-list columns
dialogs/dlgLovesMBz.html           IDs dialog markup
dialogs/dlgLovesMBz.js             IDs dialog: view, copy, edit
dialogs/dlgMBzTag.html             Tag from MusicBrainz markup
dialogs/dlgMBzTag.js               Tag from MusicBrainz: release, fields, tags
loves-mbz.png                      add-on icon (info.json)
skin/icon/lovesMBz.svg             stock glyph: the window and the add-on
skin/icon/lovesMBzIDs.svg          menu: MusicBrainz IDs
skin/icon/lovesMBzTag.svg          menu and toolbar: Tag from MusicBrainz
skin/icon/lovesMBzRelease.svg      menu links and the release toolbar button
docs/lovesmbz-cover.jpg            README cover image (its .psd is ignored)
AGENTS.md                          the write-path contract for future changes
TECHNICAL.md                       this document: usage in detail, internals
UI-ROADMAP.md                      the UI audit and prioritised design plan
tests/tag-path.test.js             regression guard for the write path
```

