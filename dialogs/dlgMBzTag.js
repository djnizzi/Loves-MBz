'use strict';

/*
 * Loves MBz — Tag from MusicBrainz.
 *
 * One window does the whole job: it reads the release behind the selected
 * album's Albums.MBGID, compares it with the selection, and writes only what
 * the user ticks when Apply is pressed. MusicBrainz extended-tag editing lives
 * here too, ported from the old Track Properties tab.
 *
 * 0.5.0 contract: the add-on never writes inside MediaMonkey's dialogs. Every
 * write goes through mbzApply.applySelectionAsync — per track, native fields
 * first, then one merged ExtendedTags write, then commitAsync().
 */

localRequirejs('mbzFetch');
localRequirejs('mbzApply');
localRequirejs('mbzArt');
localRequirejs('mbzMbgid');

/*
 * The build this window belongs to, shown in the footer. Keep it equal to
 * info.json: tests/tag-path.test.js fails when the two disagree.
 * MediaMonkey only accepts a three-number manifest version, so a test build
 * carries its channel separately, so a test build names it there.
 */
var ADDON_VERSION = '0.9.0';
    var BUILD_CHANNEL = 'rc24';   // '' for a release build

/* Filled in by tools/build-mmip.js; empty when the dialog runs from source. */
var BUILD_TIME = '2026-12-06 12:04';

/* Restored whenever a release finally loads, so an error note does not linger. */
var DEFAULT_NOTE = _('Nothing is written until Apply. Closing the window writes nothing.');

var MBZ_TAG_ENTITY_LABELS = {
    release: _('release'),
    'release-group': _('release group'),
    artist: _('artist'),
    recording: _('recording'),
    track: _('track'),
    work: _('work'),
    label: _('label')
};

/* The MusicBrainz IDs that also live on the Albums and Artists rows. */
var MBZ_TAG_NATIVE_FIELDS = [
    { key: 'release', title: 'MUSICBRAINZ_ALBUMID', label: _('Release ID'), column: 'MBGID', nativeKey: 'releaseId' },
    { key: 'releaseGroup', title: 'MUSICBRAINZ_RELEASEGROUPID', label: _('Release group ID'), column: 'MBRGGID', nativeKey: 'releaseGroupId' },
    { key: 'artist', title: 'MUSICBRAINZ_ARTISTID', label: _('Artist ID') }
];

function mbzTagText(value) {
    return String(value === undefined || value === null ? '' : value).trim();
}

/** MediaMonkey stores multi-value artists internally; show the readable form. */
function mbzTagArtistText(value) {
    var artist = mbzTagText(value);
    try {
        if (typeof utils !== 'undefined' && utils.multiString2VisualString) {
            artist = utils.multiString2VisualString(artist);
        }
    } catch (e) {
        // keep the raw value
    }
    return artist;
}

/*
 * MediaMonkey's own dialogs never use a native <input> or <select>: those take
 * the browser's oversized generic styling, and no stylesheet can win against
 * it. `Edit` and `Dropdown` are the skinned controls, built from a plain div
 * and initialized by the host (their classes come from commonControls.js).
 */
function mbzTagControl(element) {
    if (!element) return null;

    if (!element.controlClass && typeof initializeControl === 'function') {
        try { initializeControl(element); } catch (e) { /* not a control root */ }
    }

    return element.controlClass || null;
}

function mbzTagFieldValue(element) {
    var control = mbzTagControl(element);
    if (control) return mbzTagText(control.value);
    return element ? mbzTagText(element.value) : '';
}

function mbzTagSetFieldValue(element, value) {
    var control = mbzTagControl(element);
    if (control) { control.value = value; return; }
    if (element) element.value = value;
}

function mbzTagErrorText(error) {
    if (!error) return '';
    return error.message ? error.message : String(error);
}

function mbzTagShortGuid(value) {
    var text = String(value || '');
    return text.length > 14 ? text.slice(0, 8) + '\u2026' : text;
}

function mbzTagEntityLabel(entity) {
    return MBZ_TAG_ENTITY_LABELS[entity] || entity;
}

function mbzTagLength(ms) {
    var total = parseInt(ms, 10);
    if (!(total > 0)) return '';

    var seconds = Math.round(total / 1000);
    var minutes = Math.floor(seconds / 60);
    var rest = seconds % 60;

    return minutes + ':' + (rest < 10 ? '0' : '') + rest;
}

function mbzTagCell(value, className) {
    var td = document.createElement('td');
    td.textContent = mbzTagText(value);
    if (className) td.className = className;
    return td;
}

function mbzTagCredit(release) {
    var credit = (release && release['artist-credit']) ? release['artist-credit'] : [];
    var text = '';

    for (var i = 0; i < credit.length; i++) {
        var item = credit[i];
        if (!item) continue;
        text += mbzTagText(item.name || (item.artist && item.artist.name));
        text += item.joinphrase === undefined || item.joinphrase === null
            ? ''
            : String(item.joinphrase);
    }

    return text;
}

function mbzTagType(release) {
    var group = (release && release['release-group']) ? release['release-group'] : {};
    var types = [];

    if (group['primary-type']) types.push(group['primary-type']);

    var secondary = group['secondary-types'] || [];
    for (var i = 0; i < secondary.length; i++) {
        if (secondary[i]) types.push(secondary[i]);
    }

    return types.join(' + ');
}

function mbzTagScript(release) {
    var text = (release && release['text-representation']) ? release['text-representation'] : {};
    var parts = [];

    if (text.script) parts.push(text.script);
    if (text.language) parts.push(text.language);

    return parts.join(' / ');
}

function mbzTagLabel(release) {
    var info = (release && release['label-info']) ? release['label-info'] : [];
    var parts = [];

    for (var i = 0; i < info.length; i++) {
        var item = info[i] || {};
        var name = mbzTagText(item.label && item.label.name);
        var catalog = mbzTagText(item['catalog-number']);

        if (name && catalog) parts.push(name + ' (' + catalog + ')');
        else if (name) parts.push(name);
        else if (catalog) parts.push(catalog);
    }

    return parts.join(', ');
}

function mbzTagReleaseTrackCount(release) {
    var total = 0;
    var media = (release && release.media) || [];

    for (var i = 0; i < media.length; i++) {
        total += (media[i].tracks || []).length;
    }

    return total;
}

/** Escapes a value for the quoted Lucene phrase of the MusicBrainz search. */
function mbzTagSearchEscape(value) {
    var text = String(value === undefined || value === null ? '' : value);
    var slash = String.fromCharCode(92);
    return text.split(slash).join(slash + slash).split('"').join(slash + '"');
}

function mbzTagSearchUrl(album, artist) {
    var title = mbzTagText(album);
    var credit = mbzTagText(artist);
    var parts = [];

    credit = credit.split(';')[0].trim();

    if (title) parts.push('release:"' + mbzTagSearchEscape(title) + '"');
    if (credit) parts.push('artist:"' + mbzTagSearchEscape(credit) + '"');
    if (!parts.length) return '';

    return 'https://musicbrainz.org/search?query=' +
        encodeURIComponent(parts.join(' AND ')) +
        '&type=release&method=advanced';
}

