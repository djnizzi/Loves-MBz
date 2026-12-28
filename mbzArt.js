'use strict';

/*
 * Loves MBz — cover art from the Cover Art Archive.
 *
 * MusicBrainz already says whether a release has art: every release lookup
 * carries `cover-art-archive` with `artwork`, `front`, `back` and `count`, and
 * that costs no extra request. The images themselves live on a second host,
 * `coverartarchive.org`, with its own URLs, its own failures and its own
 * storage model in MediaMonkey. This module owns all three.
 *
 * A release with no art of its own borrows its release group's: the group
 * endpoint answers with one representative image and names the release it was
 * taken from, so a pressing that never got a sleeve still shows the cover its
 * group has. `artwork: false` therefore starts the group path rather than
 * ending the tab, and the group's index is cached under its own key.
 *
 * Artwork is the add-on's second write path, beside `mbzApply`. In 0.9.0 it
 * writes files in the album folder and nothing else: no native field, no
 * extended tag, no track's cover list, and no `Albums` or `Artists` row. A
 * picture written into a tag is that host's own PNG whatever it is handed — a
 * 500 px JPEG of 76.9 kB went in through `addCoverAsync` and the add itself
 * answered 402.0 kB of `image/png` (0.9.0-rc24) — and there is no artwork
 * format setting and no documented call that sets the stored picture's format,
 * so a tag write would put a bloated PNG in every file. That work waits for a
 * later release; `README.md` and `ROADMAP.md` say so.
 *
 * The setting is a destination and a file name per size, stored as JSON text
 * because MediaMonkey's `getValue` hands back only scalars. The parsed archive
 * index joins the shared release cache; image bytes never do — the window's
 * preview is downloaded into a temp file and deleted when the window next
 * opens.
 */

