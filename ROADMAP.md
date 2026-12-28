# Roadmap

A living list — items get added as we go. **Owner** work needs artwork or an
account; **Agent** work is repo and documentation. UI and UX work is planned
separately in [UI-ROADMAP.md](UI-ROADMAP.md); this file tracks features and
release mechanics.

## 0.3.x — polish and publish

### Owner

- [x] **New icon.** `loves-mbz.png` (115×128, with the `.ai` source beside it)
      is the add-on icon in `info.json` and is packaged in the `.mmip`;
      `skin/icon/lovesMBz.svg` is the 24×24 menu icon and draws with the skin's
      colour so it follows light and dark themes.
- [ ] **README cover.** A wide banner for the top of `README.md`, plus the square
      image for the addons listing. Suggested path `docs/cover.png`; the README
      gets the image tag once the file exists.
- [ ] **Publish on mediamonkey.com.** Submit at
      <https://www.mediamonkey.com/addons/> → Submit Addon → the MediaMonkey 5
      sub-category. Needs a forum account, the title `Loves MBz` (matching
      `info.json`), a description, screenshots, the square image and the release
      `.mmip`. Each later version is **Add New Version** and needs moderator
      approval again.

### Agent

- [x] Badges in `README.md`: latest release, downloads, MediaMonkey version,
      platform.
- [ ] Screenshots section in the README once the cover exists — the three
      columns, the IDs dialog, the Track Properties tab.
- [ ] Keep `info.json`, the README version line and the changelog in step on every
      release; tag `vX.Y.Z`, push, and attach `LovesMBz.mmip` to the release
      (`gh release create` now that `gh` is installed).
- [ ] Optional: a GitHub Actions workflow that builds the `.mmip` and attaches it
      when a `v*` tag is pushed, replacing the manual zip-and-upload step.

## 0.4.0 — metadata from MusicBrainz

The first release that talks to the MusicBrainz web service instead of only
reading IDs the library already holds. **Lookup is by release ID only**: an
album must already carry `Albums.MBGID`. When that is empty there is no
automatic search, no name matching and no request — the album is skipped and
reported as skipped, so the add-on never guesses which release is meant. The
preview offers a manual **Search MusicBrainz** button that opens the website's
release search; the add-on still does not choose a release or write an ID.

0.4.0 "Foundation" is tagged and pushed; the GitHub release carries the
installable `.mmip`.

MusicBrainz needs **no API key** for reads. The rules are a descriptive
`User-Agent` and at most one request per second, and both live in the fetch
module rather than in a user setting. Nothing is ever written to MusicBrainz, so
no account, token or secret is stored.

One `release/{mbid}` lookup with
`inc=artist-credits+labels+recordings+release-groups+media+discids+isrcs+url-rels+recording-level-rels+work-rels+work-level-rels+artist-rels`
supplies a whole album: the MBIDs, artist and album-artist credits, label and
catalogue number, barcode, status, type, country, date, script and language,
plus the track list with recording IDs, release-track IDs and ISRCs. The
relationship includes supply composers and lyricists from each recording's
work, and producers and remixers from the release and recording. If the release
has no Discogs URL, one `release-group/{id}?inc=url-rels` follow-up supplies the
group's Discogs master page. Library songs are matched to the release by disc
and track number, never by title.

### Checklist

- [x] `mbzFetch.js`: serialized queue (requests at least 1.1 s apart), a
      descriptive `User-Agent`, `fmt=json`, backoff on 503, cancellation when
      the dialog closes, and no request at all for an album without `MBGID`.
- [x] Read-only preview: one album per dialog, the fetched values and the full
      track list, nothing written. Albums with no release ID say why instead of
      being queried, and offer a manual MusicBrainz web search.
- [x] Write step: current value against fetched value per field, one checkbox
      per field, nothing written until **Apply**.
- [x] Fill from MusicBrainz in the Track Properties tab: stages the release's
      native fields and extended tags on the open track, with OK as the save
      gate. The dialog's own inputs are not rewritten.
- [x] Fill a multi-track selection: every selected file is matched by disc and
      track number against its own album's release, the chosen fields are
      staged on each track, and MediaMonkey's normal group save commits them
      with OK. The checkbox list is the confirmation; Cancel discards the fill.
- [x] Per-field checkboxes in Fill: only the ticked fields are staged for one
      track or for a multi-track selection, then saved by OK.
- [x] Native tags for what the lookup returns: title, artist and album artist
      as `; `-separated names, date, year, original date, original year, every
      label joined into publisher, ISRC.
- [x] Relational native tags — composer and lyricist from work relations;
      generic writer relations fill Composer when no composer exists. Producer
      and remixer extended tags come from release/recording relations. All are
      multivalues joined with `; `.
- [ ] **Moved to 0.7.0** — other relational native tags (genre, conductor,
      language and the rest) are audited there in one pass, not one include at
      a time.
- [x] Extended tags for values with no column, under Picard's names:
      `MUSICBRAINZ_*` IDs, `BARCODE`, `ARTISTS`, `ALBUMARTISTS`,
      `WRITER`, `PRODUCER`, `REMIXER`, `originaldate`, album type/status/country,
      `CATALOGNUMBER`, and
      `discogs_url` from the release's or release group's Discogs URL
      relationship. `discogs_url`
      is a plain extended tag, so it stays out of the add-on tab and shows in
      MediaMonkey's built-in Custom tab.
- [x] Single-track and preview writes go through `track.commitAsync()`; Fill
      in group Track Properties stages each track's native fields before its
      extended tags and uses the dialog's normal group save. The album and
      artist ID columns are never written, so a fetched ID cannot silently
      overwrite the library value the lookup came from.
- [ ] **Moved to 0.7.0** — the fetched-release cache across dialog openings;
      it currently lives as long as the dialog.

### Not in 0.4.0

- Searching MusicBrainz by artist or album name, AcoustID or disc ID.
- Cover art from the Cover Art Archive.
- Writing anything back to MusicBrainz (that needs OAuth and is out of scope).

## 0.5.0 — Tag from MusicBrainz

One window does all the tagging, and the add-on stops writing inside
MediaMonkey's own dialogs.

The 0.4.x group Fill wrote into MediaMonkey's Track Properties dialog and let
MediaMonkey's group save commit the values. That does not work, and the
reasons are in MediaMonkey's own source (`src/js/dialogs/dlgTrackProperties.js`
in the parent folder):

- In group mode `btnOkPressed` (`:1446`) recomputes `modified` and
  `tagModified` **from the checked `data-control-class="Checkbox"` controls
  only**; flags set by the add-on are thrown away.
