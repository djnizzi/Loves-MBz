'use strict';

/*
 * Loves MBz
 *
 * Startup entry point. Loads the MusicBrainz ID access layer, starts the
 * background cache that feeds the three tracklist columns, keeps that cache
 * current, and adds the Tag from MusicBrainz button to the right-hand toolbar
 * strip.
 *
 * Change events queue only the tracks, albums and artists they name, and the
 * queued rows are re-read once the burst ends.
 */

requirejs('actions');
localRequirejs('mbzMbgid');
localRequirejs('mbzApply');

var REFRESH_DELAY_MS = 1200;

/*
 * The action is hotkeyAble with an icon, so it is already available under
 * Options → Layout → Toolbar. The add-on also puts a button in the right-hand
 * strip (`righttoolbuttons`) on start-up, next to MediaMonkey's own tool
 * buttons and the other add-ons' icons — not in `toolbarItems`, which is the
 * custom toolbar and would give the add-on a row of its own.
 *
 * The icon is the tag glyph, the same one the action draws in the menu: a
 * button and its menu entry are one job and should look the same.
 */
var TOOLBAR_ICON = 'lovesMBzTag';
var TOOLBAR_ACTION_KEY = 'lovesMBzTag';
var TOOLBAR_SETTING_KEY = 'lovesMBzToolbarButton';

/*
 * The second, optional icon: the MusicBrainz page of the release behind the
 * first selected track. It is a link, not a window, so it is not an action and
 * has no menu entry — only the button, which exists when the configuration page
 * has been told to draw it. Its setting is read the same way as the first
 * one's, at start-up, and it is off unless a stored `true` says otherwise: an
 * install must never grow a second icon by itself.
 */
var RELEASE_LINK_ICON = 'lovesMBzRelease';
var RELEASE_LINK_SETTING_KEY = 'lovesMBzReleaseLinkButton';

var TOOLBAR_ADD_DELAY_MS = 2000;

/*
 * The fetched-release cache that every Tag from MusicBrainz window shares. A
 * dialog cannot install a value on the main window, so the container is created
 * here; each window reaches the same object through
 * `app.dialogs.getMainWindow().getValue('lovesMBzFetchCache')` and mbzFetch
 * fills it in place. It holds parsed MusicBrainz responses only, its own
 * lifetime rule, and it dies with MediaMonkey.
 */
window.lovesMBzFetchCache = window.lovesMBzFetchCache || {};
window.lovesMBzFetchCache.covers = window.lovesMBzFetchCache.covers || {};

var refreshTimer = null;

var pendingSongIds = {};
var pendingAlbumIds = {};
var pendingArtistIds = {};

function addId(map, value) {
    var id = parseInt(value, 10);
    if (id > 0) map[id] = true;
}

function takeIds(map) {
    var ids = Object.keys(map).map(Number);
    Object.keys(map).forEach(function (key) {
        delete map[key];
    });
    return ids;
}

function scheduleCacheRefresh() {
    if (refreshTimer) {
        clearTimeout(refreshTimer);
    }

    refreshTimer = setTimeout(flushCacheRefresh, REFRESH_DELAY_MS);
}

/**
 * One edit over a selection raises a burst of events; the timer above waits for
 * the burst to end, then this re-reads whatever it collected.
 */
function flushCacheRefresh() {
    refreshTimer = null;

    if (!window.mbzMbgid || window._cleanUpCalled) return;

    var change = {
        songIds: takeIds(pendingSongIds),
        albumIds: takeIds(pendingAlbumIds),
        artistIds: takeIds(pendingArtistIds)
    };

    if (!change.songIds.length && !change.albumIds.length && !change.artistIds.length) return;

    window.mbzMbgid.refreshAsync(change).then(function () {
        var state = window.mbzMbgid.getState();
        if (state.error && typeof ODS === 'function') {
            ODS('Loves MBz: cache refresh failed: ' + state.error);
        }
    });
}

