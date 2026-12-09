'use strict';

/*
 * Loves MBz — turn a MusicBrainz release into library writes.
 *
 * 0.5.0 contract: this module is the only write path. The Tag from
 * MusicBrainz window stages nothing inside MediaMonkey's dialogs and never
 * relies on the group save. applySelectionAsync writes each selected track
 * itself, in this order:
 *
 *   1. the selected native fields
 *   2. one read of Songs.ExtendedTags, one merged write (fill tags and tag
 *      edits together)
 *   3. one commitAsync() per track
 *
 * Library tracks are matched to the release by disc and track number, never by
 * title, because titles are exactly what is being changed. Albums.MBGID and the
 * artist rows are never written here: the release ID is the input, not an
 * output.
 */

(function () {
    var NATIVE_FIELDS = [
        // The album's name, in the same column MediaMonkey's own properties
        // dialog writes: Songs.Album, which is what groups the Albums row. Its
        // key is `albumTitle` so it never collides with `title`, the track's
        // title: both are offered, and they are different fields.
        { key: 'albumTitle', label: _('Album'), scope: 'album', native: 'album' },
        { key: 'albumArtist', label: _('Album artist'), scope: 'album', native: 'albumArtist' },
        { key: 'date', label: _('Date'), scope: 'album', native: 'date', kind: 'date', force: true },
        // Year is deliberately not offered: MediaMonkey keeps one date with the
        // year as its first four digits, and setting the year writes a
        // year-only date over the month and day the date row just wrote.
        { key: 'origDate', label: _('Original date'), scope: 'album', native: 'origDate', kind: 'date' },
        // Original year is deliberately not offered: it lands in the same
        // library field as the original date and overwrote what was there.
        { key: 'publisher', label: _('Labels'), scope: 'album', native: 'publisher' },
        { key: 'title', label: _('Title'), scope: 'track', native: 'title' },
        // Write the integer property. Assigning the string discNumber used to
        // make MediaMonkey commit a dialog early, before the later tracks had
        // their fields staged.
        { key: 'discNumber', label: _('Disc #'), scope: 'track', native: 'discNumberInt', kind: 'int' },
        { key: 'artist', label: _('Artist'), scope: 'track', native: 'artist' },
        { key: 'composer', label: _('Composer'), scope: 'track', native: 'composer' },
        { key: 'lyricist', label: _('Lyricist'), scope: 'track', native: 'lyricist' },
        { key: 'isrc', label: _('ISRC'), scope: 'track', native: 'isrc' }
    ];

    var TAG_FIELDS = [
        { key: 'albumid', label: _('MusicBrainz release ID'), scope: 'album', tag: 'MUSICBRAINZ_ALBUMID' },
        { key: 'releasegroupid', label: _('MusicBrainz release group ID'), scope: 'album', tag: 'MUSICBRAINZ_RELEASEGROUPID' },
        { key: 'albumartistid', label: _('MusicBrainz album artist ID'), scope: 'album', tag: 'MUSICBRAINZ_ALBUMARTISTID' },
        { key: 'albumartists', label: _('Album artist credit'), scope: 'album', tag: 'ALBUMARTISTS' },
        { key: 'barcode', label: _('Barcode'), scope: 'album', tag: 'BARCODE' },
        { key: 'status', label: _('Release status'), scope: 'album', tag: 'RELEASESTATUS' },
        { key: 'type', label: _('Release type'), scope: 'album', tag: 'RELEASETYPE' },
        { key: 'country', label: _('Release country'), scope: 'album', tag: 'RELEASECOUNTRY' },
        { key: 'catalognumber', label: _('Catalogue number'), scope: 'album', tag: 'CATALOGNUMBER' },
        { key: 'discogs', label: _('Discogs URL'), scope: 'album', tag: 'discogs_url' },
        { key: 'originaldate', label: _('Original date (tag)'), scope: 'album', tag: 'originaldate' },
        { key: 'recordingid', label: _('MusicBrainz recording ID'), scope: 'track', tag: 'MUSICBRAINZ_TRACKID' },
        { key: 'releasetrackid', label: _('MusicBrainz release track ID'), scope: 'track', tag: 'MUSICBRAINZ_RELEASETRACKID' },
        { key: 'artistid', label: _('MusicBrainz artist ID'), scope: 'track', tag: 'MUSICBRAINZ_ARTISTID' },
        { key: 'artists', label: _('Artists'), scope: 'track', tag: 'ARTISTS' },
        { key: 'writer', label: _('Writer'), scope: 'track', tag: 'WRITER' },
        { key: 'producer', label: _('Producer'), scope: 'track', tag: 'PRODUCER' },
        { key: 'remixer', label: _('Remixer'), scope: 'track', tag: 'REMIXER' }
    ];

    /* ---------------------------------------------------------------- *
     * The saved set of fields (0.7.1)
     * ---------------------------------------------------------------- */

    var FIELD_SET_KEY = 'lovesMBzFieldSet';
    var FIELD_SET_VERSION = 1;

    /** Every declared field, in table order, with the name it is written as. */
    function fieldCatalogue() {
        return NATIVE_FIELDS.concat(TAG_FIELDS).map(function (def) {
            return {
                key: def.key,
                label: def.label,
                scope: def.scope,
                kind: def.native ? 'native' : 'tag',
                target: def.native || def.tag
            };
        });
    }

    /**
     * The keys a stored set offers. Nothing stored, another version, or a key
     * this build does not declare all mean today's list: the whole catalogue.
     * An empty list is a real answer — the user turned every field off — and the
     * window has to say so rather than quietly offering them again.
     */
    function fieldSetKeys(stored) {
        var all = fieldCatalogue().map(function (field) { return field.key; });

        if (!stored || typeof stored !== 'object') return all;
        if (stored.version !== FIELD_SET_VERSION || !Array.isArray(stored.keys)) return all;

        for (var i = 0; i < stored.keys.length; i++) {
            if (all.indexOf(stored.keys[i]) === -1) return all;
        }

        return stored.keys.slice();
    }

    /**
     * The setting as the host hands it back. MediaMonkey's persistent store
     * keeps an object written with `app.setValue` — it is in persistent.json —
     * but `app.getValue` hands back only scalars and answers `undefined` for
     * that object. 0.7.2-rc3 wrote the set as an object, so every open read
     * nothing and drew the whole catalogue ticked again. The set is JSON text
     * now, and an object, from a host that does hand it back, is still read.
     */
    function storedFieldSet() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) stored = app.getValue(FIELD_SET_KEY, null);
        } catch (e) {
            stored = null;
        }

        if (typeof stored === 'string') {
            try {
                stored = JSON.parse(stored);
            } catch (e) {
                stored = null;
            }
        }

        return stored;
    }

    /** The saved set, or today's list. Reads a setting, never a tag. */
    function readFieldSet() {
        return fieldSetKeys(storedFieldSet());
    }

    /** @returns {boolean} false when the setting could not be written. */
    function writeFieldSet(keys) {
        var list = Array.isArray(keys) ? keys.slice() : [];
        var stored = JSON.stringify({ version: FIELD_SET_VERSION, keys: list });

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(FIELD_SET_KEY, stored);
        } catch (e) {
            return false;
        }

        return true;
    }

    /* ---------------------------------------------------------------- *
     * Straight typography
     * ---------------------------------------------------------------- */

    var STRAIGHTEN_KEY = 'lovesMBzStraightenTypography';
    var CAPITALIZE_KEY = 'lovesMBzCapitalizeWords';

    /*
     * MusicBrainz keeps the typography the sleeve used: curly double quotes,
     * curly apostrophes and en or em dashes. They are how the record spells
     * its title, and they are also the three characters that do not sort, do
     * not search and do not match the plain one a file already holds. This is
     * a setting, not a rule: a fresh install writes exactly what the release
     * says, and only a stored `true` changes the characters.
     */
    var STRAIGHTEN_RULES = [
        // Double quotes, including the low, reversed and angle forms, and the
        // double prime that stands in for one.
        [/[\u00ab\u00bb\u201c\u201d\u201e\u201f\u2033]/g, '"'],
        // Apostrophes and single quotes, the single angle quotes, and the
        // primes and spacing accents some credits use for an apostrophe.
        [/[\u2018\u2019\u201a\u201b\u2032\u2039\u203a\u0060\u00b4]/g, "'"],
        // Hyphen, non-breaking hyphen, figure, en, em and horizontal bar, and
        // the minus sign.
        [/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-']
    ];

    /** The release's text with the three characters a tag field expects. */
    function straightenText(value) {
        var result = String(value === undefined || value === null ? '' : value);

        STRAIGHTEN_RULES.forEach(function (rule) {
            result = result.replace(rule[0], rule[1]);
        });

        return result;
    }

    /** @returns {boolean} true only when the configuration page stored true. */
    function readStraighten() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(STRAIGHTEN_KEY, false);
            }
        } catch (e) {
            stored = null;
        }

        return stored === true;
    }

    /** @returns {boolean} false when the setting could not be written. */
    function writeStraighten(on) {
        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(STRAIGHTEN_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /*
     * Where a word starts: the beginning of the value, after whitespace, and
     * after the punctuation a title puts between words. An apostrophe is not a
     * word start, so `don't` becomes `Don't` and never `Don'T`.
     */
    var CAPITAL_BOUNDARY = /[\s\-\u2010\u2011\u2012\u2013\u2014\u2015\/:\u0028\u005b\u007b!"\u00ab\u00bb\u201c\u201d\u201e\u201f\u2033\u2039\u203a]/;

    /**
     * The first letter of every word raised, and nothing else in the word
     * changed. MusicBrainz writes English titles in sentence case, with `the`,
     * `of` and `in` lowercase; many sleeves print a capital on every word. A
     * word that already carries its own capitals stays as it is, because only
     * a lowercase first letter is raised.
     */
    function capitalizeText(value) {
        var source = String(value === undefined || value === null ? '' : value);
        var result = '';
        var start = true;

        for (var i = 0; i < source.length; i++) {
            var character = source.charAt(i);

            result += start ? character.toUpperCase() : character;
            start = CAPITAL_BOUNDARY.test(character);
        }

        return result;
    }

    /** @returns {boolean} true only when the configuration page stored true. */
    function readCapitalize() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(CAPITALIZE_KEY, false);
            }
        } catch (e) {
            stored = null;
        }

        return stored === true;
    }

    /** @returns {boolean} false when the setting could not be written. */
    function writeCapitalize(on) {
        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(CAPITALIZE_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /*
     * A link or an ID is not prose. A URL's path and query are case-sensitive,
     * and an ID must come back exactly as MusicBrainz sent it, so both switches
     * leave such a value alone. The field name says it as well as the value
     * does: every MusicBrainz ID and the Discogs link are named for what they
     * hold, and the value itself is a link or a MusicBrainz ID.
     */
    var LINK_PATTERN = /:\/\/|^www\./i;
    var MBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    var LINK_OR_ID_KEY = /(?:id|url|uri)$/;

    /** @returns {boolean} true when the value is a link or an identifier. */
    function isLinkOrId(key, value) {
        if (LINK_OR_ID_KEY.test(normalizeTagName(key))) return true;

        var source = text(value);

        return LINK_PATTERN.test(source) || MBID_PATTERN.test(source);
    }

    /**
     * Every string a release supplies, with whichever writing rules the
     * configuration page turned on. One walk over the release's own values, so
     * a title, a name in a credit and a label cannot disagree, and a field
     * added later is covered without a second list to keep in step. The text
     * is straightened first, so the capitalization meets plain characters and
     * a leading quote still starts a word. A link and an ID keep their exact
     * characters, because neither is prose.
     */
    function transformRelease(described) {
        var straighten = readStraighten();
        var capitalize = readCapitalize();

        if (!straighten && !capitalize) return described;

        function change(key, value) {
            if (isLinkOrId(key, value)) return value;

            var result = straighten ? straightenText(value) : value;
            return capitalize ? capitalizeText(result) : result;
        }

        function walk(map) {
            Object.keys(map).forEach(function (key) {
                if (typeof map[key] === 'string') map[key] = change(key, map[key]);
            });
        }

        described.title = change('title', described.title);
        described.artist = change('artist', described.artist);
        walk(described.albumTags);

        described.tracks.forEach(function (track) {
            walk(track.values);
            walk(track.trackTags);
        });

        return described;
    }

    function text(value) {
        return String(value === undefined || value === null ? '' : value).trim();
    }

    function normalizeText(value) {
        return text(value).toLowerCase();
    }

    function normalizeTagName(name) {
        return String(name === undefined || name === null ? '' : name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '');
    }

    /**
     * Picard writes release status, type and country under different names for
     * different file formats. They describe the same value, so they are one
     * field; otherwise writing RELEASECOUNTRY beside an existing
     * "MusicBrainz Album Release Country" creates a duplicate tag.
     */
    var TAG_ALIASES = {
        releasecountry: [
            'musicbrainzalbumcountry',
            'musicbrainzalbumreleasecountry',
            'musicbrainzreleasecountry'
        ],
        releasestatus: [
            'musicbrainzalbumstatus',
            'musicbrainzreleasestatus'
        ],
        releasetype: [
            'musicbrainzalbumtype',
            'musicbrainzreleasetype'
        ]
    };

    function tagNames(name) {
        var wanted = normalizeTagName(name);
        var aliases = TAG_ALIASES[wanted];
        return aliases ? [wanted].concat(aliases) : [wanted];
    }

    function tagMatches(name, wanted) {
        return tagNames(wanted).indexOf(normalizeTagName(name)) !== -1;
    }

    function leadingInt(value) {
        var match = /^\s*(\d+)/.exec(text(value));
        return match ? parseInt(match[1], 10) : 0;
    }

    /**
     * Names without join phrases, in MediaMonkey's multi-value form:
     * "Isaiah Rashad; SZA". The joined credit stays in ARTISTS/ALBUMARTISTS.
     */
    function creditNames(credit) {
        var names = [];

        (credit || []).forEach(function (item) {
            var name = text(item && (item.name || (item.artist && item.artist.name)));
            if (name && names.indexOf(name) === -1) names.push(name);
        });

        return names.join('; ');
    }

    function creditText(credit) {
        var result = '';

        (credit || []).forEach(function (item) {
            if (!item) return;
            result += text(item.name || (item.artist && item.artist.name));
            result += item.joinphrase === undefined || item.joinphrase === null
                ? ''
                : String(item.joinphrase);
        });

        return result.trim();
    }

    function creditIds(credit) {
        var ids = [];

        (credit || []).forEach(function (item) {
            var id = text(item && item.artist && item.artist.id);
            if (id && ids.indexOf(id) === -1) ids.push(id);
        });

        return ids;
    }

    /** Artist names from matching relationship types, without duplicates. */
    function relationNames(relations, types) {
        var names = [];

        (relations || []).forEach(function (relation) {
            if (!relation || types.indexOf(relation.type) === -1) return;

            var name = text(relation.artist && relation.artist.name);
            if (name && names.indexOf(name) === -1) names.push(name);
        });

        return names;
    }

    /**
     * Composer, lyricist and generic writer are work credits, reached from the
     * recording's performance relation. A direct recording relation is accepted
     * too.
     */
    function workRelationNames(recording, types) {
        var names = [];

        function add(relation) {
            if (!relation || types.indexOf(relation.type) === -1) return;

            var name = text(relation.artist && relation.artist.name);
            if (name && names.indexOf(name) === -1) names.push(name);
        }

        ((recording && recording.relations) || []).forEach(function (relation) {
            if (!relation) return;

            add(relation);

            if (!relation.work) return;
            (relation.work.relations || []).forEach(add);
        });

        return names;
    }

    /** Producer and remixer credits can be on the release or the recording. */
    function trackRelationNames(release, recording, type) {
        var names = relationNames(release && release.relations, [type]);

        relationNames(recording && recording.relations, [type]).forEach(function (name) {
            if (names.indexOf(name) === -1) names.push(name);
        });

        return names;
    }

    /** Every label on the release, in order, without duplicates. */
    function labelText(release) {
        var info = (release && release['label-info']) || [];
        var names = [];

        info.forEach(function (item) {
            var name = text(item && item.label && item.label.name);
            if (name && names.indexOf(name) === -1) names.push(name);
        });

        return names.join('; ');
    }

    function catalogNumbers(release) {
        var info = (release && release['label-info']) || [];
        var numbers = [];

        info.forEach(function (item) {
            var catalog = text(item && item['catalog-number']);
            if (catalog && numbers.indexOf(catalog) === -1) numbers.push(catalog);
        });

        return numbers.join(', ');
    }

    function releaseType(release) {
        var group = (release && release['release-group']) || {};
        var types = [];

        if (group['primary-type']) types.push(group['primary-type']);

        (group['secondary-types'] || []).forEach(function (type) {
            if (type) types.push(type);
        });

        return types.join(' + ');
    }

    function discogsUrls(release) {
        if (window.mbzFetch && window.mbzFetch.discogsUrls) {
            return window.mbzFetch.discogsUrls(release);
        }

        return [];
    }

    /**
     * Everything the release supplies, before comparison with the library.
     *
     * `options.sequentialSides` matches a file's track number to the track's
     * position on the release, in order, for a vinyl release whose printed
     * number carries the side as well ("1 1", "1 2", ..., "2 1"). Reading the
     * first integer of "2 1" gives 2, so six tracks share one key; the position
     * is the one number such a release has, and side 2's first track follows
     * the last track of side 1. Off unless the window's tick says so.
     */
    function describeRelease(release, options) {
        release = release || {};

        var sequentialSides = !!(options && options.sequentialSides);

        var group = release['release-group'] || {};
        var credit = release['artist-credit'] || [];
        var albumArtist = creditNames(credit);
        var albumArtistCredit = creditText(credit);
        var albumArtistIds = creditIds(credit).join('; ');
        var date = text(release.date);
        var origDate = text(group['first-release-date']);

        var albumTags = {
            MUSICBRAINZ_ALBUMID: text(release.id),
            MUSICBRAINZ_RELEASEGROUPID: text(group.id),
            MUSICBRAINZ_ALBUMARTISTID: albumArtistIds,
            ALBUMARTISTS: albumArtistCredit,
            BARCODE: text(release.barcode),
            RELEASESTATUS: text(release.status),
            RELEASETYPE: releaseType(release),
            RELEASECOUNTRY: text(release.country),
            CATALOGNUMBER: catalogNumbers(release),
            discogs_url: discogsUrls(release).join(', '),
            originaldate: origDate
        };

        var tracks = [];
        var media = release.media || [];

        media.forEach(function (medium) {
            var disc = leadingInt(medium.position);

            (medium.tracks || []).forEach(function (item, index) {
                var recording = item.recording || {};
                var trackCredit = item['artist-credit'] || credit;
                var composerNames = workRelationNames(recording, ['composer']);
                var writerNames = workRelationNames(recording, ['writer']);

                tracks.push({
                    disc: disc,
                    track: sequentialSides
                        ? (leadingInt(item.position) || index + 1)
                        : (leadingInt(item.number) || leadingInt(item.position)),
                    values: {
                        albumTitle: text(release.title),
                        albumArtist: albumArtist,
                        date: date,
                        origDate: origDate,
                        publisher: labelText(release),
                        title: text(item.title || recording.title),
                        // Read-only metadata for the track table.
                        length: text(item.length),
                        discNumber: disc ? String(disc) : '',
                        artist: creditNames(trackCredit),
                        // A generic writer is the only author information on many
                        // works. Fill Composer from it when no composer exists.
                        composer: (composerNames.length ? composerNames : writerNames).join('; '),
                        lyricist: workRelationNames(recording, ['lyricist']).join('; '),
                        isrc: text((recording.isrcs || [])[0])
                    },
                    albumTags: albumTags,
                    trackTags: {
                        MUSICBRAINZ_TRACKID: text(recording.id),
                        MUSICBRAINZ_RELEASETRACKID: text(item.id),
                        MUSICBRAINZ_ARTISTID: creditIds(trackCredit).join('; '),
                        ARTISTS: creditText(trackCredit),
                        WRITER: writerNames.join('; '),
                        PRODUCER: trackRelationNames(release, recording, 'producer').join('; '),
                        REMIXER: trackRelationNames(release, recording, 'remixer').join('; ')
                    }
                });
            });
        });

        var described = {
            id: text(release.id),
            title: text(release.title),
            artist: creditText(credit),
            albumTags: albumTags,
            tracks: tracks,
            mediaCount: media.length,
            firstDisc: leadingInt(media[0] && media[0].position) || 1
        };

        return transformRelease(described);
    }

    /**
     * Which declared fields the release itself supplies, read before any
     * comparison with the library. The window marks its catalogue from this,
     * not from the plan: the plan carries only the fields that *differ*, so a
     * field that already equals the library's value would otherwise look like
     * a field MusicBrainz did not send.
     *
     * A track-scope field counts as supplied when any track carries it: one
     * track without a composer does not mean the release has no credits.
     */
    function suppliedFields(release) {
        var described = describeRelease(release);
        var tracks = described.tracks || [];
        var supplied = {};

        fieldCatalogue().forEach(function (field) {
            var values;

            if (field.kind === 'tag') {
                values = field.scope === 'album'
                    ? [described.albumTags[field.target]]
                    : tracks.map(function (track) { return track.trackTags[field.target]; });
            } else {
                values = tracks.map(function (track) { return track.values[field.key]; });
            }

            supplied[field.key] = values.some(function (value) { return !!text(value); });
        });

        return supplied;
    }

    function parseTags(value) {
        var raw = text(value);
        if (!raw) return [];

        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : null;
        } catch (e) {
            return null;
        }
    }

    function tagValue(tags, name) {
        if (!Array.isArray(tags)) return '';

        var matches = [];
        for (var i = 0; i < tags.length; i++) {
            if (!tags[i]) continue;
            if (tagMatches(tags[i].title, name)) matches.push(tags[i]);
        }

        if (!matches.length) return '';

        // One entry is the current value, whichever spelling the file uses.
        // Several spellings of a release field are the duplicate this module
        // has to repair, so report no current value and offer the field again.
        // Repeated entries of other tags are left as they were.
        if (matches.length > 1 && tagNames(name).length > 1) return '';
        return text(matches[0].value);
    }

    function fetchValue(def, match) {
        if (def.native) return text(match.values[def.key]);

        var tags = def.scope === 'album' ? match.albumTags : match.trackTags;
        return text(tags[def.tag]);
    }

    /** MediaMonkey stores dates as YYYYMMDD, with 00 for an absent month or day. */
    function isoFromMmDate(value) {
        var digits = /^(\d{4})(\d{2})(\d{2})$/.exec(text(value));
        if (!digits) return '';

        var iso = digits[1];
        if (digits[2] !== '00') iso += '-' + digits[2];
        if (digits[2] !== '00' && digits[3] !== '00') iso += '-' + digits[3];

        return iso;
    }

    function mmDateFromIso(value) {
        var match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(text(value));
        if (!match) return -1;

        return parseInt(match[1] + (match[2] || '00') + (match[3] || '00'), 10);
    }

    function currentValue(def, match) {
        if (def.native) {
            var raw = text(match.track[def.native]);

            if (def.kind === 'date') return isoFromMmDate(raw);

            if (def.kind === 'int') {
                var number = parseInt(raw, 10);
                return number > 0 ? String(number) : '';
            }

            return raw;
        }

        return tagValue(match.tags, def.tag);
    }

    function summarise(values) {
        var unique = [];

        values.forEach(function (value) {
            var normalized = normalizeText(value);
            if (!unique.some(function (item) { return item.normalized === normalized; })) {
                unique.push({ normalized: normalized, value: value });
            }
        });

        if (!unique.length) return '';
        if (unique.length === 1) return unique[0].value;
        return _('Mixed');
    }

    function collectTracks(list) {
        var tracks = [];
        if (!list) return tracks;

        // SharedList.getValue() requires a read lock; without one MediaMonkey
        // raises "Read lock not acquired!" and the window never loads.
        function collect() {
            var count = list.count || 0;

            for (var i = 0; i < count; i++) {
                var track = list.getValue(i);
                if (track) tracks.push(track);
            }
        }

        if (typeof list.locked === 'function') list.locked(collect);
        else collect();

        return tracks;
    }

    /**
     * The selected tracks as a plain array. A shared tracklist is returned
     * before it is populated, so wait for whenLoaded() first and copy the
     * values under a read lock.
     */
    async function collectSelectionAsync(source) {
        if (Array.isArray(source)) return source.filter(function (track) { return !!track; });

        var list = source;
        if (list && typeof list.whenLoaded === 'function') {
            try {
                list = (await list.whenLoaded()) || list;
            } catch (e) {
                // keep the list we were given
            }
        }

        return collectTracks(list);
    }

    function albumReleaseIdAsync(albumId) {
        var id = parseInt(albumId, 10);
        if (!(id > 0)) return Promise.resolve('');

        var mbz = window.mbzMbgid;
        if (mbz && typeof mbz.releaseIdForAlbum === 'function') {
            var cached = text(mbz.releaseIdForAlbum(id));
            if (cached) return Promise.resolve(cached);
        }

        if (typeof app === 'undefined' || !app.db || !app.db.getQueryResultAsync) {
            return Promise.resolve('');
        }

        return Promise.resolve(app.db.getQueryResultAsync(
            'SELECT MBGID FROM Albums WHERE ID = ' + id
        )).then(function (res) {
            var value = res && !res.eof ? text(res.fields.getValue(0)) : '';
            return value === '0' ? '' : value;
        }, function () {
            return '';
        });
    }

    /**
     * The one place that decides what Tag from MusicBrainz works on. The entry
     * point and the window both call it, so they cannot disagree.
     *
     * @param {Object|Array} source selected tracklist or an array of tracks
     * @returns {Promise<{tracks: Array, songIds: number[], albumIds: number[],
     *   albumId: number, releaseIds: Object, releaseId: string,
     *   sharedRelease: boolean, multiAlbum: boolean, albumName: string,
     *   albumNameConflict: boolean, tagOnly: boolean, outOfLibrary: boolean}>}
     */
    /**
     * The album names the selection carries, in the order they appear. Files
     * outside the library have no album row, so the name in their tags is the
     * only thing that can scope them: every selected track must carry the same
     * one, and all of them carrying none is allowed.
     */
    function albumNameScope(tracks) {
        var names = [];
        var first = '';

        (tracks || []).forEach(function (track) {
            var name = text(track && track.album);
            if (!first && name) first = name;

            var key = normalizeText(name);
            if (names.indexOf(key) === -1) names.push(key);
        });

        return {
            albumName: first,
            albumNameConflict: names.length > 1
        };
    }

    async function resolveTagScope(source) {
        var tracks = await collectSelectionAsync(source);
        var albumIds = [];
        var songIds = [];
        var outOfLibrary = false;

        tracks.forEach(function (track) {
            if (!(parseInt(track && track.id, 10) > 0)) outOfLibrary = true;
        });
        var names = albumNameScope(tracks);

        tracks.forEach(function (track) {
            var albumId = parseInt(track && track.idalbum, 10);
            if (albumId > 0 && albumIds.indexOf(albumId) === -1) albumIds.push(albumId);

            var songId = parseInt(track && track.id, 10);
            if (songId > 0 && songIds.indexOf(songId) === -1) songIds.push(songId);
        });

        var releaseIds = {};
        var unique = [];

        for (var i = 0; i < albumIds.length; i++) {
            var releaseId = await albumReleaseIdAsync(albumIds[i]);
            releaseIds[albumIds[i]] = releaseId;
            if (releaseId && unique.indexOf(releaseId) === -1) unique.push(releaseId);
        }

        return {
            tracks: tracks,
            songIds: songIds,
            albumIds: albumIds,
            albumId: albumIds.length ? albumIds[0] : 0,
            releaseIds: releaseIds,
            releaseId: unique.length === 1 ? unique[0] : '',
            sharedRelease: unique.length === 1 && !!unique[0],
            multiAlbum: albumIds.length > 1,
            albumName: names.albumName,
            albumNameConflict: names.albumNameConflict,
            // No album row at all: the selection is files, and their tags are
            // the only thing Apply may write. Nothing here touches Albums or
            // Artists, because outside the library there is no such row.
            tagOnly: albumIds.length === 0,
            outOfLibrary: outOfLibrary
        };
    }

    /**
     * The values to write for one track, before anything is saved. Matched by
     * disc and track number; values that already match are left out, and each
     * field reports the library's current value beside the fetched one.
     *
     * `options.sequentialSides` is passed to `describeRelease`, so the window's
     * vinyl tick reaches every value this plan builds.
     *
     * @returns {Promise<{matched: boolean, releaseTitle: string,
     *   matchedByNumberOnly: boolean, release: Object, native: Object,
     *   tags: Array<{title: string, value: string}>, labels: string[],
     *   fields: Array}>}
     */
    async function buildPendingAsync(track, release, tagsText, options) {
        var described = describeRelease(release, options);
        var disc = leadingInt(track.discNumber);
        var number = leadingInt(track.trackNumber);

        function findTrack(wantedDisc, wantedNumber) {
            for (var i = 0; i < described.tracks.length; i++) {
                if (described.tracks[i].disc === wantedDisc &&
                    described.tracks[i].track === wantedNumber) {
                    return described.tracks[i];
                }
            }

            return null;
        }

        /**
         * Number-only matching, for files with no disc tag: MediaMonkey keeps
         * one album row per disc, and per-disc rips often carry no DISC tag. The
         * number has to belong to exactly one medium, so a 2-CD release cannot
         * silently match the wrong disc.
         */
        function findByNumber(wantedNumber) {
            var found = null;

            for (var i = 0; i < described.tracks.length; i++) {
                var candidate = described.tracks[i];
                if (candidate.track !== wantedNumber) continue;
                if (found && found.disc !== candidate.disc) return null;
                found = candidate;
            }

            return found;
        }

        var item = findTrack(disc, number);

        if (!item && !disc) item = findByNumber(number);
        if (!item && described.mediaCount === 1) item = findTrack(described.firstDisc, number);

        var result = {
            matched: !!item,
            releaseTitle: text(release && release.title),
            matchedByNumberOnly: !!item && !(item.disc > 0 && item.disc === disc),
            release: item ? {
                disc: item.disc,
                track: item.track,
                title: text(item.values.title),
                // The track's credit on the release, which equals the release
                // artist unless the release carries per-track credits.
                artist: text(item.values.artist),
                length: text(item.values.length),
                isrc: text(item.values.isrc),
                recordingId: text(item.trackTags.MUSICBRAINZ_TRACKID)
            } : null,
            native: {},
            tags: [],
            labels: [],
            fields: []
        };

        if (!item) return result;

        var tags = [];
        try {
            var currentTags = tagsText === undefined
                ? await readTrackTagsAsync(track)
                : tagsText;
            tags = parseTags(currentTags) || [];
        } catch (e) {
            tags = [];
        }

        function addField(def, kind, value, current) {
            result.labels.push(def.label + ': ' + value);
            result.fields.push({
                key: def.key,
                label: def.label,
                kind: kind,
                native: def.native || '',
                tag: def.tag || '',
                value: value,
                display: value,
                current: current
            });
        }

        NATIVE_FIELDS.forEach(function (def) {
            var value = text(item.values[def.key]);
            if (!value) return;

            var current = currentValue(def, { track: track, tags: tags });
            if (normalizeText(value) === normalizeText(current)) return;

            result.native[def.native] = def.kind === 'date'
                ? mmDateFromIso(value)
                : def.kind === 'int' ? parseInt(value, 10) : value;
            addField(def, 'native', value, current);
        });

        TAG_FIELDS.forEach(function (def) {
            var value = text(def.scope === 'album' ? item.albumTags[def.tag] : item.trackTags[def.tag]);
            if (!value) return;

            var current = tagValue(tags, def.tag);
            if (normalizeText(value) === normalizeText(current)) return;

            result.tags.push({ title: def.tag, value: value });
            addField(def, 'tag', value, current);
        });

        return result;
    }

    /**
     * The field rows for a whole selection: one row per field, with values that
     * differ per track collapsed instead of one row per value.
     *
     * @param {Array<{pending: Object}>} work
     * @returns {Array<{key: string, label: string, kind: string, value: string,
     *   perTrack: boolean, currentText: string, changes: number, total: number}>}
     */
    function aggregateFields(work) {
        var order = [];
        var byKey = {};

        (work || []).forEach(function (item) {
            var pending = item && item.pending;
            if (!pending) return;

            (pending.fields || []).forEach(function (field) {
                var entry = byKey[field.key];

                if (!entry) {
                    entry = byKey[field.key] = {
                        key: field.key,
                        label: field.label,
                        kind: field.kind,
                        native: field.native || '',
                        tag: field.tag || '',
                        values: [],
                        currents: [],
                        changes: 0,
                        total: (work || []).length
                    };
                    order.push(entry);
                }

                entry.changes++;
                if (entry.values.indexOf(field.display) === -1) entry.values.push(field.display);
                if (entry.currents.indexOf(field.current) === -1) entry.currents.push(field.current);
            });
        });

        order.forEach(function (entry) {
            entry.perTrack = entry.values.length > 1;
            entry.value = entry.perTrack ? '' : entry.values[0];
            entry.currentText = summarise(entry.currents);
        });

        return order;
    }

    /**
     * Builds the work for the selected tracks. Each track is matched against
     * the release by disc and track number; tracks without a library song or
     * without a match are counted, not written.
     *
     * @param {Array} tracks
     * @param {Object|null} release
     * @param {Map<number, string>|null} tagsById
     * @returns {Promise<Object>}
     */
    async function buildSelectionPlanAsync(tracks, release, tagsById, options) {
        var described = describeRelease(release, options);
        var list = (tracks || []).filter(function (track) { return !!track; });
        var entries = [];
        var work = [];
        var skipped = { noLibrary: 0, noAlbum: 0, unmatched: 0, same: 0 };

        for (var i = 0; i < list.length; i++) {
            var track = list[i];
            var songId = parseInt(track && track.id, 10) || 0;
            var albumId = parseInt(track && track.idalbum, 10) || 0;

            // A file outside the library has no song row to read: its tags are
            // read from the track itself in buildPendingAsync and written back
            // with commitAsync. Only a track with neither a row nor a file is
            // skipped.
            if (!(songId > 0) && !text(track && track.path)) {
                skipped.noLibrary++;
                continue;
            }

            if (!(albumId > 0)) skipped.noAlbum++;

            var tagsText;
            if (tagsById && typeof tagsById.has === 'function' && tagsById.has(songId)) {
                tagsText = tagsById.get(songId);
            }

            var pending = await buildPendingAsync(track, release, tagsText, options);
            var entry = {
                track: track,
                songId: songId,
                albumId: albumId,
                disc: leadingInt(track.discNumber),
                number: leadingInt(track.trackNumber),
                title: text(track.title),
                artist: text(track.artist),
                pending: pending,
                matched: !!pending.matched,
                changes: pending.matched ? (pending.fields || []).length : 0,
                changed: !!(pending.matched && pending.fields && pending.fields.length)
            };

            entries.push(entry);

            if (!pending.matched) {
                skipped.unmatched++;
                continue;
            }

            if (!entry.changed) skipped.same++;
            else work.push(entry);
        }

        return {
            release: {
                id: described.id,
                title: described.title,
                artist: described.artist,
                trackCount: described.tracks.length
            },
            entries: entries,
            work: work,
            fields: aggregateFields(work),
            skipped: skipped,
            total: entries.length
        };
    }

    /**
     * Merges canonical tags into an existing array. A tag already present under
     * any file-format name keeps that raw title, and duplicate aliases collapse
     * into the first entry; new tags are appended. Unrelated tags keep their
     * order.
     */
    function mergeTags(tags, writes) {
        var result = Array.isArray(tags) ? tags.slice() : [];

        (writes || []).forEach(function (write) {
            var value = text(write && write.value);
            var title = text(write && write.title);
            if (!title || !value) return;

            var matchIndex = -1;
            var matchTitle = '';

            for (var i = 0; i < result.length; i++) {
                if (!result[i]) continue;
                if (!tagMatches(result[i].title, title)) continue;

                if (matchIndex < 0) {
                    matchIndex = i;
                    matchTitle = String(result[i].title || title);
                } else {
                    result.splice(i, 1);
                    i--;
                }
            }

            if (matchIndex < 0) {
                result.push({ title: title, value: value });
            } else {
                result[matchIndex] = { title: matchTitle, value: value };
            }
        });

        return result;
    }

    /**
     * Applies the tag table's edits to one track's array: an edit addresses the
     * stored title and occurrence, an empty value removes that tag, and an add
     * appends the value only when the track does not already carry that tag.
     */
    function applyTagEdits(tags, edits) {
        var source = Array.isArray(tags) ? tags.slice() : [];
        var positions = {};
        var removed = {};
        var added = [];
        var applied = 0;

        source.forEach(function (tag, index) {
            var title = text(tag && tag.title);
            if (!positions[title]) positions[title] = [];
            positions[title].push(index);
        });

        function existingIndex(title) {
            var indexes = positions[title];
            if (!indexes) return -1;

            for (var i = 0; i < indexes.length; i++) {
                if (!removed[indexes[i]]) return indexes[i];
            }

            return -1;
        }

        (edits || []).forEach(function (edit) {
            var title = text(edit && edit.title);
            if (!title) return;

            var value = edit && edit.deleted ? '' : text(edit && edit.value);

            if (edit && edit.add) {
                // A cleared pending row is a cancelled add, not a deletion.
                if (!value) return;

                var index = existingIndex(title);
                if (index >= 0) {
                    if (text(source[index].value) === value) return;
                    source[index] = Object.assign({}, source[index], { value: value });
                    applied++;
                    return;
                }

                added.push({ title: title, value: value });
                applied++;
                return;
            }

            var occurrence = parseInt(edit && edit.occurrence, 10);
            if (!(occurrence >= 0)) return;

            var indexes = positions[title];
            var target = indexes ? indexes[occurrence] : undefined;
            if (target === undefined) return;

            if (!value) {
                removed[target] = true;
                applied++;
                return;
            }

            if (text(source[target].value) === value) return;
            source[target] = Object.assign({}, source[target], { value: value });
            applied++;
        });

        return {
            tags: source.filter(function (tag, index) { return !removed[index]; }).concat(added),
            applied: applied
        };
    }

    function refreshLibrary() {
        try {
            if (typeof app !== 'undefined' && app.db && app.db.clearCache) app.db.clearCache();
            if (typeof uitools !== 'undefined' && uitools.refreshView) uitools.refreshView();
        } catch (e) {
            // refreshing is best effort; the writes are already committed
        }
    }

    /*
     * A locked file or a stalled save can leave one step pending forever, which
     * stopped the whole run with the window stuck on "Writing...". Each step
     * gets a deadline, so that track is reported and the rest still commit.
     */
    var WRITE_TIMEOUT_MS = 30000;

    function withTimeout(promise, ms, message) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                reject(new Error(message));
            }, ms);

            Promise.resolve(promise).then(function (value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    /*
     * Reading a file's tags goes through MediaMonkey's own file reader, which
     * can stall the same way a save does. Every read the window and the plan
     * builder make gets a deadline, so neither can sit on "Reading the files'
     * tags..." forever.
     */
    var READ_TAGS_TIMEOUT_MS = 5000;

    function readTrackTagsAsync(track, ms) {
        if (!track || typeof track.getExtendedTagsAsync !== 'function') {
            return Promise.resolve('');
        }

        return withTimeout(track.getExtendedTagsAsync(), ms || READ_TAGS_TIMEOUT_MS,
            _('Reading the extended tags timed out.'));
    }

    /**
     * The only write path. For every selected track: the ticked native fields,
     * then one read and one merged ExtendedTags write (fill tags and tag edits
     * together), then commitAsync(). A failing track is reported and the rest
     * still commit.
     *
     * @param {Object} plan buildSelectionPlanAsync result; may be the empty
     *   plan of an album without a release when only tags are edited
     * @param {string[]} keys field keys to fill
     * @param {Array<{title: string, occurrence?: number, value: string,
     *   add?: boolean, deleted?: boolean}>} tagEdits tag table edits
     * @param {Function} [onProgress] called with (index, total) before each
     *   track, so the window can show where the run is
     * @returns {Promise<{total: number, updated: number, skipped: number,
     *   noMatch: number, unchanged: number, tagWrites: number,
     *   failed: Array<{title: string, error: string}>}>}
     */
    async function applySelectionAsync(plan, keys, tagEdits, onProgress) {
        var wanted = {};
        (keys || []).forEach(function (key) { wanted[key] = true; });

        var edits = (tagEdits || []).filter(function (edit) { return !!(edit && edit.title); });
        var entries = (plan && (plan.entries || plan.work)) || [];
        var result = {
            total: entries.length,
            updated: 0,
            skipped: 0,
            noMatch: 0,
            unchanged: 0,
            tagWrites: 0,
            failed: []
        };

        for (var i = 0; i < entries.length; i++) {
            if (typeof onProgress === 'function') {
                try { onProgress(i, entries.length, entries[i]); } catch (e) { /* reporting must not stop a write */ }
            }

            var entry = entries[i];
            var track = entry && entry.track;
            var pending = (entry && entry.pending) || { matched: false, fields: [], native: {} };
            var touched = false;
            var tagsWritten = false;

            try {
                if (!track) throw new Error(_('This track is not in the library.'));

                var nativeFields = (pending.fields || []).filter(function (field) {
                    return field.kind === 'native' && wanted[field.key];
                });

                if (nativeFields.length) {
                    if (track.beginUpdate) track.beginUpdate();

                    nativeFields.forEach(function (field) {
                        var value = pending.native ? pending.native[field.native] : undefined;
                        if (value === undefined || value === '') return;

                        track[field.native] = value;
                        touched = true;
                    });

                    if (track.endUpdate) track.endUpdate();
                }

                var writes = (pending.fields || []).filter(function (field) {
                    return field.kind === 'tag' && wanted[field.key] && !!text(field.value);
                }).map(function (field) {
                    return { title: field.tag, value: text(field.value) };
                });

                if (writes.length || edits.length) {
                    var current = parseTags(await withTimeout(track.getExtendedTagsAsync(),
                        WRITE_TIMEOUT_MS, _('Reading the extended tags timed out.')));
                    if (!Array.isArray(current)) {
                        throw new Error(_('The extended tags of this track could not be read as JSON.'));
                    }

                    // One array, one write: the fill tags and the tag table
                    // edits are merged together even when they touch the same
                    // track.
                    var merged = mergeTags(current, writes);
                    var applied = 0;

                    if (edits.length) {
                        var edited = applyTagEdits(merged, edits);
                        merged = edited.tags;
                        applied = edited.applied;
                    }

                    if (writes.length || applied) {
                        await withTimeout(track.setExtendedTagsAsync(merged.length ? JSON.stringify(merged) : ''),
                            WRITE_TIMEOUT_MS, _('Writing the extended tags timed out.'));
                        touched = true;
                        tagsWritten = true;
                    }
                }

                if (touched) {
                    if (track.commitAsync) {
                        await withTimeout(track.commitAsync(), WRITE_TIMEOUT_MS,
                            _('Saving the track timed out.'));
                    }
                    result.updated++;
                    if (tagsWritten) result.tagWrites++;
                } else {
                    result.skipped++;
                    if (!pending.matched) result.noMatch++;
                    else result.unchanged++;
                }
            } catch (error) {
                result.failed.push({
                    title: text(track && track.title) || ('#' + ((entry && entry.songId) || 0)),
                    error: error && error.message ? error.message : String(error)
                });
            }
        }

        refreshLibrary();
        return result;
    }

    window.mbzApply = {
        fieldCatalogue: fieldCatalogue,
        suppliedFields: suppliedFields,
        readFieldSet: readFieldSet,
        writeFieldSet: writeFieldSet,
        describeRelease: describeRelease,
        straightenText: straightenText,
        capitalizeText: capitalizeText,
        readStraighten: readStraighten,
        writeStraighten: writeStraighten,
        readCapitalize: readCapitalize,
        writeCapitalize: writeCapitalize,
        collectTracks: collectTracks,
        collectSelectionAsync: collectSelectionAsync,
        resolveTagScope: resolveTagScope,
        buildPendingAsync: buildPendingAsync,
        readTrackTagsAsync: readTrackTagsAsync,
        buildSelectionPlanAsync: buildSelectionPlanAsync,
        aggregateFields: aggregateFields,
        applySelectionAsync: applySelectionAsync,
        mergeTags: mergeTags,
        applyTagEdits: applyTagEdits,
        parseTags: parseTags,
        tagNameMatches: tagMatches
    };
})();