- The group save (`:1522`) commits a **proxy** — `app.utils.createTrackGroupData()`
  plus `assignGroupData2ListAsync` — so the only channel to the real tracks is
  what a tab puts on that proxy. The proxy holds one value per field, so
  per-track values (title, composer, disc #, recording ID) cannot be expressed
  at all.
- The Fill's field checkboxes were MediaMonkey checkboxes, so they armed
  `tagModified` and made MediaMonkey **rewrite the tag file of every selected
  track**, including tracks the Fill never matched.
- Each track was flushed as the loop walked it, so an abort left the selection
  half written — the "press OK again and a few more land" symptom.
- `afterCommitCalls` runs in the single-track branch only (`:1500`), so a tab
  has no post-commit hook in group mode.

0.5.0 therefore removes the Track Properties tab and moves the whole job into
the add-on's own window, where the write path is the one that already works:
**stage, then commit, per track, and report what was written.**

### The window

`dlgMBzPreview` becomes `dlgMBzTag` — **Tag from MusicBrainz**. It opens on
the current selection and holds:

1. **Summary line** — release title, artist and release ID for the album.
2. **Warning bar** — only when it has something to say (release and library
   track counts differ, the selection spans more than one album and the user
   insisted, a track was matched by number only).
3. **Track table** — the **selected** tracks with their matched release row
   (disc/track, library title, release title, length, ISRC, recording ID) and
   a "changes" marker. The full release track list is behind a
   *Show all release tracks* toggle, so the default view is the selection and
   not the album.
4. **Fields to write** — one row per field that differs: checkbox, field,
   current value, new value, `changes / total`. Values that differ per track
   read **per track** instead of listing every value.
5. **MusicBrainz tags** — the selection's existing MusicBrainz tags with
   links, an editor, and an add-row. In a multi-selection only the tags every
   selected track shares are listed, each badged with how many tracks carry it;
   per-track tags (recording IDs) stay in the track table.
6. **Apply** and a status line — `Updated 12 of 15 tracks. Skipped 3 (no
   matching disc and track number). 0 failed.`

Nothing is written until **Apply**. Closing the window writes nothing.

### Entry points

The window is reachable three ways, all from the same action:

- **Edit → Tag Tools → Tag from MusicBrainz…**
- the track-list context menu (same menu branch)
- **the toolbar** — a button that opens the window on the current selection.

The toolbar button uses MediaMonkey's own toolbar, so it behaves like every
other toolbar button: the right icon, the right tooltip, and greyed out when
nothing is selected.

- The action stays `hotkeyAble: true` with `icon: 'lovesMBz'` and a title, so
  it appears in **Options → Layout → Toolbar** among the available actions and
  can be given a hotkey.
- The button itself goes in the **right-hand strip** (`righttoolbuttons`) via
  `uitools.addToolButton`, on start-up, beside MediaMonkey's own tool buttons
  and the other add-ons' icons. That strip is static, so the button survives
  settings changes and does not claim a row of the main toolbar.
- The add-on does **not** append to `toolbarItems`: that is the *custom*
  toolbar, which renders its items on a row of their own — 0.5.1 did exactly
  that and the button ended up alone on a second line. A stale `lovesMBzTag`
  entry is removed on start-up.

### Guardrails against a crowded window

- The track table shows the **selection**, not the whole release; the release
  listing is opt-in.
- The release overview stays a compact key/value block.
- Per-track values collapse to **per track** (or the first three values plus
  an ellipsis) instead of one row per value.
- The tag table lists only MusicBrainz tags, and only the shared ones in a
  multi-selection.
- One scrolling column, one Apply button, no nested panes beyond the two
  tables.

### Guardrail: one album at a time

A selection that spans **more than one album ID** does not open the window.
Even when the albums share a release — MediaMonkey gives each disc of a
multi-disc release its own album row — the window stays closed until the user
insists.

The prompt names what will happen, and the release ID when the albums share
one:

> This selection spans 3 albums. Tag from MusicBrainz works on one album at a
> time. Continue and treat the selection as one release?

*Continue anyway* opens the window on the **first** selected album's release
and matches every selected track by disc and track number; tracks that do not
match are skipped and named in the report. *Cancel* opens nothing.

The rule lives in one place (`resolveTagScope`) so the entry point and the
window cannot disagree.

### What changes

- `mbzApply.js` — the write engine.
  - `buildPendingAsync` also reports the library's current value per field.
  - `buildSelectionPlanAsync(tracks, release, tagsById)` — per-track pending
    for the selection, aggregated fields and skip counters.
  - `aggregateFields(work)` — the field rows, with per-track values collapsed.
  - `applySelectionAsync(plan, keys, tagEdits)` — **the only write path**:
    per track native fields first, then one read, one merged `ExtendedTags`
    write (fill tags and tag edits together), then `commitAsync()`; failures
    are collected per track and the rest still commit.
  - `resolveTagScope(tracks)` — album IDs, release IDs, the multi-album
    decision.
  - `buildPlanAsync` / `applyAsync` (the album-centric pair) are replaced by
    the selection pair.
- `dialogs/dlgMBzTag.js` / `.html` — the window (renamed from `dlgMBzPreview`).
  The tag table, the suggestions and the divergence strip are ported from the
  tab, with the group patch replaced by per-track writes.
- `actions_add.js` — `actions.lovesMBzPreview` becomes `actions.lovesMBzTag`,
  titled **Tag from MusicBrainz…**; it resolves the scope and asks before
  opening on a multi-album selection.
- `init.js` — the one-time toolbar offer (asked on first run, remembered with
  `app.setValue`), and the toolbar item appended to `toolbarItems`.
- `dialogs/dlgTrackProperties_add.js` and `dialogs/dlgTrackProperties/` —
  **deleted**, with the tab registration.
- `AGENTS.md` — rewritten around the 0.5.0 contract (below).
- `tests/save-path.test.js` — replaced by `tests/tag-path.test.js`.
- `README.md`, `CHANGELOG.md`, `info.json` (0.5.0) — updated.

### The 0.5.0 save-path contract

1. **One write path.** Every write goes through
   `mbzApply.applySelectionAsync`. No other module writes tags or native
   fields.
2. **Stage, then commit.** Per track: native fields, then one read and one
   merged `ExtendedTags` write, then `commitAsync()`. One commit per track,
   and the tag write happens once even when the fill and a tag edit touch the
   same track.
3. **Nothing runs inside MediaMonkey's dialogs.** The add-on registers no
   `propertiesTabs` tab, never stages values into a MediaMonkey dialog, and
   never relies on MediaMonkey's group save.
4. **One album at a time.** A selection spanning more than one album ID is
   refused unless the user insists; then the first album's release is used and
   tracks are matched by disc and track number.
5. **Field work belongs in the engine.** Field problems are fixed in
   `buildPendingAsync`, `aggregateFields`, `mergeTags` or `tagValue` — never
   in the dialog.
6. Disc # is written as `discNumberInt` with `kind: 'int'`, and `SCRIPT` is
   never offered or written.

### Checklist

- [x] `resolveTagScope` + the multi-album prompt, with the shared-release case
      named in the message.
- [x] Entry points: Edit → Tag Tools, the track-list context menu, and the
      toolbar button (native toolbar item + the one-time offer).
- [x] `buildSelectionPlanAsync`, `aggregateFields`, `applySelectionAsync` in
      `mbzApply.js`, replacing the album-centric pair.
- [x] `dlgMBzTag`: selection-scoped window, compact release block, selection
      track table with the release table behind a toggle, field rows with
      collapsed per-track values, one Apply, one report.
- [x] Tag table ported from the tab: view, edit, add, delete, links, the
      "from the library" suggestions and the divergence strip, all writing per
      track.
- [x] Track Properties tab and its registration removed; the `.mmip` no longer
      ships `dialogs/dlgTrackProperties/`.
- [x] `tests/tag-path.test.js`: scope resolution, field aggregation, write
      order (native → tags → commit), one tag write per track, per-track
      failure isolation, and the 0.4.x invariants kept (`discNumberInt`, no
      `SCRIPT`).
- [x] Album release ID editable in the window: validated, written
      through `setAlbumGuidAsync`, then the release is reloaded.
- [x] Version stamp in the window footer, kept equal to `info.json` by the test.
- [x] `node tools/build-mmip.js` runs the regression test first, packages the
      `.mmip` and stamps the build time into the window, so two builds of one
      version can be told apart.
- [x] `AGENTS.md` rewritten to the contract above.
- [x] README: the Track Properties sections become the new window; the
      screenshot list loses the tab.
- [x] `info.json` → 0.5.3, the "Responsive" CHANGELOG entry, and a fresh
      `LovesMBz.mmip`.
- [x] Tag `v0.5.3` and attach `LovesMBz.mmip` to the GitHub release.

### Known consequences

- Multi-disc albums have one album row per disc in MediaMonkey, so a
  selection spanning both discs trips the guardrail. Selecting one disc, or
  insisting, are the two ways through.
- Writing the file tags is per track, so a large selection takes time. The
  window shows progress per track and reports the outcome; there is no
  overall timeout.
- Library-side writes stay outside the apply path: `Albums.MBGID` is editable in
  the window's **Album release ID** field, `Artists.MBGID` stays in the
  **MusicBrainz IDs…** dialog, and both keep their own confirmation.

### Not in 0.5.0

- Searching MusicBrainz by name, AcoustID or disc ID.
- Writing anything back to MusicBrainz.
- Reading or writing the **artist** ID column from the new window (the album
  release ID is editable there).

## 0.6.x — the exact release, and files outside the library

Two roadmap items from 0.6, tackled one at a time so each can be tested on its
own.

### 0.6.1 — pick the release out of its release group

MediaMonkey usually matches the release group and then points the album at the
group's best-known release. The window now lists every release of that group
(date, country, format, track count), and picking one loads it in place of the
matched one. `Albums.MBGID` is still written only by **Save ID**; picking is a
load, not a write.

- [x] `mbzFetch.fetchReleaseGroupReleasesAsync` — one
      `release?release-group={id}&inc=media` request, cached by group ID, same
      queue and spacing as the release lookup. The browse endpoint is used
      because a `release-group?inc=releases` listing carries no media, and so
      no track count.
- [x] `releaseGroupReleases` — rows sorted oldest first, duplicate and ID-less
      releases dropped, track counts summed from the media the listing carries.
- [x] **Releases in this release group** card in `dlgMBzTag`, with a **use
      this** link on every row but the loaded one; the plan does not wait for
      the request. It is the window's first card, opens with the album's
      release ID field, and names each release's format.
- [x] Save ID compares with the album row, so a picked release's ID can be
      written; the field shows the loaded release.
- [x] `tests/tag-path.test.js` covers the group listing and the card, and
      refuses a chooser that writes the album row or the tags.
- [x] `tools/build-mmip.js` names a test build's package after its channel
      (`LovesMBz-0.6.1-rc1.mmip`), so it does not overwrite the release package.
- [x] `info.json` → 0.6.1, `ADDON_VERSION` 0.6.1, test builds on channels
      `rc1`–`rc10`.
- [x] Test the package in MediaMonkey through the rc builds, then drop the
      channel: 0.6.1 "We just getting started", a fresh `LovesMBz.mmip`, tagged
      `v0.6.1` with the package on the GitHub release.

### 0.6.2 — tag files that are not in the library yet

The other 0.6 job. The window works on files MediaMonkey has no album row for,
and writes nothing but their tags.

- [x] Scope by **album name** instead of album ID: every selected track must
      carry the same album name, and an empty name on all of them is allowed.
      `resolveTagScope` returns `albumName`, `albumNameConflict`, `tagOnly` and
      `outOfLibrary`; a differing name does not open the window.
- [x] Start from an empty release ID when the tag has none, instead of refusing
      the lookup, so a file outside the library can be tagged from a release ID
      the user supplies or picks from its release group. The field shows the
      files' `MUSICBRAINZ_ALBUMID` and its button is **Load**, not **Save ID**.
- [x] A track with a file but no library row is planned from its own
      `ExtendedTags` instead of being skipped as `noLibrary`.
- [x] The write path stays `mbzApply.applySelectionAsync`, with the same
      per-track order and per-track failure isolation; nothing on that path
      calls `setAlbumGuidAsync`.
- [ ] Test the package in MediaMonkey on files outside the library.
- [x] Drop the channel for 0.6.2: `BUILD_CHANNEL` is empty, the changelog
      carries the release entry, and `LovesMBz.mmip` is tagged `v0.6.2` with the
      package on the GitHub release.

## 0.7.x — every field MusicBrainz gives us, and a tag set you choose

Two jobs. 0.7.0 is research and engine work: the release lookup already carries
more than the window offers, and several fields are one include away. 0.7.1 is
the window: which of those fields Apply offers becomes a saved setting that any
selection can override, and the window's cards move into tabs.

### 0.7.0 — the field audit, and a release that outlives the window

The lookup asks for

`artist-credits+labels+recordings+release-groups+media+discids+isrcs+url-rels+recording-level-rels+work-rels+work-level-rels+artist-rels`

and maps eleven native fields and eighteen tags. Everything else the response
carries is dropped: `release.asin`, `media.format`, `media.title`, the
release's and recording's `disambiguation`, every ISRC after the first, and the
relationships the `*_level_rels` switches already pull in but nobody reads. Of
those, only genre needs a new include: language arrives with the release,
conductor and performer credits are in the relations already asked for, and work
IDs ride along with `work-rels`.

Audit the whole response — relational and not — and decide per field: a native
column, a Picard tag name, or deliberately not offered, with the reason written
down. `NATIVE_FIELDS` and `TAG_FIELDS` in `mbzApply.js` stay the only place a
field is declared; `describeRelease` is the only place it is filled.

**The audit is done.** Every field of that response — read, dropped, one include
away, or refused — is tabled in
[TECHNICAL.md](TECHNICAL.md#the-release-response-field-by-field), verified on
2026-11-25 against five real releases (Daft Punk, Glenn Gould, Miles Davis,
Karajan/Beethoven, The Beatles).

What it found:

- **One include adds a native field: `genres`.** The release's genres and the
  release group's genres come back in the same request, because the group is a
  subquery of the release — no second request, no group lookup.
- **The relations we already ask for carry far more than we read.** `instrument`
  (with the instrument in `attributes`), `vocal`, `performing orchestra`,
  `conductor`, `engineer`, `mix`, `balance`, `instrument arranger` and
  `phonographic copyright` were all in the base response; `place-rels` adds
  `recorded at`, and `release-group-level-rels` adds the group's `part of`
  (series) and its web links.
- **Work genres are not in a release response**, even with `genres`. A work ID,
  title, language and ISWC are.
- **Free fields nobody reads:** `asin`, `media[].format`, `media[].title`,
  `media[].discs[].id` (five disc IDs on one CD), every ISRC after the first
  (three on one track), `release-events`, the label MBID,
  `recording.first-release-date`, the comment fields, and `cover-art-archive`.
- **Measured cost:** 275,236 → 301,460 bytes (+10%) for an 11-track classical
  release with every extra include, one request, 0.55 s of server time. The
  queue's 1.1 s spacing still dominates.
- **Refused, with the reason in the table:** `SCRIPT` (the write contract),
  `tags` and ratings (folksonomy, or user auth), annotations, series membership
  (18 on one pop album), release comments, per-track web links, and everything
  with no MediaMonkey column and no Picard tag.

The candidates that survive: genre, language, conductor, performer with
instrument, engineer/mixer/arranger, work ID and ISWC, media format, disc
subtitle, ASIN, disc ID, every ISRC, the full release-country list and the label
MBID. Fields with **no** MusicBrainz source stay out of the audit — BPM, initial
key, mood, occasion, energy, grouping, lyrics and artwork bytes are
MediaMonkey columns or another service, and nobody should hunt for them twice.

Checklist:

- [x] Audit the response field by field against real lookups, and write the
      table into `TECHNICAL.md`.
- [ ] One include string, checked against the API documentation: `genres`,
      `annotation`, `release-group-level-rels` and the relationship target
      types the new fields need, added to the release lookup. The relationship
      switches stay switches — `work-level-rels` alone provides no
      relationships without `work-rels` or `artist-rels` beside it.
- [ ] One request stays one request. Everything on a release or a recording is
      free; a field that lives on the release group is folded into the
      release-group request the Discogs URL already needs (made
      unconditionally once such a field is in the set), not into a new one.
- [ ] Measure the cost on a bad case — multi-disc, dense relationships: response
      size, parse time and wall time. The queue still spaces requests 1.1 s
      apart and nothing loops per track.
- [ ] `describeRelease` fills one value per new field; the field rows are the
      same eleven-plus-eight table plus the new ones, so `aggregateFields`,
      `tagValue` and the window need no per-field code.
- [ ] Alias collapse for every field MusicBrainz spells more than one way. Today
      that is country, status and type; each new field is checked for a second
      spelling before it is offered.
- [x] Cache across dialog openings (the 0.4.0 leftover). It lives in a
      container `init.js` creates on the main window — read by every dialog
      through `app.dialogs.getMainWindow().getValue`, the mechanism
      MediaMonkey's own `windowsCache` uses — under `lovesMBzFetchCache`, the
      only object two dialog windows share. A dialog cannot install a value on
      the main window, so the container is owned there and filled in place. A
      file cache was rejected: reference data must not be mistaken for library data, and
      300 KB per release does not belong in a settings file. A parsed release
      and a group listing are valid for **30 minutes** and for the life of the
      process, capped at 8 releases and 4 groups (oldest out), and a store from
      another build is emptied rather than read. Without a restart the new
      container does not exist yet, so windows cache separately until then —
      the same rule as the dialog page — and the window says so once in the
      diagnostic log, rather than silently caching alone.
- [x] Test the reuse: a second window opening the same album makes no request,
      an entry older than its lifetime is fetched again, the bound drops the
      oldest, a store from another build is replaced, and `clearCache()` empties
      both halves.
- [ ] Not offered, with the reason in the table: `SCRIPT` (the write contract
      bars it, even though `text-representation.script` arrives anyway), user
      ratings, user tags and collections (need the user's OAuth), annotations
      (long free text), cover art (a URL, and another service).
- [ ] `tests/tag-path.test.js`: the field tables and their aliases, no `SCRIPT`,
      one write path, and the extra includes still in one release request.
- [ ] `TECHNICAL.md` gets the audit table (field, source, include,
      destination), the README's field list matches it, and the changelog names
      what was added and what was refused.

### 0.7.1 — "MBZ tags to use": a saved set, tabs, and a configuration page

The user chooses once which fields the add-on offers; any selection can
override that choice; and the window stops being one long scroll of cards.

**Started and in place:** the saved set, both tabs, the catalogue, and the
panels built from script when the page has neither. Not yet verified in
MediaMonkey — the guard checks the set's round trip and the split, not what the
host draws.

- **The saved set.** Stored with the add-on's own settings (`app.getValue` /
  `app.setValue`, the way `init.js` remembers the toolbar offer): one key
  holding field keys from `NATIVE_FIELDS` and `TAG_FIELDS`, versioned so a
  later release can migrate it. A missing key, or a key this build does not
  know, falls back to today's list — so installing 0.7.1 changes nothing until
  the user edits the set.
- **Two levels, one table.** The saved set decides which field rows the window
  *offers*; the tick on an offered row decides what *this* Apply writes, and
  ticking or unticking touches no setting. Both levels live in the one table in
  the second tab: a field left off in the configuration has no row, and a field
  whose value already matches has no tick. The setting is written by the
  configuration page alone — the window keeps no **Save as default** / **Reset
  to saved**. Nothing in this path writes tags: the files change only on Apply,
  through `applySelectionAsync`.
- **Tab 1 — ID and changes.** The release-group card with the release ID field,
  the release card, **Selected tracks**, and the **MusicBrainz tags** editor.
- **Tab 2 — Fields to write.** The one field table: the fields the configuration
  page leaves on, album fields and track fields, each with its scope, its native
  column or Picard tag name, the library's value, the release's, and the tracks
  it changes. Only a field that would change carries a tick; a field that
  already matches is listed without one and says so, because there is nothing to
  write. The window keeps no saved-set buttons: the configuration page is the
  only writer of the setting. A field the release did not supply is marked from
  `suppliedFields(release)` — the release before any comparison — and not the
  plan: the plan carries only the fields that differ, so a field equal to the
  library's value would otherwise read as one MusicBrainz never sent.
- **The strip is the host's `Tabs` control.** The `{name, order, load(track,
  dialog)}` model belongs to the properties dialog's own tab list, not to the
  control: `Tabs` takes a title and any content panel (`addTab(title, panel)`),
  which is exactly the two panels this window has. So the window hands it the
  panels and the host draws the strip, the selection and the keyboard
  behaviour. A host without the control gets the window's own `.mbzButton` bar
  instead, with `showTab` as its switch, so a missing control costs the native
  look and nothing else. The guard can check the wiring, not the host's
  drawing.
- **The stale page.** `AGENTS.md`'s rule applies in full: MediaMonkey keeps the
  dialog page it loaded at start-up, so the tab bar and the first panel are
  built from `dlgMBzTag.js` when the installed page has neither — exactly like
  the release-group card and the busy ring. The catalogue card is never written
  into the page: `panelTagSet` is a mount point and `buildFieldSetPanel()` draws
  the card for a fresh page and an older one alike, so the fallback cannot drift
  from a second copy of the markup.
- **The guard has to be changed deliberately.** `tests/tag-path.test.js` pins
  one `.mbzTagScroll` with `overflow-y: auto`, `fitScrollColumn` sized from
  `basis * 0.68`, the `.mbzSection` rhythm and `qid()` ↔ `data-id` parity. Two
  panels mean one scroll column per panel (or one inside the tab body); that is
  a guard update with its own test, not a workaround, and `fitScrollColumn`
  has to run again when a tab is first shown.
- [x] The saved set: read, fall back, version, written by the configuration
      page. `lovesMBzFieldSet` as `{version, keys}`, read and written only by
      `mbzApply.readFieldSet` / `writeFieldSet`; a missing setting, another
      version or an unknown key falls back to the whole catalogue, and an empty
      list is kept as the user's answer.
- [x] Per-selection ticks that never touch the setting.
- [x] The two tab keys, and which cards sit in which panel.
- [x] The panels built by script when the page has none; the catalogue card is
      always drawn by the script into its mount point, never duplicated in the
      page.
- [x] The footer pending-work summary (UI 1.1) counts the rows that exist, and
      says so when the saved set leaves nothing to offer.
- [x] Guard: tab split, saved-set round trip, no tag write from the tag-set tab.
- [ ] `TECHNICAL.md` and `README.md` describe the setting and the three tabs
      (written); the changelog entry is due at release, as usual. UI-ROADMAP's
      3.1 closes with this release.
- [ ] Open the window in MediaMonkey on a fresh install (no setting) and with
      every field turned off: both tabs draw, the catalogue marks what the
      release did not supply, and an old page still gets the tabs.

#### The add-on's configuration page

The saved set's first editor was the tag window's second tab, so the general
setting could not be reached from where MediaMonkey keeps add-on settings: a
fresh install had no Configure button and the window was the only way in. The
same setting now has a page of its own.

- **One setting, two views.** `info.json` names `config.js`, so **Tools →
  Addons → Loves MBz → Configure** opens a panel that lists the catalogue and
  writes `lovesMBzFieldSet`; the window's tab reads and writes the same key, so
  neither view can drift from the other. Nothing here touches tracks or tags.
- **The tab strip is the host's.** The window first drew its own buttons, on
  the reading that `Tabs` needs a per-track loader; `addTab(title, panel)` takes
  any panel, so the two panels are handed to the control and the window's bar
  stays only as the fallback for a host that has none.
- **The list is the engine's, written into the page.** One checkbox per
  catalogue entry, in two groups (album fields, track fields), each labelled
  with the Picard tag or native column it is written as and marked `extended
  tag` or `MediaMonkey field`. The page cannot load
  `mbzApply` from the Addons dialog, so `tools/build-mmip.js` writes
  `fieldCatalogue()` into the page's `data-fields` when it builds — into the
  source page too, like `BUILD_TIME` — and the guard fails when that list is
  stale. The page keeps only the set rule, held to `readFieldSet()` fixture by
  fixture; where the engine is on that window it asks it instead.
- **rc1's crash was the loader, not the install.** Inside the Addons dialog
  `localRequirejs` resolves against MediaMonkey's own scripts, so
  `localRequirejs('mbzApply')` asked for `//mediamonkey5/mbzApply.js` and raised
  the host's exception dialog before `window.configInfo` existed. The page calls
  no loader at all, and the guard fails if one comes back.