/**
 * A committed track change. The album is resolved from the database by
 * mbzMbgid, since the track may have moved to another album.
 */
function onTrackModified(track) {
    if (!track) return;

    addId(pendingSongIds, track.id);
    addId(pendingAlbumIds, track.albumId);
    scheduleCacheRefresh();
}

/**
 * commonChange reports (`what`, `how`, `instance`): 'artist' and 'album' cover
 * the IDs MediaMonkey writes from its own MusicBrainz lookup, 'track' is a
 * track edit. Everything else (playlists, devices, genres) is ignored rather
 * than triggering a reload of tables it cannot affect.
 */
function onCommonChange(what, how, instance) {
    if (!instance) return;

    if (what === 'artist') {
        addId(pendingArtistIds, instance.id);
    } else if (what === 'album') {
        addId(pendingAlbumIds, instance.id);
    } else if (what === 'track' || what === 'song') {
        addId(pendingSongIds, instance.id);
        addId(pendingAlbumIds, instance.albumId);
    } else {
        return;
    }

    scheduleCacheRefresh();
}

function startCache() {
    if (!window.mbzMbgid) return;

    window.mbzMbgid.startCacheLoad();

    if (typeof app !== 'undefined' && app.listen) {
        app.listen(app, 'trackModified', onTrackModified);
        app.listen(app, 'commonChange', onCommonChange);
    }
}

/** `toolbarItems` is an array of action keys, as the Layout page saves it. */
function readToolbarItems() {
    var value = [];

    try {
        if (typeof app !== 'undefined' && app.getValue) value = app.getValue('toolbarItems', []);
    } catch (e) {
        value = [];
    }

    if (Array.isArray(value)) {
        return value.map(function (item) {
            return String(item || '').trim();
        }).filter(function (item) {
            return !!item;
        });
    }

    return String(value || '').split(',').map(function (item) {
        return item.trim();
    }).filter(function (item) {
        return !!item;
    });
}

/**
 * The custom toolbar (`customtoolbuttons`) reads `toolbarItems` and rebuilds
 * itself on MediaMonkey's `settingschange`. The control is reachable the same
 * way the host reaches it, so it can be rebuilt at once instead of waiting for
 * the next settings change.
 */
function refreshCustomToolbar() {
    try {
        var element = typeof qid === 'function' ? qid('customtoolbuttons') : null;
        var control = element && element.controlClass;
        if (control && typeof control.refreshItems === 'function') control.refreshItems();
    } catch (e) {
        // The value is stored either way; the toolbar picks it up on its own
        // refresh if this fails.
    }
}

function findToolButton(icon) {
    try {
        var parent = typeof qid === 'function' ? qid('righttoolbuttons') : null;
        return parent ? parent.querySelector('[data-icon="' + icon + '"]') : null;
    } catch (e) {
        return null;
    }
}

/**
 * What the button runs. It resolves the selection and calls the same scope
 * prompt the menu action uses, instead of going through the action registry:
 * this script is not the actions module, and the action's own `execute` may be
 * unavailable here even though the menu works.
 */
/**
 * The first control in `container` whose own selection is non-empty. Only
 * `getSelectedTracklist` is used: `getTracklist` would hand back the whole
 * library view, not the selected tracks.
 */
function findSelectedTracklist(container) {
    if (!container || !container.querySelectorAll) return null;

    var nodes = container.querySelectorAll('[data-control-class]');

    for (var i = 0; i < nodes.length; i++) {
        var control = nodes[i].controlClass;
        if (!control) continue;

        var sources = [control, control.dataSource];

        for (var s = 0; s < sources.length; s++) {
            var source = sources[s];
            if (!source || typeof source.getSelectedTracklist !== 'function') continue;

            try {
                var list = source.getSelectedTracklist();
                if (list && list.count > 0) return list;
            } catch (e) {
                // try the next candidate
            }
        }
    }

    return null;
}