(function () {
    var SETTING_KEY = 'lovesMBzCoverArt';
    var SETTING_VERSION = 1;

    var ARCHIVE_ROOT = 'https://coverartarchive.org/release/';
    var GROUP_ROOT = 'https://coverartarchive.org/release-group/';

    /*
     * A group's art belongs to the group, not to the release it was sourced
     * from, so its parsed index is cached under its own key: asking for the
     * release later must never hand back the group's answer.
     */
    var GROUP_CACHE_PREFIX = 'group:';
    var GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    /* Unanchored: the group payload names its source release by URL. */
    var GUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    var IMAGE_EXT = /\.(jpe?g|png|gif|webp)$/i;

    /* A file name, not a path: no separator, no drive letter, no `..`. */
    var NAME_PROBLEM = /[\\/:*?"<>|]|\.\./;

    var THUMB_SIZES = ['250', '500', '1200'];

    /*
     * The sizes the archive can answer for. `original` is whatever was
     * uploaded — often a PNG, often several megabytes — so it is labelled as
     * what it is rather than as "the largest".
     */
    var SIZES = [
        { key: '250', label: 'Small (250 px)', name: 'cover-250' },
        { key: '500', label: 'Medium (500 px)', name: 'cover-500' },
        { key: '1200', label: 'Large (1200 px)', name: 'cover-1200' },
        { key: 'original', label: 'Original (may be a large PNG)', name: 'cover-original' }
    ];

    /*
     * One file beside the album's own is what a player almost always uses, and
     * it changes nothing until someone presses Save cover art. 500 rather than
     * 250 because 250 reads small on a modern screen, and rather than the
     * original because a multi-megabyte upload is a surprise in an album
     * folder.
     */
    var DEFAULT_WHERE = { '250': 'off', '500': 'folder', '1200': 'off', original: 'off' };
    var DEFAULT_NAMES = { '250': 'cover-250', '500': 'cover-500', '1200': 'cover-1200', original: 'cover-original' };

    /*
     * The folder is the only place 0.9.0 writes a cover. `tag` and `both` were
     * sizes in the rc builds; a stored one of those is turned off below rather
     * than turned into a file.
     */
    var WHERE_VALUES = ['off', 'folder'];

    function sizeKeys() {
        return SIZES.map(function (size) { return size.key; });
    }

    function labelFor(key) {
        var found = SIZES.filter(function (size) { return size.key === key; })[0];
        return found ? found.label : key;
    }

    function defaultSetting() {
        var sizes = {};

        SIZES.forEach(function (size) {
            sizes[size.key] = { where: DEFAULT_WHERE[size.key], name: DEFAULT_NAMES[size.key] };
        });

        return { version: SETTING_VERSION, sizes: sizes };
    }

    /**
     * A file name as the setting may hold it, or '' when it is not one: a name
     * with a separator, a drive letter or `..` would put the image outside the
     * folder the window chose, and the folder is never typed into a name.
     */
    function cleanName(value) {
        var name = String(value === undefined || value === null ? '' : value).trim();

        if (!name || name.length > 120) return '';
        if (NAME_PROBLEM.test(name)) return '';
        if (name === '.' || name === '..') return '';

        return name;
    }

    /**
     * The setting as this build reads it. A missing or unreadable setting and a
     * setting from another version fall back to the defaults; an unknown
     * destination and a name that is not a file name each fall back one value at
     * a time, so one hand-edited entry cannot take the rest with it. A stored
     * map is the user's answer: a size it leaves out is off, and an empty map
     * means every size is off.
     */
    function normalizeSetting(value) {
        var stored = value;

        if (typeof stored === 'string') {
            try {
                stored = JSON.parse(stored);
            } catch (e) {
                stored = null;
            }
        }

        if (!stored || typeof stored !== 'object' || stored.version !== SETTING_VERSION
            || !stored.sizes || typeof stored.sizes !== 'object') {
            return defaultSetting();
        }

        var sizes = {};

        SIZES.forEach(function (size) {
            var entry = stored.sizes[size.key];

            // A stored map is the user's answer, so a size it leaves out is off
            // — an empty map means every size is off, not "use the defaults".
            if (!entry || typeof entry !== 'object') {
                sizes[size.key] = { where: 'off', name: DEFAULT_NAMES[size.key] };
                return;
            }

            // A destination this build no longer writes — `tag` or `both` from
            // an rc build — is off: turning it into a folder file would save
            // something the reader never asked for (0.9.0-rc25).
            sizes[size.key] = {
                where: WHERE_VALUES.indexOf(entry.where) === -1 ? 'off' : entry.where,
                name: cleanName(entry.name) || DEFAULT_NAMES[size.key]
            };
        });

        return { version: SETTING_VERSION, sizes: sizes };
    }

    function readCoverSetting() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) stored = app.getValue(SETTING_KEY, null);
        } catch (e) {
            stored = null;
        }

        return normalizeSetting(stored);
    }

    function writeCoverSetting(setting) {
        var clean = normalizeSetting(setting);

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(SETTING_KEY, JSON.stringify(clean));
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * The sizes the configuration page draws: every size the archive answers
     * for, with the destination and name the setting holds, and the default
     * each falls back to. The package writes this list into `config.html`, so
     * the page carries no list of its own.
     */
    function coverSizes() {
        var setting = readCoverSetting();

        return SIZES.map(function (size) {
            var entry = setting.sizes[size.key];

            return {
                key: size.key,
                label: size.label,
                name: entry.name,
                where: entry.where,
                defaultName: size.name,
                defaultWhere: DEFAULT_WHERE[size.key]
            };
        });
    }

    /* ------------------------------------------------------------------ *
     * The archive index
     * ------------------------------------------------------------------ */

    function makeError(message, code) {
        var error = new Error(message);
        error.mbzCode = code || '';
        return error;
    }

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

    /** The first MusicBrainz ID in a URL, or '' when there is none. */
    function guidFromUrl(url) {
        var match = GUID_IN_TEXT.exec(String(url || '').toLowerCase());

        return match ? match[0] : '';
    }

    function hostFetch() {
        return (typeof window !== 'undefined' && window.mbzFetch) || null;
    }

    function userAgent() {
        var fetch = hostFetch();
        return (fetch && fetch.userAgent) || 'LovesMBz ( https://github.com/djnizzi/Loves-MBz )';
    }

    function cacheGet(kind, id) {
        var fetch = hostFetch();
        return (fetch && typeof fetch.cacheGet === 'function') ? fetch.cacheGet(kind, id) : null;
    }

    function cacheSet(kind, id, value) {
        var fetch = hostFetch();
        if (fetch && typeof fetch.cacheSet === 'function') fetch.cacheSet(kind, id, value);
    }

    function requestOnce(url, timeoutMs) {
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            var finished = false;
            var timer = setTimeout(function () {
                if (finished) return;
                finished = true;
                try { xhr.abort(); } catch (e) {}
                reject(makeError(_('The Cover Art Archive did not answer in time.'), 'timeout'));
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
            xhr.setRequestHeader('User-Agent', userAgent());
            xhr.setRequestHeader('Accept', 'application/json');
            xhr.timeout = timeoutMs;

            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || finished) return;

                if (typeof window !== 'undefined' && window._cleanUpCalled) {
                    fail(_('Cancelled.'), 'cancelled');
                    return;
                }

                if (xhr.status === 200) {
                    finished = true;
                    stopTimer();
                    resolve(xhr.responseText);
                } else if (xhr.status === 404) {
                    fail(_('The Cover Art Archive has no artwork for this release.'), 'no-art');
                } else if (xhr.status === 503 || xhr.status === 429) {
                    fail(_('The Cover Art Archive is busy right now. Try again in a moment.'), 'busy');
                } else if (!xhr.status) {
                    fail(_('Could not reach coverartarchive.org.'), 'network');
                } else {
                    fail(_('The Cover Art Archive returned HTTP ') + xhr.status + '.', 'http');
                }
            };

            xhr.ontimeout = function () {
                fail(_('The Cover Art Archive did not answer in time.'), 'timeout');
            };
            xhr.onerror = function () {
                fail(_('Could not reach coverartarchive.org.'), 'network');
            };

            try {
                xhr.send();
            } catch (e) {
                fail(String(e && e.message ? e.message : e), 'network');
            }
        });
    }

    /** One archive request, in the lookup queue and at its spacing. */
    async function requestAsync(url) {
        var fetch = hostFetch();

        if (!fetch || typeof fetch.enqueueAsync !== 'function'
            || typeof fetch.awaitSlotAsync !== 'function') {
            throw makeError(_('The release lookup is not available, so the artwork cannot be read.'), 'no-queue');
        }

        return fetch.enqueueAsync(async function () {
            await fetch.awaitSlotAsync();

            var text = await requestOnce(url, 15000);

            try {
                return JSON.parse(text);
            } catch (e) {
                throw makeError(_('The Cover Art Archive returned a response that is not JSON.'), 'bad-response');
            }
        });
    }

    function thumbUrl(thumbnails, key) {
        if (!thumbnails) return '';

        // `small` and `large` are the deprecated aliases of 250 and 500.
        if (key === '250') return thumbnails['250'] || thumbnails.small || '';
        if (key === '500') return thumbnails['500'] || thumbnails.large || '';

        return thumbnails[key] || '';
    }

    /**
     * The index as the tab uses it: approved images only, because an image
     * still awaiting votes is not the cover the community accepted. The size
     * aliases are folded, so every caller sees `250`, `500` and `1200`.
     *
     * `kind` says which endpoint answered, and a release-group payload also
     * names the release the image was taken from (`payload.release`), so the
     * tab can say whose cover it is showing.
     */
    function parseIndex(payload, kind) {
        var raw = (payload && Array.isArray(payload.images)) ? payload.images : [];
        var images = [];

        raw.forEach(function (image) {
            if (!image || typeof image !== 'object' || image.approved === false) return;

            images.push({
                id: image.id || '',
                types: Array.isArray(image.types) ? image.types.slice() : [],
                front: image.front === true,
                back: image.back === true,
                comment: image.comment || '',
                image: image.image || '',
                thumbnails: {
                    '250': thumbUrl(image.thumbnails, '250'),
                    '500': thumbUrl(image.thumbnails, '500'),
                    '1200': thumbUrl(image.thumbnails, '1200')
                }
            });
        });

        var source = String((payload && payload.release) || '');

        return {
            images: images,
            count: images.length,
            kind: kind === 'group' ? 'group' : 'release',
            source: source,
            sourceId: guidFromUrl(source)
        };
    }

    /** The front image, or the first approved one when none is marked front. */
    function frontImage(index) {
        var images = (index && index.images) || [];

        for (var i = 0; i < images.length; i++) {
            if (images[i].front) return images[i];
        }

        return images[0] || null;
    }

    function describeIndex(index) {
        var image = frontImage(index);
        var count = (index && index.count) || 0;

        return {
            count: count,
            front: !!(image && image.front),
            hasImage: !!image,
            from: (index && index.kind === 'group') ? 'group' : 'release',
            source: (index && index.source) || '',
            sourceId: (index && index.sourceId) || ''
        };
    }

    /**
     * Whether the archive is worth asking, and which of its two endpoints is
     * asked first, read from the release lookup. `release` says whether the
     * release's own archive is asked; `group` is the release group that stands
     * in when it is not. `artwork: false` used to end the tab; now it borrows
     * the group's cover, since a group often carries the front a pressing never
     * got — with no group there is nothing left to ask, and the tab says so.
     * `front: false` is not a gate: it is a community choice that can lag the
     * archive, so a release with art is still asked.
     */
    function gateFor(release, groupId) {
        var group = normalizeReleaseId(groupId);
        var report = (release && release['cover-art-archive']) || null;

        if (!report) {
            return { ask: true, reason: 'unreported', count: 0, front: false, release: true, group: group };
        }

        if (report.artwork === false) {
            return {
                ask: !!group,
                reason: 'no-artwork',
                count: 0,
                front: false,
                release: false,
                group: group
            };
        }

        return {
            ask: true,
            reason: report.front === false ? 'no-front' : 'front',
            count: report.count || 0,
            front: report.front !== false,
            release: true,
            group: group
        };
    }

    /** The sizes to try, the requested one first, then each larger, then the original. */
    function sizeLadder(sizeKey) {
        if (sizeKey === 'original') return ['original'];

        var at = THUMB_SIZES.indexOf(sizeKey);
        if (at === -1) return ['original'];

        return THUMB_SIZES.slice(at).concat(['original']);
    }

    function urlForSize(image, key) {
        if (!image) return '';
        if (key === 'original') return image.image || '';

        return image.thumbnails ? (image.thumbnails[key] || '') : '';
    }

    /**
     * The URL for one size, stepping up when the archive does not list that
     * size. MusicBrainz documents a backlog in thumbnail derivation, so a size
     * the setting asks for may be absent or may 404: the next larger is used,
     * then the original, and the caller reports the size actually written.
     */
    function chooseImage(index, sizeKey) {
        var image = frontImage(index);
        if (!image) return null;

        var ladder = sizeLadder(sizeKey);

        for (var i = 0; i < ladder.length; i++) {
            var url = urlForSize(image, ladder[i]);
            if (url) {
                return {
                    url: url,
                    size: ladder[i],
                    requested: sizeKey,
                    stepped: ladder[i] !== sizeKey,
                    tried: ladder.slice(0, i + 1)
                };
            }
        }

        return null;
    }

    /* ------------------------------------------------------------------ *
     * What a size really is
     * ------------------------------------------------------------------ */

    /*
     * The archive has no field for an image's pixel size. It lists a `1200`
     * thumbnail for an image whose own file is 500 px wide, and that URL
     * answers with the 500 px picture — the very bytes the `500` thumbnail is;
     * an older index lists no `1200` at all, so the size steps up to an
     * original that is 500 px too. A size can only be told apart from one this
     * press already wrote by looking at the picture, and a few kilobytes of it
     * is enough: PNG says its size in IHDR, JPEG in the frame header.
     */
    var PROBE_BYTES = 16384;
    var PROBE_TIMEOUT_MS = 15000;

    function readUint16(bytes, at) {
        return (bytes[at] << 8) | bytes[at + 1];
    }

    function readUint32(bytes, at) {
        return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }

    /** The bytes of a request answer, or null for anything that is not bytes. */
    function toBytes(buffer) {
        if (!buffer) return null;

        try {
            if (typeof ArrayBuffer !== 'undefined' && buffer instanceof ArrayBuffer) {
                return new Uint8Array(buffer);
            }

            if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(buffer)) {
                return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
            }
        } catch (e) {
            return null;
        }

        return null;
    }

    /**
     * The pixel size an image's own header names, or `null` when the bytes do
     * not say — an image this build does not read, or too few bytes of it.
     *
     * PNG carries its size in IHDR; JPEG in the frame header, after the markers
     * a file may put before it (JFIF, EXIF, an ICC profile).
     */
    function imageDimensions(buffer) {
        var bytes = toBytes(buffer);

        if (!bytes || bytes.length < 24) return null;

        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
            return { width: readUint32(bytes, 16), height: readUint32(bytes, 20) };
        }

        if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;

        // 0xC4, 0xC8 and 0xCC share the frame header's range but are a
        // Huffman table and a restart interval, not a frame.
        var at = 2;

        while (at + 9 < bytes.length) {
            if (bytes[at] !== 0xFF) {
                at++;
                continue;
            }

            var marker = bytes[at + 1];

            if (marker === 0xFF) {
                at++;
                continue;
            }

            if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                at += 2;
                continue;
            }

            // The scan's own data starts here: there was no frame header.
            if (marker === 0xD9 || marker === 0xDA) return null;

            var length = readUint16(bytes, at + 2);
            if (length < 2) return null;

            if (marker >= 0xC0 && marker <= 0xCF
                && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
                return { width: readUint16(bytes, at + 7), height: readUint16(bytes, at + 5) };
            }

            at += 2 + length;
        }

        return null;
    }

    /** What a probe's bytes say: the picture's pixels, or zero when they say none. */
    function probedPicture(buffer) {
        var size = imageDimensions(buffer);

        return {
            width: (size && size.width) || 0,
            height: (size && size.height) || 0
        };
    }

    /**
     * The first kilobytes of an image, and the pixel size they name.
     *
     * A range request, because the archive answers one (`206`) and keeps the
     * header across its redirects to storage. Anything else — a server that
     * ignores the range, a host without `responseType`, a timeout — is `null`,
     * and the size is then written as it always was: a guess is worse than a
     * download, and a probe that cannot say must never stop a write.
     */
    function probeSizeAsync(url) {
        return new Promise(function (resolve) {
            var settled = false;
            var timer = null;
            var xhr = null;

            function finish(answer) {
                if (settled) return;
                settled = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }

                if (!answer) {
                    try { if (xhr) xhr.abort(); } catch (e) {}
                }

                resolve(answer);
            }

            try {
                xhr = new XMLHttpRequest();
                xhr.open('GET', url, true);
                xhr.responseType = 'arraybuffer';
                xhr.setRequestHeader('Range', 'bytes=0-' + (PROBE_BYTES - 1));
                xhr.onreadystatechange = function () {
                    if (!xhr || xhr.readyState !== 4) return;
                    if (xhr.status !== 200 && xhr.status !== 206) {
                        finish(null);
                        return;
                    }

                    finish(probedPicture(xhr.response));
                };
                xhr.onerror = function () { finish(null); };
                timer = setTimeout(function () { finish(null); }, PROBE_TIMEOUT_MS);
                xhr.send();
            } catch (e) {
                finish(null);
            }
        });
    }

    /*
     * One probe per URL per window.
     *
     * Two sizes of one press can name one picture, so a URL is asked about once
     * however many sizes reach it.
     */
    var probeAnswers = {};

    function probeCachedAsync(url) {
        if (!url) return Promise.resolve(null);

        if (!probeAnswers[url]) probeAnswers[url] = probeSizeAsync(url);

        return probeAnswers[url];
    }

    /**
     * The picture a size would write: the URL its ladder picks, and the size
     * and format that image really has. `null` when the archive will not say.
     */
    async function measureAsync(index, sizeKey) {
        var chosen = chooseImage(index, sizeKey);

        if (!chosen || !chosen.url) return null;

        var probed = await probeCachedAsync(chosen.url);

        if (!probed || !probed.width || !probed.height) return null;

        return {
            url: chosen.url,
            size: chosen.size,
            requested: sizeKey,
            width: probed.width,
            height: probed.height
        };
    }

    /**
     * Records the picture a size wrote, so a later size of the same press can
     * be told apart from it. Both halves record: a folder-only size never
     * reaches the end of the tag half.
     */
    function rememberPicture(pictures, picture, sizeKey, name) {
        if (!picture) return;

        pictures.push({
            size: sizeKey,
            width: picture.width,
            height: picture.height,
            name: name || ''
        });
    }

    /** The size this press already wrote whose picture is this one, or bigger. */
    function repeatedSize(picture, pictures) {
        for (var i = 0; i < pictures.length; i++) {
            if (pictures[i].width >= picture.width && pictures[i].height >= picture.height) {
                return pictures[i];
            }
        }

        return null;
    }

    /** The release group's own archive, asked once and cached under its key. */
    async function fetchGroupIndexAsync(groupId) {
        var id = normalizeReleaseId(groupId);

        if (!id) throw makeError(_('There is no MusicBrainz release group ID to read artwork for.'), 'missing-id');

        var remembered = cacheGet('covers', GROUP_CACHE_PREFIX + id);
        if (remembered) return remembered;

        var payload = await requestAsync(GROUP_ROOT + encodeURIComponent(id) + '/');
        var parsed = parseIndex(payload, 'group');

        cacheSet('covers', GROUP_CACHE_PREFIX + id, parsed);
        return parsed;
    }

    /**
     * The artwork for a release: its own archive, and the release group's when
     * the release has none to offer. An empty `releaseId` asks the group alone,
     * which is what `artwork: false` does — there is no point asking an archive
     * MusicBrainz has just said is empty.
     *
     * A group id in the cache is a group's answer, so a release is never handed
     * one under its own key: a later press asks the release first again.
     */
    async function fetchIndexAsync(releaseId, groupId) {
        var id = normalizeReleaseId(releaseId);
        var group = normalizeReleaseId(groupId);

        if (!id && !group) throw makeError(_('There is no MusicBrainz release ID to read artwork for.'), 'missing-id');

        if (!id) return fetchGroupIndexAsync(group);

        var remembered = cacheGet('covers', id);

        if (remembered) {
            if (remembered.count || !group) return remembered;

            return fetchGroupIndexAsync(group);
        }

        var parsed = null;

        try {
            var payload = await requestAsync(ARCHIVE_ROOT + encodeURIComponent(id) + '/');

            parsed = parseIndex(payload, 'release');
            cacheSet('covers', id, parsed);
        } catch (e) {
            // A release with no art of its own can still borrow the group's; a
            // busy or unreachable archive is that archive's answer, not a
            // reason to ask a second host.
            if (!group || (e && e.mbzCode !== 'no-art')) throw e;
        }

        if (parsed && parsed.count) return parsed;
        if (!group) return parsed;

        try {
            return await fetchGroupIndexAsync(group);
        } catch (e) {
            // The group has none either: say so once, about both, rather than
            // reporting the release's empty index as if the group was never
            // asked.
            if (e && e.mbzCode === 'no-art') {
                throw makeError(_('The Cover Art Archive has no artwork for this release or its release group.'), 'no-art');
            }

            throw e;
        }
    }

    /* ------------------------------------------------------------------ *
     * Files
     * ------------------------------------------------------------------ */

    function hostUtils() {
        try {
            if (typeof app !== 'undefined' && app.utils) return app.utils;
        } catch (e) {
            // no host in this context
        }

        return (typeof window !== 'undefined' && window.utils) || null;
    }

    /*
     * How long one image may take. 1200 is a few hundred kilobytes; the
     * original can be several megabytes, so it gets its own allowance.
     */
    var IMAGE_TIMEOUT_MS = 60000;
    var ORIGINAL_TIMEOUT_MS = 180000;

    function imageTimeoutMs(sizeKey) {
        return sizeKey === 'original' ? ORIGINAL_TIMEOUT_MS : IMAGE_TIMEOUT_MS;
    }

    /**
     * The host's own promise, or our refusal when it never settles.
     *
     * `getURLContentAsync` has no timeout of its own: a transfer that stopped
     * answering held the window on "Writing the cover art..." with the ring
     * turning and nothing written (0.9.0-rc15). The work is left running; only
     * the wait is bounded.
     */
    function boundedAsync(work, ms, message) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                reject(makeError(message, 'timeout'));
            }, ms);

            function finish(answer) {
                return function (value) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    answer(value);
                };
            }

            try {
                Promise.resolve(work).then(finish(resolve), finish(reject));
            } catch (e) {
                finish(reject)(e);
            }
        });
    }

    /**
     * One download into a named file: the window's preview, or the album
     * folder's own. The bytes never enter the dialog either way.
     */
    async function downloadIntoAsync(url, file, sizeKey) {
        var utils = hostUtils();

        if (!utils || !utils.web || typeof utils.web.getURLContentAsync !== 'function') {
            throw makeError(_('This MediaMonkey build cannot download artwork.'), 'no-download');
        }

        if (typeof window !== 'undefined' && window._cleanUpCalled) {
            throw makeError(_('Cancelled.'), 'cancelled');
        }

        await boundedAsync(utils.web.getURLContentAsync(url, {
            filePath: file,
            headers: { 'User-Agent': userAgent(), 'Accept': 'image/*' }
        }), imageTimeoutMs(sizeKey),
        _('The Cover Art Archive stopped sending the image, so nothing was written for this size.'));

        return file;
    }

    /*
     * The name the window's preview is downloaded under.
     *
     * `getTempFilePathAsync` names a temp file, not an image, and a name that
     * says nothing about what it holds is a file the page's `img` has to
     * sniff. So the temp file is named for the image its URL serves: one that
     * already carries that extension is left alone, one with another image's
     * extension has it replaced, so `.png` never sits over JPEG bytes, and one
     * with no image extension at all gets the extension appended.
     */
    function typedTempPath(temp, url) {
        var path = String(temp || '');
        if (!path) return path;

        var match = IMAGE_EXT.exec(String(url || '').split('?')[0]);
        var extension = match ? match[0].toLowerCase() : '.jpg';
        var current = IMAGE_EXT.exec(path);

        if (current && current[0].toLowerCase() === extension) return path;

        return (current ? path.slice(0, path.length - current[0].length) : path) + extension;
    }

    /** One download into a temp file, for the window's preview. */
    async function downloadAsync(url, sizeKey) {
        var utils = hostUtils();

        if (!utils || typeof utils.getTempFilePathAsync !== 'function') {
            throw makeError(_('This MediaMonkey build cannot download artwork.'), 'no-download');
        }

        var file = await utils.getTempFilePathAsync();
        if (!file) throw makeError(_('MediaMonkey could not give the artwork a temp file.'), 'no-temp-file');

        return downloadIntoAsync(url, typedTempPath(file, url), sizeKey);
    }

    function hostFilesystem() {
        try {
            if (typeof app !== 'undefined' && app.filesystem) return app.filesystem;
        } catch (e) {
            // no host in this context
        }

        return (typeof window !== 'undefined' && window.filesystem) || null;
    }

    /**
     * Removes the file a write is about to replace.
     *
     * The tab's overwrite tick is the only reason to delete: the file of that
     * name goes before the image is downloaded, so the name set for the size is
     * the file that ends up there, instead of a second file beside it
     * (0.9.0-rc13).
     *
     * @returns {Promise<{existed: boolean, removed: boolean}>} whether a file
     *          of that name was there, and whether it is gone now
     */
    async function removeFileAsync(path) {
        var fs = hostFilesystem();
        var answer = { existed: false, removed: false };

        if (!fs || !path) return answer;

        if (typeof fs.fileExistsAsync === 'function') {
            try {
                answer.existed = (await fs.fileExistsAsync(path)) === true;
            } catch (e) {
                answer.existed = false;
            }

            if (!answer.existed) return answer;
        }

        try {
            if (typeof fs.deleteFileAsync === 'function') {
                await fs.deleteFileAsync(path);
            } else if (typeof fs.deleteFile === 'function') {
                fs.deleteFile(path);
            } else {
                return answer;
            }

            answer.removed = true;
        } catch (e) {
            answer.removed = false;
        }

        return answer;
    }

    /** `cover.jpg` as `cover_2.jpg`: the next name beside a file that is kept. */
    function numberedName(name, copy) {
        var at = name.lastIndexOf('.');

        if (at > 0) return name.slice(0, at) + '_' + copy + name.slice(at);

        return name + '_' + copy;
    }

    /**
     * Where a folder size's file goes.
     *
     * The overwrite tick deletes the file of that name, so the name set for the
     * size is the file that ends up there; without it the file that is there is
     * kept and this one is written beside it, under the next free name. The
     * numbering is counted here rather than left to the host, which wrote
     * `folder_2.jpg` out of sight while the report named the file it was asked
     * for (0.9.0-rc13).
     *
     * @returns {Promise<{path: string, name: string, replaced: boolean}>}
     */
    async function freePathAsync(folder, name, overwrite) {
        var target = joinPath(folder, name);

        if (overwrite) {
            var cleared = await removeFileAsync(target);

            if (cleared.existed && !cleared.removed) {
                throw makeError(_('The file of that name in the album folder could not be replaced, so nothing was written. Close whatever is using it, or clear the replace tick to write beside it instead.'), 'file-locked');
            }

            return { path: target, name: name, replaced: cleared.existed && cleared.removed };
        }

        var fs = hostFilesystem();
        if (!fs || typeof fs.fileExistsAsync !== 'function') {
            return { path: target, name: name, replaced: false };
        }

        for (var copy = 1; copy <= 99; copy++) {
            var candidate = copy === 1 ? name : numberedName(name, copy);
            var path = joinPath(folder, candidate);
            var exists = false;

            try {
                exists = (await fs.fileExistsAsync(path)) === true;
            } catch (e) {
                exists = false;
            }

            if (!exists) return { path: path, name: candidate, replaced: false };
        }

        throw makeError(_('The album folder already holds ninety-nine files of that name, so nothing was written. Set another file name for this size, or tick replace.'), 'name-taken');
    }

    function folderOf(path) {
        var text = String(path === undefined || path === null ? '' : path);
        if (!text) return '';

        var at = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
        if (at <= 0) return '';

        return text.slice(0, at);
    }

    /**
     * The folders the selection's files sit in, most frequent first. A tie goes
     * to the folder the selection reaches first, so the proposal is stable and
     * never depends on map order. A track with no path on disk is ignored.
     */
    function proposeFolder(tracks) {
        var order = [];
        var counts = {};

        (tracks || []).forEach(function (track) {
            var path = typeof track === 'string' ? track : (track && track.path);
            var folder = folderOf(path);

            if (!folder) return;

            if (!(folder in counts)) {
                counts[folder] = 0;
                order.push(folder);
            }

            counts[folder]++;
        });

        var folders = order.map(function (folder) {
            return { path: folder, count: counts[folder] };
        });

        folders.sort(function (a, b) {
            if (b.count !== a.count) return b.count - a.count;
            return order.indexOf(a.path) - order.indexOf(b.path);
        });

        var total = folders.reduce(function (sum, folder) { return sum + folder.count; }, 0);

        return {
            folder: folders.length ? folders[0].path : '',
            count: folders.length ? folders[0].count : 0,
            total: total,
            folders: folders
        };
    }

    /** `name` as typed when it carries an extension, the image's own when not. */
    function fileNameFor(sizeKey, name, url) {
        var base = cleanName(name) || DEFAULT_NAMES[sizeKey] || DEFAULT_NAMES['500'];

        if (IMAGE_EXT.test(base)) return base;

        var extension = '.jpg';

        if (sizeKey === 'original') {
            var match = IMAGE_EXT.exec(String(url || '').split('?')[0]);
            if (match) extension = match[0].toLowerCase();
        }

        return base + extension;
    }

    function joinPath(folder, name) {
        var text = String(folder || '');
        if (!text) return name;

        var last = text.charAt(text.length - 1);

        if (last === '/' || last === '\\') return text + name;

        // Windows paths carry backslashes; the reference the other tracks get
        // has to be a path MediaMonkey can open.
        return text + (text.indexOf('\\') !== -1 ? '\\' : '/') + name;
    }

    /**
     * One size, into the album folder and nowhere else.
     *
     * The image is downloaded straight into the file the size names, so no
     * `Cover` is made, no track's cover list is touched and nothing is
     * committed. A `Cover` belongs to a track's list, and every way of getting
     * one for `saveToFileFolder` put those bytes in that track's tag
     * (0.9.0-rc12, rc14); the add → save → take-it-back-off sequence also
     * waited on the host round trip and stalled the second size of a press
     * (0.9.0-rc15).
     *
     * @returns {Promise<{name: string, file: string, replaced: boolean,
     *          size: string}|{refused: string, name: string}>} the file that is
     *          there now, or why this size was not written
     */
    async function saveFileAsync(index, sizeKey, choiceName, folder, overwrite, usedNames) {
        var image = frontImage(index);

        if (!image) throw makeError(_('The Cover Art Archive has no artwork for this release.'), 'no-art');

        var chosen = chooseImage(index, sizeKey);
        var name = fileNameFor(sizeKey, choiceName, (chosen && chosen.url) || image.image || '');

        // Two sizes resolving to one file name share a file: the first is
        // written and the second is refused, by name.
        if (usedNames[name]) return { refused: 'name-taken', name: name };

        usedNames[name] = sizeKey;

        var place = await freePathAsync(folder, name, overwrite);
        var ladder = sizeLadder(sizeKey);
        var lastError = null;

        for (var i = 0; i < ladder.length; i++) {
            var url = urlForSize(image, ladder[i]);
            if (!url) continue;

            try {
                await downloadIntoAsync(url, place.path, sizeKey);

                return {
                    name: place.name,
                    file: place.path,
                    url: url,
                    replaced: place.replaced,
                    size: ladder[i],
                    stepped: ladder[i] !== sizeKey
                };
            } catch (e) {
                lastError = e;

                // A thumbnail can 404 while the image exists, so that is a
                // step, not an error. Everything else is reported as it is.
                var code = e && e.mbzCode;

                if (code !== 'no-art' && code !== 'http') break;
            }
        }

        // A file left half written must not pass for one of the folder's own.
        await removeFileAsync(place.path);

        throw lastError || makeError(_('The Cover Art Archive has no artwork for this release.'), 'no-art');
    }

    /**
     * The artwork's one write path, beside `applySelectionAsync` rather than
     * inside it: one file per size in the album folder, with each failure
     * reported instead of ending the run.
     *
     * No track is touched and nothing is committed. 0.9.0 writes no tag at all
     * — MediaMonkey stores its own PNG whatever picture it is handed — so a
     * size that still asks for one is refused here rather than quietly turned
     * into a file the reader did not ask for.
     *
     * @param {{folder?: string, overwrite?: boolean, index: object}} plan  the
     *        loaded release's archive index, the folder the tab chose, and
     *        whether a file already in it is replaced rather than kept under
     *        another name
     * @param {Array<{size: string, where: string, name: string}>} choices
     *        the sizes this press writes, as the tab shows them
     * @returns {Promise<{choices: Array}>}
     */
    async function applyCoverAsync(plan, choices) {
        var index = plan && plan.index;
        // The tab's overwrite tick: the file of that name goes before the image,
        // instead of this one being written beside it.
        var overwrite = !!(plan && plan.overwrite);
        var folder = (plan && plan.folder) || '';
        var results = [];
        var usedNames = {};
        // What this press has written so far, and how big each picture is, so a
        // later size can be told apart from the one already on disk.
        var pictures = [];
        var wanted = (choices || []).length;

        for (var c = 0; c < wanted; c++) {
            var choice = choices[c] || {};
            var sizeKey = choice.size;
            var result = {
                size: sizeKey,
                where: 'folder',
                overwrite: overwrite,
                name: '',
                file: '',
                replaced: false,
                written: 0,
                refused: '',
                wroteSize: sizeKey
            };

            results.push(result);

            // Only the folder is offered in 0.9.0. A window left open across
            // the change can still hand over a tag row, and a tag row is not a
            // file in the album folder: it is refused, by name.
            if (choice.where === 'tag' || choice.where === 'both') {
                result.refused = 'no-tag-write';
                continue;
            }

            if (!folder) {
                result.refused = 'no-folder';
                continue;
            }

            // Two sizes of one press can be one picture: the archive's `1200`
            // thumbnail for a 500 px image is the 500 px file under another
            // name, and an index with no `1200` steps up to an original that is
            // 500 px too. Ask each size what it really is before doing any of
            // its work, and write nothing for a picture this press already
            // saved (0.9.0-rc17).
            var picture = null;

            if (wanted > 1) {
                picture = await measureAsync(index, sizeKey);

                var repeat = picture ? repeatedSize(picture, pictures) : null;

                if (repeat) {
                    result.refused = 'same-art';
                    result.duplicates = repeat.size;
                    result.duplicateName = repeat.name || '';
                    result.picture = picture.width + '\u00d7' + picture.height;
                    continue;
                }
            }

            try {
                var saved = await saveFileAsync(index, sizeKey, choice.name, folder, overwrite, usedNames);

                if (saved.refused) {
                    result.refused = saved.refused;
                    result.name = saved.name || '';
                    continue;
                }

                result.name = saved.name;
                result.file = saved.file;
                result.replaced = saved.replaced;
                result.wroteSize = saved.size;
                result.written = 1;

                rememberPicture(pictures, picture, sizeKey, result.name);
            } catch (e) {
                result.refused = (e && e.mbzCode) ? e.mbzCode : 'download';
                result.message = String(e && e.message ? e.message : e);
            }
        }

        return { choices: results };
    }

    window.mbzArt = {
        coverSizes: coverSizes,
        readCoverSetting: readCoverSetting,
        writeCoverSetting: writeCoverSetting,
        normalizeSetting: normalizeSetting,
        defaultSetting: defaultSetting,
        sizes: function () { return SIZES.map(function (size) { return size.key; }); },
        labelFor: labelFor,
        parseIndex: parseIndex,
        gateFor: gateFor,
        describeIndex: describeIndex,
        frontImage: frontImage,
        chooseImage: chooseImage,
        imageDimensions: imageDimensions,
        measureAsync: measureAsync,
        typedTempPath: typedTempPath,
        fileNameFor: fileNameFor,
        proposeFolder: proposeFolder,
        fetchIndexAsync: fetchIndexAsync,
        fetchGroupIndexAsync: fetchGroupIndexAsync,
        downloadAsync: downloadAsync,
        applyCoverAsync: applyCoverAsync
    };
})();