- **A failed page says why, and writes nothing.** A control that will not
  initialise replaces the rows with a sentence naming the failure, and `save`
  returns before touching the setting: a failure must never be saved as "every
  field off", nor look like an add-on with no fields.
- **The guardrail is stated, not stretched.** `AGENTS.md` records the one
  exception: the page runs inside MediaMonkey's Addons dialog, stages only
  `lovesMBzFieldSet` for the host's OK, and touches no track, tag or file.
  Writing each tick would not narrow the exception — the page would still run
  in the host's dialog — and would make Cancel lie.
- [x] `config.js` and `config.html`, named in `info.json` and carried by the
      packager.
- [x] The guard drives `load` and `save` through `window.configInfo`: the rows
      are the catalogue, the ticks are the saved set, save writes exactly those
      keys, and a page without the engine leaves the setting alone.
- [ ] Open **Tools → Addons → Loves MBz → Configure** in MediaMonkey: the panel
      draws every field in two groups, OK saves, and reopening shows the same
      ticks. Pull `mbzApply.js` out of the install and reopen it: the panel must
      say the engine did not load and change nothing.
- [x] `README.md` and `TECHNICAL.md` describe the page, and the changelog entry
      is written for the release.

### 0.7.2 — "Looking Good": the window reads as three tabs

