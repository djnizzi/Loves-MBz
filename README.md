# Loves MBz for MediaMonkey

[![Latest release](https://img.shields.io/github/v/release/djnizzi/Loves-MBz?label=release&sort=semver)](https://github.com/djnizzi/Loves-MBz/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/djnizzi/Loves-MBz/total)](https://github.com/djnizzi/Loves-MBz/releases)
[![MediaMonkey](https://img.shields.io/badge/MediaMonkey-5.0%2B-1f6feb)](https://www.mediamonkey.com/)
[![Platform](https://img.shields.io/badge/platform-Windows-lightgrey)](#install)

![The Tag from MusicBrainz window in MediaMonkey 5, listing the release read
from MusicBrainz beside the fields it can write](docs/lovesmbz-cover.jpg)

**Loves MBz tags your albums from MusicBrainz.** Select the tracks, open **Tag
from MusicBrainz…**, and the add-on reads the release behind the album's
existing MusicBrainz release ID: artist credit, label and catalogue number,
barcode, status, type, country, script, the full track list and the release's
Discogs page. Tick the fields you want, press **Apply**, and the tags are
written track by track. Nothing is written before that click.

## Tag from MusicBrainz

Open it from **Edit → Tag Tools**, the track-list context menu, or its own
button in MediaMonkey's toolbar. It works on one album at a time.

- **It compares before it offers.** Only fields whose MusicBrainz value differs
  from your library are listed, with the current value beside the fetched one;
  a value that differs per track reads `per track`. Everything that already
  matches is left alone.
- **You choose what gets written.** Every field starts ticked, and beside
  **Apply** the footer counts exactly what that click will do — for example
  `Will write 9 field changes on 5 tracks · 2 tag edits`. Untick a field to
  keep your value. **Apply** and **Apply and close** are both primary buttons:
  the skin's own highlight, at the size of any other button. **Apply and close**
  does the same write and then closes the window, unless a track failed — a
  failure is a report to read, so the window stays open.
- **Four tabs, and one table of fields.** **ID and changes** holds the release
  group with its release ID, the release, and the selected tracks. **Fields to
  write** is the one field table: the fields you left on in the add-on's
  configuration, each with the column or Picard tag name it is written as,
  your library's value, the release's, and how many tracks it would change.
  Every field that differs is ticked; a field whose value already matches has
  no tick, because there is nothing to write. Unticking a field skips it for this Apply only — the configuration is what keeps a field out of every
  window. The same tab's **Selected tracks** card carries one tick for a vinyl
  release that prints the side in its track number (`1 1`, `2 1`):
  **MusicBrainz track #s on this vinyl release are side + position on side.
  Match sequentially**, off by default. Ticked, each file's track number is
  matched to the track's position on the release, in order, so `2 1` is track
  6 when side 1 has five. It is never remembered. **Tags vs. Library** is the strip that compares the album's own IDs
  with the files' tags. There is no tag editor: every MusicBrainz
  tag the window offers comes from the release it read, so Apply is the only
  thing that writes a tag. **Cover art**, the fourth, draws the cover, says
  what the library already has and offers each size your configuration leaves
  on, with its own **Save cover art** button. Each tab is one box with a title,
  not a card inside a card.
- **Cover art is saved beside the files.** The configuration page decides, per
  size — 250, 500, 1200 px or the original — whether it is off or saved in the
  album folder under a name of its own; 500 px as `cover-500` is the default.
  The tab reads the Cover Art Archive for the loaded release — and, when that
  release has no cover of its own, for its release group, naming the release
  the image came from — proposes the folder most of the selection sits in (and
  offers the others), and writes nothing until **Save cover art**. A file of
  that name already there is kept and the new image is written beside it as
  `cover_2.jpg`, unless you tick **Replace a file of that name already in the
  album folder**; that tick is never remembered. Tags and artwork stay two
  buttons with two reports, so a failed cover cannot undo an Apply.
- **Cover art is not written into tags in 0.9.0.** MediaMonkey re-encodes every
  picture it stores: a 500 px JPEG of 77 kB went in through its own cover API
  and the same call answered a 402 kB PNG before anything was committed, and
  neither its settings nor its scripting API offers a way to keep the image as
  given. Rather than put a PNG several times the size of the cover in every
  file, this release saves the image in the album folder and leaves the tags
  alone. Writing artwork into tags is planned for a later release, once there
  is a way to make MediaMonkey keep the picture it is given — see
  [ROADMAP.md](ROADMAP.md).
- **The same set from the add-on's own settings.** **Tools → Addons → Loves
  MBz → Configure** opens the field list on a page of its own, saved with OK.
  It is the only place the field set is saved: the window's **Fields to
  write** tab lists exactly the fields the page leaves on. Each row names the column or
  Picard tag it is written as and marks it as an **extended tag** or a
  **MediaMonkey field**. A fresh install opens the page once, with every field
  ticked. The page also carries **Show Tag from MusicBrainz on the MediaMonkey
  toolbar**: untick it and press OK to stop the button being added to the
  right-hand strip. That takes effect the next time MediaMonkey starts; the
  action stays in **Edit → Tag Tools**, the context menu and its hotkey. Under
  it sits **Show the MusicBrainz release page of the first selected track on the
  MediaMonkey toolbar**: tick that and a second, optional icon opens the release
  page of whichever track is selected first, using the release ID the columns
  already show. It is unticked by default, sends no request and writes nothing.
  The **MusicBrainz text** group holds **Write straight quotes, apostrophes
  and dashes** — `"`, `'` and `-` in place of the curly ones — unticked by
  default, so an install that never opens the page still writes exactly what
  the release spells. Ticked, it applies to every name and title Apply fills,
  and the window's field table shows the straightened values. Beside it sits
  **Capitalize every word (The, In)**, also unticked by default, which raises
  the first letter of every word instead of MusicBrainz's sentence case; it
  runs after the straightening, so both can be on together. Neither switch
  touches a link or an ID: the Discogs URL and every MusicBrainz ID are written
  exactly as MusicBrainz sends them.
- **The exact release, not just the right group.** MediaMonkey often matches
  the release group's best-known release rather than the pressing the album is.
  The window's first card lists every release of the group with its date,
  country, format and track count, under the album's release ID field;
  **use this** loads one in place, and the fields, the track comparison and
  **Apply** follow it. A list that could not be read says why, and the window's
  **Retry** button reads it again. A loaded release brings the first tab
  forward. Nothing is written to the album by picking: **Save ID** is still
  what changes the album's release ID.
- **Previous and next walk the album.** With one track selected, the header
  carries **Previous** and **Next**, like Track Properties: they open the
  neighbouring track of the same album in the same window, with its own
  comparison and its own ticks. They write nothing — Apply still decides — and
  a step is a load, so the release already fetched is reused. The buttons are
  there only for a single selected library track, and gone at either end of the
  album.
- **Tracks are matched by disc and track number, never by title.** A library
  track with no counterpart in the release is skipped and counted, so a partial
  match cannot put the wrong title on a track.
- **Tags, not your library.** The album's release ID is the lookup key and is
  never written by a fill; only the **Save ID** field touches the library, and
  only when you press it. Correct a wrong release ID there and the window
  reloads around the new release.
- **The library's IDs and the files' tags are reconciled in the window.** When
  the album's release ID, release-group ID or artist ID differs from the tag the
  files carry, the **Tags vs. Library** tab shows both and offers **Update
  library**: one press writes the tag's ID onto the album or
  artist row, with no question asked — the ID is the one you just chose or the
  window just read. The tag itself is never written by that button; Apply writes
  the release's tags.
- **A silence is retried once.** MusicBrainz sometimes stops answering instead
  of saying it is busy, so a request that times out is asked once more after the
  same 2-second wait, and the summary line says *MusicBrainz did not answer;
  trying again…* while it waits. The first attempt waits 8 seconds and the
  retry the full 20: a dead server costs about half a minute instead of 42
  seconds, and a merely slow one still gets its chance.
- **Test MusicBrainz tells you whether to press Retry at all.** The button in
  the window's top row, before **Retry**, sends three small requests and writes
  the verdict on the footer line: answering (with the seconds), answering
  slowly, up but busy, staying silent, or — when connections fail — whether it
  is their end refusing the add-on or nothing getting through from here. It
  writes nothing and leaves the loaded album alone.
- **Honest when it cannot help.** An album with no release ID gets a **Search
  MusicBrainz** button instead of a guess: there is no search by artist or
  album name, no AcoustID and no disc-ID lookup, so the add-on cannot pick the
  wrong release for you. A busy server, a timeout or a bad ID is reported with
  **Retry** where retrying can help.
- **No API key, one album at a time.** It identifies itself to MusicBrainz,
  keeps requests at least 1.1 s apart, caches the parsed release for half an
  hour, and writes fields, extended tags and one commit per track inside a
  single apply — a failing track is reported while the rest still commit.

While it reads or writes, the window shows it is busy: a small ring turns beside
the header, **Save ID** greys out and the pointer becomes the progress cursor.

## Also in the add-on

MediaMonkey keeps MusicBrainz identifiers in its library database but never
shows them anywhere in the UI. Loves MBz exposes them as three read-only
track-list columns:

| Column | Database source |
|---|---|
| MusicBrainz Release ID | `Albums.MBGID` |
| MusicBrainz Release Group ID | `Albums.MBRGGID` |
| MusicBrainz Artist ID | `Artists.MBGID` (via `ArtistsSongs`) |

An **Edit → Tag Tools → MusicBrainz IDs…** dialog lists the IDs for the
selected tracks, copies them as a tab-separated table, and can set them on the
album or artist behind the selected track. Right-click a track — or use
**Edit → Tag Tools** — and pick **MusicBrainz links** to open its release,
release group or artist page on musicbrainz.org.

Current version: **0.9.1** "Straight Talk". A test build names its channel (for
example `0.9.1-rc1`) in the window footer and in the package, so two builds of
the same number can be told apart.

---

## Install

Download `LovesMBz.mmip` from the [latest release](https://github.com/djnizzi/Loves-MBz/releases/latest),
then in MediaMonkey open **Tools → Addons → Add**, pick the file and restart.

Requires MediaMonkey 5 on Windows. To build the package from source or copy the
folder in for development, see [TECHNICAL.md](TECHNICAL.md).

## Documentation

| Document | Covers |
|---|---|
| [TECHNICAL.md](TECHNICAL.md) | every window and field in detail, the release lookup, the write path, building the `.mmip`, troubleshooting, file layout |
| [AGENTS.md](AGENTS.md) | the write-path contract for anyone changing the tagging engine |
| [CHANGELOG.md](CHANGELOG.md) | the version history |
| [ROADMAP.md](ROADMAP.md) | what has shipped and what is next |

---

2026 · made with ❤️ by NiZ Design