/**
 * The selection a toolbar click acts on. A click on a freshly started
 * MediaMonkey can find no "last focused" list even though tracks are selected
 * (the host only tracks the last control the user touched), so a list that
 * reports its own selection is looked for instead of failing with nothing to
 * act on.
 */
function selectedTracklist() {
    var list = null;

    try {
        list = uitools && uitools.getSelectedTracklist ? uitools.getSelectedTracklist() : null;
    } catch (e) {
        list = null;
    }

    if (!list && typeof qid === 'function') {
        list = findSelectedTracklist(qid('mainpanel')) || findSelectedTracklist(document);
    }

    return list || null;
}

/**
 * The album id of the first selected track. MediaMonkey 2024 throws "Read lock
 * not acquired!" when a shared Track property is read outside a read lock, so
 * `firstSelected` is tried and then the value helpers, and the read lock is
 * the last resort rather than the first.
 */
function firstAlbumIdFromList(list) {
    if (!list) return 0;

    try {
        var first = list.firstSelected;
        if (first) {
            var direct = parseInt(first.idalbum, 10) || 0;
            if (direct > 0) return direct;
        }
    } catch (e) {
        // the list is mid-load; the helpers below are safer
    }

    try {
        var albums = list.getAllValues ? list.getAllValues('idalbum') : [];
        var albumId = albums && albums.length ? parseInt(albums[0], 10) || 0 : 0;
        if (albumId > 0) return albumId;
    } catch (e) {
        // fall through to the read lock
    }

    var found = 0;

    function read() {
        var track = list.getValue ? list.getValue(0) : null;
        if (track) found = parseInt(track.idalbum, 10) || 0;
    }

    try {
        if (typeof list.locked === 'function') list.locked(read);
        else read();
    } catch (e) {
        found = 0;
    }

    return found;
}

/**
 * What the release-link button runs: the MusicBrainz page of the release behind
 * the first selected track. It reads the id the column cache already holds and
 * opens a web page — no request, no dialog, and nothing written, so it never
 * goes near the write engine and never asks which album is meant: the first
 * selected track is the whole question.
 */
function openReleasePage() {
    var list = selectedTracklist();

    if (!list) {
        if (typeof ODS === 'function') ODS('Loves MBz: the release button found no track list.');
        return;
    }

    var albumId = firstAlbumIdFromList(list);
    var mbz = window.mbzMbgid;
    var releaseId = mbz && albumId ? mbz.releaseIdForAlbum(albumId) : '';
    var url = releaseId && mbz.musicBrainzUrl ? mbz.musicBrainzUrl('release', releaseId) : '';

    if (!url) {
        if (typeof ODS === 'function') {
            ODS('Loves MBz: the first selected track\'s album has no MusicBrainz release ID loaded yet. If the album is matched, the column fills in a moment; otherwise save an ID in Tag from MusicBrainz first.');
        }
        return;
    }

    try {
        uitools.openWeb(url);
    } catch (error) {
        if (typeof ODS === 'function') ODS('Loves MBz: could not open ' + url + ': ' + error);
    }
}

function openTagWindow() {
    var list = selectedTracklist();

    // actions_add.js publishes this: the button runs in a different script
    // context, where this file cannot reach `actions` or the module's helpers.
    if (list && typeof window.mbzOpenTagSelection === 'function') {
        try {
            window.mbzOpenTagSelection(list);
        } catch (error) {
            if (typeof ODS === 'function') ODS('Loves MBz: could not open the window: ' + error);
        }
        return;
    }

    if (!list) {
        if (typeof ODS === 'function') ODS('Loves MBz: the toolbar button found no track list.');
        return;
    }

    try {
        if (window.actions && window.actions.lovesMBzTag) {
            window.actions.lovesMBzTag.execute();
            return;
        }
    } catch (error) {
        if (typeof ODS === 'function') ODS('Loves MBz: toolbar action failed: ' + error);
    }

    if (typeof ODS === 'function') ODS('Loves MBz: the toolbar button has no entry point.');
}