The window's own pass, shipped: the cards are tabs, nothing in the card is
squeezed, and the listener that crashed MediaMonkey on close is gone. Tagged
`v0.7.2`, with `LovesMBz.mmip` on the GitHub release.

- **Three tabs, one card each.** **ID and changes**, **Fields to write** and
  **Tags vs. Library**, in that order, with no box around a box: the tab title
  is the heading. The tag editor's tab is gone with the editor — every tag the
  window offers comes from the release it read.
- **The strip is the third tab.** Both IDs printed whole on the tab's width,
  **Update library** at the left edge under the sentence, and an italic note
  when the tags and the library agree or the tags could not be read, because a
  tab never hides itself.
- **The close crash.** The `selected` listener was registered on the `Tabs`
  control object and unlistened from its container, so MediaMonkey reported
  *listen was not called on this object* when the window was torn down. It is
  registered once, on `UI.tabsHost`, and an earlier strip is adopted instead of
  built twice.
- **Readability.** Every aside is italic and pinned inline, both Apply buttons
  carry the host's default marker, the footer puts the build stamp first and
  the buttons last, each panel keeps a `1rem` gutter, and a long release group
  shows five rows until **Show all N releases**.
- **Album title is a field.** `albumTitle` writes MediaMonkey's **Album**
  column, keyed apart from the track's `title`.
