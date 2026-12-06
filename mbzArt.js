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
 * Artwork is the add-on's second write path, beside `mbzApply`. It writes no
 * native field and no extended tag: only cover lists, through MediaMonkey's own
 * cover API, and it never touches `Albums` or `Artists` — a selection outside
 * the library gets its art in its own files and nowhere else.
 *
 * The setting is a destination and a file name per size, stored as JSON text
 * because MediaMonkey's `getValue` hands back only scalars. The parsed archive
 * index joins the shared release cache; image bytes never do — a size is
 * downloaded into a temp file, used for the write and deleted when the window
 * closes.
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
     * One image in the tag is what a player almost always needs, and it changes
     * nothing until someone presses Save cover art. 500 rather than 250 because
     * 250 reads small on a modern screen, and rather than the original because
     * a 4 MB PNG inside every file is a surprise.
     */
    var DEFAULT_WHERE = { '250': 'off', '500': 'tag', '1200': 'off', original: 'off' };
    var DEFAULT_NAMES = { '250': 'cover-250', '500': 'cover-500', '1200': 'cover-1200', original: 'cover-original' };

    var WHERE_VALUES = ['off', 'tag', 'folder', 'both'];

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
     * The setting as this build reads it. A missing or unreadable setting, a
     * setting from another version, an unknown destination and a name that is
     * not a file name each fall back one value at a time, so one hand-edited
     * entry cannot take the rest with it. A stored map is the user's answer: a
     * size it leaves out is off, and an empty map means every size is off.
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

            sizes[size.key] = {
                where: WHERE_VALUES.indexOf(entry.where) === -1 ? DEFAULT_WHERE[size.key] : entry.where,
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

    /**
     * The format a picture's own first bytes name, or '' when they say none.
     *
     * The name a file was written under says nothing about what it holds: the
     * archive can answer a PNG for a URL that ends `.jpg`, and a report that
     * read the extension called it an image/jpeg (0.9.0-rc24).
     */
    function imageFormat(buffer) {
        var bytes = toBytes(buffer);

        if (!bytes || bytes.length < 12) return '';

        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
            return 'image/png';
        }

        if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg';

        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';

        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            return 'image/webp';
        }

        return '';
    }

    /** What a probe's bytes say: the pixels, and the format the file carries. */
    function probedPicture(buffer) {
        var size = imageDimensions(buffer);

        return {
            width: (size && size.width) || 0,
            height: (size && size.height) || 0,
            type: imageFormat(buffer)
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
     * The write reads the format the host is given from the same few kilobytes
     * it already fetches to learn the picture's pixels, so a size is asked
     * about once however many times its image is wanted (0.9.0-rc24).
     */
    var probeAnswers = {};

    function probeCachedAsync(url) {
        if (!url) return Promise.resolve(null);

        if (!probeAnswers[url]) probeAnswers[url] = probeSizeAsync(url);

        return probeAnswers[url];
    }

    /** The format the image at a URL carries, or '' when nothing will say. */
    async function probedTypeAsync(url) {
        try {
            var probed = await probeCachedAsync(url);

            return (probed && probed.type) || '';
        } catch (e) {
            return '';
        }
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
            height: probed.height,
            type: probed.type || ''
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

    /*
     * What MediaMonkey really holds.
     *
     * The tag's picture is written by the host, not by this module: the image
     * goes in through `addCoverAsync`, the host puts it in its own store, and
     * the commit writes that store into the tag. Nothing promises the bytes in
     * the tag are the bytes of the file the size downloaded, and a report that
     * assumed they were could not tell a host that keeps an image from a host
     * that re-encodes it (0.9.0-rc18). So a press measures both: the file it
     * handed over, and the picture the host says it stored.
     */

    /** A picture's size in bytes from whatever shape the host names it, or 0. */
    function bytesOf(value) {
        if (typeof value === 'number' && isFinite(value) && value > 0) return Math.round(value);

        if (typeof value === 'string' && value) {
            var text = value.replace(',', '.');
            var withUnit = /(\d+(?:\.\d+)?)\s*([km])?b/i.exec(text);
            var bare = withUnit || /(\d+(?:\.\d+)?)/.exec(text);

            if (!bare) return 0;

            var number = parseFloat(bare[1]);
            if (isNaN(number) || number <= 0) return 0;

            var unit = (withUnit && withUnit[2] ? withUnit[2] : '').toLowerCase();

            return Math.round(number * (unit === 'm' ? 1048576 : unit === 'k' ? 1024 : 1));
        }

        if (value && typeof value === 'object') {
            var keys = ['size', 'bytes', 'byteSize', 'byteLength', 'fileSize', 'length'];

            for (var i = 0; i < keys.length; i++) {
                if (value[keys[i]] === undefined) continue;

                var found = bytesOf(value[keys[i]]);
                if (found) return found;
            }
        }

        return 0;
    }

    /** A file's size in bytes, or 0 when the host will not say. */
    async function fileBytesAsync(path) {
        var fs = hostFilesystem();

        if (!fs || !path || typeof fs.getFileSizeAsync !== 'function') return 0;

        try {
            return bytesOf(await fs.getFileSizeAsync(path));
        } catch (e) {
            return 0;
        }
    }

    /**
     * One cover as the host describes it: the format its store names, and the
     * size of the picture it holds. `getSizeInfoAsync` is undocumented, so the
     * answer is read defensively and a host that will not say is 0 — a
     * measurement must never fail a write.
     */
    async function coverFactsAsync(cover) {
        var facts = {
            type: String((cover && cover.pictureType) || ''),
            bytes: 0
        };

        if (!cover) return facts;

        try {
            if (typeof cover.getSizeInfoAsync === 'function') {
                facts.bytes = bytesOf(await cover.getSizeInfoAsync());
            }

            if (!facts.bytes && typeof cover.getInfoAsync === 'function') {
                facts.bytes = bytesOf(await cover.getInfoAsync());
            }
        } catch (e) {
            facts.bytes = 0;
        }

        return facts;
    }

    /**
     * What the host says about the cover it has just added, before any commit:
     * the picture's format and size, and where it says the picture sits.
     *
     * A host that stores its own image can change it at either call — the add
     * that hands the file over, or the commit that writes the tag — and only
     * the add's own answer, read before the commit, can say which
     * (0.9.0-rc24).
     */
    async function coverAddedFactsAsync(cover) {
        var facts = await coverFactsAsync(cover);
        var storage = null;
        var path = '';

        try {
            if (typeof cover.coverStorage === 'number') storage = cover.coverStorage;
        } catch (e) {
            storage = null;
        }

        try {
            path = String(cover.picturePath || '');
        } catch (e) {
            path = '';
        }

        return { type: facts.type, bytes: facts.bytes, storage: storage, path: path };
    }

    /**
     * One download into a named file: a temp file, or the album folder's own.
     * The bytes never enter the dialog either way.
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
     * The name the host is given the picture under.
     *
     * `getTempFilePathAsync` names a temp file, not an image, and MediaMonkey
     * writes the tag's picture from the file it is handed: a 55.8 kB JPEG given
     * to it under a name that says nothing came back as a 293 kB PNG inside the
     * tag (0.9.0-rc18). So the file the tag half is given is named for the
     * image its URL serves; the bytes are still the download's own.
     *
     * A temp name that already carries that extension is left alone; one with
     * another image's extension has it replaced, so `.png` never sits over JPEG
     * bytes; one with no image extension at all gets the extension appended.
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

    /** One download into a temp file, for the tag half and the preview. */
    async function downloadAsync(url, sizeKey) {
        var utils = hostUtils();

        if (!utils || typeof utils.getTempFilePathAsync !== 'function') {
            throw makeError(_('This MediaMonkey build cannot download artwork.'), 'no-download');
        }

        var file = await utils.getTempFilePathAsync();
        if (!file) throw makeError(_('MediaMonkey could not give the artwork a temp file.'), 'no-temp-file');

        // The tag's copy is written from this file, so it carries the image's
        // own name before the host ever sees it (0.9.0-rc19).
        return downloadIntoAsync(url, typedTempPath(file, url), sizeKey);
    }

    /**
     * Downloads the size asked for, stepping up when that file is not there.
     * Only a missing file steps up: an unreachable host is the caller's answer,
     * not a reason to try three more URLs.
     */
    async function downloadSizeAsync(index, sizeKey) {
        var image = frontImage(index);
        if (!image) throw makeError(_('The Cover Art Archive has no artwork for this release.'), 'no-art');

        var ladder = sizeLadder(sizeKey);
        var tried = [];
        var lastError = null;

        for (var i = 0; i < ladder.length; i++) {
            var url = urlForSize(image, ladder[i]);
            if (!url) continue;

            try {
                var file = await downloadAsync(url, ladder[i]);

                return {
                    file: file,
                    url: url,
                    size: ladder[i],
                    requested: sizeKey,
                    stepped: ladder[i] !== sizeKey,
                    tried: tried.concat(ladder[i])
                };
            } catch (e) {
                lastError = e;
                var code = e && e.mbzCode;

                // A thumbnail can 404 while the image exists, so that is a
                // step, not a failure. Everything else is reported as it is.
                if (code !== 'no-art' && code !== 'http') throw e;

                tried.push(ladder[i]);
            }
        }

        throw lastError || makeError(_('The Cover Art Archive has no artwork for this release.'), 'no-art');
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

    function canStoreImages(path) {
        var utils = hostUtils();
        if (!utils || typeof utils.canFileStoreImages !== 'function') return true;

        try {
            return utils.canFileStoreImages(path) !== false;
        } catch (e) {
            return true;
        }
    }

    /** MediaMonkey's own front-cover mark, whichever shape the host reports. */
    function isFrontCover(cover) {
        if (!cover) return false;
        if (cover.isFront === true) return true;
        if (typeof cover.coverType === 'string') return cover.coverType.toLowerCase() === 'front';

        return cover.coverType === 0;
    }

    /**
     * The host's cover list for a track, as the object it hands back.
     *
     * The object is kept rather than flattened, because a cover is taken off a
     * track through it: `loadCoverListAsync` answers with a `CoverList`, whose
     * `removeAsync` drops an artwork record, and a copy of it would drop
     * nothing (0.9.0-rc20).
     */
    async function coverListAsync(track) {
        if (!track || typeof track.loadCoverListAsync !== 'function') return null;

        try {
            return await track.loadCoverListAsync();
        } catch (e) {
            return null;
        }
    }

    /**
     * The covers a list holds, in whatever shape the host hands it back.
     *
     * `loadCoverListAsync` answers with a `CoverList`, not an array: read as
     * one it has a length and indexes, and nothing else. An array-only read saw
     * no covers at all, so a track whose front cover was already there was
     * written to again, and a press reported whichever cover the list happened
     * to put first — which is how a JPEG could be written and still be called
     * a PNG (0.9.0-rc20).
     */
    function listCovers(list) {
        if (!list) return [];
        if (Array.isArray(list)) return list.slice();

        function read() {
            var covers = [];
            var length = 0;

            try {
                length = Number(list.length) || 0;
            } catch (e) {
                length = 0;
            }

            for (var i = 0; i < length; i++) {
                var cover = null;

                try {
                    cover = (typeof list.getValue === 'function') ? list.getValue(i) : list[i];
                } catch (e) {
                    cover = null;
                }

                if (cover) covers.push(cover);
            }

            return covers;
        }

        // The host reads a list under its own lock; a list that will not lock
        // is still read, because a cover list is never worth a failure.
        if (typeof list.locked === 'function') {
            var held = null;

            try {
                list.locked(function () { held = read(); });
            } catch (e) {
                held = null;
            }

            if (held) return held;
        }

        try {
            return read();
        } catch (e) {
            return [];
        }
    }

    async function coversOfAsync(track) {
        return listCovers(await coverListAsync(track));
    }

    /** What tells one cover on a track from another, when the host says. */
    function coverKey(cover) {
        if (!cover) return '';

        try {
            if (cover.persistentID) return 'p' + cover.persistentID;
            if (cover.pictureDataHash) return 'h' + cover.pictureDataHash;
            if (typeof cover.id === 'number' && cover.id > 0) return 'i' + cover.id;
        } catch (e) {
            return '';
        }

        return '';
    }

    /**
     * The cover this press added, out of the covers a list holds now: a front
     * cover that was not there before the add, else the host's own handle for
     * the new picture, else the first front cover.
     *
     * Measuring the first one measured whatever the track held — so a press
     * that had just written a JPEG could go on reporting the PNG beside it.
     */
    function addedFrom(before, after, added) {
        var had = before || [];
        var known = {};

        had.forEach(function (cover) {
            var key = coverKey(cover);
            if (key) known[key] = true;
        });

        var fresh = (after || []).filter(function (cover) {
            if (!isFrontCover(cover)) return false;
            if (had.indexOf(cover) !== -1) return false;

            var key = coverKey(cover);

            return !key || !known[key];
        });

        return fresh[0] || added || (after || []).filter(isFrontCover)[0] || null;
    }

    /**
     * Whether a cover's picture is in the track's tag, rather than a file the
     * tag only points at. A cover that is still a file says so by its storage
     * or by the path it names (0.9.0-rc23).
     */
    function pictureInTag(cover) {
        if (!cover) return false;

        var path = '';

        try {
            path = String(cover.picturePath || '');
        } catch (e) {
            path = '';
        }

        return cover.coverStorage === 0 && !path;
    }

    /**
     * Whether two covers are the same artwork: the object itself, or the key
     * the host names it by when the list hands back another object for it.
     */
    function sameCover(a, b) {
        if (!a || !b) return false;
        if (a === b) return true;

        var keyA = coverKey(a);
        var keyB = coverKey(b);

        return !!keyA && !!keyB && keyA === keyB;
    }

    /**
     * The cover this press added, and every front cover the track holds now.
     *
     * The count is what tells a report that measured the wrong picture from
     * one whose host really stored another format: two front covers mean the
     * old picture never went (0.9.0-rc22).
     */
    async function addedCoverInfoAsync(track, before, added) {
        var after = await coversOfAsync(track);

        return {
            cover: addedFrom(before, after, added),
            frontCovers: after.filter(isFrontCover)
        };
    }

    /** The cover this press added, as the track's list holds it now. */
    async function addedCoverAsync(track, before, added) {
        return (await addedCoverInfoAsync(track, before, added)).cover;
    }

    /**
     * Takes the front covers a track already had off it, once the new one is
     * on.
     *
     * The replace tick means replace, not add a second: leaving the old picture
     * in place left the track with two front covers, the old one still in the
     * tag and still the first the list reports (0.9.0-rc20). The new picture is
     * added first, so a track always has a cover even when the old one will not
     * go.
     */
    async function removeFrontCoversAsync(list, covers) {
        var removed = 0;

        for (var i = 0; i < (covers || []).length; i++) {
            if (!isFrontCover(covers[i])) continue;

            try {
                var answer;

                if (list && typeof list.removeAsync === 'function') {
                    answer = await list.removeAsync(covers[i]);
                } else if (list && typeof list.remove === 'function') {
                    answer = list.remove(covers[i]);
                } else {
                    continue;
                }

                // `0` is the list saying it did not hold that cover.
                if (answer !== 0) removed++;
            } catch (e) {
                // A cover that will not go stays: the new picture is already
                // on, and the report says what the host stored.
            }
        }

        return removed;
    }

    /** The picture type a file name names, or '' when it names none. */
    function typeOfPath(path) {
        var match = IMAGE_EXT.exec(String(path || '').split('?')[0]);

        if (!match) return '';

        var name = match[0].slice(1).toLowerCase();

        if (name === 'jpg') name = 'jpeg';
        if (name === 'tif') name = 'tiff';

        return 'image/' + name;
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
                // step, not a failure. Everything else is reported as it is.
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
     * inside it. One download per size, however many tracks are written; then
     * per track, per size, with each failure reported instead of ending the
     * run.
     *
     * @param {{tracks: Array, folder?: string, replace?: boolean,
     *   overwrite?: boolean, index: object, preloaded?: Object}} plan  the
     *        loaded release's archive index, any size the window already
     *        downloaded for its preview, and whether a file already in the
     *        folder is replaced rather than kept under another name
     * @param {Array<{size: string, where: string, name: string}>} choices
     *        the sizes this press writes, as the tab shows them
     * @returns {Promise<{tracks: number, choices: Array, tempFiles: Array}>}
     */
    async function applyCoverAsync(plan, choices) {
        var tracks = (plan && plan.tracks) || [];
        var index = plan && plan.index;
        var replace = !!(plan && plan.replace);
        // The tab's overwrite tick: the file of that name goes before the image,
        // instead of this one being written beside it.
        var overwrite = !!(plan && plan.overwrite);
        var folder = (plan && plan.folder) || '';
        var results = [];
        var tempFiles = [];
        // The preview is not a second download: a size the window fetched for
        // it is the file this write uses.
        var downloads = (plan && plan.preloaded) || {};
        var usedNames = {};
        // What this press has written so far, and how big each picture is, so a
        // later size can be told apart from the one already on disk.
        var pictures = [];
        var wanted = (choices || []).length;

        for (var c = 0; c < wanted; c++) {
            var choice = choices[c] || {};
            var sizeKey = choice.size;
            // `both` writes the same downloaded bytes twice: into the tag on
            // every track and into one file in the album folder.
            var where = (choice.where === 'folder' || choice.where === 'both')
                ? choice.where
                : 'tag';
            var wantsTag = where !== 'folder';
            var wantsFile = where !== 'tag';
            var result = {
                size: sizeKey,
                where: where,
                overwrite: wantsFile && overwrite,
                name: '',
                file: '',
                replaced: false,
                stored: null,
                replacedCovers: 0,
                written: 0,
                kept: 0,
                skipped: 0,
                skippedFormat: 0,
                failed: [],
                refused: '',
                wroteSize: sizeKey
            };

            results.push(result);

            if (wantsFile && !folder) {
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
                var saved = null;

                // The folder half first: a file, and nothing else.
                if (wantsFile) {
                    saved = await saveFileAsync(index, sizeKey, choice.name, folder, overwrite, usedNames);

                    if (saved.refused) {
                        result.refused = saved.refused;
                        result.name = saved.name || '';
                        continue;
                    }

                    result.name = saved.name;
                    result.file = saved.file;
                    result.replaced = saved.replaced;
                    result.wroteSize = saved.size;

                    // A size for the folder only is a file and nothing else: no
                    // track's cover list is touched and nothing is committed, so
                    // its tags are left exactly as they were.
                    if (!wantsTag) {
                        result.written = 1;
                        rememberPicture(pictures, picture, sizeKey, result.name);
                        continue;
                    }
                }

                // The tag half: one download for the whole selection, the
                // window's preview file when it already fetched that size, and
                // the file the folder half just wrote when the size has one.
                var coverFile = saved ? saved.file : '';
                var coverUrl = saved ? (saved.url || '') : '';

                if (!coverFile) {
                    var downloaded = downloads[sizeKey];

                    if (!downloaded) {
                        downloaded = await downloadSizeAsync(index, sizeKey);
                        downloads[sizeKey] = downloaded;
                        tempFiles.push(downloaded.file);
                    }

                    coverFile = downloaded.file;
                    coverUrl = downloaded.url || '';
                    result.wroteSize = downloaded.size;
                }

                result.file = coverFile;

                // What the host was given, and — once — what it stored: the
                // report says the two beside each other instead of assuming a
                // tag copy is the file that was downloaded. The format is the
                // image's own, read from its first bytes, because the name a
                // file was written under proves nothing (0.9.0-rc24).
                var givenBytes = await fileBytesAsync(coverFile);
                var givenType = (await probedTypeAsync(coverUrl)) || typeOfPath(coverFile);
                var measured = false;

                for (var step = 0; step < tracks.length; step++) {
                    var track = tracks[step];
                    var path = (track && track.path) || '';

                    try {
                        var list = await coverListAsync(track);
                        var present = listCovers(list);

                        if (!replace && present.some(isFrontCover)) {
                            result.kept++;
                            continue;
                        }

                        // A format that cannot hold an image keeps the folder
                        // half of a `both` size: the bytes are a file either way.
                        if (!canStoreImages(path)) {
                            result.skippedFormat++;

                            if (!wantsFile) {
                                result.skipped++;
                                continue;
                            }

                            result.written++;
                            continue;
                        }

                        if (typeof track.addCoverAsync !== 'function') {
                            throw makeError(_('This track cannot take a cover.'), 'no-cover');
                        }

                        var beforeBytes = measured ? 0 : await fileBytesAsync(path);
                        var cover = await track.addCoverAsync(coverFile);
                        // What the add alone answered, before any commit: it is
                        // what tells a host that re-encodes when it adds the
                        // picture from one that does it at the commit
                        // (0.9.0-rc24).
                        var added = await coverAddedFactsAsync(cover);
                        var movedIntoTag = false;

                        // The tick replaces: the front cover that was there goes
                        // once the new one is on, so the tag holds one picture
                        // and the report is about that picture. The list read
                        // before the add is not the list that holds the new
                        // cover, and a cover taken off through it answered `0`
                        // and stayed, so the track's list is read again here
                        // (0.9.0-rc22).
                        if (replace) {
                            var nowList = await coverListAsync(track);
                            var now = listCovers(nowList);
                            var mine = addedFrom(present, now, cover);

                            if (mine) {
                                var extras = now.filter(function (held) {
                                    return isFrontCover(held) && !sameCover(held, mine);
                                });

                                if (extras.length) {
                                    var gone = await removeFrontCoversAsync(nowList, extras);

                                    if (gone) result.replacedCovers++;
                                }
                            }
                        }

                        if (typeof track.commitAsync === 'function') await track.commitAsync();

                        // The commit is what MediaMonkey's own artwork add asks
                        // for: the track's properties are saved, and the picture
                        // goes into the tag when the user's artwork setting says
                        // so. The explicit move into the tag is a different call,
                        // and on this host it answered a 55.8 kB JPEG with its
                        // own 293.0 kB PNG while the same JPEG added through
                        // MediaMonkey's own Artwork tab stayed a JPEG
                        // (0.9.0-rc23). So the commit comes first, and the move
                        // is only taken when the commit left the picture a file
                        // the tag points at.
                        var placed = await addedCoverInfoAsync(track, present, cover);

                        if (!pictureInTag(placed.cover) && cover && typeof cover.move2TagAsync === 'function') {
                            await cover.move2TagAsync();
                            movedIntoTag = true;

                            if (typeof track.commitAsync === 'function') await track.commitAsync();
                        }

                        if (!measured) {
                            measured = true;

                            var info = await addedCoverInfoAsync(track, present, cover);
                            var facts = await coverFactsAsync(info.cover);
                            var afterBytes = await fileBytesAsync(path);

                            result.stored = {
                                givenBytes: givenBytes,
                                givenType: givenType,
                                addedType: added.type,
                                addedBytes: added.bytes,
                                addedStorage: added.storage,
                                tagBytes: facts.bytes,
                                tagType: facts.type,
                                frontCovers: info.frontCovers.length,
                                movedIntoTag: movedIntoTag,
                                grown: (beforeBytes && afterBytes > beforeBytes) ? afterBytes - beforeBytes : 0
                            };
                        }

                        result.written++;
                    } catch (e) {
                        result.failed.push({
                            path: path,
                            message: String(e && e.message ? e.message : e)
                        });
                    }
                }

                // Only a size that really wrote something can be repeated: a
                // press whose tracks all kept their own cover wrote nothing to
                // hand a later size.
                if (result.written) rememberPicture(pictures, picture, sizeKey, result.name);
            } catch (e) {
                result.refused = (e && e.mbzCode) ? e.mbzCode : 'download';
                result.message = String(e && e.message ? e.message : e);
            }
        }

        return {
            tracks: tracks.length,
            choices: results,
            tempFiles: tempFiles
        };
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
        imageFormat: imageFormat,
        typedTempPath: typedTempPath,
        typeOfPath: typeOfPath,
        listCovers: listCovers,
        bytesOf: bytesOf,
        sizeLadder: sizeLadder,
        fileNameFor: fileNameFor,
        proposeFolder: proposeFolder,
        fetchIndexAsync: fetchIndexAsync,
        fetchGroupIndexAsync: fetchGroupIndexAsync,
        downloadAsync: downloadAsync,
        downloadSizeAsync: downloadSizeAsync,
        applyCoverAsync: applyCoverAsync
    };
})();
