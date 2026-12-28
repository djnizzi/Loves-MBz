'use strict';

/*
 * Loves MBz — MusicBrainz release lookup.
 *
 * MediaMonkey already stores the release ID of every matched album
 * (Albums.MBGID), so nothing here searches MusicBrainz or guesses a release:
 * an album without that ID is skipped without a single HTTP request.
 *
 * MusicBrainz needs no key for reads, but it does require a descriptive
 * User-Agent and no more than one request per second per client. Both live
 * here, behind a serialized queue, so no caller can bypass them.
 *
 * The service also stalls: a request can sit silent for its whole timeout and
 * then answer on the next try. A silence is therefore retried like a busy
 * response — one bounded retry, with the same backoff — and the window is told
 * before each wait so it can say it is trying again instead of looking hung.
 *
 * A `release/{mbid}` lookup asks for the release and its artist credits,
 * labels, recordings, release groups, media, disc IDs, ISRCs and
 * recording/work relationships. When that release has no Discogs URL, one
 * `release-group/{id}` URL lookup follows, because MusicBrainz keeps the
 * Discogs master page on the release group. The parsed release is cached by
 * ID — in this window, and then on the main window's value store, so the next
 * window to open the same album costs no request at all. That shared copy is
 * reference data with a fixed life (CACHE_TTL_MS) and a size cap, and it is
 * replaced rather than read when it is missing or older than this build.
 *
 * 0.6.1 adds the group's other releases: `release?release-group={id}` with
 * `inc=media` lists every release of the group, with the media that carries
 * each one's track count, so the window can offer the exact pressing when
 * MediaMonkey matched the group's best-known release instead. A release-group
 * lookup with `inc=releases` does return the same `releases` array, but with no
 * media, so it cannot show how long a pressing is. The parsed list is cached
 * by group ID, like the release itself.
 */