- **A library row without a release ID uses the tag.** An empty `Albums.MBGID`
  with `MUSICBRAINZ_ALBUMID` on the tracks reads that release; nothing is
  written, so **Save ID** and **Update library** still put the ID on the album.
- **The saved field set survives a reopen.** `lovesMBzFieldSet` is stored as
  JSON text, because `app.getValue` does not hand back the object
  `app.setValue` kept.
- [x] `CHANGELOG.md`, `README.md`, `TECHNICAL.md`, `UI-ROADMAP.md` and this
      file describe the three tabs and the write rules; the guard pins the tab
      order, the panel mapping, the empty-tab note and the listener's home.
- [ ] Test the package in MediaMonkey: the three tabs in order, the empty-tab
      note, and closing MediaMonkey with the window open.

### 0.7.3 — a silent MusicBrainz: fail fast, retry once

Cut as a hotfix while the service was failing in use. Measured from the machine
the add-on runs on: five requests, one silent for 20 s, one answered in 12.9 s,
three in 0.13 s; an hour later every request hung and IPv6 had no route at all.
The client cannot fix their edge, but it can stop making the wait worse than
the failure.

- **A timeout is a busy response.** The queue catches it, waits the same 2 s
  backoff, and asks once more. An exhausted retry rethrows the timeout, so the
  window never claims a busy server it never heard from.
- **Eight seconds, then twenty.** The first attempt is impatient and the retry
  is patient: a dead server costs about 30 s instead of 42, while a slow one
  still gets a full chance. A request that is merely slow was measured at
  12.9 s, so the retry's 20 s covers it.
- **The optional release-group request gets one attempt.** It exists for
  `discogs_url`, not for the release, so it must not double an outage.
- **The window says it is trying again**, on the summary the load already
  wrote, and puts that line back when the retry lands or the queue gives up.
- **A Test MusicBrainz button** sits beside Retry: three requests to one
  artist, spaced by the queue, each with the 8-second patience and no retry. It
  reports answering (with the seconds), slow (median over 2 s), busy, silent or
  connections failing on the footer line, so a bad release can be told from a
  bad service before another Retry. A 404 counts as an answer; nothing is
  written. A failed connection has no HTTP status to read, so one control
  request to the CAA API at coverartarchive.org — the release path that sends
  `Access-Control-Allow-Origin: *`, not the front page, which sends none and
  would be blocked into the same status 0 — separates their end refusing the
  add-on from nothing getting through at all. The sentence names both rather
  than blaming the PC.
- [x] `mbzFetch.js`: `FIRST_TIMEOUT_MS`/`RETRY_TIMEOUT_MS`, the timeout catch,
      `setRetryHandler`, `attempts: 1` for the optional request, `probeAsync`.
- [x] `dialogs/dlgMBzTag.html` and `.js`: the `btnProbe` button, `probeReport`
      and `probeMusicBrainz`.
- [x] `dialogs/dlgMBzTag.js`: `watchRetries()`, installed once per open.
- [x] `tests/tag-path.test.js`: silence → answer, always-silent, busy → answer,
      the per-attempt patience, and the probe's three verdicts.
- [x] `TECHNICAL.md`, `README.md` and the changelog describe it; the test
      builds read 0.7.3-rc1 to rc3 in the footer and in the package name.
- [x] Tested the rc package in MediaMonkey while the service was failing: the
      probe's verdicts and its control request. The "trying again" line and an
      album read in the last half hour opening with no request are still
      unobserved in the host.
- [x] Drop the channel for release: `BUILD_CHANNEL = ''`, `LovesMBz.mmip`,
      tag `v0.7.3`, package on the GitHub release.

## 0.8.0 "Lovely Icons" (2026-12-01)

The icon pass ships on its own here; the general UI revision below is still to
be scoped and numbered.

### Icon pass

The set is four glyphs: the stock one, which stays on the window and for the
add-on as a whole, plus one per job. All four draw with the skin's colour.

- [x] **A second toolbar icon, optional: the release page.** `init.js` adds it
      with `uitools.addToolButton('righttoolbuttons', 'lovesMBzRelease', …)`
      only when `lovesMBzReleaseLinkButton` is a stored `true`, read at start-up
      like the first icon's setting. It opens the MusicBrainz page of the
      release behind the first selected track, from the id the column cache
      already holds — no request, no window, no write. The configuration page
      draws the switch, off by default, under the first one, and the guard pins
      the opt-in rule, the strip, the URL and the icon file.
- [x] **The set is wired into the UI.** `lovesMBzIDs` on the **MusicBrainz
      IDs** entry, `lovesMBzRelease` on **MusicBrainz links** and on the
      optional toolbar button beside the first, `lovesMBzTag` on **Tag from
      MusicBrainz** and on that same action's toolbar button, so a button and
      its menu entry match. Each file carries the `textColor` class, the guard
      pins the mapping, and the three new glyphs share a viewBox cropped to the
      artboard so all four fill a button at one size.
- [ ] **Owner: redraw the set.** `skin/icon/lovesMBz.svg` (the window and the
      add-on), `skin/icon/lovesMBzIDs.svg`, `skin/icon/lovesMBzTag.svg`,
      `skin/icon/lovesMBzRelease.svg` and `loves-mbz.png` (the add-on icon
      `info.json` names), keeping the `textColor` class and the file names so
      the UI needs no change.
- [x] The glyphs are confirmed in MediaMonkey: both right-hand strip buttons
      and all three **Edit → Tag Tools** entries resolve to their files and read
      correctly (owner, 0.8.0).
- [ ] Settle whether the release icon stays a link arrow or becomes the
      MusicBrainz mark; the owner's redraw replaces the artwork either way.
- [x] Drop the channel for release: `BUILD_CHANNEL = ''`, `LovesMBz.mmip`,
      tag `v0.8.0`, package on the GitHub release.

### General UI revision

Placeholder: the scope is not set yet. It takes what UI-ROADMAP has left after
0.7.1 — the single notice area and copyable failure report (1.6), hierarchy and
vocabulary (1.7), window context, resize and keyboard (1.8), plurals (1.9), the
control conversion and the IDs dialog work in Phase 2, shared styling and the
theme pass — and it is where the audit's "rendered screens have not been
captured" stops being true.

To settle before it is numbered: one revision or the remaining phases in order;
a filter for large selections (3.4); copy depth (3.5); and the open questions
in UI-ROADMAP's *Decisions needed* that 0.7.1 still leaves — a confirmation
sheet above a threshold, and whether a close window may guard unsaved edits.
The All/None control (3.2) is partly answered by the tag set and only needs the
per-scope counts. Cover art left this list: UI 3.3 is scoped into 0.9.0 and
lands there as a tab, not in the header.

## 0.9.2 "Real Size" (2026-12-28)

A release list that reads by date, a cover resolution that comes from the
image itself, and a release lookup that trusts the tracks' own release ID.

- [x] In a release group, a full date sorts before a month-only date, and a
      month-only date before a year alone.
- [x] The cover tab reads each offered size's real pixel size from the image
      header and shows it in the **Resolution** column.
- [x] The window loads the tracks' `MUSICBRAINZ_ALBUMID` tag first; the
      album's library `MBGID` is the fallback.
- [x] Drop the channel for release: `BUILD_CHANNEL = ''`, `LovesMBz.mmip`,
      tag `v0.9.2`, package on the GitHub release.

## 0.9.1 "Straight Talk" (2026-12-15)

Two switches clean up the text Apply fills, a tick matches a side-numbered
vinyl release in order, and an Artist ID update refreshes only its own tracks.