/**
 * Adds the button to the right-hand strip (`righttoolbuttons`), next to
 * MediaMonkey's own tool buttons and the other add-ons' icons. That strip is
 * static, so the button survives settings changes, unlike the custom toolbar,
 * which is rebuilt from `toolbarItems` and would give the add-on a row of its
 * own.
 *
 * MediaMonkey's `addToolButton` is the supported way in: it builds the
 * ToolButton control, its tooltip and its click handler.
 */
/**
 * The configuration page can turn the button off. Only a stored `false` turns
 * it off: a missing, unreadable or unexpected value leaves the button where a
 * fresh install puts it, so installing the build changes nothing.
 */
function toolbarButtonWanted() {
    try {
        if (typeof app !== 'undefined' && app.getValue) {
            return app.getValue(TOOLBAR_SETTING_KEY, true) !== false;
        }
    } catch (e) {
        return true;
    }

    return true;
}

function ensureToolbarButton() {
    if (window._cleanUpCalled) return;
    if (!toolbarButtonWanted()) return;
    if (typeof uitools === 'undefined' || typeof uitools.addToolButton !== 'function') return;
    if (findToolButton(TOOLBAR_ICON)) return;

    try {
        uitools.addToolButton('righttoolbuttons', TOOLBAR_ICON, openTagWindow,
            _('Tag from MusicBrainz'));
    } catch (error) {
        if (typeof ODS === 'function') {
            ODS('Loves MBz: could not add the toolbar button: ' + error);
        }
    }
}

/**
 * The release-link switch, the same rule `config.js` writes: only a stored
 * `true` turns it on, so nothing is added for an install that never asked.
 */
function releaseLinkButtonWanted() {
    try {
        if (typeof app !== 'undefined' && app.getValue) {
            return app.getValue(RELEASE_LINK_SETTING_KEY, false) === true;
        }
    } catch (e) {
        return false;
    }

    return false;
}

/**
 * The second icon, beside the first. It is a plain tool button: no action, no
 * menu entry and no hotkey, because it does one thing a double-click on the
 * track cannot — open the release page of the album the track belongs to.
 */
function ensureReleaseLinkButton() {
    if (window._cleanUpCalled) return;
    if (!releaseLinkButtonWanted()) return;
    if (typeof uitools === 'undefined' || typeof uitools.addToolButton !== 'function') return;
    if (findToolButton(RELEASE_LINK_ICON)) return;

    try {
        uitools.addToolButton('righttoolbuttons', RELEASE_LINK_ICON, openReleasePage,
            _('Open release in MusicBrainz'));
    } catch (error) {
        if (typeof ODS === 'function') {
            ODS('Loves MBz: could not add the release button: ' + error);
        }
    }
}

/**
 * 0.5.0 and 0.5.1 appended the action key to `toolbarItems`, which is the
 * *custom* toolbar: it gets a row of its own. Take that entry back out so the
 * stray row disappears.
 */
function removeLegacyToolbarItem() {
    var items = readToolbarItems();
    if (items.indexOf(TOOLBAR_ACTION_KEY) === -1) return;

    var kept = items.filter(function (item) {
        return item !== TOOLBAR_ACTION_KEY;
    });

    try {
        app.setValue('toolbarItems', kept);
        if (app.flushState) app.flushState();
    } catch (e) {
        return;
    }

    refreshCustomToolbar();
}

function start() {
    startCache();

    setTimeout(function () {
        removeLegacyToolbarItem();
        ensureToolbarButton();
        ensureReleaseLinkButton();
    }, TOOLBAR_ADD_DELAY_MS);
}

if (typeof whenReady === 'function') {
    whenReady(start);
} else {
    start();
}