(function () {
    var API_ROOT = 'https://musicbrainz.org/ws/2/';
    var USER_AGENT = 'LovesMBz ( https://github.com/djnizzi/Loves-MBz )';
    var INCLUDE = 'artist-credits+labels+recordings+release-groups+media+discids' +
        '+isrcs+url-rels+recording-level-rels+work-rels+work-level-rels+artist-rels';
    var MIN_INTERVAL_MS = 1100;     // the API allows one request per second
    var FIRST_TIMEOUT_MS = 8000;    // a request that is silent by now is not answering
    var RETRY_TIMEOUT_MS = 20000;   // the one retry gets the full patience
    var MAX_ATTEMPTS = 3;
    var MAX_TIMEOUT_ATTEMPTS = 2;   // a silence costs one more attempt, not two
    var RETRY_DELAY_MS = 2000;

    var GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    /*
     * A parsed release has to outlive the window that fetched it. The dialog's
     * own Map dies with its window, so each parsed release and group listing is
     * also kept in a cache object the main window owns — `init.js` creates it,
     * because a dialog can only read a main-window value, never install one —
     * which lives for the whole MediaMonkey process. MediaMonkey's own
     * `windowsCache` shares state the same way. This is reference data, not a
     * snapshot of the library: one fetch is reused until it is CACHE_TTL_MS old,
     * and the store is bounded so a long session cannot grow without limit. The
     * store carries a version, and a store written by another build is emptied
     * rather than read.
     */
    var CACHE_KEY = 'lovesMBzFetchCache';
    var CACHE_VERSION = 2;             // 2 adds the archive's `covers` bag
    var CACHE_TTL_MS = 30 * 60 * 1000;     // 30 minutes
    var MAX_CACHED_RELEASES = 8;
    var MAX_CACHED_GROUPS = 4;
    var MAX_CACHED_COVERS = 8;

    var cache = new Map();          // release MBID -> parsed release
    var groupCache = new Map();     // release group MBID -> parsed release list
    var cacheReported = false;      // one missing-container diagnostic per window
    var queue = Promise.resolve();
    var lastRequestAt = 0;
    var requestCount = 0;

    function now() {
        return Date.now();
    }

    /** The main window's cache container, or null when this window has none. */
    function sharedCache() {
        var main = null;
        try {
            main = app.dialogs.getMainWindow();
        } catch (e) {
            return null;                        // no host window in this context
        }

        if (!main || typeof main.getValue !== 'function') return null;

        var store = null;
        try {
            store = main.getValue(CACHE_KEY);
        } catch (e) {
            store = null;
        }

        if (!store || typeof store !== 'object') {
            reportMissingContainer();
            return null;
        }

        // Another build wrote it: empty that object, because the main window
        // has to keep handing out the same one.
        if (store.version !== CACHE_VERSION || !store.releases || !store.groups || !store.covers) {
            store.version = CACHE_VERSION;
            store.releases = {};
            store.groups = {};
            store.covers = {};
        }

        return store;
    }

    /**
     * `init.js` creates the container when MediaMonkey starts. A build installed
     * since then has none, so this window can only cache on its own; say so once
     * rather than letting the feature look like it works.
     */
    function reportMissingContainer() {
        if (cacheReported) return;
        cacheReported = true;

        var message = 'Loves MBz: the main window has no release cache yet; ' +
            'Tag from MusicBrainz reads each release again in every window ' +
            'until MediaMonkey restarts.';

        try {
            if (typeof ODS === 'function') {
                ODS(message);
            } else if (typeof window !== 'undefined' && window.console && window.console.log) {
                window.console.log(message);
            }
        } catch (e) {
            // A diagnostic that cannot be printed must not break the lookup.
        }
    }

    /** A cached release or group listing, or null when missing or expired. */
    function readCached(kind, id) {
        var store = sharedCache();
        if (!store) return null;

        var entry = store[kind][id];
        if (!entry || !entry.value) return null;

        if (typeof entry.at !== 'number' || now() - entry.at > CACHE_TTL_MS) {
            delete store[kind][id];
            return null;
        }

        return entry.value;
    }

    /** Keeps `kind` within its cap, the oldest fetch going first. */
    function writeCached(kind, id, value) {
        var store = sharedCache();
        if (!store) return;

        var bag = store[kind];
        var max = kind === 'releases' ? MAX_CACHED_RELEASES
            : kind === 'groups' ? MAX_CACHED_GROUPS
                : MAX_CACHED_COVERS;

        bag[id] = { at: now(), value: value };

        var ids = Object.keys(bag);
        if (ids.length <= max) return;

        ids.sort(function (a, b) {
            return bag[a].at - bag[b].at;
        });

        for (var i = 0; i < ids.length - max; i++) delete bag[ids[i]];
    }

    function wait(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    }

    /** '' for "not set" and the canonical dashed lower-case form otherwise. */
    function normalizeReleaseId(value) {
        var id = String(value === undefined || value === null ? '' : value)
            .replace(/\s+/g, '')
            .toLowerCase();

        if (!id || id === '0') return '';

        if (/^[0-9a-f]{32}$/.test(id)) {
            id = id.slice(0, 8) + '-' + id.slice(8, 12) + '-' + id.slice(12, 16) +
                '-' + id.slice(16, 20) + '-' + id.slice(20);
        }

        return GUID_RE.test(id) ? id : '';
    }

    /** The same check for any MusicBrainz ID: a release group, an artist. */
    function normalizeGuid(value) {
        return normalizeReleaseId(value);
    }

    function collectDiscogsUrls(relations, urls) {
        for (var i = 0; i < relations.length; i++) {
            var relation = relations[i] || {};
            var resource = (relation.url && relation.url.resource)
                ? String(relation.url.resource).trim()
                : '';

            if (!resource) continue;

            var isDiscogs = relation.type === 'discogs' ||
                /^https?:\/\/(www\.)?discogs\.com\//i.test(resource);

            if (isDiscogs && urls.indexOf(resource) === -1) urls.push(resource);
        }
    }

    /**
     * Discogs pages linked from a release or its release group. MusicBrainz
     * stores these as URL relationships; a master Discogs page usually lives on
     * the release group. Picard's `discogs_url` extended tag holds the same
     * value. Returns [] when neither has a Discogs link.
     */
    function discogsUrls(release) {
        var urls = [];

        collectDiscogsUrls((release && release.relations) || [], urls);

        var group = release && release['release-group'];
        collectDiscogsUrls((group && group.relations) || [], urls);

        return urls;
    }

    function errorText(error) {
        if (!error) return '';
        return error.message ? error.message : String(error);
    }

    /**
     * An error with a stable code. The window reads `mbzCode` to decide whether
     * Retry can help: a busy server or a timeout can, a missing release cannot.
     */
    function makeError(message, code) {
        var error = new Error(message);
        error.mbzCode = code || '';
        return error;
    }

    /** The JSON error MusicBrainz sends with a 4xx, or a short plain-text body. */
    function apiErrorDetail(body) {
        var raw = String(body === undefined || body === null ? '' : body).trim();
        if (!raw) return '';

        try {
            var parsed = JSON.parse(raw);
            if (parsed && parsed.error) return String(parsed.error).trim();
        } catch (e) {
            // not JSON: fall through to the text form
        }

        return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    }

    /**
     * The release ID MediaMonkey holds for an album, or '' when it has none.
     * This is the gate: an empty result must never lead to a request.
     */
    async function releaseIdForAlbumAsync(albumId) {
        var id = parseInt(albumId, 10);
        if (!(id > 0)) return '';

        var res = await app.db.getQueryResultAsync('SELECT MBGID FROM Albums WHERE ID = ' + id);
        if (res.eof) return '';

        return normalizeReleaseId(res.fields.getValue(0));
    }

    function requestOnce(url, timeoutMs) {
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            var finished = false;
            var timer = setTimeout(function () {
                if (finished) return;
                finished = true;
                try { xhr.abort(); } catch (e) {}
                reject(makeError(_('MusicBrainz did not answer in time.'), 'timeout'));
            }, timeoutMs + 2000);

            function stopTimer() {
                if (!timer) return;
                clearTimeout(timer);
                timer = null;
            }

            function fail(message, code) {
                if (finished) return;
                finished = true;
                stopTimer();
                reject(makeError(message, code));
            }

            xhr.open('GET', url, true);
            xhr.setRequestHeader('User-Agent', USER_AGENT);
            xhr.setRequestHeader('Accept', 'application/json');
            xhr.timeout = timeoutMs;

            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || finished) return;

                if (window._cleanUpCalled) {
                    fail(_('Cancelled.'), 'cancelled');
                    return;
                }

                if (xhr.status === 200) {
                    finished = true;
                    stopTimer();
                    resolve(xhr.responseText);
                } else if (xhr.status === 503 || xhr.status === 429) {
                    finished = true;
                    stopTimer();
                    resolve(null);     // busy: the caller retries
                } else if (xhr.status === 404) {
                    fail(_('MusicBrainz has no release with that ID.'), 'not-found');
                } else if (!xhr.status) {
                    fail(_('Could not reach musicbrainz.org.'), 'network');
                } else {
                    var detail = apiErrorDetail(xhr.responseText);
                    fail(_('MusicBrainz returned HTTP ') + xhr.status +
                        (detail ? ': ' + detail : '.'), 'http');
                }
            };

            xhr.ontimeout = function () {
                fail(_('MusicBrainz did not answer in time.'), 'timeout');
            };
            xhr.onerror = function () {
                fail(_('Could not reach musicbrainz.org.'), 'network');
            };

            try {
                xhr.send();
            } catch (e) {
                fail(errorText(e), 'network');
            }
        });
    }

    /**
     * Takes the next slot in the one-request-per-second spacing. It is exported
     * because the Cover Art Archive is asked through the same queue: a second
     * host asked by the same add-on is still one reader, and no call site may
     * bypass the spacing.
     */
    async function awaitSlotAsync() {
        var waitMs = MIN_INTERVAL_MS - (now() - lastRequestAt);
        if (waitMs > 0) await wait(waitMs);

        lastRequestAt = now();
        requestCount++;
    }

    /** Sends one request, keeping the API's one-per-second spacing. */
    async function sendAsync(url, timeoutMs) {
        if (window._cleanUpCalled) throw makeError(_('Cancelled.'), 'cancelled');

        await awaitSlotAsync();

        if (window._cleanUpCalled) throw makeError(_('Cancelled.'), 'cancelled');

        var text = await requestOnce(url, timeoutMs);
        if (text === null) return null;

        try {
            return JSON.parse(text);
        } catch (e) {
            throw makeError(_('MusicBrainz returned a response that is not JSON.'), 'bad-response');
        }
    }

    /*
     * Who to tell when a request is retried. The window installs one so the
     * reader sees "trying again" rather than a window that has stopped; the
     * queue stays usable without one, and a handler that throws cannot cost a
     * request.
     */
    var retryHandler = null;

    function reportRetry(reason, attempt, of, delayMs) {
        if (!retryHandler) return;

        try {
            retryHandler({ reason: reason, attempt: attempt, of: of, delayMs: delayMs });
        } catch (e) {
            // A notice must never break the queue.
        }
    }

    /**
     * One JSON request, retrying the API's busy responses and one silence.
     *
     * A timeout is a busy server that has not said so, so it takes the busy
     * path: the same backoff, one announcement before the wait, and one report
     * when the retry lands or the queue gives up.
     *
     * The first attempt is impatient and the retry is patient: eight seconds,
     * then the full twenty. A request that has said nothing by eight seconds is
     * usually not going to, and between the two a dead server costs about half
     * a minute instead of the forty-two two full attempts would.
     *
     * Busy responses keep their three attempts and still resolve to null, which
     * the callers turn into their own message; an exhausted timeout rethrows its
     * own error, because "did not answer in time" is the truth and "busy" is
     * not.
     *
     * @param {string} url
     * @param {{attempts?: number}} [options] `attempts: 1` is for an optional
     *        request, whose absence must not spend a retry.
     */
    async function fetchJsonWithRetriesAsync(url, options) {
        var opts = options || {};
        var attempts = opts.attempts > 0
            ? Math.min(opts.attempts, MAX_ATTEMPTS)
            : MAX_ATTEMPTS;
        var delay = RETRY_DELAY_MS;
        var timeouts = 0;
        var retried = false;

        for (var attempt = 1; attempt <= attempts; attempt++) {
            var data = null;

            try {
                data = await sendAsync(url,
                    attempt === 1 ? FIRST_TIMEOUT_MS : RETRY_TIMEOUT_MS);
            } catch (e) {
                if (!e || e.mbzCode !== 'timeout') throw e;

                timeouts++;
                if (timeouts >= MAX_TIMEOUT_ATTEMPTS || attempt >= attempts) {
                    if (retried) reportRetry('gave-up', attempt, attempts, 0);
                    throw e;
                }

                retried = true;
                reportRetry('timeout', attempt, attempts, delay);
                await wait(delay);
                delay *= 2;
                continue;
            }

            if (data) {
                if (retried) reportRetry('resumed', attempt, attempts, 0);
                return data;
            }

            if (attempt < attempts) {
                retried = true;
                reportRetry('busy', attempt, attempts, delay);
                await wait(delay);
                delay *= 2;
            }
        }

        if (retried) reportRetry('gave-up', attempts, attempts, 0);
        return null;
    }

    /**
     * A release lookup does not include the release group's URL relationships.
     * Fetch them only when the release itself has no Discogs link; a failed
     * optional request leaves the rest of the release usable.
     */
    async function attachReleaseGroupUrlRelationsAsync(release) {
        var group = release && release['release-group'];
        if (!group || !group.id) return;

        // Some responses already carry URL relations on the group. Do not spend
        // another request when those relations are present.
        if (Array.isArray(group.relations) && group.relations.some(function (relation) {
            return relation && relation.url;
        })) return;

        // A release-level Discogs page is already enough.
        if (discogsUrls(release).length) return;

        var url = API_ROOT + 'release-group/' + encodeURIComponent(group.id) +
            '?inc=url-rels&fmt=json';

        try {
            var data = await fetchJsonWithRetriesAsync(url, { attempts: 1 });
            if (data && Array.isArray(data.relations)) group.relations = data.relations;
        } catch (e) {
            // Discogs is optional metadata. A failed group lookup must not hide
            // the release metadata that did load.
        }
    }

    async function fetchReleaseAsync(releaseId) {
        var id = normalizeReleaseId(releaseId);
        if (!id) throw makeError(_('There is no MusicBrainz release ID to look up.'), 'missing-id');

        if (cache.has(id)) return cache.get(id);

        var remembered = readCached('releases', id);
        if (remembered) {
            cache.set(id, remembered);
            return remembered;
        }

        return enqueueAsync(async function () {
            if (cache.has(id)) return cache.get(id);

            var url = API_ROOT + 'release/' + encodeURIComponent(id) +
                '?inc=' + INCLUDE + '&fmt=json';
            var release = await fetchJsonWithRetriesAsync(url);

            if (!release) {
                throw makeError(_('MusicBrainz is busy right now. Try again in a moment.'), 'busy');
            }

            await attachReleaseGroupUrlRelationsAsync(release);
            cache.set(id, release);
            writeCached('releases', id, release);
            return release;
        });
    }

    /**
     * Tracks on a release, from the media the listing carries. A group listing
     * gives each medium a `track-count`; the full medium is used when it does.
     */
    function releaseTrackCount(release) {
        var media = (release && release.media) || [];
        var total = 0;
        var counted = false;

        for (var i = 0; i < media.length; i++) {
            var medium = media[i] || {};
            var count = parseInt(medium['track-count'], 10);

            if (!(count >= 0) && Array.isArray(medium.tracks)) count = medium.tracks.length;
            if (!(count >= 0)) continue;

            total += count;
            counted = true;
        }

        if (!counted) {
            var own = parseInt(release && release['track-count'], 10);
            if (own >= 0) return own;
        }

        return counted ? total : 0;
    }

    /**
     * The formats a release's media carry ("CD", "Digital Media", "12\" Vinyl").
     * A release can mix them (a CD and a DVD in one box), so each distinct
     * format is named once, in the order the media list them.
     */
    function releaseFormats(release) {
        var media = (release && release.media) || [];
        var formats = [];

        for (var i = 0; i < media.length; i++) {
            var medium = media[i] || {};
            var format = String(medium.format === undefined || medium.format === null
                ? ''
                : medium.format).trim();

            if (!format || formats.indexOf(format) >= 0) continue;
            formats.push(format);
        }

        return formats;
    }

    /**
     * The rows the window offers for one release group: the pressing's own
     * title, date, country, format, status and track count. Oldest first, because a
     * group's dates read as a history; inside one year a full date comes before
     * a month-only date, and a month-only date before a year-only date. An
     * undated release goes last instead of sorting as year zero, and a
     * duplicated row is dropped.
     *
     * @param {Object} group a `release?release-group={id}&inc=media` response
     * @returns {{id: string, title: string, releases: Array}}
     */
    /** Year, month and day of a MusicBrainz date; an absent part sorts last. */
    function dateOrder(value) {
        var parts = String(value || '').split('-');
        var year = parseInt(parts[0], 10);
        var month = parts.length > 1 ? parseInt(parts[1], 10) : NaN;
        var day = parts.length > 2 ? parseInt(parts[2], 10) : NaN;

        return [
            isNaN(year) ? 0 : year,
            isNaN(month) ? 99 : month,
            isNaN(day) ? 99 : day
        ];
    }

    function releaseGroupReleases(group) {
        var rows = [];
        var seen = {};
        var list = (group && group.releases) || [];

        for (var i = 0; i < list.length; i++) {
            var release = list[i] || {};
            var id = normalizeGuid(release.id);

            if (!id || seen[id]) continue;
            seen[id] = true;

            rows.push({
                id: id,
                title: String(release.title === undefined || release.title === null ? '' : release.title).trim(),
                date: String(release.date === undefined || release.date === null ? '' : release.date).trim(),
                country: String(release.country === undefined || release.country === null ? '' : release.country).trim(),
                format: releaseFormats(release).join(', '),
                status: String(release.status === undefined || release.status === null ? '' : release.status).trim(),
                disambiguation: String(release.disambiguation === undefined || release.disambiguation === null ? '' : release.disambiguation).trim(),
                trackCount: releaseTrackCount(release)
            });
        }

        rows.sort(function (a, b) {
            if (!a.date && !b.date) return a.title < b.title ? -1 : (a.title > b.title ? 1 : 0);
            if (!a.date) return 1;
            if (!b.date) return -1;
            var pa = dateOrder(a.date);
            var pb = dateOrder(b.date);
            for (var p = 0; p < 3; p++) {
                if (pa[p] !== pb[p]) return pa[p] - pb[p];
            }
            return a.trackCount - b.trackCount;
        });

        return {
            id: normalizeGuid(group && group.id),
            title: String((group && group.title) || '').trim(),
            releases: rows
        };
    }

    /**
     * Every release of one release group, cached by group ID. This is what
     * turns "MediaMonkey matched the group" into "this pressing, not that
     * one": one request lists them, and the window loads the chosen release
     * through fetchReleaseAsync like any other release.
     *
     * The browse endpoint answers in pages; 100 is its maximum and is far more
     * pressings than a group realistically has, so one request covers it.
     */
    async function fetchReleaseGroupReleasesAsync(groupId) {
        var id = normalizeGuid(groupId);
        if (!id) throw makeError(_('There is no MusicBrainz release group ID to look up.'), 'missing-id');

        if (groupCache.has(id)) return groupCache.get(id);

        var remembered = readCached('groups', id);
        if (remembered) {
            groupCache.set(id, remembered);
            return remembered;
        }

        return enqueueAsync(async function () {
            if (groupCache.has(id)) return groupCache.get(id);

            // Browse the group's releases rather than looking the group up:
            // only these rows carry the media that holds each pressing's
            // track count.
            var url = API_ROOT + 'release?release-group=' + encodeURIComponent(id) +
                '&inc=media&fmt=json&limit=100';
            var group = await fetchJsonWithRetriesAsync(url);

            if (!group) {
                throw makeError(_('MusicBrainz is busy right now. Try again in a moment.'), 'busy');
            }

            var parsed = releaseGroupReleases(group);
            if (!parsed.id) parsed.id = id;

            groupCache.set(id, parsed);
            writeCached('groups', id, parsed);
            return parsed;
        });
    }

    /** Runs one job at a time and keeps a failed job from blocking the queue. */
    function enqueueAsync(job) {
        var run = queue.then(job, job);
        queue = run.then(function () {}, function () {});
        return run;
    }

    /*
     * The health probe.
     *
     * When a lookup fails the reader cannot tell a dead service from a bad
     * release, and retrying is a guess that costs half a minute. Three small
     * requests answer it: each takes the same spacing as every other request,
     * gets the impatient patience, and is never retried, because a probe that
     * retried would measure the retry rather than the service.
     *
     * Any well-formed ID answers the question. A 404 counts as an answer: the
     * probe asks whether MusicBrainz replies, not whether it knows this artist.
     */
    var PROBE_URL = API_ROOT + 'artist/f27ec8db-af05-4f36-916e-3d57f91ecf5e?fmt=json';
    var PROBE_ATTEMPTS = 3;
    var PROBE_SLOW_MS = 2000;

    /*
     * The control host, asked only when nothing at all reached MusicBrainz.
     *
     * A request that fails with no HTTP status of its own — `status 0`, what
     * the reader sees as "failed to connect" — says only that no answer came
     * back. It is the same outcome whether MusicBrainz refused the connection,
     * this computer's DNS is confused, a proxy dropped it, or the browser
     * refused the cross-origin call, and no XHR field tells them apart. Asking
     * a second host run by the same people separates the two that matter: if it
     * answers, their end is refusing us; if it does not, the trip there is.
     *
     * The endpoint has to allow cross-origin XHR, or the browser manufactures
     * the very `status 0` this is meant to diagnose. The site's front pages —
     * `https://coverartarchive.org/` and `https://musicbrainz.org/` — send no
     * `Access-Control-Allow-Origin`, while the CAA API sends `*`. So this asks
     * for a release that does not exist: the answer is a constant 404, cheap
     * and cacheable, and any status at all proves the trip.
     */
    var CONTROL_URL = 'https://coverartarchive.org/release/00000000-0000-0000-0000-000000000000';

    async function probeOnceAsync(url) {
        var started = now();

        try {
            var data = await sendAsync(url, FIRST_TIMEOUT_MS);

            // A null answer is a 503/429: the service spoke, and said busy.
            return { code: data === null ? 'busy' : 'ok', ms: now() - started };
        } catch (e) {
            var code = (e && e.mbzCode) ? String(e.mbzCode) : 'network';
            if (code === 'not-found') return { code: 'ok', ms: now() - started };

            return { code: code, ms: now() - started };
        }
    }

    /**
     * @param {function(number, number)} [onProgress] told `index, total` before
     *        each attempt, so the window can count them on screen.
     * @returns {Promise<{verdict: string, attempts: Array<{code: string,
     *   ms: number}>, counts: Object, answered: number, fastest: number,
     *   slowest: number, median: number}>} `verdict` is `healthy`, `slow`,
     *   `busy`, `silent` or `unreachable`.
     */
    async function probeAsync(onProgress) {
        var attempts = [];

        for (var i = 0; i < PROBE_ATTEMPTS; i++) {
            if (typeof onProgress === 'function') {
                try { onProgress(i + 1, PROBE_ATTEMPTS); } catch (e) {}
            }

            // One job per attempt: a lookup the reader queues meanwhile then
            // waits for one request, not for the whole probe.
            attempts.push(await enqueueAsync(function () {
                return probeOnceAsync(PROBE_URL);
            }));
        }

        var times = attempts
            .filter(function (a) { return a.code === 'ok'; })
            .map(function (a) { return a.ms; })
            .sort(function (a, b) { return a - b; });

        var counts = {};
        attempts.forEach(function (a) {
            if (a.code !== 'ok') counts[a.code] = (counts[a.code] || 0) + 1;
        });

        var answered = times.length;
        var verdict;

        if (answered === attempts.length) {
            verdict = times[Math.floor((times.length - 1) / 2)] > PROBE_SLOW_MS
                ? 'slow'
                : 'healthy';
        } else if (counts.network === attempts.length) {
            // Every attempt failed before the request left this machine; a
            // silent service is a different answer, with its own sentence.
            verdict = 'unreachable';
        } else if (counts.busy) {
            verdict = 'busy';
        } else {
            verdict = 'silent';
        }

        var control = '';

        if (verdict === 'unreachable') {
            var elsewhere = await enqueueAsync(function () {
                return probeOnceAsync(CONTROL_URL);
            });

            control = elsewhere.code;

            // Any answer that crossed the wire — the constant 404, a 500, even
            // a body that is not JSON — proves the trip works; so does a
            // timeout, which means a connection was opened and held. Only
            // `network` leaves it in doubt, because that is also what the
            // browser reports for a call it blocked itself.
            if (control !== 'network' && control !== 'timeout' && control !== 'cancelled') {
                verdict = 'site-down';
            }
        }

        return {
            verdict: verdict,
            attempts: attempts,
            counts: counts,
            control: control,
            answered: answered,
            fastest: answered ? times[0] : 0,
            slowest: answered ? times[times.length - 1] : 0,
            median: answered ? times[Math.floor((times.length - 1) / 2)] : 0
        };
    }

    /**
     * Everything the preview needs for one album.
     *
     * The release ID the selected tracks' own `MUSICBRAINZ_ALBUMID` tag carries
     * is the lookup key when the caller hands one in. `Albums.MBGID` is used
     * only when the tags carry no usable release ID. Nothing is written either
     * way — Save ID is still what puts the ID on the album.
     *
     * @param {number} albumId
     * @param {string} [tagReleaseId] the selection's MUSICBRAINZ_ALBUMID
     * @returns {Promise<{albumId: number, releaseId: string, fromTag: boolean,
     *   skipped: boolean, reason: string, release: object|null}>}
     */
    async function previewAsync(albumId, tagReleaseId) {
        var id = parseInt(albumId, 10);
        var result = {
            albumId: id > 0 ? id : 0,
            releaseId: '',
            fromTag: false,
            skipped: false,
            reason: '',
            release: null
        };

        if (!result.albumId) {
            result.skipped = true;
            result.reason = 'no-album';
            return result;
        }

        result.releaseId = normalizeReleaseId(tagReleaseId);
        result.fromTag = !!result.releaseId;

        if (!result.releaseId) {
            result.releaseId = await releaseIdForAlbumAsync(result.albumId);
        }

        if (!result.releaseId) {
            // No ID, no request: the add-on never searches by title or artist.
            result.skipped = true;
            result.reason = 'no-release-id';
            return result;
        }

        result.release = await fetchReleaseAsync(result.releaseId);
        return result;
    }

    window.mbzFetch = {
        previewAsync: previewAsync,
        fetchReleaseAsync: fetchReleaseAsync,
        fetchReleaseGroupReleasesAsync: fetchReleaseGroupReleasesAsync,
        probeAsync: probeAsync,
        releaseGroupReleases: releaseGroupReleases,
        releaseIdForAlbumAsync: releaseIdForAlbumAsync,
        normalizeReleaseId: normalizeReleaseId,
        normalizeGuid: normalizeGuid,
        discogsUrls: discogsUrls,
        setRetryHandler: function (handler) {
            retryHandler = typeof handler === 'function' ? handler : null;
        },
        /* The queue and its spacing, so the archive is asked the same way. */
        enqueueAsync: enqueueAsync,
        awaitSlotAsync: awaitSlotAsync,
        userAgent: USER_AGENT,
        /* The shared cache bags: `releases`, `groups`, and now `covers`. */
        cacheGet: readCached,
        cacheSet: writeCached,
        clearCache: function () {
            cache.clear();
            groupCache.clear();

            var store = sharedCache();
            if (store) {
                store.releases = {};
                store.groups = {};
                store.covers = {};
            }
        },
        getState: function () {
            return {
                cached: cache.size,
                groupsCached: groupCache.size,
                requests: requestCount,
                userAgent: USER_AGENT,
                include: INCLUDE
            };
        }
    };
})();