- [x] Straighten curly quotes, apostrophes and dashes in every name and title
      Apply fills, off by default, with links and IDs left alone.
- [x] Raise the first letter of every word, off by default, on its own switch.
- [x] A tick on the **Selected tracks** card for a vinyl release whose track
      numbers carry the side; it sits under the tracklist.
- [x] Updating the Artist ID refreshes only the affected artist row and the
      cached IDs of its tracks, not the whole library.
- [x] Drop the channel for release: `BUILD_CHANNEL = ''`, `LovesMBz.mmip`,
      tag `v0.9.1`, package on the GitHub release.

## 0.9.0 "Now With Covers" (2026-12-06)

Scoped 2026-11-30 against the
[Cover Art Archive API](https://musicbrainz.org/doc/Cover_Art_Archive/API).
The release lookup already says whether artwork exists; the images themselves
come from a second host, with its own URLs, its own failures and its own
storage model in MediaMonkey. The user decides **per size** whether a size is
saved beside the files, and under which file name; that is configured once in
the configuration page and again, in context, in the window's cover tab.
**0.9.0 writes no tag** — MediaMonkey re-encodes every picture it stores, so the
artwork is a file and the tags are left alone; *Not in 0.9.0* at the end of this
section says why and what waits for a later release. When the selection's files sit in more than one folder the
window proposes one — the most frequent path — and offers the others.

### What the two services give us

- **MusicBrainz says whether there is art, for free.** `cover-art-archive`
  arrives in every release lookup with `artwork`, `front`, `back`, `count` and
  `darkened`; the add-on currently reads none of it (see the field table in
  [TECHNICAL.md](TECHNICAL.md#the-release-response-field-by-field)).
  `artwork: false` keeps the release's own archive out of the request: the
  release group's is asked instead (`/release-group/{id}/`), because a group
  often carries the front a pressing never got; with no group ID the tab says
  MusicBrainz reports no cover art for this release. `front: false` is **not** a
  gate — it is a community choice that can lag the archive — so a release with
  `artwork: true` is still asked, and the tab answers "3 images, none marked
  front" when that is what came back.
- **The archive holds the images.** `GET https://coverartarchive.org/release/{mbid}/`
  answers with a 307 to an `index.json`, then
  `{"images": [...], "release": "..."}`. Each image carries `types`,
  `front`/`back`, `approved`, `comment`, `edit`, `id`, the original `image`
  URL and `thumbnails` for `250`, `500` and `1200` (`small`/`large` are
  deprecated aliases for 250/500). There is no other size: a thumbnail is one
  of those three, and the original is whatever was uploaded — often a PNG and
  often several megabytes.
- **Pending art is not offered.** Only `approved` images are considered; an
  image still awaiting votes is not the cover the community accepted.
- **A thumbnail can 404 while the image exists.** MusicBrainz documents a
  backlog in thumbnail derivation, so a size the index lists may still fail.
  That is a normal step, not an error: the next larger size is used, then the
  original, and the tab names the size actually written ("500 unavailable,
  wrote 1200").
- **No key, and no rate limit documented.** The archive states there is no
  rate limiting today, and the redirect lands on archive.org. This add-on
  still sends one request at a time, spaced like the release lookup, because a
  documented absence is not a promise.
- **404 means no art** for that release (or a release the archive does not
  know); **503** means the archive is busy or throttling. Both are reported as
  the archive's own failures, never as MusicBrainz ones.

### The setting: a folder destination and a name per size

`lovesMBzCoverArt`, JSON text like the field set, because MediaMonkey's
`getValue` hands back only scalars. Each size carries whether it is written and,
when it is, the name it is saved under:

```json
{ "version": 1,
  "sizes": {
    "250": { "where": "off",    "name": "cover-250" },
    "500": { "where": "folder", "name": "cover-500" },
    "1200": { "where": "off",   "name": "cover-1200" },
    "original": { "where": "off", "name": "cover-original" }
  } }
```

- **Two answers per size: `off` and `folder`.** No `tag`: MediaMonkey stores its
  own PNG whatever picture it is handed — the add itself answered a 402.0 kB
  `image/png` for a 76.9 kB JPEG (0.9.0-rc24) — so a tag copy would be a
  re-encoded image several times the size of the file, and neither its settings
  nor its scripting API offers a way to keep the picture as given. A destination
  stored as `tag` or `both` by an rc build reads as off, rather than quietly
  becoming a file. No `both` either: with one destination there is nothing to
  double.
- **Defaults: 500 into the album folder, the rest off**, with the default names
  `cover-250`, `cover-500`, `cover-1200` and `cover-original`. The names are
  distinct so that turning a second size on cannot silently share a file with
  the first. That baseline is the one image a player almost always uses, and it
  changes nothing until someone presses a button.
- **The name is per size, and it is a file name, not a path.** `folder.jpg` for
  the 1200 and `cover.jpg` for the 500 is a normal pair, and they sit side by
  side in the folder the window picks — which is the point of naming them per
  size. A name that carries an extension is used as typed; one without gets the
  image's own (`.jpg` for a thumbnail, the original's own type otherwise). A
  name with a separator, a drive letter or `..` is refused and the size keeps
  its default: the folder is chosen in the window, never typed into a name.
- **Two sizes with the same name collide**, and the configuration page says so
  while they are equal ("500 and 1200 both write cover.jpg"). The window writes
  the first and refuses the second for that press rather than letting it
  overwrite the first file, and names both in its status line.
- **`original` is labelled as what it is** — "Original (may be a large PNG)" —
  because a 4 MB upload in an album folder is a surprise nobody wants after the
  fact.
- **Replacing a file is not a setting.** It is a tick in the window, beside the
  line that names the folder, and it is never remembered: turning a size on must
  not mean "overwrite the folder's covers from now on".
- Read and written only by `mbzArt.readCoverSetting` / `writeCoverSetting`. A
  missing setting or another version falls back to the defaults; an unknown
  destination and a name that is not a file name each fall back one value at a
  time. The configuration page keeps the same rule in full (it cannot load the
  add-on's modules) and the guard holds it to the engine fixture for fixture,
  exactly like the field set.

### The configuration page

A third group under the field groups, **Cover art**, drawn from
`mbzArt.coverSizes()` which the packager writes into `config.html` as
`data-covers` — the same mechanism as `data-fields`, so the page still carries
no list of its own:

| Size | Where it goes | File name |
|---|---|---|
| Small (250 px) | Off / Into the album folder | `cover-250` |
| Medium (500 px) | … | `cover-500` |
| Large (1200 px) | … | `cover-1200` |
| Original | … | `cover-original` |

The destination row is the page's own dropdown (the host's `Dropdown` is not in
the Addons panel, and a native select's list is the browser's), and the name an
`Edit` (a plain text input when the host will not make one), the way
`checkbox()` already falls back. A name is
checked where it is typed — trimmed, no separator, no drive letter, no `..` — and
a rejected one keeps the default instead of being saved. The name field is
inert for a size that is off, though it keeps its value for when it is turned
on. The group carries no helper text: the window explains itself. The page saves
the three settings it owns (the field set, the toolbar button, cover art) and
nothing else.

### The window's third tab

**Cover art**, between **Fields to write** and **Tags vs. Library** — the tab the
setting is read back on, so the window and the configuration page cannot
disagree. It holds:

1. **The cover itself**, from the 250 thumbnail (or the smallest size the
   setting leaves on), with its resolution, and one line naming what the
   library already has: *Library: 1 front cover, 600×600, in the tag*, from the
   first selected track's `loadCoverListAsync()`. That is a read: nothing in the
   tab writes a cover list.
2. **A row per size the setting leaves on** — size, destination, the name it
   will be saved under, the resolution the archive actually holds, and a tick
   that decides *this* write. The setting decides what is offered; ticking
   touches no setting, the rule the field table already follows. A size left
   `off` has no row. The name is editable here for this press, the way the
   folder is; the setting that supplies the default is written by the
   configuration page alone.
3. **The folder.** The tab counts the folders the selection's files sit in and
   pre-selects the most frequent path, naming it with its count —
   *C:\Music\Abbey Road — 12 of 15 tracks* — with the others in a dropdown
   beside it, each with its own count. A tie goes to the folder the selection
   reaches first, so the proposal is stable and never depends on map order. A
   selection in a single folder has nothing to choose and the line only names
   it. The folder is a property of the selection, not a setting: it is proposed
   again on the next window, from the next selection.
4. **A "Replace a file of that name already in the album folder" tick**, off by
   default and never remembered. There is no replace-the-cover tick: a track's
   cover is not written, so it is not this window's to replace.
5. **Save cover art**, and its own status line.

**A name typed in the tab is for that window.** It applies to the press of
**Save cover art** in front of it and is gone when the window closes: the
configuration page is the only place a name is stored, exactly as it is the only
place the field set is written. A note under the rows says so — *these names
apply to this window; set them for every album in Tools → Addons → Configure* —
rather than leaving the reader to discover it on the next album. Nothing in the
tab writes `lovesMBzCoverArt`, and the guard fails if it starts to.

The preview is its own download into a temp file, deleted on the window's next
open. The close itself calls no host object — a `deleteFileAsync` from the
page's `unload` handler raised *Invalid pointer operation* on the main window at
the next library action (rc9).

The tab always says something: no artwork reported, artwork with no front, a
size the archive does not have, the archive unreachable (with **Try again** in
the tab, which disturbs nothing), and "every size is off in the configuration"
with a pointer to **Tools → Addons → Configure**.

**Two buttons, not one Apply.** Tags and artwork are different records with
different failure modes, and `AGENTS.md` keeps them apart on purpose. The window
keeps **Apply** for tags and gives artwork **Save cover art**, each with its own
result line; neither runs the other's work.

### What a write does

`mbzArt.applyCoverAsync(plan, choices)` is the artwork's one write path, beside
`applySelectionAsync` rather than inside it:

1. **One file per size**, downloaded straight into the album folder with
   `app.utils.web.getURLContentAsync(url, { filePath, headers })` — the host's
   own download, given our `User-Agent`, so no image bytes pass through the
   dialog's JavaScript. A size whose picture this press already wrote is refused
   before any of that work (`same-art`), naming the size and the file.
2. **Nothing is written per track.** No cover is added, nothing is committed and
   no cover list is read. **0.9.0 writes no tag at all**: MediaMonkey re-encodes
   every picture it stores — a 500 px JPEG of 76.9 kB went in through
   `addCoverAsync` and the add itself answered a 402.0 kB PNG (rc24) — and there
   is no artwork format setting and no documented call that sets the stored
   picture's format. A choice that still names a tag destination is refused
   (`no-tag-write`), never quietly saved as a file. Writing artwork into tags is
   the first item under *Not in 0.9.0* below.
3. **The file already there is kept**, and the new one is written beside it as
   `cover_2.jpg`, numbered by the add-on itself and named that way in the report
   — unless the tab's overwrite tick is set, which deletes that file before the
   download and refuses the size when the file will not go. Two folder sizes
   that resolve to the same name write the first and refuse the second, by name.
   Every download is bounded, so a transfer that stops answering is a sentence
   in the status line rather than a ring that turns for ever.
4. **Failures stay apart, per size**, like `applyExecutionAsync`'s per track: one
   size that failed is reported and the next is still written. The status line
   is one sentence per size:
   *Wrote Medium (500 px) into the album folder as cover.jpg. Large (1200 px)
   was not written: the archive has no image bigger than the Medium (500 px)
   one, so it is the same picture already saved as cover.jpg.*

### Files outside the library

The window already opens on a selection MediaMonkey has no album row for — the
`tagOnly` scope, resolved by album name, with the ID field reading **Load** —
and the Cover art tab needs no special case for it. The release it loaded is the
source of the art; the size rows, their names, the folder line and **Save cover
art** behave exactly as they do for a library album, and the destination is the
folder the files sit in.

What changes is what must **not** be touched. There is no album row, so no
artwork call may reach one: nothing in `mbzArt.js` writes `Albums` or `Artists`
or calls `setAlbumGuidAsync`, and in 0.9.0 no track's cover list is written
either — the image is a file beside the files, and nothing else. The line above
the rows says *these files are not in the library* and names the folder as the
destination, rather than claiming a cover the library does not have.

The folder is proposed by the same `track.path` rule, so two folders among the
selected files are two entries with their counts, exactly as for an album.

### Requests and cache

- **One at a time, spaced, attributed.** `mbzFetch` exports its queue
  (`enqueueAsync`), its spacing (`awaitSlotAsync`) and its `User-Agent`, so the
  archive goes through the same serialized queue as MusicBrainz and no call site
  can bypass the spacing. Cancellation follows the window's `_cleanUpCalled`,
  as the release lookup does.
- **The index is cached; the bytes are not.** The parsed archive index joins the
  shared main-window cache under `covers`, with the same 30-minute life and a
  cap of 8, and `CACHE_VERSION` moves to 2 so an older store is emptied rather
  than read. Image bytes are never held: a size is downloaded into a temp file,
  used, and deleted on the window's next open. Caching megabytes in the session
  store or in `%TEMP%` would need an eviction policy this add-on has no place
  for.
- **A failed archive request never blocks the tags.** The release, the fields
  and Apply work exactly as before when coverartarchive.org is unreachable; the
  tab says so in its own words.

### What changes

- **`mbzArt.js` (new)** — the archive index, image choice, the size fallback,
  the setting and its defaults, `coverSizes()`, `proposeFolder(tracks)` (the
  folders of `track.path`, most frequent first, ties in selection order),
  `fileNameFor(size, name)`, the temp-file download and `applyCoverAsync`. It
  reads no release itself: the window hands it the loaded release and the plan.
- **`mbzFetch.js`** — exports `enqueueAsync`, `awaitSlotAsync` and `userAgent`;
  the cache gains a `covers` bag and version 2.
- **`dialogs/dlgMBzTag.js`** — the fourth panel and the builder that draws it
  when the installed page has none (like the catalogue card), the preview, the
  per-size name fields, the folder line, the ticks, the button, the status line
  and the temp-file cleanup on close. `buildHostTabs`
  grows from three tabs to four.
- **`dialogs/dlgMBzTag.html`** — a `panelCover` mount point and the page note.
- **`config.js` / `config.html`** — the Cover art group with its per-size name
  fields, `data-covers`, and the third setting in `save`.
- **`tools/build-mmip.js`** — writes `data-covers` from `mbzArt.coverSizes()`
  beside `data-fields`, packages `mbzArt.js`, and runs the new guard beside the
  old one.
- **`AGENTS.md`** — the second write path, named and bounded: artwork is written
  only by `mbzArt.applyCoverAsync`, only through MediaMonkey's own cover API,
  and never by anything on the tag path; `applySelectionAsync` stays the only
  writer of tags and native fields.
- **`tests/tag-path.test.js`** — four tabs, the new panel, the fourth button in
  the fallback bar; the old three-tab assertion is changed deliberately.
- **`tests/cover-path.test.js` (new)** — below.
- **`TECHNICAL.md`, `README.md`, `CHANGELOG.md`, `info.json`** — the archive
  section, the setting, the tab, the release entry, 0.9.0.

### The guard

`tests/cover-path.test.js`, run by the packager beside the existing one:

- the index parser: the approved front image wins, a pending image never does,
  `small`/`large` read as 250/500, and a missing thumbnail steps up to the next
  size and then to the original;
- the gate: `cover-art-archive.artwork === false` makes zero requests, and
  `front === false` alone does not;
- the setting: defaults, round trip, another version, an unknown size, an
  unknown destination and a name that is not a file name each fall back, and an
  empty map is kept as the user's answer;
- the split: `mbzApply.js` contains no cover call and no `coverartarchive`
  reference; `mbzArt.js` contains no track call at all — no `addCoverAsync`,
  `move2TagAsync` or `commitAsync`, and no cover list read — writes no native
  field and no `ExtendedTags`, and refuses a tag destination (`no-tag-write`);
- the page: `data-covers` matches `coverSizes()`, and the panel's save writes
  exactly the stored destinations, never every size off;
- the window: four tabs in order, the cover panel mapped to the fourth, and the
  page's panel order;
- the folder proposal: the most frequent directory wins, a tie goes to the
  folder the selection reaches first, a single folder offers no choice, and a
  track with no path on disk is ignored;
- the names: a typed extension is kept, a missing one is added from the image
  type, a separator or `..` falls back to the default, and two folder sizes with
  one name write only the first;
- the pictures: a `1200` that answers with the 500 px file is refused with the
  size and the file that hold it, a genuine 1200 is written, an index with no
  `1200` whose original is small is refused too, and a probe that cannot read
  the picture writes the size as before;
- the no-tag rule: the engine contains no cover call, and a choice that names
  a tag destination is refused by name instead of written as a file — the one
  shape that would put MediaMonkey's own PNG in every file again;
- the preview: its temp file is named for the image it holds
  (`typedTempPath`), and a folder size downloads into the album folder itself;
- the scope: `mbzArt.js` writes no `Albums` or `Artists` row, never calls
  `applyCovers2AlbumAsync` or `setAlbumGuidAsync`, and the tab writes no cover
  setting — so a `tagOnly` file gets its art in its own folder and the library
  rows are untouched.

### Checklist

Released as `0.9.0 "Now With Covers"` on 2026-12-06. The three checks at the end
of this list are the ones a person runs by hand in MediaMonkey; they stay open
until someone does.

- [x] `mbzArt.js`: index, image choice, size fallback, the setting, the download
      and the write, with the archive's errors as its own.
- [x] `mbzFetch.js`: the shared queue, spacing and `User-Agent` exported; the
      `covers` cache bag; `CACHE_VERSION` 2.
- [x] The cover tab: preview, rows, the overwrite tick, **Save cover art**,
      status line, and the drawn fallback panel for an installed page that has
      none.
- [x] No tag write: the image is saved in the album folder and the tags are
      left alone, because MediaMonkey re-encodes every picture it stores — a
      76.9 kB JPEG went in and the add answered 402.0 kB of `image/png` (rc24) —
      and no setting or documented call keeps the image as given. A stored
      `tag` or `both` destination reads as off, and a choice that still names
      one is refused rather than written as a file.
- [x] A size sent to the folder only saves a file: the image is downloaded
      straight into the album folder, so no `Cover` is made, no track's cover
      list is touched and nothing is committed — pointing them at the saved file
      put both folder sizes in every tag (rc14), and the `Cover` the old save
      needed stalled the second size of a press (rc15).
- [x] Every image download is bounded: a transfer that stops answering is
      reported for that size instead of leaving the window on its ring.
- [x] A size that is the picture this press already saved is refused before
      anything is written: its own header is read with a ranged request (the
      archive lists a `1200` for a 500 px image and answers it with the 500 px
      bytes), and the status line names the size and the file that hold it.
- [x] A tick is the user's answer: a redraw after the preview lands reads the
      rows on screen first, so an unticked size stays unwritten.
- [x] **Replace a file of that name already in the album folder**: off by
      default, never stored, and the file of that name is deleted before the
      download — so the name set for the size replaces `folder.jpg` instead of
      landing beside it as `cover_2.jpg`, and a file that will not go is refused
      before anything is written.
- [x] The cover tab sits third, before **Tags vs. Library**, on the host's strip
      and on the drawn bar, and the panels follow the same order so an
      installed page and a fresh one hand over the same four.
- [x] The release-group fallback: a release with no approved image — or one the
      lookup reports as `artwork: false` — borrows `/release-group/{id}/`,
      asked after the release's own archive, from the loaded release's group ID
      with the album's native ID behind it, and the tab names the release the
      image came from.
- [x] The folder line: proposed from the selection with its count, the other
      folders offered beside it, and a single-folder album naming its folder
      without a control.
- [x] The folder picker is the window's own dropdown — the folder's name with a
      chevron and the paths under it in the skin's colours (rc11 drew the host's
      `Dropdown` as a bare white box under the row, and a native select's list
      is the browser's) — and the folder line before it is cut to the row with
      an ellipsis, so a long path cannot push the picker out of shape.
- [x] The per-size name fields in the tab and on the configuration page, the
      validation where the name is typed, the collision sentence in both
      places, and the note that a name typed in the tab is not remembered.
- [x] Files outside the library: cover art lands beside the files, the folder
      is proposed from their own paths, and the album and artist rows are
      untouched.
- [x] The preview file is reused by the write, and temp files are deleted when
      another release is loaded and on the window's next open; the close calls
      no host object, and a ring left turning stops in its own tick.
- [x] The configuration page's Cover art group: four sizes, a destination and a
      name each, `data-covers`, and nothing saved when the list fails to draw.
- [x] The configuration page's controls: the checkbox asked for in a `try` with
      a plain one behind it, and the Cover art group asking for nothing skinned
      at all — its selects, text fields and div rows are its own (rc2 and rc3
      lost the group on the host's `Dropdown`, `Edit` and table) — in its own
      container, so its failure cannot take the field list with it, and naming
      what the host refused when it does. No italic note in the group; the
      destination is the page's own dropdown (value line, chevron, bordered
      list), because the panel carries the host's `Checkbox` but not its
      `Dropdown`, and a native select's popup belongs to the browser.
- [x] The Cover art tab's promises: the archive's result and the track's cover
      list read through their own `then` rather than `window.localPromise` (rc2
      threw *promise.then1 is not a function*), and the preview started rather
      than returned into the index's chain.
- [x] The no-tag rule is in the guard: the engine contains no cover call at
      all, and a choice that still names a tag destination is refused by name
      instead of being saved as a file nobody asked for.
- [x] `tests/cover-path.test.js` written, `tests/tag-path.test.js` updated to
      four tabs, and the packager runs both.
- [x] `AGENTS.md`, `TECHNICAL.md` and `README.md` describe the second write path
      and the setting; `info.json` at 0.9.0, test builds on rc channels because
      the cover API cannot be unit-tested.
- [ ] Open the window on a release with front art: the preview draws, one size
      lands in the folder as `cover.jpg`, a second lands beside it under its
      own name, and no track's tag or cover list changes.
- [ ] Open it on a release with `artwork: false`, on one with art but no front,
      and with the archive blocked: three different sentences, no request
      storm, and an unchanged Apply.
- [ ] Test in MediaMonkey on WAV and on MP3, and on a two-folder album: the
      skipped formats are reported, the proposed folder is the one holding most
      of the selection, and the file lands only there.

### Not in 0.9.0

- **Writing cover art into tags.** MediaMonkey stores its own PNG whatever
  picture it is handed: a 500 px JPEG of 76.9 kB went in through `addCoverAsync`
  and the add itself answered 402.0 kB of `image/png` before anything was
  committed, and a second press on another album answered the same way (rc24).
  There is no artwork format setting and no documented call that sets the stored
  picture's format, so a tag copy is a re-encoded image several times the size
  of the cover in every file. 0.9.0 saves the image beside the files instead.
  Picking this up again starts with a host call that stores the picture as it
  arrives — `insertCoverAsync`, or the undocumented track and UI artwork calls
  — and ends with the guard holding that call to a JPEG in the tag.
- Back covers, booklets, medium images, and a picker for the archive's other
  images: the front is the cover, and the other types are counted in the tab.
- Resizing, cropping or converting: a size is what the archive holds.
- Artwork from another provider than the Cover Art Archive. A release group
  with no front image is not a separate case: its first approved image is used,
  as the release's own is.
- Writing one file into every folder the selection spans: the window proposes
  one folder and writes there, so a two-folder album gets artwork where the user
  chose it rather than a copy in each.
- A free folder browser: the choices are the folders the selection already
  occupies, so nobody types a path into the dialog.
- Writing art automatically on every Apply: the button is the confirmation.
- Artwork from the **MusicBrainz IDs…** dialog, the track-list columns or the
  main add-on window.
- The general UI revision (0.8.0): this release changes no existing tab beyond
  adding the fourth.

## Nice to have

- Moved to **0.7.0**: conductor, genre and the other relational credits, with
  the rest of what the release carries.
- **Multiple release countries:** show every country from the release events
  in the window and the release list (for example `US, GB`), while
  `RELEASECOUNTRY` keeps one real code. Add a preferred-country order to the
  configuration, like Picard's Preferred Release Countries: write the first
  release country in that order, and when none matches write the first release
  event. The archive's single `country` field is the fallback. Do not join
  codes with `;`, write blank, or write `XW` unless the archive lists it.

## Backlog

- [x] **MusicBrainz links in the track-list context menu** — right-click a track
      in table view and open its release, release group or artist page directly
      (**MusicBrainz links** submenu, also under Edit → Tag Tools).
- Add ideas here as they come up.