function init(params) {
    var wnd = this;
    wnd.title = (params && params.title) ? params.title : _('Tag from MusicBrainz');
    wnd.resizeable = true;

    var apply = window.mbzApply;
    var fetch = window.mbzFetch;
    var art = window.mbzArt;
    var mbz = window.mbzMbgid;

    var sourceList = (params && params.tracks) || null;
    var forced = !!(params && params.treatAsOneRelease);

    var UI = {
        summary: qid('summary'),
        working: qid('working'),
        btnRetry: qid('btnRetry'),
        btnProbe: qid('btnProbe'),
        // Built by ensureStepButtons() when the installed page has none.
        btnPrevTrack: qid('btnPrevTrack'),
        btnNextTrack: qid('btnNextTrack'),
        btnApplyClose: qid('btnApplyClose'),
        warning: qid('warning'),
        searchRow: qid('searchRow'),
        btnSearch: qid('btnSearch'),
        searchStatus: qid('searchStatus'),
        linksBar: qid('linksBar'),
        releaseCard: qid('releaseCard'),
        groupCard: qid('groupCard'),
        groupRows: qid('groupRows'),
        metaScroll: qid('metaScroll'),
        scrollColumn: qid('scrollColumn'),
        meta: qid('meta'),
        metaRows: qid('metaRows'),
        albumIdRow: qid('albumIdRow'),
        albumIdValue: qid('albumIdValue'),
        btnSaveAlbumId: qid('btnSaveAlbumId'),
        albumIdStatus: qid('albumIdStatus'),
        // Fields to write is not in the page: `panelTagSet` is its mount point
        // and `buildFieldSetPanel()` sets `UI.fieldRows` from there, so neither
        // name goes through qid(). `ensureTabs()` drops a stale card.
        trackSection: qid('trackSection'),
        trackRows: qid('trackRows'),
        divergeBar: qid('divergeBar'),
        panelDiverge: qid('panelDiverge'),
        panelCover: qid('panelCover'),
        divergeStatus: qid('divergeStatus'),
        divergeSpinner: qid('divergeSpinner'),
        divergeStatusText: qid('divergeStatusText'),
        btnApply: qid('btnApply'),
        pendingSummary: qid('pendingSummary'),
        buildStamp: qid('buildStamp'),
        applyStatus: qid('applyStatus'),
        panelChanges: qid('panelChanges'),
        panelTagSet: qid('panelTagSet'),
        note: qid('note'),
        // Built by ensureCoverPanel(): the panel is a mount point in the page
        // and the rows are drawn here, so a page older than the tab gets the
        // same one instead of a second, thinner copy.
        coverPanelMounted: false
    };

    var state = {
        scope: null,
        release: null,
        hasRelease: false,
        groupReleases: [],
        groupMessage: '',
        groupRetryable: false,
        // The group card previews five releases; this says whether the handle
        // has opened the rest.
        groupExpanded: false,
        pickedReleaseId: '',
        plan: null,
        // The selection's MusicBrainz tags, read for the strip and as the
        // release ID fallback. The window never writes them (0.7.2): every one
        // of those tags comes from the release it just read.
        rows: [],
        tagsById: null,
        tagsUnreadable: false,
        fileTagLists: null,
        fileReleaseId: '',
        natives: null,
        groupIds: [],
        groupNative: null,
        groupArtists: null,
        artists: [],
        albumTracks: 0,
        busy: false,
        libraryBusy: false,
        libraryStatus: '',
        readOnly: false,
        offered: null           // the saved set: the fields the window offers
    };

    var searchUrl = '';
    var countToken = 0;

    /**
     * Guidance is italic by default; only a loaded release title is data and
     * stays upright. The style is set inline as well as by class: the host's
     * sheet can reset a label's font, and MediaMonkey keeps the dialog page it
     * first loaded while reading this script again, so the page on screen can be
     * older than the class the markup below would give it.
     */
    function setSummary(text, info) {
        if (!UI.summary) return;
        if (typeof info === 'undefined') info = true;

        UI.summary.textContent = text;
        UI.summary.classList.toggle('mbzInfo', !!info);

        if (UI.summary.style) {
            if (info && UI.summary.style.setProperty) {
                UI.summary.style.setProperty('font-style', 'italic', 'important');
            } else if (UI.summary.style.removeProperty) {
                UI.summary.style.removeProperty('font-style');
            }
        }
    }

    /* The labels that carry sentences rather than values. */
    var INFO_LABELS = ['summary', 'warning', 'searchStatus', 'albumIdStatus', 'note',
        'pendingSummary', 'applyStatus'];

    /**
     * The asides, by the classes the window gives them: notes, the strip's
     * lines, the reasons in the field table, the pending sentence, the links
     * row's lead-in. They are italic by class and pinned inline as well, because
     * the host applies its skin sheet after this document's and MediaMonkey
     * keeps the page it loaded at start-up: a sentence drawn by a script newer
     * than the installed page must not come out upright.
     */
    var HELPER_SELECTOR = '.mbzNote, .mbzInfo, .mbzPending, .mbzWarning, .mbzHelp, .mbzDivergeText';

    function pinHelperText(root) {
        var scope = root || (typeof document !== 'undefined' ? document : null);
        if (!scope || typeof scope.querySelectorAll !== 'function') return;

        var nodes = scope.querySelectorAll(HELPER_SELECTOR);

        for (var i = 0; i < nodes.length; i++) {
            if (nodes[i].style && nodes[i].style.setProperty) {
                nodes[i].style.setProperty('font-style', 'italic', 'important');
            }
        }
    }

    /**
     * Pin the asides italic, inline: the skin sheet cannot reset an inline
     * important, and a page MediaMonkey loaded before the last install still
     * ends up italic.
     */
    function italicizeInfo() {
        INFO_LABELS.forEach(function (key) {
            var element = UI[key];
            if (element && element.style && element.style.setProperty) {
                element.style.setProperty('font-style', 'italic', 'important');
            }
        });

        pinHelperText();
    }

    /** Pin the gap between the cards, inline, for the same reason. */
    function pinCardSpacing() {
        if (typeof document.querySelectorAll !== 'function') return;

        var cards = document.querySelectorAll('.mbzCard');

        for (var i = 0; i < cards.length; i++) {
            if (cards[i].style && cards[i].style.setProperty) {
                cards[i].style.setProperty('margin', '0 0 1rem 0', 'important');
            }
        }
    }

    /**
     * The gutter of every tab, pinned inline like the cards' gap: a page
     * MediaMonkey loaded before the padding gets one on all four sides too.
     */
    function pinPanelPadding() {
        if (typeof document.querySelectorAll !== 'function') return;

        var panels = document.querySelectorAll('.mbzPanel');

        for (var i = 0; i < panels.length; i++) {
            if (panels[i].style && panels[i].style.setProperty) {
                panels[i].style.setProperty('box-sizing', 'border-box', 'important');
                panels[i].style.setProperty('padding', '1rem', 'important');
            }
        }
    }

    /**
     * The footer reads left to right: the build stamp, what Apply would write,
     * then the buttons at the right edge. A page installed before that move has
     * the buttons first, so they are moved here, and the stamp's old rule
     * pushed it right with `margin-left: auto`, which is cleared inline because
     * the page keeps the rule.
     */
    function ensureFooterOrder() {
        if (typeof document === 'undefined') return;

        var row = (UI.btnApply && UI.btnApply.parentNode)
            || (UI.buildStamp && UI.buildStamp.parentNode);
        if (!row || !row.appendChild) return;

        if (UI.buildStamp && UI.buildStamp.style) UI.buildStamp.style.marginLeft = '0';

        // The status line grows, so the buttons stay at the right edge whatever
        // the sentence before them says.
        if (UI.applyStatus && UI.applyStatus.style) {
            UI.applyStatus.style.flex = '1 1 auto';
            UI.applyStatus.style.minWidth = '0';
        }

        [UI.buildStamp, UI.pendingSummary, UI.applyStatus, UI.btnApply, UI.btnApplyClose]
            .forEach(function (node) {
                if (node && node.parentNode === row) row.appendChild(node);
            });
    }

    function setWarning(text) {
        if (!UI.warning) return;
        UI.warning.textContent = text || '';
        UI.warning.style.display = text ? '' : 'none';
    }

    function setNote(text) {
        if (UI.note) UI.note.textContent = text;
    }

    function setStatus(text) {
        if (!UI.applyStatus) return;

        // The report lists failures one per line.
        UI.applyStatus.style.whiteSpace = 'pre-line';
        UI.applyStatus.textContent = text || '';
    }

    function show(element, visible) {
        if (!element) return;

        if (visible) {
            element.classList.remove('mbzHidden');
            if (element.style) {
                if (element.style.removeProperty) element.style.removeProperty('display');
                else element.style.display = '';
            }

            // Whatever the block holds is helper text or data drawn a moment
            // ago: pin its asides now that they are on screen.
            pinHelperText(element);
            return;
        }

        element.classList.add('mbzHidden');

        // The skin's stylesheet is applied after this document's and styles
        // fieldsets, so `display: none` on the class can lose there. An inline
        // important declaration is the one rule it cannot outrank.
        if (element.style) {
            if (element.style.setProperty) element.style.setProperty('display', 'none', 'important');
            else element.style.display = 'none';
        }
    }

    /* ---------------------------------------------------------------- *
     * The busy ring
     * ---------------------------------------------------------------- */

    var workingCount = 0;

    /*
     * The page's own rule, repeated here for the same reason the italics and
     * the card gap are: MediaMonkey keeps the dialog document it loaded while
     * reading this script again, so right after an install the page can be
     * older than the script. A page without the ring then still gets one.
     */
    var WORKING_STYLE = '.mbzSpinner{box-sizing:border-box;flex:0 0 auto;width:16px;height:16px;'
        + 'min-width:16px;min-height:16px;padding:0;margin:0;'
        + 'border:3px solid rgba(128,128,128,0.55);border-top-color:currentColor;'
        + 'border-radius:50%;animation:mbzSpin 0.8s linear infinite}'
        + '@keyframes mbzSpin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}';

    /**
     * The ring's size, shape and colour go inline as well as into the page.
     * The host applies its skin sheet after this document's, and a generic rule
     * there (or a page older than the install) leaves the div without a border
     * or without its size, which draws nothing at all.
     */
    function pinWorkingStyle(spinner) {
        if (!spinner || !spinner.style || !spinner.style.setProperty) return;

        var style = spinner.style;

        function set(name, value) {
            style.setProperty(name, value, 'important');
        }

        set('box-sizing', 'border-box');
        set('width', '16px');
        set('height', '16px');
        set('min-width', '16px');
        set('min-height', '16px');
        set('max-width', '16px');
        set('max-height', '16px');
        set('flex', '0 0 auto');
        set('padding', '0');
        set('margin', '0');
        set('background', 'none');
        set('border', '3px solid rgba(128,128,128,0.55)');
        set('border-top-color', 'currentColor');
        set('border-radius', '50%');
        set('animation', 'mbzSpin 0.8s linear infinite');
    }

    /*
     * The ring turns itself from script too: an inline important animation is
     * only as good as the engine's support for it, and a still ring reads as a
     * decoration rather than as "something is happening". The CSS animation
     * outranks this plain transform when it does run, so the two never fight.
     */
    var spinTimer = null;
    var spinAngle = 0;
    // More than one ring can turn at once — the header's while a release is
    // read, the strip's while a library row is written — so the timer turns
    // every ring that asked for it, not the last one to ask.
    var spinElements = [];

    function startSpin(spinner) {
        if (spinner && spinElements.indexOf(spinner) < 0) spinElements.push(spinner);
        if (spinTimer || typeof setInterval !== 'function') return;

        spinAngle = 0;

        spinTimer = setInterval(function () {
            // A ring still turning when the window goes must not keep reaching
            // for a page MediaMonkey has torn down.
            if (window._cleanUpCalled) {
                stopSpin();
                return;
            }

            spinAngle = (spinAngle + 30) % 360;

            for (var i = 0; i < spinElements.length; i++) {
                var target = spinElements[i];
                if (!target || !target.style) continue;

                if (target.style.setProperty) {
                    target.style.setProperty('transform', 'rotate(' + spinAngle + 'deg)');
                } else {
                    target.style.transform = 'rotate(' + spinAngle + 'deg)';
                }
            }
        }, 80);
    }

    function stopSpin(spinner) {
        if (spinner) {
            var at = spinElements.indexOf(spinner);
            if (at >= 0) spinElements.splice(at, 1);
        } else {
            spinElements = [];
        }

        if (spinner && spinner.style && spinner.style.removeProperty) {
            spinner.style.removeProperty('transform');
        }

        // The timer lives while any ring does.
        if (spinElements.length && spinTimer) return;

        if (spinTimer) {
            clearInterval(spinTimer);
            spinTimer = null;
        }
    }

    /** MediaMonkey's own busy pointer, for the eye that misses the ring. */
    function syncWorkingCursor(on) {
        if (typeof document === 'undefined' || !document.body || !document.body.style) return;

        var style = document.body.style;
        if (!style.setProperty) return;

        if (on) style.setProperty('cursor', 'progress', 'important');
        else if (style.removeProperty) style.removeProperty('cursor');
        else style.cursor = '';
    }

    function workingElement() {
        if (UI.working) return UI.working;
        if (typeof document === 'undefined' || !document.body || !document.createElement) return null;

        var existing = document.querySelector ? document.querySelector('[data-id=working]') : null;
        if (existing) {
            UI.working = existing;
            return existing;
        }

        if (!document.querySelector || !document.querySelector('[data-id=workingStyle]')) {
            var style = document.createElement('style');
            style.setAttribute('data-id', 'workingStyle');
            style.textContent = WORKING_STYLE;
            (document.head || document.body).appendChild(style);
        }

        var spinner = document.createElement('div');
        spinner.setAttribute('data-id', 'working');
        spinner.className = 'mbzSpinner';
        spinner.style.display = 'none';

        var row = UI.summary && UI.summary.parentNode;
        if (row && row.insertBefore) row.insertBefore(spinner, UI.summary);
        else document.body.appendChild(spinner);

        UI.working = spinner;
        return spinner;
    }

    /** Save ID has nothing to save while anything is being read or written. */
    function saveIdDisabled() {
        return state.busy || workingCount > 0;
    }

    /** Shows the ring while at least one lookup or write is running. */
    function syncWorking() {
        var spinner = workingElement();
        var running = workingCount > 0;

        if (spinner) {
            pinWorkingStyle(spinner);
            show(spinner, running);

            if (running && spinner.style && spinner.style.setProperty) {
                spinner.style.setProperty('display', 'block', 'important');
            }

            spinner.title = running ? _('Working...') : '';

            if (running) startSpin(spinner);
            else stopSpin(spinner);
        }

        syncWorkingCursor(running);

        if (UI.btnSaveAlbumId) UI.btnSaveAlbumId.classList.toggle('mbzDisabled', saveIdDisabled());
    }

    /**
     * Counted rather than a flag: saving an ID runs the release lookup, Apply
     * runs one again afterwards, and the ring has to stay up until the last of
     * them has finished.
     */
    function beginWork() {
        workingCount++;
        syncWorking();
    }

    function endWork() {
        if (window._cleanUpCalled) {
            workingCount = 0;
            stopSpin(null);
            syncWorkingCursor(false);
            return;
        }

        if (workingCount > 0) workingCount--;
        syncWorking();
    }

    /**
     * Reports a failure inside the window's own promise chain.
     *
     * MediaMonkey's promise library opens its Application Error box for a
     * rejection it sees as unhandled. A handler attached after `trackWork` is too
     * late, because `trackWork` adopts the promise through the native `Promise`,
     * one microtask after the rejection. Handling the work where it is built
     * keeps the failure a sentence in the header instead.
     */
    function handledInWindow(work, onError) {
        return work.then(function (value) {
            return value;
        }, function (error) {
            if (window._cleanUpCalled) return;
            onError(error);
        });
    }

    /** Runs a lookup under the ring, however the lookup ends. */
    function trackWork(promise) {
        beginWork();

        return Promise.resolve(promise).then(function (value) {
            endWork();
            return value;
        }, function (error) {
            endWork();
            throw error;
        });
    }

    /** The release card exists only while it has something in it. */
    function syncReleaseCard() {
        var metaVisible = !!UI.metaScroll && !UI.metaScroll.classList.contains('mbzHidden');

        show(UI.releaseCard, metaVisible);
    }

    /** The release ID field lives in the group card; the card follows it. */
    function idRowVisible() {
        return !!UI.albumIdRow && !UI.albumIdRow.classList.contains('mbzHidden');
    }

    /**
     * The first card holds the album's release ID and, once a release is
     * loaded, the other releases of its group. It stays on screen while either
     * has something in it: the field is the lookup key, so it is offered even
     * when the group was never read, has nothing to list, or could not be read.
     */
    function syncGroupCard() {
        var rows = 0;

        if (UI.groupRows) {
            rows = UI.groupRows.rows ? UI.groupRows.rows.length
                : (UI.groupRows.childNodes ? UI.groupRows.childNodes.length : 0);
        }

        show(UI.groupCard, rows > 0 || idRowVisible());
    }

    function mbzTagErrorCode(error) {
        return (error && error.mbzCode) ? String(error.mbzCode) : '';
    }

    /* ---------------------------------------------------------------- *
     * Is MusicBrainz answering? The probe, drawn on the footer line
     * ---------------------------------------------------------------- */

    function probeSeconds(ms) {
        return (Math.max(0, ms) / 1000).toFixed(1);
    }

    /** "2 said busy, 1 stayed silent" — what failed, in the reader's words. */
    function probeFailureText(counts) {
        // One entry per code the engine can report. A code outside this map is
        // printed as itself, which is what a cancelled probe gets: the window
        // is closing, so nobody reads it.
        var phrases = {
            busy: _('said busy'),
            timeout: _('stayed silent'),
            network: _('could not connect'),
            http: _('answered with an error'),
            'bad-response': _('answered with something that is not JSON')
        };
        var parts = [];

        Object.keys(counts).forEach(function (code) {
            parts.push(sprintf(_('%s %s'), counts[code], phrases[code] || code));
        });

        return parts.join(', ');
    }

    function probeReport(result) {
        var total = result.attempts.length;
        var answered = result.answered;

        if (result.verdict === 'healthy') {
            return sprintf(_('MusicBrainz is answering: %s of %s, %s–%s s.'),
                answered, total,
                probeSeconds(result.fastest), probeSeconds(result.slowest));
        }

        if (result.verdict === 'slow') {
            return sprintf(_('MusicBrainz is answering slowly: %s of %s, %s–%s s. A lookup gets there, it just takes a while.'),
                answered, total,
                probeSeconds(result.fastest), probeSeconds(result.slowest));
        }

        if (result.verdict === 'busy') {
            return sprintf(_('MusicBrainz is up but busy: %s of %s answered, and %s. Try again in a minute.'),
                answered, total, probeFailureText(result.counts));
        }

        // The control host answered, so the connection is fine: nothing here
        // for the reader to fix, which "check your connection" got wrong. It
        // does not say the whole site is down — their front page can answer
        // while the web service refuses — so the sentence claims only what was
        // measured.
        if (result.verdict === 'site-down') {
            return _('musicbrainz.org is not answering the add-on\'s requests, but coverartarchive.org — run by the same people — answered. That puts the problem at their end, not this computer. Try again later.');
        }

        // Nothing answered, so every attempt failed to connect: there is no
        // second count to print. A status of 0 does not say who refused — the
        // site, the DNS in front of it, or a proxy — so the sentence must not.
        if (result.verdict === 'unreachable') {
            return sprintf(_('musicbrainz.org could not be reached: all %s attempts failed to connect, and coverartarchive.org did not answer either. That can be the site, this computer\'s DNS, or a proxy or firewall between them. Try again later — the albums you opened in the last half hour still open from the cache.'),
                total);
        }

        return sprintf(_('MusicBrainz did not answer: %s of %s answered, and %s. Nothing in the window needs fixing — the albums you opened in the last half hour still open from the cache.'),
            answered, total, probeFailureText(result.counts));
    }

    /**
     * Three small requests, no retry, nothing written: a failed release and a
     * failed service look the same from the summary line, and this is how the
     * reader tells them apart before pressing Retry again.
     */
    function probeMusicBrainz() {
        if (!fetch || typeof fetch.probeAsync !== 'function' || state.probeBusy) return;

        state.probeBusy = true;
        if (UI.btnProbe) UI.btnProbe.classList.add('mbzDisabled');
        setStatus(_('Testing MusicBrainz…'));

        fetch.probeAsync(function (index, total) {
            setStatus(sprintf(_('Testing MusicBrainz… %s of %s'), index, total));
        }).then(function (result) {
            setStatus(probeReport(result));
        }, function (error) {
            setStatus(sprintf(_('The test could not run: %s'), mbzTagErrorText(error)));
        }).then(function () {
            state.probeBusy = false;
            if (UI.btnProbe) UI.btnProbe.classList.remove('mbzDisabled');
        });
    }

    /** Retrying cannot help when MusicBrainz has no release with that ID. */
    function canRetryRelease(error) {
        var code = mbzTagErrorCode(error);
        return code !== 'not-found' && code !== 'cancelled' && code !== 'missing-id';
    }

    function resetView() {
        scheduleTableSync();

        // The retry is always on screen. A page installed before this build
        // still carries the class that used to hide it, so the window clears
        // that here as well.
        if (UI.btnRetry) show(UI.btnRetry, true);

        if (UI.metaRows) UI.metaRows.textContent = '';
        if (UI.fieldRows) UI.fieldRows.textContent = '';
        if (UI.trackRows) UI.trackRows.textContent = '';
        if (UI.groupRows) UI.groupRows.textContent = '';
        state.groupReleases = [];
        state.groupMessage = '';
        state.groupRetryable = false;
        state.groupExpanded = false;
        state.pickedReleaseId = '';
        if (UI.divergeBar) UI.divergeBar.textContent = '';
        state.libraryBusy = false;
        state.libraryStatus = '';
        syncDivergeStatus();
        if (UI.linksBar) UI.linksBar.textContent = '';
        if (UI.albumIdStatus) UI.albumIdStatus.textContent = '';
        state.fileTagLists = null;
        state.fileReleaseId = '';

        show(UI.linksBar, false);
        show(UI.albumIdRow, false);
        show(UI.metaScroll, false);
        show(UI.trackSection, false);
        syncGroupCard();

        // The field table is the catalogue, so it is filled before a release
        // arrives as well; a row gains its tick once the plan says it changes.
        renderFields(null);

        fitScrollColumn();

        setStatus('');
        setWarning('');
        setSearch('');
        syncReleaseCard();
    }

    /* ---------------------------------------------------------------- *
     * MusicBrainz web search for an album without a release ID
     * ---------------------------------------------------------------- */

    function setSearch(url) {
        searchUrl = url || '';
        if (UI.searchRow) UI.searchRow.style.display = searchUrl ? '' : 'none';
        if (UI.searchStatus) {
            UI.searchStatus.textContent = searchUrl
                ? _('Search MusicBrainz for this album, then add its release ID.')
                : '';
        }
    }

    function openSearch() {
        if (!searchUrl) return;

        if (window.uitools && typeof window.uitools.openWeb === 'function') {
            window.uitools.openWeb(searchUrl);
        } else {
            window.open(searchUrl, '_blank');
        }
    }

    function searchTerms() {
        var scope = state.scope;
        var track = scope && scope.tracks && scope.tracks[0];
        if (!track) return null;

        var album = mbzTagText(track.album);
        var artist = mbzTagText(track.albumArtist || track.artist);
        return (album || artist) ? { album: album, artist: artist } : null;
    }

    /* ---------------------------------------------------------------- *
     * MusicBrainz links for the album, its release group and its artist
     * ---------------------------------------------------------------- */

    /** A canonical MBID URL, or '' when the value is not a MusicBrainz ID. */
    function linkUrl(entity, id) {
        if (!mbz) return '';

        var value = mbzTagText(id);
        var guid = typeof mbz.normalizeGuid === 'function' ? mbz.normalizeGuid(value) : value;
        if (!guid) return '';

        return typeof mbz.musicBrainzUrl === 'function' ? mbz.musicBrainzUrl(entity, guid) : '';
    }

    /**
     * The three IDs the Track Properties tab linked: the release, its release
     * group and the album artist. They come from the fetched release, and from
     * the library rows when there is no release to read, so the links exist
     * even for an album whose release ID is missing.
     */
    function buildLinkEntries() {
        var entries = [];
        var release = state.release;

        function add(label, entity, id) {
            var url = linkUrl(entity, id);
            if (url) entries.push({ label: label, url: url });
        }

        var releaseId = release && release.id ? release.id : '';
        if (!releaseId && state.natives) releaseId = state.natives.releaseId;
        if (!releaseId && state.scope) releaseId = state.scope.releaseId;
        add(_('Release'), 'release', releaseId);

        var groupId = release && release['release-group'] ? release['release-group'].id : '';
        if (!groupId && state.natives) groupId = state.natives.releaseGroupId;
        add(_('Release group'), 'release-group', groupId);

        var artistIds = [];

        function addArtistId(id) {
            var value = mbzTagText(id);
            if (value && artistIds.indexOf(value) === -1) artistIds.push(value);
        }

        if (release) {
            (release['artist-credit'] || []).forEach(function (credit) {
                addArtistId(credit && credit.artist && credit.artist.id);
            });
        } else {
            (state.artists || []).forEach(function (artist) {
                addArtistId(artist && artist.mbgid);
            });
            ((state.groupNative && state.groupNative.artistGuids) || []).forEach(addArtistId);
        }

        artistIds.forEach(function (id) {
            add(release ? _('Album artist') : _('Artist'), 'artist', id);
        });

        return entries;
    }

    function renderLinks() {
        if (!UI.linksBar) return;

        UI.linksBar.textContent = '';

        var entries = buildLinkEntries();
        if (!entries.length) {
            show(UI.linksBar, false);
            return;
        }

        // The skin resets anchor margins inside this dialog, so the gap is real
        // whitespace: non-breaking spaces cannot be collapsed away or styled.
        function gap() {
            return document.createTextNode('\u00a0\u00a0\u00a0');
        }

        var label = document.createElement('label');
        label.className = 'mbzHelp';
        label.textContent = _('Open in MusicBrainz:');
        UI.linksBar.appendChild(label);
        UI.linksBar.appendChild(gap());

        entries.forEach(function (entry, index) {
            var link = document.createElement('a');
            // Same construction as the tag-row links: `hotlink` is the host's
            // own link class, so the skin colours these too.
            link.className = 'mbzTextLink hotlink';
            link.href = '#';
            link.setAttribute('data-url', entry.url);
            link.title = entry.url;
            link.textContent = entry.label + ' \u2197';
            UI.linksBar.appendChild(link);

            if (index < entries.length - 1) UI.linksBar.appendChild(gap());
        });

        show(UI.linksBar, true);
    }

    /**
     * The host sizes the dialog to its content, so a viewport-relative CSS cap
     * inside it resolves to the content height and limits nothing. Give the
     * column a real pixel height from the monitor instead, once the header and
     * footer are laid out.
     */
    /**
     * The skin sizes and aligns its Edit controls from a sheet it applies after
     * this document's, so the rules in dlgMBzTag.html lose however specific
     * they are. Inline important is the only declaration that outranks it, and
     * the input inside the control has to be sized on its own as well.
     */
    /**
     * Headers sit flush left over their data, and a header row disappears when
     * there is nothing under it: column names above an empty table (no release
     * ID, no tags) are just a ruler with words on it.
     */
    function syncTables() {
        if (typeof document.querySelectorAll !== 'function') return;

        var tables = document.querySelectorAll('.mbzTable');

        for (var i = 0; i < tables.length; i++) {
            var table = tables[i];
            var body = table.tBodies && table.tBodies.length ? table.tBodies[0] : null;
            var empty = !body || body.rows.length === 0;

            if (table.tHead) table.tHead.style.display = empty ? 'none' : '';

            var heads = table.querySelectorAll('th');

            for (var h = 0; h < heads.length; h++) {
                // The skin centres `th`; an inline important beats it.
                if (heads[h].style && heads[h].style.setProperty) {
                    heads[h].style.setProperty('text-align', 'left', 'important');
                }
            }
        }


    }

    /* The renders fill their tables synchronously; this runs right after. */
    function scheduleTableSync() {
        var run = function () {
            if (window._cleanUpCalled) return;

            syncTables();
            // The render that asked for this has just built its cells, so the
            // reasons and notes it added are pinned here, after the DOM exists.
            pinHelperText();
        };

        if (typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(run);
            return;
        }

        setTimeout(run, 0);
    }

    function pinFieldLayout() {
        var idControl = mbzTagControl(UI.albumIdValue);

        if (UI.albumIdValue && UI.albumIdValue.style) {
            UI.albumIdValue.style.setProperty('display', 'flex', 'important');
            UI.albumIdValue.style.setProperty('align-items', 'center', 'important');
            UI.albumIdValue.style.setProperty('flex', '1 1 34em', 'important');
            UI.albumIdValue.style.setProperty('min-width', '30em', 'important');
        }

        if (idControl && idControl.edit && idControl.edit.style) {
            idControl.edit.setAttribute('size', '38');
            idControl.edit.style.setProperty('align-self', 'center', 'important');
            idControl.edit.style.setProperty('min-width', '30em', 'important');
            idControl.edit.style.setProperty('width', '100%', 'important');
        }

    }

    function fitScrollColumn() {
        if (!UI.scrollColumn || !UI.scrollColumn.parentNode) return;

        var monitor = 0;
        try {
            monitor = (window.screen && (window.screen.availHeight || window.screen.height)) || 0;
        } catch (e) {
            monitor = 0;
        }

        var viewport = 0;
        try { viewport = window.innerHeight || 0; } catch (e) { viewport = 0; }

        var basis = monitor || viewport;
        if (!basis) return;

        var root = UI.scrollColumn.parentNode;

        var gap = 0;
        try {
            var style = window.getComputedStyle ? window.getComputedStyle(root) : null;
            gap = style ? (parseFloat(style.rowGap || style.gap) || 0) : 0;
        } catch (e) {
            gap = 0;
        }

        // Measure the blocks above and below the column; they are laid out
        // already and their heights do not depend on this column.
        var fixed = 0;
        var count = 0;

        for (var node = root.firstElementChild; node; node = node.nextElementSibling) {
            if (node === UI.scrollColumn || !node.offsetHeight) continue;
            fixed += node.offsetHeight;
            count++;
        }

        // The host sizes the dialog to its content, so `innerHeight` and the
        // root's own height grow with this column: measuring either turns the
        // fit into a no-op, which is why the column stayed short. Size it from
        // the monitor instead, keeping room for the surrounding blocks and a
        // margin so the whole window still fits the screen.
        var available = basis - fixed - gap * (count + 1) - 120;
        var height = Math.min(Math.round(basis * 0.68), available);
        height = Math.max(360, height);

        UI.scrollColumn.style.height = height + 'px';
        UI.scrollColumn.style.maxHeight = height + 'px';
        UI.scrollColumn.style.minHeight = height + 'px';
        UI.scrollColumn.style.overflowY = 'auto';
    }

    /* ---------------------------------------------------------------- *
     * Release overview and the release track listing
     * ---------------------------------------------------------------- */

    var metaPairs = [];

    function addMeta(label, value) {
        if (!value) return;
        metaPairs.push({ label: label, value: value });
    }

    function appendMetaPair(row, pair) {
        var th = document.createElement('th');
        th.textContent = pair.label;
        // The skin centres `th` on its own; an inline important beats it.
        if (th.style && th.style.setProperty) th.style.setProperty('text-align', 'left', 'important');
        row.appendChild(th);

        var td = document.createElement('td');
        td.textContent = pair.value;
        row.appendChild(td);
    }

    function renderMeta() {
        if (!UI.metaRows) return;

        UI.metaRows.textContent = '';
        for (var i = 0; i < metaPairs.length; i += 2) {
            var row = document.createElement('tr');
            appendMetaPair(row, metaPairs[i]);
            if (metaPairs[i + 1]) appendMetaPair(row, metaPairs[i + 1]);
            UI.metaRows.appendChild(row);
        }

        show(UI.metaScroll, !!metaPairs.length);
        syncReleaseCard();
    }

    function renderRelease(result) {
        var release = (result && result.release) || {};

        metaPairs = [];
        setSearch('');
        // A release the tracks' own tag pointed at is not the album's yet: the
        // field is where its ID becomes one, so say where it came from.
        setNote(result && result.fromTag
            ? _('This release ID came from the tracks\' MUSICBRAINZ_ALBUMID tag, because the album has none. Save ID puts it on the album.')
            : DEFAULT_NOTE);

        addMeta(_('Artist'), mbzTagCredit(release));
        addMeta(_('Date'), mbzTagText(release.date));
        addMeta(_('Country'), mbzTagText(release.country));
        addMeta(_('Status'), mbzTagText(release.status));
        addMeta(_('Type'), mbzTagType(release));
        addMeta(_('Label'), mbzTagLabel(release));
        addMeta(_('Barcode'), mbzTagText(release.barcode));
        addMeta(_('Discogs'), fetch && fetch.discogsUrls ? fetch.discogsUrls(release).join(', ') : '');
        addMeta(_('Script'), mbzTagScript(release));
        addMeta(_('Release ID'), result.releaseId);
        addMeta(_('Tracks'), String(mbzTagReleaseTrackCount(release) || ''));
        renderMeta();

        setSummary(release.title || result.releaseId || '', false);
        renderLinks();
        showFirstTab();
        fitScrollColumn();
    }

    function renderSkipped(result) {
        var reason = (result && result.reason) || 'no-album';

        // A release that went away must not leave the old overview on screen.
        metaPairs = [];
        if (UI.metaRows) UI.metaRows.textContent = '';
        show(UI.metaScroll, false);
        syncReleaseCard();

        // Both cards need a release to compare with: until one is loaded, the
        // only things to show are the release lookup and the existing tags.
        if (UI.fieldRows) UI.fieldRows.textContent = '';
        if (UI.trackRows) UI.trackRows.textContent = '';
        if (UI.groupRows) UI.groupRows.textContent = '';
        state.groupReleases = [];
        state.groupMessage = '';
        state.groupRetryable = false;
        state.hasRelease = false;
        show(UI.trackSection, false);
        renderFields(null);
        syncGroupCard();

        if (reason === 'no-album') {
            setSummary(_('This selection has no album, so there is no release to look up.'), true);
            setSearch('');
            return;
        }

        var files = !!(state.scope && state.scope.tagOnly);
        var fileId = files ? mbzTagText(state.fileReleaseId) : '';

        // Nothing went wrong here: the window simply has no release yet, and
        // the field is how one arrives.
        setSummary(files
            ? (fileId
                ? sprintf(_('These files carry release ID %s. Nothing was requested.'), fileId)
                : _('These files are outside the library: no release is loaded.'))
            : _('Neither the album nor its tracks\' tags carry a MusicBrainz release ID. Nothing was requested.'), !files);

        var info = searchTerms();
        if (info) setSearch(mbzTagSearchUrl(info.album, info.artist));

        if (files) {
            setNote(fileId
                ? _('Press Load to read that release. Apply writes it onto the files: outside the library there is no album row to keep it in.')
                : _('Paste a release ID below and press Load, or search MusicBrainz for it. Apply writes the result onto the files: outside the library there is no album row to keep it in.'));
        } else {
            setNote(_('Search MusicBrainz for this album, then add its release ID to the album. Tag from MusicBrainz still does not query MusicBrainz by name.'));
        }
    }

    /* ---------------------------------------------------------------- *
     * The album's release ID
     * ---------------------------------------------------------------- */

    /** The release ID the album row actually holds; Save ID compares to it. */
    function storedAlbumReleaseId() {
        var scope = state.scope;
        if (!scope || !(scope.albumId > 0)) return '';
        return mbzTagText(scope.releaseIds ? scope.releaseIds[scope.albumId] : '');
    }

    /**
     * The release ID to show in the field: the loaded release, which is the
     * album's own unless the user picked another one of its release group. A
     * file outside the library starts from the ID its own tags carry.
     */
    function shownAlbumReleaseId() {
        if (state.hasRelease && state.release && state.release.id) return mbzTagText(state.release.id);
        if (state.natives && state.natives.releaseId) return mbzTagText(state.natives.releaseId);
        if (state.fileReleaseId) return mbzTagText(state.fileReleaseId);

        return storedAlbumReleaseId();
    }

    function setAlbumIdStatus(text) {
        if (UI.albumIdStatus) UI.albumIdStatus.textContent = text || '';
    }

    /**
     * The field is the lookup key. It is offered while the add-on may write or
     * load, whether the selection has an album row or is files outside the
     * library: there it is the only way in to a release.
     */
    function syncAlbumIdInput() {
        var albumRow = !!(state.scope && state.scope.albumId > 0);
        var tagOnly = !!(state.scope && state.scope.tagOnly);
        var editable = !state.readOnly && !!state.scope && (albumRow || tagOnly);

        show(UI.albumIdRow, editable);
        syncGroupCard();

        if (!editable) return;

        // The button saves the album row. Outside the library there is no row,
        // so it loads the ID into the window and Apply writes the tags.
        if (UI.btnSaveAlbumId) {
            UI.btnSaveAlbumId.textContent = albumRow ? _('Save ID') : _('Load');
            UI.btnSaveAlbumId.title = albumRow
                ? _('Save this release ID on the album.')
                : _('Load this release into the window. Nothing is written until Apply.');
        }

        mbzTagSetFieldValue(UI.albumIdValue, shownAlbumReleaseId());
        syncWorking();

        pinFieldLayout();
    }

    /**
     * Writes Albums.MBGID through mbzMbgid, never through the apply path: this
     * is a library row, not a tag on the selected tracks. The release behind the
     * new ID is then loaded instead of the old one's.
     */
    function saveAlbumId() {
        if (state.readOnly || state.busy || !state.scope) return;

        // The selection is files outside the library: there is no album row to
        // save, so the field only loads the release, and Apply writes its tags
        // (the release ID tag included) onto the files.
        if (!(state.scope.albumId > 0)) {
            loadReleaseIdIntoWindow();
            return;
        }

        if (!mbz) return;

        var raw = mbzTagFieldValue(UI.albumIdValue);
        var value = raw ? mbz.normalizeGuid(raw) : '';
        var current = storedAlbumReleaseId();

        if (raw && !value) {
            setAlbumIdStatus(_('That is not a valid MusicBrainz release ID.'));
            return;
        }

        if (value === current) {
            setAlbumIdStatus(_('The album already has that release ID.'));
            return;
        }

        var albumId = state.scope.albumId;

        function write() {
            setAlbumIdStatus(_('Updating the album...'));
            setSummary(_('Reading the release from MusicBrainz...'), true);

            var work = window.localPromise(mbz.setAlbumGuidAsync(albumId, 'MBGID', value || '')).then(function () {
                if (window._cleanUpCalled) return null;

                if (state.scope) {
                    if (state.scope.releaseIds) state.scope.releaseIds[albumId] = value || '';
                    state.scope.releaseId = value || '';
                }
                if (state.natives) state.natives.releaseId = value || '';

                // The album now points at the release it was showing, so there
                // is no separate picking to keep.
                state.pickedReleaseId = '';

                setAlbumIdStatus(value
                    ? sprintf(_('The album release ID is now %s.'), value)
                    : _('The album release ID was cleared.'));

                // A different release is the one to show now (or none at all).
                // A failed reload is reported here: the ID itself is saved.
                return window.localPromise(reloadAsync()).then(function () {
                    return null;
                }, function (error) {
                    if (window._cleanUpCalled) return;
                    setAlbumIdStatus(sprintf(
                        _('The release ID was saved, but the window could not reload: %s'),
                        mbzTagErrorText(error)));
                });
            });

            return trackWork(handledInWindow(work, function (error) {
                setAlbumIdStatus(sprintf(_('Could not update the album: %s'), mbzTagErrorText(error)));
            }));
        }

        // No prompt: the field exists to be saved, the write is one column, and
        // the line under it says what was written.
        write();
    }

    /**
     * A release ID typed or pasted for a selection outside the library. It is a
     * load like a pick from the group card: the files are untouched until
     * Apply, which writes the release's tags and the ID tag itself.
     */
    function loadReleaseIdIntoWindow() {
        if (!fetch || state.readOnly || state.busy) return;

        var raw = mbzTagFieldValue(UI.albumIdValue);
        var value = raw && mbz ? mbz.normalizeGuid(raw) : mbzTagText(raw);

        if (raw && mbz && !value) {
            setAlbumIdStatus(_('That is not a valid MusicBrainz release ID.'));
            return;
        }

        if (!value) {
            setAlbumIdStatus(_('Paste a release ID first.'));
            return;
        }

        var loaded = state.hasRelease && state.release && state.release.id
            ? mbzTagText(state.release.id)
            : '';

        if (value === loaded) {
            setAlbumIdStatus(_('That release is already loaded.'));
            return;
        }

        setBusy(true);
        setStatus(_('Reading the release from MusicBrainz...'));
        setAlbumIdStatus('');

        var work = window.localPromise(fetch.fetchReleaseAsync(value)).then(function (release) {
            if (window._cleanUpCalled || !release) return null;

            state.release = release;
            state.hasRelease = true;
            state.fileReleaseId = value;
            if (state.scope) state.scope.releaseId = value;

            renderRelease({ release: release, releaseId: value });
            setAlbumIdStatus(_('This release is loaded here. Apply writes its tags onto the files.'));
            syncAlbumIdInput();
            renderGroupReleases();
            loadGroupReleasesAsync(release);

            return buildPlanAsync(release).then(function () {
                if (window._cleanUpCalled) return;
                setStatus('');
            });
        });

        trackWork(handledInWindow(work, function (error) {
            setStatus(sprintf(_('Could not read that release: %s'), mbzTagErrorText(error)));
            setAlbumIdStatus(state.fileReleaseId
                ? sprintf(_('Showing release %s.'), state.fileReleaseId)
                : _('No release is loaded.'));
        })).then(function () {
            if (window._cleanUpCalled) return;
            setBusy(false);
        });
    }

    function onAlbumIdKey(event) {
        if (!event || (event.key !== 'Enter' && event.keyCode !== 13)) return;
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        saveAlbumId();
    }

    /* ---------------------------------------------------------------- *
     * Releases in this release group
     * ---------------------------------------------------------------- */

    /** What a picked release does and does not change. */
    var GROUP_PICKED_NOTE = _('This release is loaded here. The album keeps its own release ID until you press Save ID.');

    /**
     * The action column ends with `use this` on every release that can be
     * loaded and a single glyph on the one already here. The glyph says "this
     * is it" without spending the room a second phrase would; the tooltip and
     * `aria-label` carry the sentence. Written as an escape so the file stays
     * plain ASCII.
     */
    var GROUP_LOADED_GLYPH = '\u2713';    // this is the release in the window

    /** How many releases the group card shows before its handle expands it. */
    var GROUP_PREVIEW_COUNT = 5;

    /**
     * The card, built from script when the page does not have it. MediaMonkey
     * keeps the page it loaded when the process started, so an install that adds
     * a card shows nothing until MediaMonkey is fully restarted; creating the
     * card here means the new section exists for an old page too, the way the
     * busy ring is created when the page has none.
     */
    function ensureGroupCard() {
        if (!UI.groupCard || !UI.groupRows) buildGroupCard();
        placeGroupCardFirst();
        relocateAlbumIdRow();
    }

    /** The card is the first one; a page that predates the move has it later. */
    function placeGroupCardFirst() {
        var host = UI.scrollColumn;
        var card = UI.groupCard;

        if (!host || !card || !host.insertBefore || !host.firstElementChild) return;
        if (host.firstElementChild === card) return;

        host.insertBefore(card, host.firstElementChild);
    }

    /** Builds the card to the page's shape when the window's page predates it. */
    function buildGroupCard() {
        if (typeof document === 'undefined') return;

        var host = UI.scrollColumn;
        if (!host || !host.insertBefore || !document.createElement) return;

        var card = document.createElement('fieldset');
        card.className = 'mbzSection mbzCard mbzHidden';
        card.setAttribute('data-id', 'groupCard');

        var legend = document.createElement('legend');
        legend.className = 'mbzCardTitle';
        legend.textContent = _('Releases in this release group');
        card.appendChild(legend);

        var table = document.createElement('table');
        table.className = 'mbzTable';

        var thead = document.createElement('thead');
        var head = document.createElement('tr');
        var titles = [_('Release'), _('Date'), _('Country'), _('Format'), _('Tracks'), ''];

        for (var i = 0; i < titles.length; i++) {
            var th = document.createElement('th');
            th.textContent = titles[i];
            head.appendChild(th);
        }

        thead.appendChild(head);
        table.appendChild(thead);

        var rows = document.createElement('tbody');
        rows.setAttribute('data-id', 'groupRows');
        table.appendChild(rows);
        card.appendChild(table);

        // First card in the column, above the release block: the page's order.
        host.insertBefore(card, host.firstChild);

        UI.groupCard = card;
        UI.groupRows = rows;
    }

    /**
     * The release ID field opens the group card, above the list, so the key is
     * the first thing the card shows. A page loaded before the move still has
     * the row in the release card; moving the node, rather than rebuilding it,
     * keeps the control MediaMonkey already built on it.
     */
    function relocateAlbumIdRow() {
        var card = UI.groupCard;
        var row = UI.albumIdRow;

        if (!card || !row || !card.insertBefore) return;

        var legend = card.querySelector ? card.querySelector('legend') : null;
        if (row.parentNode === card && legend && row.previousElementSibling === legend) return;

        // The card's first content, right under its title, above the list.
        card.insertBefore(row, legend && legend.nextSibling ? legend.nextSibling : card.firstChild);
    }

    /**
     * The card says why it has no rows instead of disappearing. When the reason
     * is one that passes (MusicBrainz busy, a timeout), it offers the attempt
     * again: reading the group is a load like any other, and the lookup is not
     * cached while it fails.
     */
    function renderGroupCardNote(text) {
        if (!UI.groupRows || !text) {
            syncGroupCard();
            fitScrollColumn();
            return;
        }

        var row = document.createElement('tr');
        var cell = document.createElement('td');
        cell.className = 'mbzNote';
        cell.setAttribute('colspan', '6');
        // One Retry button serves the whole window, beside the summary. A
        // second one here would run the same read on the same selection, and
        // would vanish with the card exactly when it is needed.
        cell.textContent = text + (state.groupRetryable
            ? ' ' + _('Press Retry to read them again.')
            : '');

        row.appendChild(cell);
        UI.groupRows.appendChild(row);
        pinHelperText(UI.groupRows);

        syncGroupCard();
        fitScrollColumn();
    }

    /**
     * The group's other releases, so a match for the group's best-known release
     * can be swapped for the pressing the album actually is. The loaded release
     * is marked instead of offered, and a group with one release draws no card:
     * there would be nothing to choose. A group that could not be read keeps its
     * card and says so, because a missing section reads as a missing feature.
     */
    function renderGroupReleases() {
        scheduleTableSync();

        if (!UI.groupRows) return;

        UI.groupRows.textContent = '';

        var releases = state.groupReleases || [];
        var current = state.hasRelease && state.release && state.release.id
            ? mbzTagText(state.release.id)
            : '';

        if (!state.hasRelease) {
            syncGroupCard();
            fitScrollColumn();
            return;
        }

        if (!releases.length) {
            renderGroupCardNote(state.groupMessage);
            return;
        }

        if (releases.length < 2) {
            syncGroupCard();
            fitScrollColumn();
            return;
        }

        // A group can run to dozens of releases and this card is the first
        // thing in the window, so it previews a few and offers the rest.
        var expanded = !!state.groupExpanded;
        var shown = expanded ? releases : releases.slice(0, GROUP_PREVIEW_COUNT);

        shown.forEach(function (release) {
            var row = document.createElement('tr');
            var isCurrent = release.id === current;

            if (isCurrent) row.className = 'mbzChanged';

            var title = mbzTagText(release.title) || mbzTagShortGuid(release.id);
            if (release.disambiguation) title += ' (' + release.disambiguation + ')';

            row.appendChild(mbzTagCell(title));
            row.appendChild(mbzTagCell(release.date, 'mbzNowrap'));
            row.appendChild(mbzTagCell(release.country, 'mbzNowrap'));
            row.appendChild(mbzTagCell(release.format, 'mbzNowrap'));
            row.appendChild(mbzTagCell(release.trackCount ? String(release.trackCount) : '', 'mbzNowrap'));

            var cell = document.createElement('td');
            cell.className = 'mbzNowrap';
            // Flush right, so the loaded release's check and the links under it
            // line up on one edge whatever their own width.
            cell.style.textAlign = 'right';

            if (isCurrent) {
                var loaded = _('This is the release loaded in the window.');
                cell.textContent = GROUP_LOADED_GLYPH;
                cell.title = loaded;
                cell.setAttribute('aria-label', loaded);
                cell.style.fontSize = '1.15em';
            } else {
                var action = sprintf(_('Load release %s into this window.'), release.id);
                var link = document.createElement('a');
                link.href = '#';
                link.className = 'hotlink';
                link.textContent = _('use this');
                link.title = action;
                link.setAttribute('aria-label', action);
                link.setAttribute('data-release', release.id);
                // Inline, so the link keeps its hand cursor on a page older
                // than this script.
                link.style.cursor = 'pointer';

                // The rows are rebuilt after a pick, which happens while the
                // window is locked: the new links must be drawn locked too.
                if (state.busy || state.readOnly) link.classList.add('mbzDisabled');

                cell.appendChild(link);
            }

            row.appendChild(cell);
            UI.groupRows.appendChild(row);
        });

        if (releases.length > GROUP_PREVIEW_COUNT) {
            UI.groupRows.appendChild(groupMoreRow(releases.length, expanded));
        }

        syncGroupCard();
        fitScrollColumn();
    }

    /**
     * The handle under the list: the group previews five releases, because a
     * group can run to dozens and this card is the first thing in the window.
     * It is a row of the same table, so it keeps the columns, and a link like
     * `use this`, so it reads as one more thing the list does.
     */
    function groupMoreRow(total, expanded) {
        var row = document.createElement('tr');
        var cell = document.createElement('td');
        cell.setAttribute('colspan', '6');
        // Inline, so the handle keeps its spacing on a page older than it.
        cell.style.paddingTop = '6px';

        var link = document.createElement('a');
        link.href = '#';
        link.className = 'hotlink';
        // Inline for the same reason: an old page's sheet must not drop them.
        link.style.cursor = 'pointer';
        link.style.whiteSpace = 'nowrap';
        link.textContent = expanded
            ? _('Show fewer')
            : sprintf(_('Show all %d releases'), total);
        link.title = expanded
            ? sprintf(_('Show just the first %d releases.'), GROUP_PREVIEW_COUNT)
            : _('Show every release of this group.');
        link.setAttribute('aria-label', link.title);
        // The rows are rebuilt after a pick, which happens while the window is
        // locked: the handle must be drawn locked too.
        link.setAttribute('data-group-expand', expanded ? 'less' : 'more');
        if (state.busy || state.readOnly) link.classList.add('mbzDisabled');

        cell.appendChild(link);
        row.appendChild(cell);
        return row;
    }

    /**
     * Loads one release of the group into the window. It writes nothing: the
     * album's release ID changes only through Save ID, and Apply writes the
     * loaded release's tags.
     */
    function chooseRelease(release) {
        if (state.readOnly || state.busy || !fetch || !release || !release.id) return;

        var current = state.hasRelease && state.release && state.release.id
            ? mbzTagText(state.release.id)
            : '';
        if (release.id === current) return;

        setBusy(true);
        setStatus(sprintf(_('Reading release %s...'), release.id));

        var work = window.localPromise(fetch.fetchReleaseAsync(release.id)).then(function (loaded) {
            if (window._cleanUpCalled || !loaded) return null;

            state.release = loaded;
            state.hasRelease = true;
            state.pickedReleaseId = release.id;

            renderRelease({ release: loaded, releaseId: loaded.id });
            setAlbumIdStatus(GROUP_PICKED_NOTE);
            syncAlbumIdInput();
            state.groupExpanded = false;
            renderGroupReleases();

            return buildPlanAsync(loaded).then(function () {
                if (window._cleanUpCalled) return;
                setStatus('');
            });
        });

        trackWork(handledInWindow(work, function (error) {
            setStatus(sprintf(_('Could not read that release: %s'), mbzTagErrorText(error)));
        })).then(function () {
            if (window._cleanUpCalled) return;
            setBusy(false);
        });
    }

    /**
     * The chooser's links carry the release ID they load. They are anchors, so
     * the press is consumed here rather than followed as a `#` link.
     */
    function onGroupClick(event) {
        var target = event && event.target;
        if (!target) return;

        var node = target;

        while (node && node !== UI.groupRows) {
            var expand = node.getAttribute && node.getAttribute('data-group-expand');

            if (expand) {
                if (event.preventDefault) event.preventDefault();
                if (state.busy || state.readOnly) return;

                state.groupExpanded = expand === 'more';
                renderGroupReleases();
                return;
            }

            var releaseId = node.getAttribute && node.getAttribute('data-release');

            if (releaseId) {
                if (event.preventDefault) event.preventDefault();
                if (state.busy || state.readOnly) return;

                (state.groupReleases || []).forEach(function (release) {
                    if (release.id === releaseId) chooseRelease(release);
                });
                return;
            }

            node = node.parentNode;
        }
    }

    /**
     * One request for the loaded release's group, cached by group ID in
     * mbzFetch. The plan does not wait for it: the card fills in under the busy
     * ring, and a group that cannot be read costs nothing but the card.
     */
    function loadGroupReleasesAsync(release, keepCard) {
        var group = release && release['release-group'];
        var groupId = mbzTagText(group && group.id);

        state.groupReleases = [];
        state.groupRetryable = false;
        state.groupExpanded = false;
        if (!keepCard) state.groupMessage = '';
        renderGroupReleases();

        // A release without a group has no list to offer; nothing is wrong.
        if (!groupId) return Promise.resolve();

        if (!fetch || typeof fetch.fetchReleaseGroupReleasesAsync !== 'function') {
            state.groupMessage = _('This window cannot list the releases of this group yet. Restart MediaMonkey so the new lookup is loaded.');
            renderGroupReleases();
            return Promise.resolve();
        }

        return trackWork(window.localPromise(fetch.fetchReleaseGroupReleasesAsync(groupId)).then(function (result) {
            if (window._cleanUpCalled) return;

            // A release picked while this was in flight must not be replaced by
            // the list of the release it replaced.
            var loaded = state.release && state.release['release-group'];
            if (mbzTagText(loaded && loaded.id) !== groupId) return;

            state.groupReleases = (result && result.releases) || [];
            state.groupMessage = '';
            state.groupRetryable = false;
            renderGroupReleases();
        }, function (error) {
            if (window._cleanUpCalled) return;

            if (typeof ODS === 'function') {
                ODS('Loves MBz: could not read the releases of the release group: '
                    + mbzTagErrorText(error));
            }

            state.groupReleases = [];
            state.groupMessage = sprintf(_('Could not read the other releases of this group: %s'),
                mbzTagErrorText(error));
            // Busy and network answers pass; a missing or unknown group does not.
            state.groupRetryable = canRetryRelease(error);
            renderGroupReleases();
        }));
    }

    /* ---------------------------------------------------------------- *
     * The tabs and the saved field set (0.7.1)
     * ---------------------------------------------------------------- */

    var FIELD_TABLE_NOTE = _('The fields that are on in the add-on configuration are listed here. Tick one to write it with this Apply; a field whose value already matches has no tick.');

    /** The saved set, read once. */
    function offeredKeys() {
        if (!state.offered) {
            state.offered = (apply && apply.readFieldSet) ? apply.readFieldSet() : [];
        }

        return state.offered;
    }

    function isOffered(key) {
        return offeredKeys().indexOf(key) !== -1;
    }

    /**
     * One tab at a time. The window switches its own panels: the host's tab
     * control belongs to its properties modal, whose tabs load a track, and
     * this window loads its own selection, so the split is three panels in the
     * one scrolling column the guard pins.
     */
    function showTab(name) {
        // With the host's control the panels are its own: it shows and hides
        // them, and listens for the switch itself.
        if (UI.tabs) return;

        var panel = (name === 'tagSet' || name === 'diverge' || name === 'cover')
            ? name
            : 'changes';

        show(UI.panelChanges, panel === 'changes');
        show(UI.panelDiverge, panel === 'diverge');
        show(UI.panelTagSet, panel === 'tagSet');
        show(UI.panelCover, panel === 'cover');

        if (UI.tabChanges) UI.tabChanges.classList.toggle('mbzTabActive', panel === 'changes');
        if (UI.tabDiverge) UI.tabDiverge.classList.toggle('mbzTabActive', panel === 'diverge');
        if (UI.tabTagSet) UI.tabTagSet.classList.toggle('mbzTabActive', panel === 'tagSet');
        if (UI.tabCover) UI.tabCover.classList.toggle('mbzTabActive', panel === 'cover');

        // The column's height is fixed, so it is measured again now that the
        // other panels are under it.
        fitScrollColumn();
    }

    /**
     * Brings the first tab to the front after a release is loaded, so the
     * comparison the load was for is what the reader sees. The host control
     * selects by index; a host that will not take the index leaves the window
     * on the tab it already shows.
     */
    function showFirstTab() {
        if (!UI.tabs) {
            showTab('changes');
            return;
        }

        try {
            UI.tabs.selectedIndex = 0;
        } catch (e) {
            // The panel stays where the reader left it; nothing else breaks.
        }
    }

    function onTabClick(event) {
        var target = event && event.target;
        var name = target && target.getAttribute ? target.getAttribute('data-tab') : '';

        if (name) showTab(name);
    }

    function makeNode(tag, className, id, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (id) node.setAttribute('data-id', id);
        if (text) node.textContent = text;
        return node;
    }

    /**
     * The catalogue, drawn by the window rather than written into the page: one
     * description, so an install whose page predates the tab gets the same
     * panel instead of a second, thinner copy that would drift from the page's.
     *
     * `host` is the page's mount point; a page older than the tab has none and
     * gets one built here.
     */
    function buildFieldSetPanel(host) {
        var panel = host || makeNode('div', 'mbzPanel mbzSection mbzHidden', 'panelTagSet');

        // One card per tab needs no card around it: the tab title names it. A
        // panel the page already carries keeps the padding the card used to add.
        if (panel.classList && !panel.classList.contains('mbzSection')) {
            panel.classList.add('mbzSection');
        }

        panel.appendChild(makeNode('label', 'mbzInfo', '', FIELD_TABLE_NOTE));

        var table = makeNode('table', 'mbzTable');
        var thead = makeNode('thead');
        var head = makeNode('tr');
        var titles = ['', _('Field'), _('Scope'), _('Written as'), _('Current'), _('MusicBrainz'), _('Changes')];

        for (var i = 0; i < titles.length; i++) head.appendChild(makeNode('th', '', '', titles[i]));

        thead.appendChild(head);
        table.appendChild(thead);

        // One table for both levels: the configuration decides which fields are
        // listed, and the tick on a listed field decides this Apply.
        var rows = makeNode('tbody', '', 'fieldRows');
        table.appendChild(rows);
        panel.appendChild(table);

        UI.panelTagSet = panel;
        UI.fieldTable = table;
        UI.fieldRows = rows;

        return panel;
    }

    function removeNode(node) {
        if (node && node.parentNode) node.parentNode.removeChild(node);
    }

    /** Drops the window's own hiding, so the host control can show a panel. */
    function clearHidden(node) {
        if (!node) return;

        node.classList.remove('mbzHidden');

        if (node.style) {
            if (node.style.removeProperty) node.style.removeProperty('display');
            else node.style.display = '';
        }
    }

    /**
     * The host's own tab strip, the one the properties modal draws: a `Tabs`
     * control with one content panel per tab. The window hands it the four
     * panels it already has, so the cards, their wiring and the one scrolling
     * column stay exactly as they are and only the strip is the host's.
     *
     * @returns {boolean} false when this host cannot draw one; the window then
     *          falls back to its own bar, so no panel is ever unreachable.
     */
    function buildHostTabs() {
        if (!UI.scrollColumn || !UI.panelChanges || !UI.panelDiverge || !UI.panelTagSet
            || !UI.panelCover) return false;
        if (typeof document === 'undefined' || typeof initializeControl !== 'function') return false;

        // The host keeps this page between opens, so the strip and its control
        // are still here from the last one: adopt them. A second control in the
        // same page would leave the first one's listeners behind, and the host
        // cannot unlisten what it no longer finds.
        var host = UI.tabsHost || (UI.scrollColumn.querySelector
            ? UI.scrollColumn.querySelector('[data-id="tabsHost"]')
            : null);

        // A strip whose control the host already tore down cannot be adopted:
        // the panels go back to the column before the empty strip is dropped,
        // so a fresh one takes them and the cards stay on screen.
        if (host && !host.controlClass && !host.getAttribute('data-control-class')) {
            if (UI.panelChanges.parentNode !== UI.scrollColumn) UI.scrollColumn.appendChild(UI.panelChanges);
            if (UI.panelTagSet.parentNode !== UI.scrollColumn) UI.scrollColumn.appendChild(UI.panelTagSet);
            if (UI.panelCover.parentNode !== UI.scrollColumn) UI.scrollColumn.appendChild(UI.panelCover);
            if (UI.panelDiverge.parentNode !== UI.scrollColumn) UI.scrollColumn.appendChild(UI.panelDiverge);
            removeNode(host);
            host = null;
        }

        if (!host) {
            host = makeNode('div', 'mbzTabs', 'tabsHost');
            host.setAttribute('data-control-class', 'Tabs');
            UI.scrollColumn.insertBefore(host, UI.panelChanges);
        }

        try {
            initializeControl(host);
        } catch (e) {
            if (!host.controlClass) {
                removeNode(host);
                return false;
            }
        }

        var tabs = host.controlClass;
        if (!tabs || typeof tabs.addTab !== 'function') {
            removeNode(host);
            return false;
        }

        // A control from an earlier open already carries all four tabs and
        // their panels; a fresh one may arrive with a starting tab of its own.
        // Either way this window draws exactly the four tabs it has panels
        // for.
        if (tabs.length !== 4) {
            if (tabs.length && typeof tabs.closeTab === 'function') {
                while (tabs.length) tabs.closeTab(tabs.items[0]);
            }

            try {
                tabs.addTab(_('ID and changes'));
                tabs.addTab(_('Fields to write'));
                tabs.addTab(_('Cover art'));
                tabs.addTab(_('Tags vs. Library'));
            } catch (e) {
                removeNode(host);
                return false;
            }
        }

        var panels = tabs.panels || [];
        var count = panels.length;

        if (count < 4) {
            removeNode(host);
            return false;
        }

        // The panels are moved after the control exists, so a host that draws
        // no panels leaves the window's own layout untouched for the fallback.
        clearHidden(UI.panelChanges);
        clearHidden(UI.panelDiverge);
        clearHidden(UI.panelTagSet);
        clearHidden(UI.panelCover);
        panels[count - 4].appendChild(UI.panelChanges);
        panels[count - 3].appendChild(UI.panelTagSet);
        panels[count - 2].appendChild(UI.panelCover);
        panels[count - 1].appendChild(UI.panelDiverge);

        UI.tabsHost = host;
        UI.tabs = tabs;
        return true;
    }

    /**
     * The column has a fixed height, so a panel that is shown is sized again.
     *
     * The listener goes on the strip's **container element**, the object the
     * control raises `selected` from — never on the control object itself. The
     * host unlistens the object it was handed, and a control object sends that
     * to `Tabs.removeEventListener`, which then unlistens its container for a
     * function the container never heard: MediaMonkey tears the window down
     * with "listen was not called on this object". The page also outlives an
     * open, so the handler is swapped on `window` and registered once, instead
     * of leaving one closure per open behind.
     */
    function listenTabChange() {
        if (!UI.tabs) return;

        window._mbzTabSelected = function () {
            scheduleTableSync();
            fitScrollColumn();
        };

        if (window._mbzTabListener) return;

        var target = UI.tabsHost || (UI.tabs && UI.tabs.container) || null;
        if (!target) return;

        var onTab = function () {
            if (typeof window._mbzTabSelected === 'function') window._mbzTabSelected();
        };

        try {
            if (typeof window.localListen === 'function') {
                window.localListen(target, 'selected', onTab);
            } else if (typeof app !== 'undefined' && app.listen) {
                app.listen(target, 'selected', onTab);
            } else {
                return;
            }

            window._mbzTabListener = onTab;
        } catch (e) {
            // A host that will not listen still shows the panel; it is then
            // measured on resize and after the next render, not on the switch.
        }
    }

    function buildTabBar() {
        var host = UI.scrollColumn && UI.scrollColumn.parentNode;
        if (!host || !host.insertBefore) return;

        var bar = makeNode('div', 'flex row mbzTabBar', 'tabBar');
        var changes = makeNode('div', 'button mbzButton mbzTab mbzTabActive', 'tabChanges', _('ID and changes'));
        var tagSet = makeNode('div', 'button mbzButton mbzTab', 'tabTagSet', _('Fields to write'));
        var diverge = makeNode('div', 'button mbzButton mbzTab', 'tabDiverge', _('Tags vs. Library'));
        var coverTab = makeNode('div', 'button mbzButton mbzTab', 'tabCover', _('Cover art'));

        changes.setAttribute('data-tab', 'changes');
        diverge.setAttribute('data-tab', 'diverge');
        tagSet.setAttribute('data-tab', 'tagSet');
        coverTab.setAttribute('data-tab', 'cover');

        bar.appendChild(changes);
        bar.appendChild(tagSet);
        bar.appendChild(coverTab);
        bar.appendChild(diverge);
        host.insertBefore(bar, UI.scrollColumn);

        UI.tabBar = bar;
        UI.tabChanges = changes;
        UI.tabDiverge = diverge;
        UI.tabTagSet = tagSet;
        UI.tabCover = coverTab;
    }

    /**
     * Previous and next walk the list the window was opened on, the way the
     * stock Properties dialog walks its list. A page installed before this build
     * has no such buttons, so they are built here: MediaMonkey keeps the page it
     * loaded at start-up, and an install has to show the buttons without a
     * restart.
     */
    /* ---------------------------------------------------------------- *
     * Cover art (0.9.0)
     * ---------------------------------------------------------------- */

    /*
     * The fourth tab. Artwork is a second write path with its own button:
     * tags and covers are different records with different failure modes, so
     * Save cover art never runs Apply's work and Apply never runs its own.
     * The setting decides which sizes are offered; a tick here decides what
     * this one press writes, exactly as a field tick does.
     */
    var cover = {
        releaseId: '',
        phase: 'idle',          // idle, loading, ready, none, error
        gate: null,
        index: null,
        message: '',
        choices: [],
        folder: '',
        folders: [],
        folderTotal: 0,
        libraryLine: '',
        libraryHasFront: false,
        replace: false,
        // This press's answer to "a file of that name is already there":
        // kept under another name, or replaced. Never stored.
        overwrite: false,
        preloaded: {},
        previewFile: '',
        result: '',
        retryable: false,
        busy: false,
        token: 0
    };

    var coverTempFiles = [];

    /** MediaMonkey reads a local file through a `file:///` URL. */
    function fileUrl(path) {
        var text = String(path || '').replace(/\\/g, '/');

        if (!text) return '';
        if (/^file:\/\//i.test(text)) return text;

        return 'file:///' + text.replace(/^\/+/, '');
    }

    function rememberCoverTemp(files) {
        (files || []).forEach(function (file) {
            if (file && coverTempFiles.indexOf(file) === -1) coverTempFiles.push(file);
        });
    }

    /** Best effort: a temp file the host will not delete is the OS's to sweep. */
    function deleteTempFile(file) {
        try {
            if (typeof app !== 'undefined' && app.utils && typeof app.utils.deleteFileAsync === 'function') {
                var done = app.utils.deleteFileAsync(file);

                // A file that is already gone is not a failure to report: the
                // host's rejection must not reach its unhandled-promise box.
                if (done && typeof done.then === 'function') done.then(function () {}, function () {});
            }
        } catch (e) {
            // nothing to report: the file is in the system temp folder
        }
    }

    /** Deletes a temp file now and drops it from the list the close keeps. */
    function forgetTempFile(file) {
        var at = coverTempFiles.indexOf(file);

        if (at >= 0) coverTempFiles.splice(at, 1);

        deleteTempFile(file);
    }

    /**
     * The files an earlier open still held, deleted now that the host answers.
     * They are listed on the page's own `window`, which MediaMonkey keeps
     * between opens, because the close itself is no place to call the host.
     */
    function sweepCoverTemps() {
        if (typeof window === 'undefined') return;

        var left = window._mbzCoverTempSweep || [];

        if (!left.length) return;

        window._mbzCoverTempSweep = [];
        left.forEach(deleteTempFile);
    }

    /**
     * The window is going away. **Nothing here calls the host.**
     *
     * `deleteFileAsync` at unload ran while MediaMonkey was tearing the window
     * down, and the next action in the library — switching album, in rc9 —
     * raised *Application throw an exception: Invalid pointer operation*. So
     * the ring is stepped, the page's bookkeeping is cleared, and the temp
     * files the tab still holds are only listed: `sweepCoverTemps` deletes them
     * on the next open, when there is a host to answer.
     */
    function cleanUpWindow() {
        stopSpin(null);
        syncWorkingCursor(false);

        if (typeof window !== 'undefined' && coverTempFiles.length) {
            window._mbzCoverTempSweep = (window._mbzCoverTempSweep || []).concat(coverTempFiles);
        }

        coverTempFiles = [];
        cover.preloaded = {};
        cover.previewFile = '';
    }

    /** A host checkbox, or a plain one when the host will not make it. */
    function coverCheckbox(checked) {
        var box = makeNode('div', 'mbzCoverBox');

        box.setAttribute('data-control-class', 'Checkbox');

        var control = mbzTagControl(box);

        if (control) {
            control.checked = !!checked;
            return box;
        }

        var input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!checked;
        box.appendChild(input);

        return box;
    }

    function coverChecked(box) {
        if (!box) return false;
        if (box.controlClass) return !!box.controlClass.checked;

        var input = box.querySelector ? box.querySelector('input') : null;

        return !!(input && input.checked);
    }

    /** Puts a host or plain checkbox back to off, whichever the row got. */
    function coverUncheck(box) {
        if (!box) return;

        if (box.controlClass) {
            box.controlClass.checked = false;
            return;
        }

        var input = box.querySelector ? box.querySelector('input') : null;

        if (input) input.checked = false;
    }

    /** The picker's short line: the folder's own name, not the whole path. */
    function coverFolderLabel(path) {
        var parts = String(path || '').split(/[\\/]/);

        return parts[parts.length - 1] || String(path || '');
    }

    /**
     * The folder picker, drawn by the page.
     *
     * The host's `Dropdown` control came out in this window as a bare white
     * box under the row, and a native select is the browser's to paint — white
     * panel, blue row, nothing a stylesheet can reach. So this is the settings
     * page's own dropdown (0.9.0-rc6), repeated here: the folder's name with a
     * chevron, and the folder paths under it in the skin's colours. The chosen
     * path lives on the node, which is what the write reads.
     */
    function coverFolderDropdown(doc, folders, chosen) {
        var node = makeNode('div', 'mbzCoverFolderPick', 'coverFolderPick');
        var button = makeNode('div', 'mbzCoverFolderValue');
        var chevron = doc.createElement('span');
        var list = doc.createElement('div');
        var current = 0;
        var open = false;

        folders.forEach(function (folder, index) {
            if (folder.path === chosen) current = index;
        });

        node.style.flex = '0 0 auto';
        node.mbzValue = folders[current].path;

        button.style.cursor = 'pointer';
        button.style.padding = '1px 2px';
        button.style.borderBottom = '1px solid rgba(128, 128, 128, 0.55)';
        button.style.whiteSpace = 'nowrap';
        button.style.overflow = 'hidden';
        button.style.textOverflow = 'ellipsis';
        button.textContent = coverFolderLabel(folders[current].path);
        button.title = folders[current].path;

        chevron.textContent = '\u25be';
        chevron.style.float = 'right';
        chevron.style.marginLeft = '6px';
        chevron.style.opacity = '0.8';
        button.appendChild(chevron);

        list.className = 'mbzCoverFolderList';
        list.style.display = 'none';
        list.style.position = 'fixed';
        list.style.zIndex = '1000';
        list.style.padding = '2px 0';
        list.style.background = 'var(--backgroundColor, #3c3c3c)';
        list.style.border = '1px solid rgba(128, 128, 128, 0.6)';
        list.style.borderRadius = '3px';
        list.style.boxShadow = '0 6px 16px rgba(0, 0, 0, 0.45)';

        folders.forEach(function (folder, index) {
            var item = doc.createElement('div');

            item.textContent = folder.path;
            item.title = folder.path;
            item.style.padding = '3px 10px';
            item.style.cursor = 'pointer';
            item.style.whiteSpace = 'nowrap';
            item.style.overflow = 'hidden';
            item.style.textOverflow = 'ellipsis';
            if (index === current) item.style.background = 'rgba(128, 128, 128, 0.28)';

            window.localListen(item, 'click', function (event) {
                if (event && event.stopPropagation) event.stopPropagation();

                current = index;
                node.mbzValue = folder.path;
                button.textContent = coverFolderLabel(folder.path);
                button.title = folder.path;
                button.appendChild(chevron);
                close();

                if (typeof node.mbzOnPick === 'function') node.mbzOnPick(folder.path);
            });

            list.appendChild(item);
        });

        function place() {
            if (typeof button.getBoundingClientRect !== 'function') return;

            var rect = button.getBoundingClientRect() || {};
            var width = Math.max(rect.width || 0, 260);
            var right = typeof rect.right === 'number' ? rect.right : (rect.left || 0) + width;

            list.style.width = width + 'px';
            list.style.left = Math.max(4, right - width) + 'px';
            list.style.top = ((rect.bottom || 0) + 2) + 'px';
        }

        function close() {
            if (!open) return;

            open = false;
            list.style.display = 'none';
            if (doc.removeEventListener) doc.removeEventListener('click', outside, true);
            if (doc.removeEventListener) doc.removeEventListener('keydown', escape, true);
        }

        function outside() {
            close();
        }

        function escape(event) {
            if (event && event.key === 'Escape') close();
        }

        window.localListen(button, 'click', function (event) {
            if (event && event.stopPropagation) event.stopPropagation();

            if (open) {
                close();
                return;
            }

            place();
            open = true;
            list.style.display = 'block';
            if (doc.addEventListener) doc.addEventListener('click', outside, true);
            if (doc.addEventListener) doc.addEventListener('keydown', escape, true);
        });

        node.appendChild(button);
        node.appendChild(list);

        return node;
    }

    /** The path the picker shows, or the proposed one when it shows no choice. */
    function coverFolderValue() {
        if (cover.folders.length < 2) return cover.folder;

        var node = UI.coverFolderPick;

        if (node && node.mbzValue) return node.mbzValue;

        return cover.folder;
    }

    function coverTrackList() {
        var entries = (state.plan && state.plan.entries) || [];
        var tracks = [];

        entries.forEach(function (entry) {
            if (entry && entry.track && !tracks.some(function (known) { return known === entry.track; })) {
                tracks.push(entry.track);
            }
        });

        if (tracks.length) return tracks;

        return ((state.scope && state.scope.tracks) || []).slice();
    }

    /**
     * The panel: preview, the library's own cover, one row per offered size,
     * the folder, the replace tick, Save cover art and its line. It is built
     * here rather than written into the page, so an install whose page predates
     * the tab gets the same panel.
     */
    function buildCoverPanel(host) {
        var panel = host || makeNode('div', 'mbzPanel mbzSection mbzHidden', 'panelCover');

        panel.textContent = '';

        var status = makeNode('div', 'mbzInfo mbzCoverStatus', 'coverStatus');
        var previewRow = makeNode('div', 'flex row mbzCoverPreviewRow mbzHidden', 'coverPreviewRow');
        var preview = makeNode('img', 'mbzCoverPreview', 'coverPreview');
        var previewText = makeNode('div', 'mbzCoverPreviewText', 'coverPreviewText');
        var heading = makeNode('div', 'mbzCoverHeading', 'coverHeading');
        var library = makeNode('div', 'mbzNote', 'coverLibrary');
        var sourceLine = makeNode('div', 'mbzNote mbzCoverSource mbzHidden', 'coverSource');
        var scopeLine = makeNode('div', 'mbzNote mbzHidden', 'coverScope');
        var table = makeNode('table', 'mbzTable mbzHidden', 'coverTable');
        var thead = makeNode('thead');
        var head = makeNode('tr');
        var body = makeNode('tbody', '', 'coverRows');
        var folderRow = makeNode('div', 'flex row mbzCoverFolderRow mbzHidden', 'coverFolderRow');
        var folderLine = makeNode('div', 'mbzNote mbzCoverFolderLine', 'coverFolderLine');

        // The line takes what the row has and the picker keeps its own box at
        // the row's right edge: a long path is shortened with an ellipsis, and
        // the picker never wraps under it.
        folderRow.style.alignItems = 'center';
        folderRow.style.gap = '8px';
        folderLine.style.flex = '1 1 auto';
        folderLine.style.minWidth = '0';
        folderLine.style.overflow = 'hidden';
        folderLine.style.whiteSpace = 'nowrap';
        folderLine.style.textOverflow = 'ellipsis';
        var overwriteRow = makeNode('div', 'flex row mbzCoverReplace mbzHidden', 'coverOverwriteRow');
        var overwriteBox = coverCheckbox(false);
        var overwriteLabel = makeNode('label', '', '', _('Replace a file of that name already in the album folder'));
        var nameNote = makeNode('div', 'mbzNote mbzCoverNameNote', 'coverNameNote',
            _('These names apply to this window; set them for every album in Tools \u2192 Addons \u2192 Loves MBz \u2192 Configure.'));
        var replaceRow = makeNode('div', 'flex row mbzCoverReplace mbzHidden', 'coverReplaceRow');
        var replaceBox = coverCheckbox(false);
        var replaceLabel = makeNode('label', '', '', _('Replace the front cover the library already has'));
        var actions = makeNode('div', 'flex row mbzCoverActions');
        var button = makeNode('div', 'button mbzButton mbzPrimary', 'btnSaveCover', _('Save cover art'));
        var retry = makeNode('div', 'button mbzButton mbzHidden', 'btnCoverRetry', _('Try again'));
        var result = makeNode('div', 'mbzInfo fill', 'coverResult');

        ['Size', 'Where it goes', 'File name', 'Resolution', 'Write'].forEach(function (title) {
            head.appendChild(makeNode('th', '', '', title));
        });

        thead.appendChild(head);
        table.appendChild(thead);
        table.appendChild(body);
        previewRow.appendChild(preview);
        previewText.appendChild(heading);
        previewText.appendChild(library);
        previewText.appendChild(sourceLine);
        previewText.appendChild(scopeLine);
        previewRow.appendChild(previewText);
        // Without the tick the file that is there is kept and this one is
        // written beside it as `cover_2.jpg`.
        overwriteLabel.title = _('Without this tick, a file of that name is kept and the new one is written under another name (cover_2.jpg).');
        folderRow.appendChild(folderLine);
        overwriteRow.appendChild(overwriteBox);
        overwriteRow.appendChild(overwriteLabel);
        replaceRow.appendChild(replaceBox);
        replaceRow.appendChild(replaceLabel);
        actions.appendChild(button);
        actions.appendChild(retry);
        actions.appendChild(result);

        panel.appendChild(status);
        panel.appendChild(previewRow);
        panel.appendChild(table);
        panel.appendChild(folderRow);
        panel.appendChild(overwriteRow);
        panel.appendChild(nameNote);
        panel.appendChild(replaceRow);
        panel.appendChild(actions);

        UI.panelCover = panel;
        UI.coverStatus = status;
        UI.coverPreviewRow = previewRow;
        UI.coverPreview = preview;
        UI.coverHeading = heading;
        UI.coverLibrary = library;
        UI.coverSource = sourceLine;
        UI.coverScope = scopeLine;
        UI.coverTable = table;
        UI.coverRows = body;
        UI.coverFolderRow = folderRow;
        UI.coverFolderLine = folderLine;
        UI.coverOverwriteRow = overwriteRow;
        UI.coverOverwriteBox = overwriteBox;
        UI.coverOverwriteLabel = overwriteLabel;
        UI.coverReplaceRow = replaceRow;
        UI.coverReplaceBox = replaceBox;
        UI.coverReplaceLabel = replaceLabel;
        UI.btnSaveCover = button;
        UI.btnCoverRetry = retry;
        UI.coverResult = result;
        UI.coverPanelMounted = true;

        window.localListen(button, 'click', saveCoverArt);
        window.localListen(retry, 'click', function () { refreshCoverAsync(); });
        window.localListen(replaceBox, 'click', function () {
            cover.replace = coverChecked(replaceBox);
        });
        window.localListen(overwriteBox, 'click', function () {
            cover.overwrite = coverChecked(overwriteBox);
        });
        return panel;
    }

    function ensureCoverPanel() {
        if (typeof document === 'undefined') return;

        if (!UI.panelCover) {
            var panel = makeNode('div', 'mbzPanel mbzSection mbzHidden', 'panelCover');

            if (UI.scrollColumn && UI.scrollColumn.insertBefore) {
                // The cover tab sits third, before the strip's; a page with
                // neither panel takes it at the end.
                var before = (UI.panelDiverge && UI.panelDiverge.parentNode === UI.scrollColumn)
                    ? UI.panelDiverge
                    : null;

                UI.scrollColumn.insertBefore(panel, before);
            }

            UI.panelCover = panel;
        }

        if (!UI.coverPanelMounted || !UI.coverRows) buildCoverPanel(UI.panelCover);
    }

    function setCoverResult(text) {
        cover.result = text || '';
        if (UI.coverResult) UI.coverResult.textContent = cover.result;
    }

    function setCoverMessage(text, retryable) {
        cover.message = text || '';
        cover.retryable = !!retryable;
        if (UI.coverStatus) UI.coverStatus.textContent = cover.message;
        if (UI.btnCoverRetry) show(UI.btnCoverRetry, cover.retryable);
    }

    function coverDestinationText(where) {
        if (where === 'folder') return _('Into the album folder');
        if (where === 'both') return _('Into the tag and the album folder');

        return _('Into the tag');
    }

    function coverResolutionText(choice) {
        if (!choice || !choice.url) return _('not in the archive');

        var nominal = choice.wroteSize === 'original' ? _('original') : choice.wroteSize + ' px';

        return choice.stepped
            ? sprintf(_('%s (asked for %s)'), nominal, choice.size + ' px')
            : nominal;
    }

    /** One row per size the setting leaves on, with its tick for this write. */
    function renderCoverRows() {
        if (!UI.coverRows) return;

        // A redraw must not lose a tick. The rows are built from the choices as
        // the archive read them, and the preview landing redraws the tab a
        // moment later: read what the rows on screen say before they are thrown
        // away, or an unticked size comes back ticked and writes (0.9.0-rc12).
        cover.choices.forEach(function (choice) {
            if (choice.box) choice.ticked = coverChecked(choice.box);
        });

        UI.coverRows.textContent = '';

        cover.choices.forEach(function (choice) {
            var row = document.createElement('tr');
            var nameCell = document.createElement('td');
            var name = document.createElement('div');

            name.className = 'mbzCoverName';
            name.setAttribute('data-control-class', 'Edit');

            if (typeof initializeControl === 'function') initializeControl(name);

            if (name.controlClass) {
                name.controlClass.value = choice.name;
            } else {
                var input = document.createElement('input');
                input.type = 'text';
                input.value = choice.name;
                name.appendChild(input);
            }

            if (choice.where === 'tag') {
                name.title = _('Only a size saved in the folder uses a file name.');
            }

            nameCell.appendChild(name);
            row.appendChild(mbzTagCell(art.labelFor(choice.size)));
            row.appendChild(mbzTagCell(coverDestinationText(choice.where)));
            row.appendChild(nameCell);
            row.appendChild(mbzTagCell(coverResolutionText(choice), 'mbzNowrap'));

            var tickCell = document.createElement('td');
            var box = coverCheckbox(!!choice.ticked);

            // The tick belongs to the choice, not only to the control: the host
            // toggles its own checkbox, and the redraw that follows a preview
            // reads `choice.ticked` to put the row back as the user left it.
            window.localListen(box, 'click', function () {
                choice.ticked = !choice.ticked;
            });

            tickCell.appendChild(box);
            row.appendChild(tickCell);

            choice.box = box;
            choice.nameField = name;
            UI.coverRows.appendChild(row);
        });
    }

    /** The folder line: the chosen folder, and how many tracks sit in it. */
    function drawCoverFolderLine() {
        if (!UI.coverFolderLine) return;

        var chosen = cover.folder;
        var count = 0;

        cover.folders.forEach(function (folder) {
            if (folder.path === chosen) count = folder.count;
        });

        UI.coverFolderLine.textContent = sprintf(_('%s \u2014 %s of %s'),
            chosen || _('no folder'), count, countLabel(cover.folderTotal, _('track'), _('tracks')));
        UI.coverFolderLine.title = chosen || '';
    }

    /**
     * Draws whatever state the tab is in. It always says something: no art
     * reported, art with no front, an unreachable archive, or every size off.
     */
    function renderCover() {
        if (!UI.panelCover) return;

        var ready = cover.phase === 'ready';
        var loading = cover.phase === 'loading';

        show(UI.coverTable, ready);
        show(UI.coverPreviewRow, ready);
        show(UI.coverNameNote, ready);
        show(UI.coverReplaceRow, ready && cover.libraryHasFront);
        show(UI.btnSaveCover, ready && !state.readOnly);
        show(UI.coverResult, ready || !!cover.result);

        if (UI.coverStatus) UI.coverStatus.textContent = cover.message;
        if (UI.btnCoverRetry) show(UI.btnCoverRetry, cover.retryable);
        if (UI.coverLibrary) UI.coverLibrary.textContent = cover.libraryLine;

        var sourceText = coverSourceText();

        if (UI.coverSource) {
            UI.coverSource.textContent = sourceText;
            show(UI.coverSource, ready && !!sourceText);
        }

        if (UI.coverScope) {
            var tagOnly = !!(state.scope && state.scope.tagOnly);

            UI.coverScope.textContent = tagOnly
                ? _('These files are not in the library, so the artwork goes into their own tags or their folder.')
                : '';
            show(UI.coverScope, tagOnly);
        }

        if (!ready) {
            if (UI.coverHeading) UI.coverHeading.textContent = '';
            if (UI.coverFolderRow) show(UI.coverFolderRow, false);
            if (UI.coverOverwriteRow) show(UI.coverOverwriteRow, false);
            return;
        }

        var title = cover.index && cover.index.images && cover.index.images.length
            ? (state.hasRelease && state.release ? mbzTagText(state.release.title) : '')
            : '';

        if (UI.coverHeading) UI.coverHeading.textContent = title;

        if (UI.coverPreview && cover.previewFile) {
            UI.coverPreview.src = fileUrl(cover.previewFile);
            UI.coverPreview.alt = _('Cover art');
        }

        renderCoverRows();

        var toFolder = cover.choices.some(function (choice) {
            return choice.where === 'folder' || choice.where === 'both';
        });
        show(UI.coverFolderRow, toFolder);
        show(UI.coverOverwriteRow, toFolder);

        if (toFolder && UI.coverFolderLine) {
            drawCoverFolderLine();

            var pickHost = UI.coverFolderRow;

            if (UI.coverFolderPick) removeNode(UI.coverFolderPick);

            if (cover.folders.length > 1) {
                UI.coverFolderPick = coverFolderDropdown(document, cover.folders, cover.folder);
                UI.coverFolderPick.mbzOnPick = function (path) {
                    cover.folder = path;
                    drawCoverFolderLine();
                };
                pickHost.appendChild(UI.coverFolderPick);
            } else {
                UI.coverFolderPick = null;
            }
        }

        if (UI.btnSaveCover) UI.btnSaveCover.classList.toggle('mbzDisabled', cover.busy || state.busy);
    }

    /** The first selected track's own cover list: what the library already has. */
    function refreshCoverLibraryLine() {
        var tracks = coverTrackList();
        var track = tracks[0];

        cover.libraryHasFront = false;
        cover.libraryLine = '';

        if (!track || typeof track.loadCoverListAsync !== 'function') {
            if (UI.coverLibrary) UI.coverLibrary.textContent = '';
            return;
        }

        // The host's answer as it comes, read through its own `then`: the list
        // is the host's object, and handing it to `window.localPromise` is what
        // raised "promise.then1 is not a function" here (0.9.0-rc2).
        var listed = null;

        try {
            listed = track.loadCoverListAsync();
        } catch (e) {
            listed = null;
        }

        if (!listed || typeof listed.then !== 'function') {
            if (UI.coverLibrary) UI.coverLibrary.textContent = _('Library: no cover art');
            return;
        }

        listed.then(function (list) {
            if (window._cleanUpCalled) return;

            var covers = Array.isArray(list) ? list : [];
            var fronts = covers.filter(function (item) {
                return item && (item.coverType === 0 || item.isFront === true || item.coverType === 'front');
            });
            var widest = 0;
            var tallest = 0;
            var storage = '';

            fronts.forEach(function (item) {
                if (item.width > widest) widest = parseInt(item.width, 10) || 0;
                if (item.height > tallest) tallest = parseInt(item.height, 10) || 0;
                if (item.coverStorage === 0) storage = _('in the tag');
                else if (!storage) storage = _('in the album folder');
            });

            cover.libraryHasFront = fronts.length > 0;
            cover.libraryLine = fronts.length
                ? sprintf(_('Library: %s, %s, %s'),
                    countLabel(fronts.length, _('front cover'), _('front covers')),
                    (widest && tallest) ? widest + '\u00d7' + tallest : _('size unknown'),
                    storage || _('location unknown'))
                : _('Library: no cover art');

            if (UI.coverLibrary) UI.coverLibrary.textContent = cover.libraryLine;
            show(UI.coverReplaceRow, cover.phase === 'ready' && cover.libraryHasFront);
        }, function () {
            cover.libraryLine = _('Library: the cover list could not be read.');
            if (UI.coverLibrary) UI.coverLibrary.textContent = cover.libraryLine;
        });
    }

    /**
     * The release group a release with no art borrows from: the loaded
     * release's own group, and the album's native release-group ID when the
     * release carries none.
     */
    function coverGroupId() {
        var release = state.hasRelease ? state.release : null;
        var groupId = release && release['release-group'] ? release['release-group'].id : '';

        if (!groupId && state.natives) groupId = state.natives.releaseGroupId;

        return mbzTagText(groupId);
    }

    /** The title of the release a group image came from, when the window knows it. */
    function coverSourceRelease(id) {
        var wanted = String(id || '').toLowerCase();

        if (!wanted) return '';

        var release = state.hasRelease ? state.release : null;

        if (release && String(release.id || '').toLowerCase() === wanted) return mbzTagText(release.title);

        var known = (state.groupReleases || []).filter(function (item) {
            return String((item && item.id) || '').toLowerCase() === wanted;
        })[0];

        return known ? mbzTagText(known.title) : '';
    }

    /**
     * Which release the drawn image came from. A group's cover is one chosen
     * release's front, so the tab names that release instead of passing the
     * image off as this pressing's own.
     */
    function coverSourceText() {
        if (!cover.index || cover.index.kind !== 'group') return '';

        var named = coverSourceRelease(cover.index.sourceId) || cover.index.sourceId;

        return named
            ? sprintf(_('This release has no cover art of its own, so its release group\'s cover is used; it comes from %s.'), named)
            : _('This release has no cover art of its own, so its release group\'s cover is used.');
    }

    /**
     * Reads the archive for the loaded release and offers what the setting
     * leaves on. `gateFor` is the release lookup's own answer: no artwork means
     * the release's archive is not asked at all — the release group's is.
     */
    function refreshCoverAsync() {
        if (!UI.panelCover || !art) return Promise.resolve();

        var release = state.hasRelease ? state.release : null;
        var releaseId = mbzTagText(release && release.id);
        var token = ++cover.token;

        cleanupCoverPreview();
        cover.index = null;
        cover.choices = [];
        cover.message = '';
        cover.retryable = false;
        cover.phase = 'idle';
        cover.releaseId = releaseId;
        cover.result = '';
        setCoverResult('');

        if (state.readOnly) {
            cover.phase = 'none';
            setCoverMessage(_('This window is read-only.'), false);
            renderCover();
            return Promise.resolve();
        }

        if (!releaseId) {
            cover.phase = 'none';
            setCoverMessage(_('Load a release to choose its cover art.'), false);
            renderCover();
            return Promise.resolve();
        }

        var gate = art.gateFor(release, coverGroupId());
        cover.gate = gate;

        if (!gate.ask) {
            cover.phase = 'none';
            setCoverMessage(_('MusicBrainz reports no cover art for this release, and its release group has no ID to borrow a cover from.'), false);
            renderCover();
            return Promise.resolve();
        }

        var offered = art.coverSizes().filter(function (size) { return size.where !== 'off'; });

        if (!offered.length) {
            cover.phase = 'none';
            setCoverMessage(_('Every cover size is off in the configuration. Turn one on in Tools \u2192 Addons \u2192 Loves MBz \u2192 Configure.'), false);
            renderCover();
            return Promise.resolve();
        }

        cover.phase = 'loading';
        setCoverMessage(_('Reading the cover art...'), false);
        cover.choices = offered.map(function (size) {
            return { size: size.key, where: size.where, name: size.name, ticked: true, url: '' };
        });
        renderCover();

        // `artwork: false` names no release archive worth asking, so the group
        // is the whole lookup; otherwise the release is asked first and the
        // engine borrows the group's cover when the release has none.
        // The engine's own promise, read through its own `then`: `window.localPromise`
        // adopts what it is given through MediaMonkey's promise methods, and on
        // this tab that surfaced as "promise.then1 is not a function" (0.9.0-rc2).
        var work = art.fetchIndexAsync(gate.release ? releaseId : '', gate.group).then(function (index) {
            if (window._cleanUpCalled || token !== cover.token) return null;

            cover.index = index;

            var described = art.describeIndex(index);

            if (!described.count) {
                cover.phase = 'none';
                setCoverMessage(gate.group
                    ? _('The Cover Art Archive has no approved artwork for this release or its release group.')
                    : _('The Cover Art Archive has no approved artwork for this release.'), false);
                renderCover();
                return null;
            }

            cover.phase = 'ready';
            cover.choices = offered.map(function (size) {
                var chosen = art.chooseImage(index, size.key);

                return {
                    size: size.key,
                    where: size.where,
                    name: size.name,
                    ticked: !!chosen,
                    url: chosen ? chosen.url : '',
                    wroteSize: chosen ? chosen.size : '',
                    stepped: !!(chosen && chosen.stepped)
                };
            });

            var proposal = art.proposeFolder(coverTrackList());

            cover.folder = proposal.folder;
            cover.folders = proposal.folders;
            cover.folderTotal = proposal.total;
            cover.replace = false;
            coverUncheck(UI.coverReplaceBox);
            cover.overwrite = false;
            coverUncheck(UI.coverOverwriteBox);

            setCoverMessage(described.front
                ? sprintf(_('%s approved images, with a front cover.'), described.count)
                : sprintf(_('%s approved images, none marked front.'), described.count), false);

            refreshCoverLibraryLine();
            renderCover();

            // The preview is its own piece of work, tracked by its own ring:
            // returning its promise here would hand a promise to the reader of
            // this one, and the tab has nothing to do with its answer.
            downloadPreviewAsync(token);

            return null;
        });

        return trackWork(handledInWindow(work, function (error) {
            if (window._cleanUpCalled || token !== cover.token) return;

            cover.phase = 'error';
            setCoverMessage(sprintf(_('Could not read the cover art: %s'), mbzTagErrorText(error)),
                canRetryRelease(error));
            renderCover();
        })).then(function () {});
    }

    function cleanupCoverPreview() {
        if (cover.previewFile) forgetTempFile(cover.previewFile);

        cover.previewFile = '';
        cover.preloaded = {};
        if (UI.coverPreview) UI.coverPreview.removeAttribute('src');
    }

    /** The preview's file is the file a write of that size uses. */
    function downloadPreviewAsync(token) {
        var choice = cover.choices.filter(function (item) { return item.url; })[0];

        if (!choice) return null;

        var work = art.downloadAsync(choice.url).then(function (file) {
            if (window._cleanUpCalled || token !== cover.token || !file) return null;

            cover.previewFile = file;
            cover.preloaded[choice.size] = {
                file: file,
                url: choice.url,
                size: choice.wroteSize || choice.size,
                requested: choice.size,
                stepped: !!choice.stepped
            };
            rememberCoverTemp([file]);
            renderCover();

            return file;
        });

        return trackWork(handledInWindow(work, function () {
            // A preview that cannot be fetched does not stop a write: the tab
            // keeps its rows and the write downloads its own copy.
            if (window._cleanUpCalled) return;
        }));
    }

    function coverChoiceName(choice) {
        var node = choice.nameField;

        if (node && node.controlClass) return String(node.controlClass.value || '');

        var input = node && node.querySelector ? node.querySelector('input') : null;

        return input ? String(input.value || '') : choice.name;
    }

    /** `47.0 kB` or `1.2 MB`, for a size the host measured. */
    function sizeText(bytes) {
        if (!bytes || bytes <= 0) return '';

        if (bytes >= 1048576) return (Math.round(bytes / 104857.6) / 10).toFixed(1) + ' MB';

        return (Math.round(bytes / 102.4) / 10).toFixed(1) + ' kB';
    }

    /**
     * What the host stored, beside the file it was given. The tag's picture is
     * written by MediaMonkey, so the two can differ; the report says both
     * figures so a tag copy that is not the downloaded file is visible rather
     * than assumed (0.9.0-rc18).
     */
    function coverStoredText(stored) {
        if (!stored) return '';

        // A tag that still holds two front covers is not a tag the figures
        // below are about: the replace could not take the old picture off, so
        // say that instead of naming a format (0.9.0-rc22).
        if (stored.frontCovers > 1) {
            return sprintf(_('The tag still holds %s, so this press could not take the cover that was there off.'),
                countLabel(stored.frontCovers, _('front cover'), _('front covers')));
        }

        var tag = sizeText(stored.tagBytes);
        var given = sizeText(stored.givenBytes);
        var grown = sizeText(stored.grown);
        var tagType = stored.tagType || '';
        var givenType = stored.givenType || '';
        // The tag's picture is the host's copy, so it can be another format
        // than the file it was handed. Say whose copy it is, instead of naming
        // a PNG as if this window had written one (0.9.0-rc20).
        var converted = tagType && givenType && tagType !== givenType;
        var said = '';

        if (converted) {
            said = sprintf(_('MediaMonkey stored its own %s%s in the tag instead of the %s%s it was given'),
                tagType, tag ? sprintf(_(' (%s)'), tag) : '',
                givenType, given ? sprintf(_(' (%s)'), given) : '');
            // Which of the two calls put it there is what a host that changes
            // the picture's format has to be read by (0.9.0-rc23).
            said += stored.movedIntoTag
                ? _(' after the picture was moved from the file into the tag')
                : _(' with the commit, without a move into the tag');
        } else if (tag) {
            said = sprintf(_('MediaMonkey holds the tag copy%s at %s'),
                tagType ? sprintf(_(' as %s'), tagType) : '', tag);
        } else if (tagType) {
            said = sprintf(_('MediaMonkey holds the tag copy%s'), sprintf(_(' as %s'), tagType));
        }

        if (grown) {
            said = said ? sprintf(_('%s and the file grew by %s'), said, grown)
                : sprintf(_('The file grew by %s'), grown);
        }

        if (!converted && given) {
            said = said ? sprintf(_('%s; the image it was given is %s'), said, given)
                : sprintf(_('The image the host was given is %s'), given);
        }

        // Which of the host's two calls changed the picture. The add answered
        // with a picture of its own before anything was committed, so the
        // report can place a re-encoding at the add or at the commit instead of
        // only saying the tag copy is not the file (0.9.0-rc24).
        var stop = '.';

        if (converted && (stored.addedType || stored.addedBytes)) {
            var addedAt = sizeText(stored.addedBytes);
            var addedWas = (stored.addedType || _('a picture'))
                + (addedAt ? sprintf(_(' (%s)'), addedAt) : '');

            said += ' ' + (stored.addedType === tagType
                ? sprintf(_('The add had already answered %s, so the host re-encoded the picture when it added it.'), addedWas)
                : sprintf(_('The add had answered %s, so the commit is what re-encoded it.'), addedWas));
            stop = '';
        }

        return said ? said + stop : '';
    }

    /** One sentence per destination: what was written, kept, skipped, failed. */
    function coverReportText(result) {
        var parts = [];

        ((result && result.choices) || []).forEach(function (choice) {
            var label = art.labelFor(choice.size);
            var name = choice.name || '';

            if (choice.refused === 'name-taken') {
                parts.push(sprintf(_('%s was not written: another size already saved %s.'), label, name));
                return;
            }

            if (choice.refused === 'no-folder') {
                parts.push(sprintf(_('%s was not written: no folder was chosen.'), label));
                return;
            }

            if (choice.refused === 'same-art') {
                parts.push(sprintf(_('%s was not written: the archive has no image bigger than the %s one, so it is the same picture%s.'),
                    label,
                    art.labelFor(choice.duplicates),
                    choice.duplicateName ? sprintf(_(' already saved as %s'), choice.duplicateName) : ''));
                return;
            }

            if (choice.written) {
                if (choice.where === 'folder') {
                    parts.push(sprintf(_('Wrote %s into the album folder as %s.'), label, name));
                } else if (choice.where === 'both') {
                    parts.push(sprintf(_('Wrote %s into the tag on %s and into the album folder as %s.'),
                        label, countLabel(choice.written, _('track'), _('tracks')), name));
                } else {
                    parts.push(sprintf(_('Wrote %s into the tag on %s.'), label,
                        countLabel(choice.written, _('track'), _('tracks'))));
                }
            }

            if (choice.replacedCovers) {
                parts.push(sprintf(_('Replaced the front cover that was there on %s.'),
                    countLabel(choice.replacedCovers, _('track'), _('tracks'))));
            }

            if (choice.stored) {
                var stored = coverStoredText(choice.stored);

                if (stored) parts.push(stored);
            }

            if (choice.replaced && choice.written) {
                parts.push(_('The file of that name in the album folder was replaced.'));
            }

            if (choice.wroteSize && choice.wroteSize !== choice.size) {
                parts.push(sprintf(_('%s was not available, so %s was written.'),
                    choice.size + ' px',
                    choice.wroteSize === 'original' ? _('the original') : choice.wroteSize + ' px'));
            }

            if (choice.kept) {
                parts.push(sprintf(_('Kept the cover already there on %s.'),
                    countLabel(choice.kept, _('track'), _('tracks'))));
            }

            if (choice.skippedFormat) {
                parts.push(sprintf(_('%s skipped: the format cannot hold an image.'),
                    countLabel(choice.skippedFormat, _('track'), _('tracks'))));
            }

            if (choice.failed && choice.failed.length) {
                parts.push(sprintf(_('%s failed.'), countLabel(choice.failed.length, _('track'), _('tracks'))));
            }

            if (choice.message) parts.push(choice.message);
        });

        return parts.length ? parts.join(' ') : _('Nothing was written.');
    }

    /**
     * Save cover art: the artwork's own button, with its own line. It never
     * runs Apply's work, and Apply never runs this.
     */
    function saveCoverArt() {
        if (!art || !cover.index || state.readOnly || cover.busy || state.busy) return;

        var rows = (cover.choices || []).filter(function (choice) {
            return choice.box ? coverChecked(choice.box) : choice.ticked;
        });

        if (!rows.length) {
            setCoverResult(_('Tick a size to save.'));
            return;
        }

        var tracks = coverTrackList().filter(function (track) { return track && track.path; });

        if (!tracks.length) {
            setCoverResult(_('These tracks have no file that can hold artwork.'));
            return;
        }

        cover.busy = true;
        setBusy(true);
        setCoverResult(_('Writing the cover art...'));

        var plan = {
            index: cover.index,
            tracks: tracks,
            folder: coverFolderValue(),
            replace: cover.replace,
            overwrite: cover.overwrite,
            preloaded: cover.preloaded
        };
        var choices = rows.map(function (choice) {
            return {
                size: choice.size,
                where: choice.where,
                name: coverChoiceName(choice),
                url: choice.url
            };
        });

        var work = art.applyCoverAsync(plan, choices).then(function (result) {
            if (window._cleanUpCalled) return;

            rememberCoverTemp(result.tempFiles);
            setCoverResult(coverReportText(result));
            refreshCoverLibraryLine();
        });

        trackWork(handledInWindow(work, function (error) {
            setCoverResult(sprintf(_('Could not save the cover art: %s'), mbzTagErrorText(error)));
        })).then(function () {
            if (window._cleanUpCalled) return;

            cover.busy = false;
            setBusy(false);
            renderCover();
        });
    }

    function ensureStepButtons() {
        if (typeof document === 'undefined') return;

        var row = UI.summary && UI.summary.parentNode;
        if (!row || !row.insertBefore) return;

        if (!UI.btnPrevTrack) {
            UI.btnPrevTrack = makeNode('div', 'button mbzButton mbzStep mbzHidden', 'btnPrevTrack', _('Previous'));
            UI.btnPrevTrack.title = _('Select the previous track in the list.');
            row.insertBefore(UI.btnPrevTrack, UI.summary);
        }

        if (!UI.btnNextTrack) {
            UI.btnNextTrack = makeNode('div', 'button mbzButton mbzStep mbzHidden', 'btnNextTrack', _('Next'));
            UI.btnNextTrack.title = _('Select the next track in the list.');
            row.insertBefore(UI.btnNextTrack, UI.btnPrevTrack.nextSibling);
        }
    }

    /**
     * The tab bar and the first panel, built when the installed page has
     * neither, and the catalogue filled into its mount point (or into a panel
     * built here): MediaMonkey keeps the page it loaded at start-up, so a build
     * whose page is newer would otherwise look like it did not install.
     */
    function ensureTabs() {
        if (typeof document === 'undefined') return;

        if (!UI.panelChanges && UI.scrollColumn) {
            var changes = makeNode('div', 'mbzPanel', 'panelChanges');

            // The cards the page already has become the first panel.
            while (UI.scrollColumn.firstChild) changes.appendChild(UI.scrollColumn.firstChild);

            UI.scrollColumn.appendChild(changes);
            UI.panelChanges = changes;
        }

        // The field table lives in its own tab only: a page installed with the
        // old card would otherwise show two tables, so the card goes.
        if (typeof document.querySelector === 'function') {
            removeNode(document.querySelector('[data-id="fieldsSection"]'));
        }

        // The strip is its own tab ("Tags vs. Library"): a page installed
        // before that tab gets the panel built here around the strip it already
        // has, so its rows are drawn in the same place without a reinstall.
        ensureDivergePanel();

        // The tag editor is gone (0.7.2): a page installed with that tab keeps
        // its panel, so it is dropped here. The strip it held has already been
        // moved into its own tab by `ensureDivergePanel()`.
        if (typeof document.querySelector === 'function') {
            var staleTags = document.querySelector('[data-id="panelTags"]')
                || document.querySelector('[data-id="tagSection"]');

            if (staleTags) {
                removeNode(staleTags);
                UI.panelTags = null;
            }
        }

        if (!UI.fieldTable && UI.scrollColumn) {
            var host = UI.panelTagSet;
            var panel = buildFieldSetPanel(host);

            if (!host) UI.scrollColumn.appendChild(panel);
        }

        // The cover tab is a mount point in the page, so it exists before the
        // strip does; a page older than the tab gets one built here.
        ensureCoverPanel();

        // The host's strip first, the window's own bar only when there is none:
        // either way every panel is reachable.
        if (!UI.tabs && !UI.tabBar && !buildHostTabs()) buildTabBar();

        if (UI.tabBar) window.localListen(UI.tabBar, 'click', onTabClick);

        if (UI.tabs) listenTabChange();
        else showTab('changes');
    }

    /**
     * The one field table: the fields the configuration page leaves on, the
     * library's value and the release's for each, and a tick on every field
     * this selection would change. A field whose value already matches has no
     * tick, because there is nothing to write.
     */
    function renderFields(plan) {
        scheduleTableSync();

        if (!UI.fieldRows || !apply) return;

        // The configuration page decides which rows exist at all.
        var offered = apply.fieldCatalogue().filter(function (field) {
            return isOffered(field.key);
        });

        // The plan holds only the fields that differ, so a key it carries is a
        // field with something to write; every other row is listed without a
        // tick.
        var differing = {};
        ((plan && plan.fields) || []).forEach(function (field) {
            differing[field.key] = field;
        });

        // What the release carries, read from the release and not the plan: a
        // field equal to the library's value never reaches the plan.
        var supplied = state.release ? apply.suppliedFields(state.release) : null;

        UI.fieldRows.textContent = '';

        if (!offered.length) {
            var emptyRow = document.createElement('tr');
            var empty = mbzTagCell(_('No field is on in the add-on configuration.'), 'mbzNote');
            empty.colSpan = 7;
            emptyRow.appendChild(empty);
            UI.fieldRows.appendChild(emptyRow);
            updatePending();
            return;
        }

        offered.forEach(function (field) {
            var change = differing[field.key];
            var box = null;
            var row = document.createElement('tr');
            var checkCell = document.createElement('td');
            checkCell.className = 'mbzNowrap';

            if (change) {
                box = document.createElement('div');
                box.setAttribute('data-control-class', 'Checkbox');
                box.setAttribute('data-id', 'mbzTagField' + field.key);
                box.setAttribute('data-key', field.key);
                checkCell.appendChild(box);
            }

            row.appendChild(checkCell);
            row.appendChild(mbzTagCell(field.label));
            row.appendChild(mbzTagCell(field.scope === 'album' ? _('Album') : _('Track'), 'mbzNowrap'));
            row.appendChild(mbzTagCell(field.target, 'mbzNowrap'));

            if (change) {
                row.appendChild(mbzTagCell(change.currentText || '—'));
                row.appendChild(mbzTagCell(change.perTrack ? _('per track') : change.value,
                    change.perTrack ? 'mbzNote' : ''));
                row.appendChild(mbzTagCell(change.changes + ' / ' + change.total, 'mbzNowrap'));
            } else {
                // No tick, so the row says why rather than leaving the reader
                // to guess at a field that is listed but writes nothing.
                var note = document.createElement('td');
                note.className = 'mbzNote';
                note.colSpan = 3;
                note.textContent = !state.release
                    ? _('No release loaded yet.')
                    : (supplied && !supplied[field.key]
                        ? _('not available')
                        : _('unchanged'));
                row.appendChild(note);
            }

            UI.fieldRows.appendChild(row);

            if (!box) return;

            if (typeof initializeControl === 'function') initializeControl(box);
            if (box.controlClass) {
                box.controlClass.checked = true;
                if (state.readOnly || state.busy) box.controlClass.disabled = true;
            }

            window.localListen(box, 'click', schedulePending);
            window.localListen(box, 'change', schedulePending);
        });

        updatePending();
    }

    /** The ticked keys in the field table: the fields this Apply will write. */
    function checkedKeysIn(rows) {
        var keys = [];
        if (!rows) return keys;

        var boxes = rows.querySelectorAll('[data-key]');
        for (var i = 0; i < boxes.length; i++) {
            var checked = boxes[i].controlClass
                ? boxes[i].controlClass.checked
                : boxes[i].checked;
            if (checked) keys.push(boxes[i].getAttribute('data-key'));
        }

        return keys;
    }

    function checkedKeys() {
        return checkedKeysIn(UI.fieldRows);
    }

    /* ---------------------------------------------------------------- *
     * What Apply would write right now
     * ---------------------------------------------------------------- */

    function countLabel(count, singular, many) {
        return count + ' ' + (count === 1 ? singular : many);
    }

    /**
     * Ticked fields, counted the way Apply writes them: one field row writes on
     * every track where it differs.
     */
    function pendingWork() {
        var plan = state.plan;
        var keys = checkedKeys();
        var fieldChanges = 0;
        var fieldTracks = 0;

        ((plan && plan.entries) || []).forEach(function (entry) {
            var chosen = ((entry.pending && entry.pending.fields) || []).filter(function (field) {
                return keys.indexOf(field.key) >= 0;
            });

            if (!chosen.length) return;
            fieldChanges += chosen.length;
            fieldTracks++;
        });

        return {
            fields: fieldChanges,
            tracks: fieldTracks
        };
    }

    function updatePending() {
        if (!UI.pendingSummary) return;

        if (state.readOnly || !state.plan) {
            UI.pendingSummary.textContent = '';
            UI.pendingSummary.removeAttribute('title');
            return;
        }

        var work = pendingWork();

        if (!work.fields) {
            // A saved set that offers nothing is a setting, not a mistake: say
            // where to turn a field back on instead of asking for a tick that
            // has nowhere to go.
            var nothingOffered = !state.readOnly && !!state.plan
                && ((state.plan.fields || []).length) && !offeredKeys().length;

            UI.pendingSummary.textContent = nothingOffered
                ? _('No field is on in the add-on configuration \u2014 turn one on.')
                : _('Nothing to apply yet \u2014 tick a field.');
            UI.pendingSummary.removeAttribute('title');
            return;
        }

        var text = sprintf(_('Will write %s on %s'),
            countLabel(work.fields, _('field change'), _('field changes')),
            countLabel(work.tracks, _('track'), _('tracks')));

        UI.pendingSummary.textContent = text;
        UI.pendingSummary.title = text;
    }

    /**
     * A host checkbox updates its own state inside its click handler, so the
     * count is read once that handler has finished rather than beside it.
     */
    function schedulePending() {
        setTimeout(function () {
            if (window._cleanUpCalled) return;

            updatePending();
        }, 0);
    }

    /* ---------------------------------------------------------------- *
     * Selected tracks
     * ---------------------------------------------------------------- */

    function renderTracks(plan) {
        scheduleTableSync();

        if (!UI.trackRows) return;

        UI.trackRows.textContent = '';

        var entries = (plan && plan.entries) || [];
        if (!state.hasRelease || !entries.length) {
            show(UI.trackSection, false);
            return;
        }

        entries.forEach(function (entry) {
            var release = entry.pending && entry.pending.release;
            var row = document.createElement('tr');

            if (entry.changed) row.className = 'mbzChanged';

            row.appendChild(mbzTagCell(String(entry.disc || (release && release.disc) || ''), 'mbzNowrap'));
            row.appendChild(mbzTagCell(String(entry.number || ''), 'mbzNowrap'));
            row.appendChild(mbzTagCell(entry.title));
            row.appendChild(mbzTagCell(mbzTagArtistText(entry.artist)));
            row.appendChild(mbzTagCell(release ? release.title : '\u2014'));
            row.appendChild(mbzTagCell(release ? mbzTagArtistText(release.artist) : '\u2014'));
            row.appendChild(mbzTagCell(release ? mbzTagLength(release.length) : '', 'mbzNowrap'));

            row.appendChild(mbzTagCell(
                entry.changed ? String(entry.changes)
                    : (entry.matched ? '' : sprintf(_('no match (disc %s, track %s)'),
                        entry.disc || '?', entry.number || '?')),
                entry.changed ? 'mbzNowrap' : 'mbzNowrap mbzNote'));

            UI.trackRows.appendChild(row);
        });

        show(UI.trackSection, true);
    }

    function renderWarnings(plan) {
        var parts = [];

        if (state.scope && state.scope.multiAlbum) {
            parts.push(sprintf(_('This selection spans %d albums and is treated as one release.'),
                state.scope.albumIds.length));
        }

        var releaseTracks = plan && plan.release ? plan.release.trackCount : 0;
        if (state.albumTracks > 0 && releaseTracks > 0 && state.albumTracks !== releaseTracks) {
            parts.push(sprintf(_('The MusicBrainz release has %d tracks, but this album has %d.'),
                releaseTracks, state.albumTracks));
        }

        var byNumber = 0;
        ((plan && plan.entries) || []).forEach(function (entry) {
            if (entry.matched && entry.pending && entry.pending.matchedByNumberOnly) byNumber++;
        });
        if (byNumber) parts.push(sprintf(_('%d track(s) matched by track number only.'), byNumber));

        setWarning(parts.join(' '));
    }

    /* ---------------------------------------------------------------- *
     * MusicBrainz tag table
     * ---------------------------------------------------------------- */

    function isMusicBrainzTag(title) {
        return !!mbz && typeof mbz.isMusicBrainzExtendedTag === 'function' &&
            mbz.isMusicBrainzExtendedTag(title);
    }

    function buildRows(lists, trackCount) {
        var rows = [];
        if (!mbz) return rows;

        if (trackCount <= 1) {
            var counts = {};

            (lists[0] || []).forEach(function (tag) {
                if (!tag || !isMusicBrainzTag(tag.title)) return;

                var title = String(tag.title || '');
                var occurrence = counts[title] || 0;
                counts[title] = occurrence + 1;

                rows.push({
                    title: title,
                    occurrence: occurrence,
                    originalValue: mbzTagText(tag.value),
                    trackCount: 1,
                    presentCount: 1,
                    missingCount: 0,
                    isNew: false,
                    info: mbz.musicBrainzTagInfo(title),
                    input: null,
                    linkCell: null,
                    parts: null,
                    partsSeparator: ''
                });
            });

            return rows;
        }

        mbz.commonExtendedTags(lists).forEach(function (tag) {
            rows.push({
                title: tag.title,
                occurrence: 0,
                originalValue: mbzTagText(tag.value),
                trackCount: tag.trackCount || trackCount,
                presentCount: tag.presentCount || 0,
                missingCount: tag.missingCount || 0,
                isNew: false,
                info: mbz.musicBrainzTagInfo(tag.title),
                input: null,
                linkCell: null,
                parts: null,
                partsSeparator: ''
            });
        });

        return rows;
    }

    function rowValue(row) {
        if (!row) return '';

        if (row.parts && row.parts.length) {
            var values = [];

            row.parts.forEach(function (part) {
                var text = String(part.input
                    ? part.input.value
                    : (part.value === undefined ? '' : part.value));
                if (text.trim()) values.push(text.trim());
            });

            return values.join(row.partsSeparator || '; ');
        }

        if (row.input) return row.input.value;
        return row.pendingValue !== undefined ? row.pendingValue : row.originalValue;
    }

    /* ---------------------------------------------------------------- *
     * Tag vs library divergence
     * ---------------------------------------------------------------- */

    function rowForTag(title) {
        if (!mbz) return null;

        var name = mbz.normalizeExtendedTagName(title);
        var found = null;

        for (var i = 0; i < state.rows.length; i++) {
            if (mbz.normalizeExtendedTagName(state.rows[i].title) !== name) continue;
            if (found) return null;
            found = state.rows[i];
        }

        return found;
    }

    /** A single valid MBID, or '' for empty, invalid or multi-ID values. */
    function singleGuid(value) {
        if (!mbz || typeof mbz.extendedTagGuids !== 'function') return '';

        var parsed = mbz.extendedTagGuids(value);
        if (parsed.invalid.length || parsed.ids.length !== 1) return '';
        return parsed.ids[0];
    }

    function distinctValues(list) {
        var seen = {};
        var values = [];

        (list || []).forEach(function (value) {
            var text = String(value === undefined || value === null ? '' : value);
            if (seen[text]) return;
            seen[text] = true;
            values.push(text);
        });

        return values;
    }

    /**
     * What the library knows about a whole selection: the album rows its tracks
     * belong to, the distinct values those rows hold, and the artist row when
     * every track has exactly one.
     */
    function groupNativeFrom(ids, map, artistsMap) {
        var native = {
            trackCount: ids.length,
            albumIds: [],
            albumNames: {},
            releaseIds: [],
            releaseGroupIds: [],
            artistIds: [],
            artistGuids: [],
            artistNames: {}
        };

        var releaseValues = [];
        var groupValues = [];

        for (var i = 0; i < ids.length; i++) {
            var entry = map && map.get(ids[i]);
            if (!entry || !(entry.albumId > 0)) return null;

            if (native.albumIds.indexOf(entry.albumId) < 0) {
                native.albumIds.push(entry.albumId);
                native.albumNames[entry.albumId] = String(entry.album || '');
            }

            releaseValues.push(entry.releaseId);
            groupValues.push(entry.releaseGroupId);
        }

        native.releaseIds = distinctValues(releaseValues);
        native.releaseGroupIds = distinctValues(groupValues);

        if (artistsMap) {
            var artistIds = [];
            var artistGuids = [];
            var artistNames = {};
            var usable = true;

            for (var j = 0; j < ids.length; j++) {
                var artists = artistsMap.get(ids[j]);

                // A featured or multi-artist credit has no single Artists row a
                // tag ID could belong to.
                if (!artists || artists.length !== 1) {
                    usable = false;
                    break;
                }

                var artist = artists[0];
                if (artistIds.indexOf(artist.id) < 0) {
                    artistIds.push(artist.id);
                    artistGuids.push(String(artist.mbgid || ''));
                    artistNames[artist.id] = String(artist.name || '');
                }
            }

            if (usable) {
                native.artistIds = artistIds;
                native.artistGuids = artistGuids;
                native.artistNames = artistNames;
            }
        }

        return native;
    }

    function singleConflicts() {
        var native = state.natives;
        if (!native) return [];

        var conflicts = [];

        MBZ_TAG_NATIVE_FIELDS.forEach(function (field) {
            var row = rowForTag(field.title);
            if (!row) return;

            var tagId = singleGuid(rowValue(row));
            if (!tagId) return;

            var isArtist = field.key === 'artist';
            if (isArtist && state.artists.length !== 1) return;

            var nativeValue = isArtist
                ? mbzTagText(state.artists[0].mbgid)
                : mbzTagText(native[field.nativeKey]);

            if (nativeValue === tagId) return;

            conflicts.push({
                key: field.key,
                label: field.label,
                column: field.column,
                tagValue: tagId,
                nativeValue: nativeValue,
                row: row,
                albumIds: isArtist ? [] : (native.albumId > 0 ? [native.albumId] : []),
                artistIds: isArtist ? [state.artists[0].id] : [],
                albumName: isArtist ? '' : String(native.album || ''),
                artistName: isArtist ? String(state.artists[0].name || '') : ''
            });
        });

        return conflicts;
    }

    function groupConflicts() {
        var native = state.groupNative;
        if (!native) return [];

        var conflicts = [];

        MBZ_TAG_NATIVE_FIELDS.forEach(function (field) {
            var row = rowForTag(field.title);
            if (!row) return;

            var tagId = singleGuid(rowValue(row));
            if (!tagId) return;

            var isArtist = field.key === 'artist';
            var values = isArtist ? native.artistGuids : native[field.nativeKey + 's'];

            // The albums or artists of the selection have to agree on a value;
            // otherwise there is nothing to compare the shared tag with.
            if (!values || values.length !== 1) return;

            var nativeValue = String(values[0] || '');
            if (nativeValue === tagId) return;

            conflicts.push({
                key: field.key,
                label: field.label,
                column: field.column,
                tagValue: tagId,
                nativeValue: nativeValue,
                row: row,
                albumIds: isArtist ? [] : native.albumIds.slice(),
                artistIds: isArtist ? native.artistIds.slice() : [],
                albumName: isArtist ? '' : String(native.albumNames[native.albumIds[0]] || ''),
                artistName: isArtist ? String(native.artistNames[native.artistIds[0]] || '') : ''
            });
        });

        return conflicts;
    }

    function conflicts() {
        var tracks = state.scope ? state.scope.tracks.length : 0;
        return tracks > 1 ? groupConflicts() : singleConflicts();
    }

    /** The tag and library release IDs can name editions with different counts. */
    function loadReleaseCounts(list) {
        var conflict = null;

        (list || []).forEach(function (item) {
            if (item.key === 'release' && item.tagValue && item.nativeValue) conflict = item;
        });

        if (!conflict || !fetch || typeof fetch.fetchReleaseAsync !== 'function') return;

        var token = ++countToken;

        window.localPromise(Promise.all([
            fetch.fetchReleaseAsync(conflict.nativeValue),
            fetch.fetchReleaseAsync(conflict.tagValue)
        ])).then(function (releases) {
            if (window._cleanUpCalled || token !== countToken || !conflict.countLabel) return;

            var libraryCount = mbzTagReleaseTrackCount(releases[0]);
            var tagCount = mbzTagReleaseTrackCount(releases[1]);

            if (!(libraryCount > 0) || !(tagCount > 0) || libraryCount === tagCount) return;

            conflict.countLabel.textContent = sprintf(
                _('The tag release has %d tracks; the library release has %d.'),
                tagCount, libraryCount);
            conflict.countLabel.title =
                'Tag: ' + conflict.tagValue + ' / library: ' + conflict.nativeValue;
            conflict.countLabel.style.display = '';
        }, function () {
            // A stale or invalid tag ID must not break the strip.
        });
    }

    /**
     * The strip's tab: `panelDiverge` holds `divergeBar` and the line a library
     * write reports on. A page installed before the tab existed keeps the strip
     * in a card in **ID and changes**, so the panel is built here, the strip and
     * its line are moved into it, and the card is dropped: one tab is one card,
     * so the tab title is the heading. The host keeps the page it loaded at
     * start-up, which is why this runs on every open.
     */
    function ensureDivergePanel() {
        if (!UI.divergeBar) return null;

        var panel = UI.panelDiverge || qid('panelDiverge');

        if (!panel) {
            panel = makeNode('div', 'mbzPanel mbzSection mbzHidden', 'panelDiverge');

            if (UI.scrollColumn && UI.scrollColumn.insertBefore) {
                // The strip is the last tab, so the panel goes after the cover
                // tab's; a page with neither takes it at the end.
                var anchor = (UI.panelCover && UI.panelCover.parentNode === UI.scrollColumn)
                    ? UI.panelCover
                    : ((UI.panelTagSet && UI.panelTagSet.parentNode === UI.scrollColumn)
                        ? UI.panelTagSet
                        : null);
                var after = anchor ? anchor.nextSibling : null;

                UI.scrollColumn.insertBefore(panel, after);
            }
        }

        if (UI.divergeBar.parentNode !== panel) panel.appendChild(UI.divergeBar);

        // The tab's own line for a library write. Built here as well as in the
        // page: the host keeps the page it loaded at start-up, so a build newer
        // than that page must not lose the ring or the sentence.
        if (!UI.divergeStatus) {
            var status = makeNode('div', 'flex row mbzDivergeStatus mbzHidden', 'divergeStatus');
            var spinner = makeNode('div', 'mbzSpinner mbzHidden', 'divergeSpinner');
            var text = makeNode('label', 'mbzNote', 'divergeStatusText');

            status.appendChild(spinner);
            status.appendChild(text);
            panel.appendChild(status);

            pinWorkingStyle(spinner);

            UI.divergeStatus = status;
            UI.divergeSpinner = spinner;
            UI.divergeStatusText = text;
        } else if (UI.divergeStatus.parentNode !== panel) {
            panel.appendChild(UI.divergeStatus);
        }

        // A page that still draws the card around the strip loses it. It is
        // looked up by attribute, because this build's page has no such id and
        // the guard requires every qid() to name markup the page carries.
        var card = typeof document.querySelector === 'function'
            ? document.querySelector('[data-id="divergeCard"]')
            : null;
        if (card) removeNode(card);

        UI.panelDiverge = panel;
        return panel;
    }

    /**
     * The tab's line: what the last library write is doing, or did, where the
     * press was made. An artist's row can take seconds, so the ring turns while
     * it runs and the strip's buttons wait — one library write at a time.
     */
    function syncDivergeStatus() {
        if (!UI.divergeStatus) return;

        if (UI.divergeStatusText) UI.divergeStatusText.textContent = state.libraryStatus || '';

        show(UI.divergeStatus, !!state.libraryStatus);
        show(UI.divergeSpinner, !!state.libraryBusy);

        // Only this tab's ring: the header's may be turning for a lookup.
        if (state.libraryBusy && UI.divergeSpinner) startSpin(UI.divergeSpinner);
        else if (UI.divergeSpinner) stopSpin(UI.divergeSpinner);

        var buttons = UI.divergeBar ? UI.divergeBar.querySelectorAll('.button') : [];

        for (var i = 0; i < buttons.length; i++) {
            buttons[i].classList.toggle('mbzDisabled', state.libraryBusy || state.busy);
        }
    }

    function setLibraryStatus(text, busy) {
        state.libraryStatus = text || '';
        state.libraryBusy = !!busy;
        syncDivergeStatus();
    }

    function renderDivergence() {
        if (!UI.divergeBar) return;

        UI.divergeBar.textContent = '';

        var list = conflicts();

        // A tab is on the strip whether or not it has rows, so it never hides
        // itself: with nothing to reconcile it says which of the two reasons it
        // is empty, and a write that resolved the last row still reports on the
        // line under it.
        if (!list.length) {
            var empty = document.createElement('label');
            empty.className = 'mbzNote mbzDivergeText';
            empty.textContent = state.tagsUnreadable
                ? _('The tags could not be read, so there is nothing to compare with the library.')
                : _('Nothing disagrees between the tags and the library.');
            UI.divergeBar.appendChild(empty);

            ensureDivergePanel();
            pinHelperText(UI.divergeBar);
            syncDivergeStatus();
            return;
        }

        // The tab title says what the rows are, so each row is the sentence and
        // the write: the whole ID on its own line — an ID cut short cannot be
        // checked against the field — and the button under it at the tab's left
        // edge. Anything that cannot be done right there — a selection over
        // several rows, the two releases' track counts — reads under the button
        // rather than squeezing the sentence.
        list.forEach(function (conflict) {
            var item = document.createElement('div');
            item.className = 'flex column mbzDivergeItem';

            var row = document.createElement('div');
            row.className = 'flex column mbzDivergeRow';

            var text = document.createElement('label');
            text.className = 'mbzDivergeText';
            text.textContent = sprintf(_('%s \u2014 library %s, tag %s'),
                conflict.label,
                conflict.nativeValue || _('(empty)'),
                conflict.tagValue);
            text.title = conflict.label + ': ' + (conflict.nativeValue || '(empty)') +
                ' / ' + conflict.tagValue;
            row.appendChild(text);

            var targetCount = (conflict.albumIds || []).length + (conflict.artistIds || []).length;
            var canWrite = targetCount === 1;

            // The strip writes the tag's ID into the library and nothing else:
            // the reverse direction belongs to Apply, which writes the release.
            if (!state.readOnly && canWrite) {
                var useTag = document.createElement('div');
                useTag.className = 'button';
                if (state.busy) useTag.classList.add('mbzDisabled');
                useTag.setAttribute('data-diverge', 'library');
                useTag.setAttribute('data-key', conflict.key);
                useTag.textContent = _('Update library');
                useTag.title = _('Write the ID stored in the tag into the album or artist row.');
                row.appendChild(useTag);
            }

            item.appendChild(row);

            if (!state.readOnly && targetCount > 1) {
                var note = document.createElement('label');
                note.className = 'mbzHelp';
                note.textContent = _('Select tracks from one album or artist to update the library.');
                item.appendChild(note);
            }

            if (conflict.key === 'release') {
                var countLabel = document.createElement('label');
                countLabel.className = 'mbzHelp';
                countLabel.setAttribute('data-release-count', conflict.key);
                countLabel.style.display = 'none';
                conflict.countLabel = countLabel;
                item.appendChild(countLabel);
            }

            UI.divergeBar.appendChild(item);
        });

        ensureDivergePanel();
        syncDivergeStatus();
        loadReleaseCounts(list);
    }

    function onDivergeClick(event) {
        var node = event && event.target;
        while (node && !(node.getAttribute && node.getAttribute('data-diverge'))) node = node.parentNode;
        if (!node) return;

        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();

        if (state.readOnly || state.busy || state.libraryBusy || !mbz) return;

        var action = node.getAttribute('data-diverge');
        var key = node.getAttribute('data-key');
        var conflict = null;

        conflicts().forEach(function (item) {
            if (item.key === key) conflict = item;
        });

        if (!conflict) return;

        if (action !== 'library') return;

        // One click, no prompt: the ID came from the release the window read, so
        // pressing the button is the confirmation. The write is one library
        // column and the line in the card reports it.
        writeLibrary(conflict);
    }

    function writeLibrary(conflict) {
        var isArtist = (conflict.artistIds || []).length > 0;

        // The sentence and the ring belong in the card the press was made in:
        // an artist's row is written one at a time and can take seconds, and
        // the line under the album ID field is far away from the press.
        setLibraryStatus(_('Updating the library...'), true);

        var work = isArtist
            ? mbz.setArtistGuidAsync(conflict.artistIds[0], conflict.tagValue)
            : mbz.setAlbumGuidAsync((conflict.albumIds || [])[0], conflict.column, conflict.tagValue);

        window.localPromise(work).then(function () {
            if (window._cleanUpCalled) return;

            if (state.natives) {
                if (conflict.key === 'artist') {
                    state.artists.forEach(function (artist) {
                        if (artist.id === conflict.artistIds[0]) artist.mbgid = conflict.tagValue;
                    });
                } else if (conflict.column === 'MBGID') {
                    state.natives.releaseId = conflict.tagValue;
                } else {
                    state.natives.releaseGroupId = conflict.tagValue;
                }
            }

            if (state.groupNative) {
                if (conflict.key === 'artist') state.groupNative.artistGuids = [conflict.tagValue];
                else if (conflict.column === 'MBGID') state.groupNative.releaseIds = [conflict.tagValue];
                else state.groupNative.releaseGroupIds = [conflict.tagValue];
            }

            setLibraryStatus(sprintf(_('The library %s is now %s.'), conflict.label, conflict.tagValue), false);
            renderDivergence();
            renderLinks();
        }, function (error) {
            if (window._cleanUpCalled) return;
            setLibraryStatus(sprintf(_('Could not update the library: %s'), mbzTagErrorText(error)), false);
            renderDivergence();
        });
    }

    /* ---------------------------------------------------------------- *
     * Table events
     * ---------------------------------------------------------------- */

    /** A link in the window keeps its URL in `data-url`; one handler opens it. */
    function onLinkClick(event) {
        var node = event && event.target;
        while (node && !(node.getAttribute && node.getAttribute('data-url'))) node = node.parentNode;
        if (!node) return;

        var url = node.getAttribute('data-url');
        if (!url) return;

        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();

        if (window.uitools && typeof window.uitools.openWeb === 'function') {
            window.uitools.openWeb(url);
        } else {
            window.open(url, '_blank');
        }
    }

    /* ---------------------------------------------------------------- *
     * Loading
     * ---------------------------------------------------------------- */

    /**
     * The selected files' own extended tags, in selection order. Outside the
     * library this is where the tags live: there is no Songs row to read, and
     * Apply writes them back with commitAsync.
     */
    var FILE_TAGS_TIMEOUT_MS = 4000;    // one file's tags
    var FILE_TAGS_BUDGET_MS = 15000;    // the whole selection

    function loadFileTagsAsync(scope) {
        var tracks = (scope && scope.tracks) || [];
        var lists = [];
        var deadline = Date.now() + FILE_TAGS_BUDGET_MS;

        function skipRest(index) {
            while (index < tracks.length) {
                lists.push([]);
                index++;
            }

            return lists;
        }

        function next(index) {
            if (index >= tracks.length) return Promise.resolve(lists);

            var track = tracks[index];
            if (!track || typeof track.getExtendedTagsAsync !== 'function') {
                lists.push([]);
                return next(index + 1);
            }

            // A file whose tags never come back must not hold the window open:
            // the release ID field and Search MusicBrainz are already usable.
            if (Date.now() > deadline) {
                state.tagsUnreadable = true;
                return Promise.resolve(skipRest(index));
            }

            var read = apply && typeof apply.readTrackTagsAsync === 'function'
                ? apply.readTrackTagsAsync(track, FILE_TAGS_TIMEOUT_MS)
                : track.getExtendedTagsAsync();

            return window.localPromise(read).then(function (value) {
                if (window._cleanUpCalled) return lists;

                var parsed = apply && apply.parseTags ? apply.parseTags(value) : null;
                lists.push(Array.isArray(parsed) ? parsed : []);
                return next(index + 1);
            }, function () {
                // Unreadable is not the same as empty: the window says so.
                state.tagsUnreadable = true;
                lists.push([]);
                return next(index + 1);
            });
        }

        return next(0);
    }

    /** A stored tag's value, tolerating the spellings the engine collapses. */
    function tagTextFrom(tags, title) {
        var list = tags || [];

        for (var i = 0; i < list.length; i++) {
            var tag = list[i];
            if (!tag) continue;

            var matches = apply && typeof apply.tagNameMatches === 'function'
                ? apply.tagNameMatches(tag.title, title)
                : String(tag.title || '').toLowerCase() === String(title).toLowerCase();

            if (matches) return mbzTagText(tag.value);
        }

        return '';
    }

    function loadTagRowsAsync(scope) {
        state.tagsById = null;
        state.tagsUnreadable = false;

        // Files outside the library: read the tags from the files themselves,
        // because there is no Songs row to read them from.
        if (scope && scope.tagOnly) {
            return window.localPromise(loadFileTagsAsync(scope)).then(function (lists) {
                if (window._cleanUpCalled) return;

                state.fileTagLists = lists;
                state.fileReleaseId = tagTextFrom(lists[0], 'MUSICBRAINZ_ALBUMID');
                state.rows = buildRows(lists, lists.length);
            });
        }

        if (!mbz || !scope.songIds.length || typeof mbz.lookupExtendedTagsAsync !== 'function') {
            state.rows = [];
            return Promise.resolve();
        }

        return window.localPromise(mbz.lookupExtendedTagsAsync(scope.songIds)).then(function (values) {
            if (window._cleanUpCalled) return;

            state.tagsById = values;

            var lists = [];
            for (var i = 0; i < scope.songIds.length; i++) {
                var parsed = mbz.parseExtendedTags(values.get(scope.songIds[i]) || '');
                if (!Array.isArray(parsed)) state.tagsUnreadable = true;
                lists.push(Array.isArray(parsed) ? parsed : []);
            }

            state.rows = buildRows(lists, scope.songIds.length);
        }, function () {
            state.rows = [];
        });
    }

    /** A failed release lookup: what the window says and whether Retry helps. */
    function reportReleaseError(error) {
        var retryable = canRetryRelease(error);

        setSummary(sprintf(_('Could not read the release: %s'), mbzTagErrorText(error)), true);
        setNote(retryable
            ? _('The release ID is unchanged and nothing was written. Press Retry to look it up again.')
            : _('The release ID is unchanged and nothing was written. Check the album release ID, or clear it and search MusicBrainz for the right release.'));
        return { skipped: true, reason: 'error' };
    }

    /**
     * The release ID the selected tracks' own MUSICBRAINZ_ALBUMID tag carries,
     * or ''. `Albums.MBGID` is the lookup key, but a row MediaMonkey was never
     * given an ID for is no reason to refuse the lookup: the tag names the same
     * release. These are the tags the window already read for the strip, so the
     * fallback costs no extra query. The first selected track of the scope's
     * own album is asked, because that is the album the window is looking at.
     * Nothing is written here; Save ID and Update library are still the only
     * ways onto the album row.
     */
    function taggedAlbumReleaseId(scope) {
        if (!mbz || !scope || !state.tagsById ||
            typeof mbz.parseExtendedTags !== 'function') return '';

        var tracks = scope.tracks || [];

        for (var i = 0; i < tracks.length; i++) {
            var track = tracks[i];
            if (parseInt(track && track.idalbum, 10) !== scope.albumId) continue;

            var songId = parseInt(track && track.id, 10);
            if (!(songId > 0)) continue;

            var tags = mbz.parseExtendedTags(state.tagsById.get(songId) || '');
            if (!Array.isArray(tags)) return '';

            return tagTextFrom(tags, 'MUSICBRAINZ_ALBUMID');
        }

        return '';
    }

    function loadReleaseAsync(scope) {
        if (!fetch) return Promise.resolve({ skipped: true, reason: 'no-album' });

        if (!(scope.albumId > 0)) {
            // Files outside the library: nothing is read from MusicBrainz on
            // its own. The release is only ever the one the user loaded in the
            // field, so an empty release ID costs no request at all.
            if (state.hasRelease && state.release) {
                return Promise.resolve({
                    releaseId: mbzTagText(state.release.id || state.fileReleaseId),
                    release: state.release
                });
            }

            return Promise.resolve({ skipped: true, reason: 'no-release-id' });
        }

        // A release picked out of the group is the one the window is working
        // on, even though the album row still points at its own: a reload
        // after Apply must not drop the picking behind the user's back.
        if (state.pickedReleaseId) {
            var picked = state.pickedReleaseId;

            return window.localPromise(fetch.fetchReleaseAsync(picked)).then(function (release) {
                return { releaseId: picked, release: release };
            }, function (error) {
                state.pickedReleaseId = '';
                return reportReleaseError(error);
            });
        }

        var tagged = taggedAlbumReleaseId(scope);

        return window.localPromise(fetch.previewAsync(scope.albumId, tagged)).then(function (result) {
            return result;
        }, reportReleaseError);
    }

    /**
     * Repeats the release lookup in place. The tag edits and every other value
     * in the window stay as they are: only the release is fetched again.
     */
    function retryRelease() {
        if (state.busy || !state.scope || !fetch) return;

        var scope = state.scope;

        setSummary(_('Reading the release from MusicBrainz...'), true);

        trackWork(window.localPromise(loadReleaseAsync(scope)).then(function (result) {
            if (window._cleanUpCalled) return null;

            if (!result || result.skipped) {
                // A failed retry has already put its own message on screen.
                if (!result || result.reason !== 'error') {
                    renderSkipped(result || { reason: 'no-album' });
                    state.hasRelease = false;
                    state.release = null;
                }
                return buildPlanAsync(null);
            }

            state.release = result.release;
            state.hasRelease = true;
            renderRelease(result);
            return buildPlanAsync(result.release);
        }).then(function () {
            if (window._cleanUpCalled) return;
            syncAlbumIdInput();
            loadGroupReleasesAsync(state.release);
        }));
    }

    function loadAlbumCountAsync(scope) {
        state.albumTracks = 0;
        if (!mbz || !(scope.albumId > 0) || typeof mbz.countAlbumTracksAsync !== 'function') {
            return Promise.resolve();
        }

        return window.localPromise(mbz.countAlbumTracksAsync(scope.albumId)).then(function (count) {
            state.albumTracks = parseInt(count, 10) || 0;
        }, function () {
            state.albumTracks = 0;
        });
    }

    function loadLibraryIdsAsync(scope) {
        if (!mbz || typeof mbz.lookupTracksAsync !== 'function') return Promise.resolve();

        return window.localPromise(mbz.lookupTracksAsync(scope.songIds)).then(function (map) {
            if (window._cleanUpCalled) return;

            if (scope.songIds.length > 1) {
                state.natives = null;
                state.groupIds = scope.songIds.slice();
                state.groupNative = groupNativeFrom(state.groupIds, map, state.groupArtists);
            } else {
                var entry = map.get(scope.songIds[0]);
                state.natives = entry ? {
                    releaseId: String(entry.releaseId || ''),
                    releaseGroupId: String(entry.releaseGroupId || ''),
                    albumId: parseInt(entry.albumId, 10) || 0,
                    album: String(entry.album || '')
                } : null;
                state.groupNative = null;
            }

            renderDivergence();
            renderLinks();
        }, function () {
            if (window._cleanUpCalled) return;
            state.natives = null;
            renderDivergence();
            renderLinks();
        });
    }

    /** Library rows for the selection, then the strip that compares them. */
    function loadLibraryContextAsync(scope) {
        // Outside the library there are no album, artist or song rows to read:
        // nothing for the strip to reconcile.
        if (scope && scope.tagOnly) {
            state.natives = null;
            state.groupNative = null;
            renderDivergence();
            renderLinks();
            return Promise.resolve();
        }

        if (!mbz) return Promise.resolve();

        var artists = Promise.resolve();

        if (scope.songIds.length > 1 && typeof mbz.lookupTrackArtistsAsync === 'function') {
            artists = window.localPromise(mbz.lookupTrackArtistsAsync(scope.songIds)).then(function (map) {
                state.groupArtists = map || null;
            }, function () {
                state.groupArtists = null;
            });
        } else if (scope.songIds.length === 1 && typeof mbz.getTrackArtistsAsync === 'function') {
            artists = window.localPromise(mbz.getTrackArtistsAsync(scope.songIds[0])).then(function (list) {
                state.artists = list || [];
            }, function () {
                state.artists = [];
            });
        }

        return artists.then(function () {
            if (window._cleanUpCalled) return;
            return loadLibraryIdsAsync(scope);
        }, function () {
            // reading artist rows is best effort
        });
    }

    function buildPlanAsync(release) {
        if (!apply) return Promise.resolve();

        return window.localPromise(
            apply.buildSelectionPlanAsync(state.scope.tracks, release, state.tagsById)
        ).then(function (plan) {
            if (window._cleanUpCalled) return;

            state.plan = plan;
            refreshApply();
            renderFields(plan);
            renderTracks(plan);
            renderWarnings(plan);

            // The cover tab reads the archive for this release, behind the
            // release's own gate: the tags never wait for it.
            refreshCoverAsync();
        }, function (error) {
            if (window._cleanUpCalled) return;
            setNote(sprintf(_('Could not compare the release with the library: %s'),
                mbzTagErrorText(error)));
        });
    }

    /** The way in for files outside the library, shown before their tags. */
    function showFileLookup() {
        syncAlbumIdInput();

        var info = searchTerms();
        if (info) setSearch(mbzTagSearchUrl(info.album, info.artist));
    }

    function reloadAsync() {
        var scope = state.scope;
        if (!scope) return Promise.resolve();

        state.plan = null;
        updatePending();
        refreshApply();
        setStatus('');

        // Outside the library the release ID field and the search link are the
        // only way in, so they appear before the files' tags are read: a slow
        // or missing tag read must never leave the window with nothing to use.
        if (scope.tagOnly) showFileLookup();

        return trackWork(loadTagRowsAsync(scope).then(function () {
            if (window._cleanUpCalled) return null;

            return Promise.all([loadReleaseAsync(scope), loadAlbumCountAsync(scope)]);
        }).then(function (values) {
            if (window._cleanUpCalled || !values) return null;

            var result = values[0];
            if (!result || result.skipped) {
                if (!result || result.reason !== 'error') renderSkipped(result || { reason: 'no-album' });
                state.hasRelease = false;
                state.release = null;
                return buildPlanAsync(null);
            }

            state.release = result.release;
            state.hasRelease = true;
            renderRelease(result);
            return buildPlanAsync(result.release).then(function () {
                if (window._cleanUpCalled) return;
                loadGroupReleasesAsync(result.release);
            });
        }).then(function () {
            if (window._cleanUpCalled) return null;
            syncAlbumIdInput();
            return loadLibraryContextAsync(scope);
        }));
    }

    /* ---------------------------------------------------------------- *
     * One track at a time: previous and next in the list
     * ---------------------------------------------------------------- */

    /**
     * The list the selected track is in, as the main window holds it.
     *
     * These are the buttons the stock Properties dialog has, and it walks this
     * same list: its `allTracks` parameter comes from `uitools.getTracklist()`,
     * and Previous and Next move the selection in it. A dialog runs in its own
     * window, whose `uitools` knows only this page's DOM, so the list is asked
     * of the main window, the way the host's own dialogs reach it.
     */
    function mainTracklist() {
        var main = null;

        try {
            if (typeof app === 'undefined' || !app.dialogs ||
                typeof app.dialogs.getMainWindow !== 'function') {
                return null;
            }
            main = app.dialogs.getMainWindow();
        } catch (e) {
            return null;
        }

        if (!main || typeof main.getValue !== 'function') return null;

        var getter = null;

        try {
            var api = main.getValue('uitools');
            if (api && typeof api.getTracklist === 'function') getter = api.getTracklist;
        } catch (e) {
            getter = null;
        }

        if (!getter) {
            try {
                var global = main.getValue('getTracklist');
                if (typeof global === 'function') getter = global;
            } catch (e) {
                getter = null;
            }
        }

        if (typeof getter !== 'function') return null;

        try {
            return getter() || null;
        } catch (e) {
            return null;
        }
    }

    /**
     * The selected track's place in a list: the list's own focus, or the row
     * that holds the track itself when the view has no focused row.
     */
    function listIndexOf(list, track) {
        if (!list) return -1;

        var index = parseInt(list.focusedIndex, 10);
        if (index >= 0) return index;

        if (typeof list.indexOf === 'function') {
            try {
                var found = list.indexOf(track);
                if (typeof found === 'number' && found >= 0) return found;
            } catch (e) {
                // a list without identity lookup falls through
            }
        }

        return -1;
    }

    /**
     * The buttons are on screen when there is one library track to walk from, a
     * list holding it, and no write running; one of them dims at that end of
     * the list.
     */
    function updateStepButtons() {
        if (!UI.btnPrevTrack || !UI.btnNextTrack) return;

        var scope = state.scope;
        var single = !!scope && !scope.tagOnly && scope.songIds.length === 1;
        var list = single ? mainTracklist() : null;
        var index = list ? listIndexOf(list, (scope.tracks || [])[0]) : -1;
        var count = list ? (parseInt(list.count, 10) || 0) : 0;
        var visible = !!list && index !== -1;

        show(UI.btnPrevTrack, visible);
        show(UI.btnNextTrack, visible);

        UI.btnPrevTrack.classList.toggle('mbzDisabled', !visible || state.busy || index <= 0);
        UI.btnNextTrack.classList.toggle('mbzDisabled', !visible || state.busy || index >= count - 1);
    }

    /**
     * Selects the previous (-1) or next (+1) row of the list the track is in,
     * the way the stock Properties dialog does it: the selection is moved in the
     * list itself, so the library view highlights the neighbour.
     *
     * Now Playing hands out a temporary copy of its list; the parent link is the
     * list that owns the selection, so that is the one moved.
     *
     * @returns {Promise<Object|null>} the track now selected, or null at an end
     */
    async function selectAdjacentAsync(delta) {
        var list = mainTracklist();
        if (!list) return null;

        if (typeof list.whenLoaded === 'function') {
            try {
                await list.whenLoaded();
            } catch (e) {
                // keep the list we were given
            }
        }

        var index = listIndexOf(list, state.scope && (state.scope.tracks || [])[0]);
        if (index < 0) return null;

        var target = index + delta;
        var count = parseInt(list.count, 10) || 0;
        if (target < 0 || (count > 0 && target >= count)) return null;

        var track = null;
        if (typeof list.getValue === 'function') {
            var read = function () { track = list.getValue(target) || null; };
            if (typeof list.locked === 'function') list.locked(read);
            else read();
        }

        if (!track) return null;

        var owner = list;
        if (typeof list.getParentListLink === 'function') {
            try {
                var link = list.getParentListLink();
                var parent = link && typeof link.get === 'function' ? link.get() : null;
                if (parent) owner = parent;
            } catch (e) {
                owner = list;
            }
        }

        var ownerIndex = owner === list ? target : listIndexOf(owner, track);
        if (ownerIndex < 0) ownerIndex = target;

        if (typeof owner.modifyAsync === 'function') {
            await Promise.resolve(owner.modifyAsync(function () {
                owner.focusedIndex = ownerIndex;
                if (typeof owner.clearSelection === 'function') owner.clearSelection();
                if (typeof owner.setSelected === 'function') owner.setSelected(ownerIndex, true);
            }));
        }

        return track;
    }

    /**
     * Steps to the neighbour in the list and reloads the window around it.
     * Nothing is written: the new track gets its own comparison, and its own
     * ticks, exactly as if the window had been opened on it.
     */
    function stepTrack(delta) {
        if (state.busy || !apply) return;

        var work = window.localPromise(selectAdjacentAsync(delta)).then(function (track) {
            if (!track || window._cleanUpCalled) return null;

            return window.localPromise(apply.resolveTagScope([track])).then(function (scope) {
                if (!scope || window._cleanUpCalled) return null;

                state.scope = scope;
                updateStepButtons();

                return reloadAsync();
            });
        });

        trackWork(handledInWindow(work, function (error) {
            if (window._cleanUpCalled) return;
            setNote(sprintf(_('Could not move to the adjacent track: %s'), mbzTagErrorText(error)));
        }));
    }

    function previousTrack() {
        stepTrack(-1);
    }

    function nextTrack() {
        stepTrack(1);
    }

    /* ---------------------------------------------------------------- *
     * Apply
     * ---------------------------------------------------------------- */

    function reportText(result) {
        var message = sprintf(_('Updated %d of %d tracks.'), result.updated, result.total);

        var reasons = [];
        if (result.noMatch) reasons.push(sprintf(_('%d with no matching disc and track number'), result.noMatch));
        if (result.unchanged) reasons.push(sprintf(_('%d with nothing to change'), result.unchanged));

        if (result.skipped) {
            message += ' ' + (reasons.length
                ? sprintf(_('Skipped %d (%s).'), result.skipped, reasons.join(', '))
                : sprintf(_('Skipped %d.'), result.skipped));
        }

        message += ' ' + sprintf(_('%d failed.'), result.failed.length);
        // Name the failing tracks: a run that stopped on one track has to say
        // which one and why, not just how many failed.
        var shown = Math.min(result.failed.length, 6);

        for (var failureIndex = 0; failureIndex < shown; failureIndex++) {
            message += '\n' + (result.failed[failureIndex].title || _('a track'))
                + ': ' + (result.failed[failureIndex].error || '');
        }

        if (result.failed.length > shown) {
            message += '\n' + sprintf(_('...and %d more.'), result.failed.length - shown);
        }

        return message;
    }

    function canApply() {
        return !state.readOnly && !state.busy && !!state.plan;
    }

    /**
     * Apply is grey until there is a plan to apply, and while a write runs. The
     * tooltip says why, because a grey button with no reason reads as a bug.
     */
    function refreshApply() {
        if (!UI.btnApply) return;

        var disabled = !canApply();

        UI.btnApply.classList.toggle('mbzDisabled', disabled);

        if (!state.plan) {
            UI.btnApply.title = _('Waiting for the release comparison to finish.');
        } else {
            UI.btnApply.removeAttribute('title');
        }

        if (!UI.btnApplyClose) return;

        UI.btnApplyClose.classList.toggle('mbzDisabled', disabled);

        if (!state.plan) {
            UI.btnApplyClose.title = _('Waiting for the release comparison to finish.');
        } else {
            UI.btnApplyClose.removeAttribute('title');
        }
    }

    /**
     * Locks the whole editable surface while a write is running. An edit typed
     * after Apply has read its inputs would otherwise be discarded by the
     * reload that follows the write.
     */
    function setBusy(on) {
        state.busy = !!on;

        if (UI.btnSaveAlbumId) UI.btnSaveAlbumId.classList.toggle('mbzDisabled', state.busy);
        if (UI.btnRetry) UI.btnRetry.classList.toggle('mbzDisabled', state.busy || state.readOnly);

        var albumId = mbzTagControl(UI.albumIdValue);
        if (albumId) albumId.disabled = state.busy;

        var boxes = UI.fieldRows ? UI.fieldRows.querySelectorAll('[data-key]') : [];

        for (var b = 0; b < boxes.length; b++) {
            if (boxes[b].controlClass) {
                boxes[b].controlClass.disabled = state.busy || state.readOnly;
            }
        }

        var buttons = UI.divergeBar ? UI.divergeBar.querySelectorAll('.button') : [];

        for (var d = 0; d < buttons.length; d++) {
            buttons[d].classList.toggle('mbzDisabled', state.busy);
        }

        // A release picked from the group is a load, not a write: it is locked
        // with the rest so the window cannot change under a running write.
        var picks = UI.groupRows ? UI.groupRows.querySelectorAll('[data-release]') : [];

        for (var g = 0; g < picks.length; g++) {
            picks[g].classList.toggle('mbzDisabled', state.busy || state.readOnly);
        }

        refreshApply();
        updateStepButtons();
    }

    function applyNow() {
        runApply(false);
    }

    /**
     * Apply, then close the window when every track was written. A run with a
     * failed track stays open: the report is what the reader needs then.
     */
    function applyAndClose() {
        runApply(true);
    }

    /**
     * Asks the host to close the window. The dialog's own window object carries
     * `closeWindow`; the plain browser close is the fallback. False means the
     * window is still there and the caller must draw its report.
     */
    function closeWindow() {
        try {
            if (typeof window.closeWindow === 'function') {
                window.closeWindow();
                return true;
            }
        } catch (e) {
            return false;
        }

        try {
            if (typeof window.close === 'function') {
                window.close();
                return true;
            }
        } catch (e) {
            return false;
        }

        return false;
    }

    function runApply(closeAfter) {
        if (state.readOnly || state.busy || !state.plan || !apply) return;

        var keys = checkedKeys();

        if (!keys.length) {
            setStatus(_('Tick a field to apply.'));
            return;
        }

        var plan = state.plan;

        setBusy(true);
        setStatus(_('Writing...'));

        var work = window.localPromise(apply.applySelectionAsync(plan, keys, [], function (index, total) {
            if (window._cleanUpCalled) return;

            setStatus(sprintf(_('Writing %d of %d...'), Math.min(index + 1, total), total));
        })).then(function (result) {
            if (window._cleanUpCalled) return;

            var message = reportText(result);

            // Apply and close closes on a clean run only, and only when the
            // host took the request: a failed track is something to read.
            if (closeAfter && !result.failed.length) {
                setStatus(message);
                if (closeWindow()) return;
            }

            // The report is shown whether or not the reload that follows it
            // works, because the write has already happened.
            return window.localPromise(reloadAsync()).then(function () {
                if (window._cleanUpCalled) return;
                setStatus(message);
            }, function () {
                if (window._cleanUpCalled) return;
                setStatus(message);
            });
        });

        trackWork(handledInWindow(work, function (error) {
            setStatus(sprintf(_('Could not write: %s'), mbzTagErrorText(error)));
        })).then(function () {
            if (window._cleanUpCalled) return;
            setBusy(false);
        });
    }

    /* ---------------------------------------------------------------- *
     * Start
     * ---------------------------------------------------------------- */

    function start() {
        var canEdit = true;
        try {
            if (typeof uitools !== 'undefined' && uitools.getCanEdit) canEdit = !!uitools.getCanEdit();
        } catch (e) {
            canEdit = true;
        }
        state.readOnly = !canEdit || !!window.isReadOnly;

        show(UI.btnApply, !state.readOnly);
        show(UI.btnApplyClose, !state.readOnly);
        refreshApply();
        pinFieldLayout();

        if (!apply || !mbz) {
            setSummary(_('The MusicBrainz modules did not load. Check debug.log for lines starting with "Loves MBz:".'));
            return;
        }

        setSummary(_('Reading the selection...'));

        trackWork(window.localPromise(apply.collectSelectionAsync(sourceList)).then(function (tracks) {
            if (window._cleanUpCalled) return null;

            if (!tracks.length) {
                setSummary(_('No library tracks are selected.'));
                return null;
            }

            return window.localPromise(apply.resolveTagScope(tracks)).then(function (scope) {
                if (window._cleanUpCalled) return null;

                state.scope = scope;

                // Files outside the library are scoped by album name: two
                // records in one window have no release to agree on.
                if (scope.tagOnly && scope.albumNameConflict) {
                    setSummary(_('These files do not carry the same album name.'), true);
                    setNote(_('Tag from MusicBrainz works on one album at a time: select files whose album name matches, or where it is empty on all of them.'));
                    return null;
                }

                // One album at a time. The entry point already asked; this is
                // the same rule applied again, so the two cannot disagree.
                if (scope.multiAlbum && !forced) {
                    setSummary(sprintf(
                        _('This selection spans %d albums. Tag from MusicBrainz works on one album at a time.'),
                        scope.albumIds.length));
                    setNote(_('Close the window, select one album, or confirm the prompt when you open the window.'));
                    return null;
                }

                // Files outside the library have no release to read until the
                // user loads one: say what is actually being read, so an empty
                // release ID never looks like a lookup in progress.
                setSummary(scope.tagOnly
                    ? _('Reading the files\' tags...')
                    : _('Reading the release from MusicBrainz...'));

                // Previous and Next walk the list the track was selected in,
                // so the buttons are there as soon as the comparison is.
                updateStepButtons();
                return reloadAsync();
            });
        })).catch(function (error) {
            if (window._cleanUpCalled) return;
            setSummary(sprintf(_('Could not read the selection: %s'), mbzTagErrorText(error)));
        });
    }

    if (UI.buildStamp) {
        UI.buildStamp.textContent = 'Loves MBz ' + ADDON_VERSION
            + (BUILD_CHANNEL ? '-' + BUILD_CHANNEL : '')
            + (BUILD_TIME ? ' \u00b7 ' + BUILD_TIME : '');
    }

    if (UI.btnRetry) UI.btnRetry.title = _('Look the release up again without closing the window.');

    /**
     * The queue retries a silent or busy MusicBrainz; this is the line that
     * says so, on the summary the load already wrote to. The line it replaced
     * is put back when the retry lands or when the queue gives up, so the
     * window never keeps saying "trying again" after it has stopped.
     *
     * A background request (the release group card) sets and restores the same
     * line for its own retry; the release load that follows replaces it either
     * way. Nothing here writes a track.
     */
    function watchRetries() {
        if (!fetch || typeof fetch.setRetryHandler !== 'function') return;

        var notice = null;

        fetch.setRetryHandler(function (event) {
            if (window._cleanUpCalled || !event) return;

            if (event.reason === 'resumed' || event.reason === 'gave-up') {
                if (notice === null) return;

                setSummary(notice.text, notice.info);
                notice = null;
                return;
            }

            if (notice === null) {
                notice = {
                    text: UI.summary ? UI.summary.textContent : '',
                    info: !UI.summary || !UI.summary.classList
                        || UI.summary.classList.contains('mbzInfo')
                };
            }

            setSummary(event.reason === 'busy'
                ? _('MusicBrainz is busy; trying again...')
                : _('MusicBrainz did not answer; trying again...'), true);
        });
    }

    ensureGroupCard();
    ensureStepButtons();
    ensureTabs();
    ensureFooterOrder();
    pinCardSpacing();
    pinPanelPadding();
    italicizeInfo();
    watchRetries();
    resetView();

    if (UI.btnSearch) window.localListen(UI.btnSearch, 'click', openSearch);
    if (UI.btnRetry) window.localListen(UI.btnRetry, 'click', retryRelease);
    if (UI.btnProbe) window.localListen(UI.btnProbe, 'click', probeMusicBrainz);
    if (UI.fieldRows) window.localListen(UI.fieldRows, 'click', updatePending);
    if (UI.fieldRows) window.localListen(UI.fieldRows, 'change', updatePending);
    if (UI.groupRows) window.localListen(UI.groupRows, 'click', onGroupClick);
    if (UI.btnSaveAlbumId) window.localListen(UI.btnSaveAlbumId, 'click', saveAlbumId);
    if (UI.albumIdValue) window.localListen(UI.albumIdValue, 'keydown', onAlbumIdKey);
    if (UI.linksBar) window.localListen(UI.linksBar, 'click', onLinkClick);
    if (UI.divergeBar) window.localListen(UI.divergeBar, 'click', onDivergeClick);
    if (UI.btnApply) window.localListen(UI.btnApply, 'click', applyNow);
    if (UI.btnApplyClose) window.localListen(UI.btnApplyClose, 'click', applyAndClose);
    if (UI.btnPrevTrack) window.localListen(UI.btnPrevTrack, 'click', previousTrack);
    if (UI.btnNextTrack) window.localListen(UI.btnNextTrack, 'click', nextTrack);

    // Everything the tab downloaded is listed at close and deleted on the next
    // open: the bytes are never kept, only the file the preview and the write
    // shared. The close itself touches no host object — see `cleanUpWindow`.
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('unload', cleanUpWindow);
    }

    sweepCoverTemps();
    start();
}
