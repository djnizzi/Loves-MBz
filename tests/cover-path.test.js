'use strict';

/*
 * Regression guard for the artwork path (0.9.0).
 *
 * Artwork is the add-on's second write path: `mbzArt.applyCoverAsync` writes
 * cover lists through MediaMonkey's own cover API, and nothing else may write
 * them. Tags and native fields stay with `mbzApply.applySelectionAsync`, so
 * this test also pins the split: no cover call on the tag path, no tag write on
 * the artwork path, and never an album or artist row from either side of the
 * artwork.
 *
 * Run: node tests/cover-path.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function stripComments(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

global.window = {};
global._ = (value) => value;

require(path.join(root, 'mbzArt.js'));
require(path.join(root, 'mbzFetch.js'));

const art = global.window.mbzArt;
const mbzFetch = global.window.mbzFetch;
const artCode = stripComments(read('mbzArt.js'));
const applyCode = stripComments(read('mbzApply.js'));

/* -------------------------------------------------------------------------- *
 * Source shape
 * -------------------------------------------------------------------------- */

for (const name of ['coverSizes', 'readCoverSetting', 'writeCoverSetting', 'parseIndex',
    'chooseImage', 'proposeFolder', 'fileNameFor', 'applyCoverAsync', 'fetchIndexAsync',
    'fetchGroupIndexAsync']) {
    assert.strictEqual(typeof art[name], 'function', name + ' must be exported');
}

// The split: the tag engine knows nothing about covers, and the artwork engine
// knows nothing about tags or native fields.
assert.doesNotMatch(applyCode, /coverartarchive|addCoverAsync|loadCoverListAsync|move2TagAsync/,
    'mbzApply must not touch cover art');
assert.doesNotMatch(artCode, /setExtendedTagsAsync|ExtendedTags/,
    'mbzArt must not write extended tags');
assert.doesNotMatch(artCode, /commitAsync[\s\S]*?addCoverAsync/,
    'the artwork path must add a cover before committing the track');

// Library rows belong to mbzMbgid, and a track's own cover list is the only
// record artwork writes. `applyCovers2AlbumAsync` would put one track's list
// over the whole album.
assert.doesNotMatch(artCode, /applyCovers2AlbumAsync|setAlbumGuidAsync|setArtistGuidAsync/,
    'artwork must never write a library row');
assert.doesNotMatch(artCode, /\bAlbums\b|\bArtists\b/,
    'artwork must not name a library table');
assert.doesNotMatch(artCode, /UPDATE\s+|INSERT\s+INTO/i,
    'artwork must not write SQL');

// The queue and spacing are shared: the archive is a second host, not a second
// way of asking.
assert.strictEqual(typeof mbzFetch.enqueueAsync, 'function', 'the queue must be exported');
assert.strictEqual(typeof mbzFetch.awaitSlotAsync, 'function', 'the spacing must be exported');
assert.match(mbzFetch.userAgent, /LovesMBz/, 'the User-Agent must be exported');
assert.match(artCode, /fetch\.enqueueAsync\(/, 'the archive request must join the queue');
assert.match(artCode, /var overwrite = !!\(plan && plan\.overwrite\)/,
    'and only replaces a file of that name when the tab was told to');

// A folder size is a download into the album folder, never a cover on a track:
// `saveToFileFolder` needs a `Cover`, a `Cover` belongs to a track's list, and
// every way of getting one for it wrote the image into that track's tag
// (0.9.0-rc12, rc14). The add → save → take-it-back-off sequence also stalled
// the second size of a press, leaving the window on "Writing the cover art..."
// with the 1200 unwritten (0.9.0-rc15).
assert.doesNotMatch(artCode, /saveToFileFolder/,
    'a folder size never borrows the host cover API');
assert.doesNotMatch(artCode, /dropCoverAsync|cover-stuck/,
    'and no cover is added only to be taken back off');
assert.match(artCode, /async function saveFileAsync[\s\S]{0,2400}?downloadIntoAsync\(url, place\.path, sizeKey\)/,
    'the image is downloaded straight into the file the size names');
assert.match(artCode, /if \(!wantsTag\) \{\s*result\.written = 1;\s*rememberPicture\(pictures, picture, sizeKey, result\.name\);\s*continue;/,
    'a folder-only size touches no track and commits nothing');

// `checkExistence` false did not replace either: the host still wrote
// `folder_2.jpg` beside `folder.jpg` (0.9.0-rc13). The file of that name goes
// before the download when the tick says replace, and a file that is kept is
// counted here, so the report names what is really on disk.
assert.match(artCode, /async function removeFileAsync\(path\)[\s\S]{0,1200}?fs\.deleteFileAsync\(path\)/,
    'the file a save would replace is deleted first');
assert.match(artCode, /var cleared = await removeFileAsync\(target\)/,
    'and it is the album folder path for that size, never a track');
assert.match(artCode, /if \(cleared\.existed && !cleared\.removed\)[\s\S]{0,300}?file-locked/,
    'a file that will not go is refused, not written beside');
assert.match(artCode, /if \(at > 0\) return name\.slice\(0, at\) \+ '_' \+ copy/,
    'a file that is kept leaves the new one as `name_2`');
assert.match(artCode, /result\.name = saved\.name/,
    'and the report names the file that is on disk');

// A download that stops answering must not leave the ring turning for ever.
assert.match(artCode, /function boundedAsync\(work, ms, message\)/,
    'the host download is bounded');
assert.match(artCode, /boundedAsync\(utils\.web\.getURLContentAsync\(url, \{/,
    'a stalled image is a sentence in the status line, not a spinner');
assert.match(artCode, /fetch\.awaitSlotAsync\(/, 'the archive request must take a slot');

// Two sizes of one press can be one picture: the archive lists a `1200` for an
// image that is 500 px wide and answers that URL with the 500 px bytes, and an
// older index lists no `1200` at all, so the size steps up to a small original.
// The only field that says so is the picture's own header, read with a range
// request before the size's work (0.9.0-rc17).
assert.strictEqual(typeof art.imageDimensions, 'function', 'the picture\'s own header is read');
assert.match(artCode, /setRequestHeader\('Range', 'bytes=0-'/,
    'and only its first kilobytes are asked for');
assert.match(artCode, /var repeat = picture \? repeatedSize\(picture, pictures\) : null/,
    'a size is compared with the pictures this press already saved');
assert.match(artCode, /result\.refused = 'same-art'/, 'and the repeat is refused, not written');
assert.match(artCode, /function rememberPicture\(pictures, picture, sizeKey, name\)/,
    'each half records the picture it wrote');
assert.match(artCode, /if \(!wantsTag\) \{\s*result\.written = 1;\s*rememberPicture\(pictures, picture, sizeKey, result\.name\);/,
    'the folder-only half included, which never reaches the end of the tag half');
assert.match(artCode, /if \(result\.written\) rememberPicture\(pictures, picture, sizeKey, result\.name\);/,
    'and only a size that really wrote something can be repeated');

/* -------------------------------------------------------------------------- *
 * The setting
 * -------------------------------------------------------------------------- */

const settings = {};

// MediaMonkey's persistent store keeps an object written with setValue but
// hands back only scalars from getValue, so the object reads as undefined.
global.app = {
    getValue: (key, fallback) => {
        if (!(key in settings)) return fallback;
        const value = settings[key];
        return value && typeof value === 'object' ? undefined : value;
    },
    setValue: (key, value) => { settings[key] = value; }
};

const defaults = art.readCoverSetting();

assert.deepStrictEqual(Object.keys(defaults.sizes), ['250', '500', '1200', 'original'],
    'every size the archive answers for has an entry');
assert.strictEqual(defaults.sizes['500'].where, 'tag', '500 into the tag by default');
assert.strictEqual(defaults.sizes['500'].name, 'cover-500');
assert.strictEqual(defaults.sizes['250'].where, 'off', 'the other sizes are off by default');

const names = art.coverSizes().map((size) => size.name);
assert.deepStrictEqual(names, ['cover-250', 'cover-500', 'cover-1200', 'cover-original'],
    'the default names are distinct, so turning a second size on cannot share a file');

assert.deepStrictEqual(art.normalizeSetting({ version: 99, sizes: {} }).sizes['500'].where, 'tag',
    'a setting from another version falls back to the defaults');

assert.strictEqual(art.normalizeSetting({
    version: 1,
    sizes: { '500': { where: 'somewhere', name: 'cover-500' } }
}).sizes['500'].where, 'tag', 'an unknown destination falls back');

assert.strictEqual(art.normalizeSetting({
    version: 1,
    sizes: { '500': { where: 'folder', name: '../../etc/passwd' } }
}).sizes['500'].name, 'cover-500', 'a name with a separator or .. falls back to the default');

assert.strictEqual(art.normalizeSetting({
    version: 1,
    sizes: { '500': { where: 'folder', name: 'front.jpg' } }
}).sizes['500'].name, 'front.jpg', 'a real name is kept as typed');

const emptyMap = art.normalizeSetting({ version: 1, sizes: {} });
assert.deepStrictEqual([emptyMap.sizes['250'].where, emptyMap.sizes['500'].where],
    ['off', 'off'], 'a stored map is the user\'s answer: an empty one means every size off');

const roundTrip = art.normalizeSetting({
    version: 1,
    sizes: {
        '250': { where: 'off', name: 'cover-250' },
        '500': { where: 'folder', name: 'cover.jpg' },
        '1200': { where: 'off', name: 'cover-1200' },
        original: { where: 'tag', name: 'art' }
    }
});

assert.strictEqual(roundTrip.sizes['500'].where, 'folder');
assert.strictEqual(roundTrip.sizes['500'].name, 'cover.jpg');
assert.strictEqual(roundTrip.sizes.original.name, 'art');

assert.strictEqual(art.writeCoverSetting(roundTrip), true);
assert.strictEqual(typeof settings.lovesMBzCoverArt, 'string',
    'the setting is JSON text: the host hands an object back as undefined');
assert.deepStrictEqual(JSON.parse(settings.lovesMBzCoverArt).sizes['500'],
    { where: 'folder', name: 'cover.jpg' }, 'the round trip keeps the destination and the name');

// --------------------------------------------------------------------------
// The archive index
// --------------------------------------------------------------------------

const index = art.parseIndex({
    images: [
        {
            id: 'pending',
            approved: false,
            front: true,
            image: 'https://archive.org/pending.jpg',
            thumbnails: { '250': 'https://archive.org/pending-250.jpg' }
        },
        {
            id: 'back',
            approved: true,
            front: false,
            back: true,
            types: ['Back'],
            image: 'https://archive.org/back.png',
            thumbnails: { '250': 'https://archive.org/back-250.jpg', small: 'https://archive.org/back-small.jpg' }
        },
        {
            id: 'front',
            approved: true,
            front: true,
            types: ['Front'],
            image: 'https://archive.org/front.png',
            thumbnails: { large: 'https://archive.org/front-large.jpg' }
        }
    ]
});

assert.strictEqual(index.count, 2, 'a pending image is not offered');
assert.strictEqual(art.frontImage(index).id, 'front', 'the approved front image wins');

const front = art.parseIndex({ images: [{
    approved: true,
    front: true,
    image: 'https://archive.org/original.png',
    thumbnails: { '500': 'https://archive.org/500.jpg', '1200': 'https://archive.org/1200.jpg' }
}] });

assert.strictEqual(art.chooseImage(front, '500').size, '500', 'the requested size is used when it exists');
assert.strictEqual(art.chooseImage(front, '250').size, '500', 'a missing thumbnail steps up to the next size');
assert.strictEqual(art.chooseImage(front, '250').stepped, true, 'and says it stepped');
assert.strictEqual(art.chooseImage(front, '1200').size, '1200');
assert.strictEqual(art.chooseImage({ images: [{
    approved: true, front: false, image: 'https://archive.org/original.png', thumbnails: {}
}] }, '500').size, 'original', 'with no thumbnail at all the original is used');
assert.strictEqual(art.chooseImage({ images: [] }, '500'), null, 'no image, no choice');

// The picture's own header is what a size can be told apart by: PNG says it in
// IHDR, JPEG in the frame header after its markers.
const jpegOf = (width, height) => Buffer.from([
    0xFF, 0xD8,
    0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xFF, 0xC0, 0x00, 0x11, 0x08, (height >> 8) & 0xFF, height & 0xFF, (width >> 8) & 0xFF, width & 0xFF,
    3, 1, 0x22, 0x00, 2, 0x11, 1, 3, 0x11, 1
]);

assert.deepStrictEqual(art.imageDimensions(jpegOf(1200, 1201)), { width: 1200, height: 1201 },
    'a JPEG names its size in the frame header');
assert.deepStrictEqual(art.imageDimensions(Buffer.from([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0x04, 0xB0, 0, 0, 0x04, 0xB1
])), { width: 1200, height: 1201 }, 'and a PNG in IHDR');
assert.strictEqual(art.imageDimensions(Buffer.from('not an image at all, just some bytes.')), null,
    'bytes that are no image say nothing');
assert.strictEqual(art.imageDimensions(null), null, 'and neither does no answer');

// What the host stored is measured against the file it was given, and the host
// names a size its own way: a number, a string with a unit, or one field of an
// object (0.9.0-rc18).
assert.strictEqual(art.bytesOf(273000), 273000, 'a number of bytes is taken as it is');
assert.strictEqual(art.bytesOf({ size: 47000 }), 47000, 'a size field is read');
assert.strictEqual(art.bytesOf('47000'), 47000, 'and a bare number in a string');
assert.strictEqual(art.bytesOf('273.4 kB'), 279962, 'a unit is turned into bytes');
assert.strictEqual(art.bytesOf('1.5 MB'), 1572864, 'both units the host may use');
assert.strictEqual(art.bytesOf(null), 0, 'nothing at all is no number');
assert.strictEqual(art.bytesOf({}), 0);

// A temp name says nothing about the picture in it, and the host writes the
// tag from the file it is handed (0.9.0-rc19).
assert.strictEqual(art.typedTempPath('C:\\Temp\\mm_778812', 'https://archive.org/front-500.jpg'),
    'C:\\Temp\\mm_778812.jpg', 'a nameless temp file gets the image\'s extension');
assert.strictEqual(art.typedTempPath('C:\\Temp\\cover.jpg', 'https://archive.org/front-500.jpg'),
    'C:\\Temp\\cover.jpg', 'a name that already says JPEG is left alone');
assert.strictEqual(art.typedTempPath('C:\\Temp\\cover.png', 'https://archive.org/front-500.jpg'),
    'C:\\Temp\\cover.jpg', 'another image\'s extension is replaced, not added to');
assert.strictEqual(art.typedTempPath('C:\\Temp\\art.png', 'https://archive.org/front.png?sig=1'),
    'C:\\Temp\\art.png', 'a query on the URL does not hide the type');
assert.strictEqual(art.typedTempPath('C:\\Temp\\art', 'https://archive.org/front'),
    'C:\\Temp\\art.jpg', 'a URL with no type is a JPEG, as the archive\'s images are');

assert.deepStrictEqual(art.parseIndex({ images: [{ approved: true, thumbnails: { small: 'a', large: 'b' } }] })
    .images[0].thumbnails['250'], 'a', 'the deprecated `small` alias reads as 250');
assert.strictEqual(art.parseIndex({ images: [{ approved: true, thumbnails: { large: 'b' } }] })
    .images[0].thumbnails['500'], 'b', 'and `large` as 500');

// --------------------------------------------------------------------------
// The gate
// --------------------------------------------------------------------------

assert.strictEqual(art.gateFor({ 'cover-art-archive': { artwork: false } }).ask, false,
    'no artwork reported means no request to the archive');
assert.strictEqual(art.gateFor({ 'cover-art-archive': { artwork: true, front: false } }).ask, true,
    'a release with art but no front is still asked: the flag can lag the archive');
assert.strictEqual(art.gateFor({ 'cover-art-archive': { artwork: true, front: true, count: 3 } }).count, 3,
    'the release lookup supplies the count, so the tab can say it without asking');
assert.strictEqual(art.gateFor({}).ask, true, 'a release with no report at all is asked about');

// A release with no art of its own borrows its release group's cover, so
// `artwork: false` starts the group path instead of ending the tab.
const groupMbid = '66666666-6666-4666-8666-666666666666';
const bareMbid = '55555555-5555-4555-8555-555555555555';
const ownMbid = '44444444-4444-4444-8444-444444444444';
const emptyMbid = '88888888-8888-4888-8888-888888888888';
const sourceMbid = '77777777-7777-4777-8777-777777777777';

const noArtWithGroup = art.gateFor({ 'cover-art-archive': { artwork: false } }, groupMbid);
assert.strictEqual(noArtWithGroup.ask, true, 'artwork: false with a release group still asks, at the group');
assert.strictEqual(noArtWithGroup.release, false, 'and does not ask the release archive');
assert.strictEqual(noArtWithGroup.group, groupMbid, 'the group travels in the gate');
assert.strictEqual(noArtWithGroup.reason, 'no-artwork');
assert.strictEqual(art.gateFor({ 'cover-art-archive': { artwork: false } }, 'not-an-mbid').ask, false,
    'a group ID that is not an MBID leaves nothing to ask');
assert.strictEqual(art.gateFor({ 'cover-art-archive': { artwork: true, front: true } }, groupMbid).release, true,
    'a release with art is asked first, group or no group');

// The group's payload names the release the image was taken from.
assert.strictEqual(art.parseIndex({
    images: [], release: 'https://musicbrainz.org/release/' + sourceMbid
}).sourceId, sourceMbid, 'a release-group index carries its source release');
assert.strictEqual(art.parseIndex({ images: [] }).kind, 'release', 'a bare payload is a release index');
assert.strictEqual(art.describeIndex({ kind: 'group', images: [{}], sourceId: sourceMbid }).from, 'group',
    'the tab can tell a borrowed cover from the release\'s own');

// --------------------------------------------------------------------------
// Names
// --------------------------------------------------------------------------

assert.strictEqual(art.fileNameFor('500', 'cover.jpg', 'https://a/500.jpg'), 'cover.jpg',
    'a typed extension is kept');
assert.strictEqual(art.fileNameFor('500', 'front', 'https://a/500.jpg'), 'front.jpg',
    'a missing one is added from the image type');
assert.strictEqual(art.fileNameFor('500', '', 'https://a/500.jpg'), 'cover-500.jpg',
    'an empty name is the default');
assert.strictEqual(art.fileNameFor('original', 'art', 'https://a/front.png'), 'art.png',
    'the original keeps its own type');
assert.strictEqual(art.fileNameFor('500', 'a/b.jpg', 'https://a/500.jpg'), 'cover-500.jpg',
    'a name that is a path is not a file name');

// --------------------------------------------------------------------------
// The folder proposal
// --------------------------------------------------------------------------

const proposal = art.proposeFolder([
    { path: 'C:\\Music\\Abbey Road\\01.mp3' },
    { path: 'C:\\Music\\Other\\02.mp3' },
    { path: 'C:\\Music\\Abbey Road\\03.mp3' },
    { path: 'C:\\Music\\Abbey Road\\04.mp3' },
    { track: 'no path' }
]);

assert.strictEqual(proposal.folder, 'C:\\Music\\Abbey Road', 'the most frequent folder wins');
assert.strictEqual(proposal.count, 3);
assert.strictEqual(proposal.total, 4, 'a track with no path on disk is ignored');
assert.deepStrictEqual(proposal.folders.map((f) => f.path),
    ['C:\\Music\\Abbey Road', 'C:\\Music\\Other'], 'the others are offered beside it');

const tie = art.proposeFolder([{ path: '/music/a/1.mp3' }, { path: '/music/b/2.mp3' }]);
assert.strictEqual(tie.folder, '/music/a', 'a tie goes to the folder the selection reaches first');

const single = art.proposeFolder([{ path: '/music/a/1.mp3' }, { path: '/music/a/2.mp3' }]);
assert.strictEqual(single.folders.length, 1, 'a single folder offers no choice');

assert.strictEqual(art.proposeFolder([]).folder, '', 'no paths, no proposal');

// --------------------------------------------------------------------------
// The configuration page
// --------------------------------------------------------------------------

const configHtml = read('config.html');
const configSource = read('config.js');
const dialogCode = stripComments(read(path.join('dialogs', 'dlgMBzTag.js')));
const dialogHtml = read(path.join('dialogs', 'dlgMBzTag.html'));

function attributeJson(blob) {
    return String(blob || '')
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

// The package writes the engine's own list into the page, so the page carries
// no list that could drift from it. It is generated with nothing stored, so the
// comparison is against the defaults.
delete settings.lovesMBzCoverArt;

const pageCovers = JSON.parse(attributeJson((configHtml.match(/data-covers="([^"]*)"/) || [])[1]));
assert.deepStrictEqual(pageCovers, art.coverSizes(),
    'data-covers must be the engine\'s list, size for size (run tools/build-mmip.js to regenerate it)');

assert.match(configSource, /data-covers/, 'the page reads the list the package wrote');
assert.match(configSource, /function normalizeCovers/, 'the page keeps the setting\'s rule in full');
assert.match(configSource, /writeCovers\(\{ version: COVER_SETTING_VERSION, sizes: sizes \}\)/,
    'the page writes the sizes it drew, exactly as they are on screen');

// A control the Addons panel will not make costs that control its skin, not the
// page its list: rc2 asked for a Dropdown there and drew nothing but the
// failure note.
assert.match(configSource, /function hostControl/, 'every host control is asked for through one guarded helper');
assert.doesNotMatch(stripComments(configSource),
    /if \(typeof initializeControl === 'function'\) initializeControl\(/,
    'and never called bare');
assert.match(configSource, /this\.drawCovers\(doc, coverHost, coverTable\(host\)\)/,
    'the cover group draws in its own container');

// The group explains itself in the window, not on the settings page, and its
// controls carry the window's look: the panel paints a bare select white.
assert.doesNotMatch(stripComments(configSource), /mbzConfigNote|Each size is written once per album/,
    'the group carries no helper text');
assert.match(configSource, /function dressControl/, 'and dresses its own controls');
assert.match(configSource, /node\.appendChild\(dressControl\(input\)\)/,
    'the name field included');
assert.doesNotMatch(stripComments(configSource), /applyCoverAsync|addCoverAsync|commitAsync/,
    'the configuration page must not write artwork');

const configSettings = {};

// The same store the engine reads: an object written with setValue comes back
// as undefined, which is why the value is JSON text.
global.app = {
    getValue: (key, fallback) => {
        if (!(key in configSettings)) return fallback;
        const value = configSettings[key];
        return value && typeof value === 'object' ? undefined : value;
    },
    setValue: (key, value) => { configSettings[key] = value; }
};

// The host turns each div into a control, and the page reads it back through
// controlClass: one shape that serves Checkbox, Dropdown and Edit.
global.initializeControl = (node) => {
    node.controlClass = { checked: false, items: [], selectedIndex: 0, value: '' };
};

function fakeConfigNode(tag) {
    return {
        tag,
        className: '',
        textContent: '',
        children: [],
        style: {},
        attrs: {},
        value: '',
        checked: false,
        setAttribute(name, value) { this.attrs[name] = value; },
        getAttribute(name) { return this.attrs[name]; },
        addEventListener() {},
        removeEventListener() {},
        appendChild(child) { this.children.push(child); return child; },
        querySelector(selector) {
            const wanted = String(selector || '').replace(/^[^a-z]*/i, '').toLowerCase();
            const walk = (node) => {
                for (const child of node.children || []) {
                    if (String(child.tag).toLowerCase() === wanted) return child;
                    const found = walk(child);
                    if (found) return found;
                }
                return null;
            };
            return walk(this);
        }
    };
}

const configDoc = {
    createElement: (tag) => {
        const node = fakeConfigNode(tag);
        node.ownerDocument = configDoc;
        return node;
    }
};
const rowsHost = Object.assign(fakeConfigNode('div'), { ownerDocument: configDoc });

rowsHost.attrs['data-fields'] = attributeJson((configHtml.match(/data-fields="([^"]*)"/) || [])[1]);
rowsHost.attrs['data-covers'] = attributeJson((configHtml.match(/data-covers="([^"]*)"/) || [])[1]);

const configPanel = {
    ownerDocument: configDoc,
    querySelector: () => rowsHost,
    appendChild() {}
};

global.window = {};
delete require.cache[require.resolve(path.join(root, 'config.js'))];
require(path.join(root, 'config.js'));

const configInfo = global.window.configInfo;

assert.ok(configInfo && typeof configInfo.load === 'function' && typeof configInfo.save === 'function',
    'the page defines window.configInfo with load and save');

// The destination is the page's own dropdown, which keeps the chosen value on
// the node; the name is a plain text field.
const coverRowInput = (row) => row.name.querySelector('input');
const setCoverValue = (row, where) => { row.where.mbzValue = where; };
const coverRowValue = (row) => row.where.mbzValue || '';
const coverRowName = (row) => (coverRowInput(row) ? coverRowInput(row).value : '');

configInfo.load(configPanel, {});
assert.strictEqual(configInfo.covers.length, 4, 'the page draws one row per size the package wrote');

// The page's copy of the setting's rule and the engine's must read every stored
// value the same way.
for (const stored of [
    undefined,
    { version: 99, sizes: {} },
    { version: 1, sizes: {} },
    { version: 1, sizes: { '500': { where: 'folder', name: 'cover.jpg' } } },
    { version: 1, sizes: { '1200': { where: 'elsewhere', name: '../x.jpg' } } }
]) {
    if (stored === undefined) delete configSettings.lovesMBzCoverArt;
    else configSettings.lovesMBzCoverArt = JSON.stringify(stored);

    configInfo.load(configPanel, {});

    const expected = art.normalizeSetting(stored);

    configInfo.covers.forEach((row) => {
        assert.strictEqual(coverRowValue(row), expected.sizes[row.key].where,
            'the page reads ' + JSON.stringify(stored) + ' as the engine does');
        assert.strictEqual(coverRowName(row), expected.sizes[row.key].name,
            'and the same file name');
    });
}

// The page writes the panel, not a default map: a changed destination and name
// survive, and a size the reader turned off is written as off.
configInfo.load(configPanel, {});
configInfo.covers.forEach((row) => {
    setCoverValue(row, row.key === '1200' ? 'folder' : 'off');
    coverRowInput(row).value = row.key === '1200' ? 'art' : 'ignored';
});
configInfo.save();

const savedCovers = art.readCoverSetting();
assert.strictEqual(savedCovers.sizes['1200'].where, 'folder');
assert.strictEqual(savedCovers.sizes['1200'].name, 'art');
assert.strictEqual(typeof configSettings.lovesMBzCoverArt, 'string',
    'the setting is JSON text: the host hands an object back as undefined');

// The destination is the page's own dropdown: the Addons panel does not carry
// the host's `Dropdown`, and a native select's list is the browser's to draw.
assert.doesNotMatch(stripComments(configSource), /createElement\('select'\)/,
    'the page draws no native select');
assert.match(configSource, /node\.mbzValue = options\[current\]\.value/,
    'the chosen destination lives on the node, which save reads');
assert.match(configSource, /mbzConfigPickList/, 'and the list is the page\'s own');

delete configSettings.lovesMBzCoverArt;

configInfo.load(configPanel, {});

assert.strictEqual(configInfo.covers.length, 4, 'the cover rows draw');

const popupRow = configInfo.covers.find((row) => row.key === '1200');

assert.strictEqual(popupRow.where.mbzValue, 'off', 'each row starts on its stored destination');
assert.strictEqual(popupRow.where.children.length, 2, 'with a value and a list under it');
assert.ok(coverRowInput(popupRow), 'and a text field for the name');

popupRow.where.mbzValue = 'folder';
coverRowInput(popupRow).value = 'art';
configInfo.save();

assert.strictEqual(art.readCoverSetting().sizes['1200'].where, 'folder',
    'save reads the destination the reader picked');
assert.strictEqual(art.readCoverSetting().sizes['1200'].name, 'art',
    'and the field beside it');

// A cover group that will not draw is reported in its own place, and the field
// list above it stands: one group's failure is not the page's.
delete configSettings.lovesMBzCoverArt;

const realCreate = configDoc.createElement;

configDoc.createElement = (tag) => {
    if (tag === 'span') throw new Error('the row would not be made');
    return realCreate(tag);
};

configInfo.load(configPanel, {});
configDoc.createElement = realCreate;

assert.ok(configInfo.rows.length > 0, 'the field list draws when the cover group cannot');
assert.ok(configInfo.rows.some((row) => row.key === 'title'), 'with its fields, not a failure note');
assert.strictEqual(configInfo.covers.length, 0, 'a failed cover group leaves no rows to save');

const coverNote = rowsHost.children[rowsHost.children.length - 1];

assert.ok(coverNote && coverNote.children[0]
    && /could not be drawn/.test(coverNote.children[0].textContent),
    'and says so in the place the cover group would have been');
assert.match(coverNote.children[0].textContent, /the row would not be made/,
    'naming what the host refused, so a report carries the cause');

configInfo.save();

assert.strictEqual(configSettings.lovesMBzCoverArt, undefined,
    'a failed cover group saves no cover setting');

// --------------------------------------------------------------------------
// The window
// --------------------------------------------------------------------------

assert.match(dialogHtml, /data-id="panelCover"/, 'the third tab has its mount point');
assert.match(dialogHtml, /data-id="panelCover"><\/div>/, 'and is a mount point, not a second copy of the panel');
assert.ok(dialogHtml.indexOf('data-id="panelCover"') < dialogHtml.indexOf('data-id="panelDiverge"'),
    'Cover art is the third tab, before Tags vs. Library');

assert.match(dialogCode, /localRequirejs\('mbzArt'\)/, 'the window loads the artwork engine');
assert.match(dialogCode, /tabs\.addTab\(_\('Cover art'\)\)/, 'the strip carries the tab');
assert.match(dialogCode, /tabs\.length !== 4/, 'four tabs, not three');
assert.match(dialogCode, /panels\[count - 2\]\.appendChild\(UI\.panelCover\)/,
    'the artwork panel is the third tab\'s content');
assert.match(dialogCode, /tabs\.addTab\(_\('Cover art'\)\);\s*tabs\.addTab\(_\('Tags vs\. Library'\)\);/,
    'cover art is the third tab, with the strip after it');
assert.match(dialogCode, /function showTab[\s\S]{0,300}'cover'/, 'the fallback bar can show it too');
assert.match(dialogCode, /function buildTabBar[\s\S]{0,1200}'tabCover'/, 'and draws a button for it');

// The tab reads the archive behind the release's own gate, offers what the
// setting leaves on, proposes a folder, and writes through the one artwork path.
assert.match(dialogCode, /art\.gateFor\(release, coverGroupId\(\)\)/, 'the gate is told the release group');
assert.match(dialogCode, /function coverGroupId[\s\S]{0,400}state\.natives[\s\S]{0,80}releaseGroupId/,
    'the group ID comes from the loaded release, then the album\'s native ID');
assert.match(dialogCode, /art\.fetchIndexAsync\(gate\.release \? releaseId : '', gate\.group\)/,
    'artwork: false asks the group instead of stopping');
assert.match(dialogCode, /function coverSourceText[\s\S]{0,1200}release group/,
    'the tab says the borrowed cover came from the release group');
assert.match(dialogCode, /mbzCoverSource/, 'the tab has a line for the source release');
assert.match(dialogCode, /art\.fetchIndexAsync\(/, 'the index is read through the engine');
assert.match(dialogCode, /art\.coverSizes\(\)/, 'the setting decides which sizes are offered');
assert.match(dialogCode, /art\.proposeFolder\(/, 'the folder is proposed from the selection');
assert.match(dialogCode, /art\.applyCoverAsync\(/, 'artwork is written by the engine');
assert.match(dialogCode, /preloaded: cover\.preloaded/, 'the preview\'s download is the write\'s download');
assert.match(dialogCode, /where === 'both'\) return _\('Into the tag and the album folder'\)/,
    'the tab names the both destination');
assert.match(dialogCode, /choice\.where === 'folder' \|\| choice\.where === 'both'/,
    'and shows the folder line for it');

// The folder picker is the window's own dropdown too: the host's `Dropdown`
// came out in the cover tab as a bare white box under the row, and a native
// select's list belongs to the browser. The chosen path lives on the node,
// which is what the write reads.
assert.doesNotMatch(stripComments(dialogCode), /createElement\('select'\)/,
    'the window draws no native select');
assert.doesNotMatch(stripComments(dialogCode), /data-control-class', 'Dropdown'/,
    'and asks the host for no dropdown');
assert.match(dialogCode, /node\.mbzValue = folders\[current\]\.path/,
    'the picker keeps the chosen folder on the node');
assert.match(dialogCode, /function coverFolderValue\(\)[\s\S]{0,220}?node\.mbzValue/,
    'and the write reads it back from there');
assert.match(dialogCode, /mbzOnPick/, 'a pick redraws the folder line it changed');

// A tick is the user's answer, not the archive's: the preview landing redraws
// the rows, and a row that came back ticked wrote a size that was switched off.
assert.match(dialogCode, /cover\.choices\.forEach\(function \(choice\) \{\s*if \(choice\.box\) choice\.ticked = coverChecked\(choice\.box\)/,
    'a redraw keeps the ticks the rows were showing');
assert.match(dialogCode, /window\.localListen\(box, 'click', function \(\) \{\s*choice\.ticked = !choice\.ticked/,
    'and a click records the tick on the choice');

// The file already in the folder is kept under another name unless the tab is
// told to replace it.
assert.match(dialogCode, /Replace a file of that name already in the album folder/, 'the tab offers the overwrite tick');
assert.match(dialogCode, /cover\.overwrite = coverChecked\(overwriteBox\)/, 'which is this press\'s answer');
assert.match(dialogCode, /overwrite: cover\.overwrite/, 'and is handed to the write');
assert.match(dialogCode, /if \(choice\.replaced && choice\.written\)/,
    'the replaced sentence is only said when a file really went');
assert.match(dialogCode, /show\(UI\.coverOverwriteRow, toFolder\)/, 'shown only when a size writes a file');
assert.match(configSource, /var COVER_WHERE = \['off', 'tag', 'folder', 'both'\]/,
    'the configuration page accepts a size that goes to both places');
assert.match(configSource, /value: 'both', text: phrase\('Into the tag and the album folder'\)/,
    'and offers it in the destination dropdown');
assert.match(configSource, /where !== 'folder' && where !== 'both'/,
    'a both size takes a file name, so two of them can clash');
// The close calls no host object: `deleteFileAsync` at unload ran while
// MediaMonkey was tearing the window down, and the next library action raised
// "Application throw an exception: Invalid pointer operation" (0.9.0-rc9).
assert.match(dialogCode, /addEventListener\('unload', cleanUpWindow\)/,
    'the close is heard on the page itself');
assert.match(dialogCode, /function cleanUpWindow\(\)[\s\S]{0,400}?stopSpin\(null\)/,
    'the close steps the ring');
assert.doesNotMatch(dialogCode, /function cleanUpWindow\(\)[\s\S]{0,700}?deleteTempFile/,
    'and makes no host call while the window is being torn down');
assert.doesNotMatch(dialogCode, /cleanupCoverTemps/,
    'the unload-time delete is gone');
assert.match(dialogCode, /function sweepCoverTemps\(\)[\s\S]{0,500}?left\.forEach\(deleteTempFile\)/,
    'the files are deleted on the next open, when the host answers');
assert.match(dialogCode, /sweepCoverTemps\(\);\s*start\(\);/,
    'swept before the window reads anything');
assert.match(dialogCode, /function deleteTempFile[\s\S]{0,600}?done\.then\(function \(\) \{\}, function \(\) \{\}\)/,
    'a failed delete is swallowed, never raised in the host box');

// The tab runs on the engine's own promises and on the host's own `then`:
// `window.localPromise` adopts what it is given through MediaMonkey's promise
// methods, and doing that here raised "promise.then1 is not a function" on the
// first open (0.9.0-rc2), before a row was drawn.
assert.doesNotMatch(dialogCode, /window\.localPromise\(art\./,
    'the tab never hands the engine\'s promise to the host wrapper');
assert.doesNotMatch(dialogCode, /window\.localPromise\(track\.loadCoverListAsync/,
    'nor the host\'s cover list');
assert.match(dialogCode, /art\.fetchIndexAsync\(gate\.release \? releaseId : '', gate\.group\)\.then\(/,
    'the index is read through its own then');
assert.match(dialogCode, /art\.downloadAsync\(choice\.url\)\.then\(/, 'and so is the download');
assert.match(dialogCode, /art\.applyCoverAsync\(plan, choices\)\.then\(/, 'and the write');
assert.match(dialogCode, /typeof listed\.then !== 'function'/,
    'a host that hands back no promise leaves the library line empty');
assert.doesNotMatch(dialogCode, /return downloadPreviewAsync\(token\)/,
    'the preview is its own work, not a promise handed to the reader of the index');

// The tab never writes the setting: the configuration page is the only place a
// destination or a default name is stored.
assert.doesNotMatch(dialogCode, /writeCoverSetting|lovesMBzCoverArt/,
    'a name typed in the tab is for this window, never the setting');

// Two buttons, not one Apply: each path keeps its own work and its own report.
const runApplyCode = dialogCode.slice(dialogCode.indexOf('function runApply'),
    dialogCode.indexOf('function start'));
assert.doesNotMatch(runApplyCode, /applyCoverAsync/, 'Apply never writes artwork');

const saveCoverCode = dialogCode.slice(dialogCode.indexOf('function saveCoverArt'),
    dialogCode.indexOf('function ensureStepButtons'));
assert.doesNotMatch(saveCoverCode, /applySelectionAsync/, 'Save cover art never writes tags');
assert.match(saveCoverCode, /setBusy\(true\)/, 'an artwork write locks the window like Apply does');

// The tag's picture is written by the host, not by this module, so the report
// says what the host stored beside the file it was given instead of assuming
// the two are the same (0.9.0-rc18).
assert.match(dialogCode, /function coverStoredText\(stored\)/,
    'the report has a sentence for the stored picture');
assert.match(dialogCode, /if \(choice\.stored\)/,
    'and says it only for a size the press measured');
assert.match(dialogCode, /stored\.frontCovers > 1/,
    'a tag that kept a second front cover says so instead of naming a format');
assert.match(artCode, /frontCovers: info\.frontCovers\.length/,
    'and the press records how many front covers the tag holds after it');
assert.match(artCode, /result\.stored = \{[\s\S]{0,400}?tagBytes:/,
    'the press records what the host stored, what it was given and the growth');

// A host that stores its own image can change the picture at either call, so
// the press reads the add's own answer before any commit and the report says
// which of the two re-encoded it (0.9.0-rc24).
assert.match(artCode, /function imageFormat\(buffer\)/,
    'a picture\'s format is read from its own bytes, never from a file name');
assert.match(artCode, /type: imageFormat\(buffer\)/,
    'and the size probe answers it beside the pixels it found');
assert.match(artCode, /async function coverAddedFactsAsync\(cover\)/,
    'the add\'s own answer is read before any commit');
assert.match(artCode, /var givenType = \(await probedTypeAsync\(coverUrl\)\) \|\| typeOfPath\(coverFile\);/,
    'the format the host was given is the image\'s own, with the file name only as a fallback');
assert.match(artCode, /addedType: added\.type/,
    'and recorded beside the format the tag ended up with');
assert.match(dialogCode, /The add had answered/,
    'the report places a re-encoding at the add or at the commit');
assert.match(artCode, /function listCovers\(list\)/,
    'the host\'s cover list is read whatever shape it hands back');
assert.match(artCode, /typeof list\.removeAsync === 'function'/,
    'and the replace tick takes the old front cover off through that list');
assert.match(artCode, /async function addedCoverAsync\(track, before, added\)/,
    'the press measures the cover it added, not whichever the list puts first');
assert.match(artCode, /var nowList = await coverListAsync\(track\);/,
    'the replace reads the track\'s list again after the add, because the one before it is stale');
assert.match(artCode, /function sameCover\(a, b\)/,
    'so the cover this press wrote is told from the one that was there by handle or key');
assert.match(artCode, /function pictureInTag\(cover\)/,
    'a picture the tag only points at is told from one it holds');
assert.match(artCode, /if \(!pictureInTag\(placed\.cover\) && cover && typeof cover\.move2TagAsync === 'function'\)/,
    'the commit is asked first and the move into the tag is only the fallback');
assert.match(artCode, /getFileSizeAsync/,
    'the numbers are the host\'s own file sizes');
assert.match(artCode, /typeof cover\.getSizeInfoAsync === 'function'/,
    'and the picture\'s size is asked of the cover, not assumed');

// MediaMonkey writes the tag's picture from the file it is handed, so the file
// it is handed is named for the image it holds: a temp name says nothing, and
// the 55.8 kB JPEG came back as a 293 kB PNG inside the tag (0.9.0-rc19).
assert.match(artCode, /function typedTempPath\(temp, url\)/,
    'a temp file is named for the image its URL serves');
assert.match(artCode, /return downloadIntoAsync\(url, typedTempPath\(file, url\), sizeKey\);/,
    'and the tag half downloads into that name');

// --------------------------------------------------------------------------
// The write path, against fake tracks
// --------------------------------------------------------------------------

let tempFiles = 0;
const downloads = [];

global.app.utils = {
    getTempFilePathAsync: async () => {
        tempFiles++;
        return 'C:\\Temp\\cover' + tempFiles + '.jpg';
    },
    web: {
        getURLContentAsync: async (url, options) => {
            downloads.push({ url, file: options.filePath });

            // A download into the album folder is a file there, as the host's
            // own downloader leaves it.
            if (/[\\/]Music[\\/]/.test(options.filePath)) folderFiles.add(options.filePath);
        }
    },
    canFileStoreImages: (file) => !/\.wav$/i.test(String(file))
};

global.window.mbzFetch = mbzFetch;
global.window.mbzArt = art;

// The album folder as the host sees it: the names taken, and whether the file
// of that name is still there. A host that finds the name taken writes `_2`
// beside it — the very thing the replace tick is for.
const folderFiles = new Set();
const removedFiles = [];

// The host's own file sizes: the image a size downloads, and the track once the
// commit has written the picture into it.
const fileSizes = new Map();
const IMAGE_BYTES = 47000;
const TAG_BYTES = 273000;

function hostFilesystem(exists, remove) {
    return {
        fileExistsAsync: async (path) => (exists ? exists(path) : folderFiles.has(path)),
        getFileSizeAsync: async (path) => (fileSizes.has(path) ? fileSizes.get(path) : IMAGE_BYTES),
        deleteFileAsync: async (path) => {
            if (remove) return remove(path);
            if (!folderFiles.has(path)) throw new Error('no such file');
            folderFiles.delete(path);
            removedFiles.push(path);
        }
    };
}

global.app.filesystem = hostFilesystem();

// The format is the bytes', not the name's: the archive can answer a PNG for a
// URL that ends `.jpg`, and a report that trusted the extension called it a
// JPEG (0.9.0-rc24).
assert.strictEqual(
    art.imageFormat(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01])),
    'image/jpeg', 'a JPEG header is a JPEG whatever the file is called');
assert.strictEqual(
    art.imageFormat(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D])),
    'image/png', 'and a PNG header is a PNG');
assert.strictEqual(
    art.imageFormat(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B])),
    '', 'and bytes that say nothing are no format at all');
assert.strictEqual(
    art.imageFormat(new Uint8Array([0x89, 0x50, 0x4E])), '',
    'too few bytes to say are no format either');

// A `Cover` never writes a file any more: the folder half is a download, so a
// cover is only ever made for a tag.
function fakeCover(storage) {
    return {
        coverStorage: storage,
        moved: false,
        // An added picture is the track's front cover, as the host's own add
        // makes it.
        coverType: 0,
        // The host's picture names a format and a size; by default it is the
        // file it was given.
        pictureType: 'image/jpeg',
        width: 500,
        height: 499,
        bytes: IMAGE_BYTES,
        getSizeInfoAsync: async function () { return { size: this.bytes }; },
        move2TagAsync: async function () { this.moved = true; this.coverStorage = 0; }
    };
}

function fakeTrack(file, covers) {
    const track = {
        path: file,
        covers: covers || [],
        added: [],
        removed: [],
        commits: 0,
        // The host's CoverList removes by the object it was given.
        loadCoverListAsync: async function () {
            const list = this.covers;

            if (!list.removeAsync) {
                list.removeAsync = async function (cover) {
                    const at = this.indexOf(cover);
                    if (at < 0) return 0;
                    this.splice(at, 1);
                    track.removed.push(cover);
                    return 1;
                };
            }

            return list;
        },
        addCoverAsync: async function (coverFile) {
            const cover = fakeCover(1);
            cover.source = coverFile;
            this.added.push(cover);
            this.covers.push(cover);
            return cover;
        },
        commitAsync: async function () {
            this.commits++;

            // The user's artwork setting says the tag, so the commit embeds a
            // picture that is still a file: the press asks for the commit
            // first and only moves the picture in when that left it a file
            // (0.9.0-rc23).
            this.covers.forEach(function (cover) {
                if (cover.coverStorage === 1) cover.coverStorage = 0;
            });

            // The picture the tag now holds is the file's new size: what is
            // measured is the picture, not the ID3 frame around it.
            const picture = this.added[this.added.length - 1];
            fileSizes.set(file, (fileSizes.get(file) || IMAGE_BYTES) + ((picture && picture.bytes) || 0));
        }
    };

    return track;
}

const artIndex = art.parseIndex({ images: [{
    approved: true,
    front: true,
    image: 'https://archive.org/front.png',
    thumbnails: { '500': 'https://archive.org/front-500.jpg' }
}] });

(async () => {
    // ---------------------------------------------------------------------
    // The release-group fallback, against a fake Cover Art Archive
    // ---------------------------------------------------------------------

    const archiveCalls = [];
    const archiveAnswers = new Map();
    const archiveUrl = (path) => 'https://coverartarchive.org/' + path + '/';
    const front = (url) => ({
        approved: true, front: true, image: url, thumbnails: { '500': url + '-500.jpg' }
    });

    archiveAnswers.set(archiveUrl('release/' + ownMbid), { images: [front('https://archive.org/own.png')] });
    archiveAnswers.set(archiveUrl('release/' + emptyMbid), { images: [] });
    archiveAnswers.set(archiveUrl('release-group/' + groupMbid), {
        images: [front('https://archive.org/group.png')],
        release: 'https://musicbrainz.org/release/' + sourceMbid
    });

    // The archive's images, as the size probe reads them: the URL is answered
    // with a JPEG header of the pixels that picture really has. A URL left out
    // is a 404, which is a probe that cannot say.
    const imageAnswers = new Map();

    function jpegHeader(width, height) {
        return new Uint8Array([
            0xFF, 0xD8,
            0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
            0xFF, 0xC0, 0x00, 0x11, 0x08, (height >> 8) & 0xFF, height & 0xFF, (width >> 8) & 0xFF, width & 0xFF,
            3, 1, 0x22, 0x00, 2, 0x11, 1, 3, 0x11, 1
        ]);
    }

    // The archive is asked through the same queue and spacing the add-on uses,
    // so the stub keeps those two entry points and answers from the table.
    function FakeArchiveRequest() {
        this.readyState = 0;
        this.status = 0;
        this.responseText = '';
        this.response = null;
        this.headers = {};
    }

    FakeArchiveRequest.prototype.open = function (method, url) { this.url = url; };
    FakeArchiveRequest.prototype.setRequestHeader = function (name, value) { this.headers[name] = value; };
    FakeArchiveRequest.prototype.abort = function () {};
    FakeArchiveRequest.prototype.send = function () {
        // An image is answered as bytes, the way the size probe reads it: a JPEG
        // header with the pixels that picture really has.
        const picture = imageAnswers.get(this.url);

        if (picture) {
            this.status = 206;
            this.response = jpegHeader(picture.width, picture.height);
            this.readyState = 4;
            if (this.onreadystatechange) this.onreadystatechange();
            return;
        }

        archiveCalls.push(this.url);

        const answer = archiveAnswers.get(this.url);

        if (answer === undefined) {
            this.status = 404;
        } else {
            this.status = 200;
            this.responseText = JSON.stringify(answer);
        }

        this.readyState = 4;
        if (this.onreadystatechange) this.onreadystatechange();
    };

    global.XMLHttpRequest = FakeArchiveRequest;
    global.window.mbzFetch = {
        userAgent: mbzFetch.userAgent,
        enqueueAsync: (work) => work(),
        awaitSlotAsync: async () => {},
        cacheGet: () => null,
        cacheSet: () => {}
    };

    const ownIndex = await art.fetchIndexAsync(ownMbid, groupMbid);
    assert.strictEqual(ownIndex.kind, 'release', 'a release with art of its own is not lent the group\'s');
    assert.deepStrictEqual(archiveCalls, [archiveUrl('release/' + ownMbid)], 'and the group is never asked');

    archiveCalls.length = 0;
    const borrowed = await art.fetchIndexAsync(bareMbid, groupMbid);
    assert.strictEqual(borrowed.kind, 'group', 'a release with no art uses the group\'s');
    assert.strictEqual(borrowed.count, 1, 'the group\'s images are offered');
    assert.strictEqual(borrowed.sourceId, sourceMbid, 'and the index says which release it came from');
    assert.deepStrictEqual(archiveCalls,
        [archiveUrl('release/' + bareMbid), archiveUrl('release-group/' + groupMbid)],
        'the release is asked first, the group second');

    archiveCalls.length = 0;
    const borrowedFromEmpty = await art.fetchIndexAsync(emptyMbid, groupMbid);
    assert.strictEqual(borrowedFromEmpty.kind, 'group',
        'an index with no approved image borrows the group too');

    archiveCalls.length = 0;
    const groupOnly = await art.fetchIndexAsync('', groupMbid);
    assert.strictEqual(groupOnly.kind, 'group', 'artwork: false asks the group alone');
    assert.deepStrictEqual(archiveCalls, [archiveUrl('release-group/' + groupMbid)], 'and never the release');

    await assert.rejects(art.fetchIndexAsync('', ''), (error) => error.mbzCode === 'missing-id',
        'no ID at all is refused before any request');

    await assert.rejects(art.fetchIndexAsync(bareMbid, sourceMbid),
        (error) => error.mbzCode === 'no-art' && /release group/.test(error.message),
        'both empty is one sentence about the release group');

    global.window.mbzFetch = mbzFetch;

    // One size into the tag, one download for two tracks.
    const first = fakeTrack('C:\\Music\\A\\01.mp3');
    const second = fakeTrack('C:\\Music\\A\\02.mp3');
    const tagRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [first, second], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(downloads.length, 1, 'one download per size, however many tracks');
    assert.strictEqual(tagRun.choices[0].written, 2, 'both tracks are written');
    assert.strictEqual(tagRun.tempFiles.length, 1, 'the temp file is named for the window to delete');
    assert.strictEqual(first.commits, 1, 'one commit per track');
    assert.strictEqual(first.added[0].coverStorage, 0, 'the commit puts the art in the tag');
    assert.strictEqual(first.added[0].moved, false, 'and the move into the tag is not asked for');
    assert.strictEqual(tagRun.choices[0].stored.movedIntoTag, false,
        'which the report says, so a format the host changed is placed');

    // The tag's picture is the host's, not necessarily the downloaded file: the
    // press measures both, once per size (0.9.0-rc18).
    assert.strictEqual(tagRun.choices[0].stored.givenBytes, IMAGE_BYTES,
        'the file the size downloaded is measured');
    assert.strictEqual(tagRun.choices[0].stored.givenType, 'image/jpeg',
        'with the format its own name says');
    assert.strictEqual(tagRun.choices[0].stored.tagBytes, IMAGE_BYTES,
        'and so is the picture the host says it stored');
    assert.strictEqual(tagRun.choices[0].stored.tagType, 'image/jpeg',
        'with the format its store names');
    assert.strictEqual(tagRun.choices[0].stored.grown, IMAGE_BYTES,
        'and how much the track grew by writing it');

    // A host that stores the picture its own way is visible, not assumed away:
    // 47 kB handed over, 273 kB of PNG in the tag.
    const converting = fakeTrack('C:\\Music\\A\\44.mp3');
    // A host that stores the picture its own way does it in the commit, which
    // is where MediaMonkey writes the artwork into the tag (0.9.0-rc23).
    converting.commitAsync = async function () {
        this.commits++;

        const picture = this.added[this.added.length - 1];

        if (picture) {
            picture.coverStorage = 0;
            picture.pictureType = 'image/png';
            picture.bytes = TAG_BYTES;
        }

        fileSizes.set(this.path, (fileSizes.get(this.path) || IMAGE_BYTES) + TAG_BYTES);
    };

    const convertedRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [converting], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.deepStrictEqual(convertedRun.choices[0].stored, {
        givenBytes: IMAGE_BYTES,
        givenType: 'image/jpeg',
        addedType: 'image/jpeg',
        addedBytes: IMAGE_BYTES,
        addedStorage: 1,
        tagBytes: TAG_BYTES,
        tagType: 'image/png',
        frontCovers: 1,
        movedIntoTag: false,
        grown: TAG_BYTES
    }, 'what the host kept is recorded beside what it was given');

    // The add answered a JPEG and the tag holds a PNG: this is the one shape of
    // answer that places the change at the commit rather than at the add
    // (0.9.0-rc24).
    assert.notStrictEqual(convertedRun.choices[0].stored.addedType,
        convertedRun.choices[0].stored.tagType,
        'the add and the commit are told apart, so the report can say which changed the picture');

    // The host is given the file under a name that says what the image is. The
    // name a temp path carries says nothing, and that is what came back as a
    // PNG in the tag (0.9.0-rc19).
    const namelessTemp = global.app.utils.getTempFilePathAsync;
    global.app.utils.getTempFilePathAsync = async () => 'C:\\Temp\\mm_778812';

    const named = fakeTrack('C:\\Music\\A\\45.mp3');
    const namedRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [named], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    global.app.utils.getTempFilePathAsync = namelessTemp;

    assert.strictEqual(named.added[0].source, 'C:\\Temp\\mm_778812.jpg',
        'the host is handed a file named for the JPEG it holds');
    assert.deepStrictEqual(namedRun.tempFiles, ['C:\\Temp\\mm_778812.jpg'],
        'and that is the file the window sweeps');

    // A front cover already there is kept unless replace is ticked.
    const covered = fakeTrack('C:\\Music\\A\\03.mp3', [{ coverType: 0 }]);
    const keptRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [covered], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(keptRun.choices[0].kept, 1, 'a track with a front cover is kept');
    assert.strictEqual(covered.added.length, 0, 'and nothing is added to it');

    const replacedRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [covered], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(replacedRun.choices[0].written, 1, 'the replace tick writes over it');

    // The host's cover list is a `CoverList`, not an array: a length, indexes
    // under its lock, and `removeAsync` to take a cover off the track. Read as
    // an array it held nothing, so a front cover already there was never seen:
    // the replace tick added a second picture and the report measured whichever
    // the list put first — the PNG that was there, not the JPEG just written
    // (0.9.0-rc20).
    function fakeCoverList(covers) {
        const items = covers.slice();

        return {
            get length() { return items.length; },
            getValue: (index) => items[index],
            locked: (func) => func(),
            removeAsync: async function (cover) {
                const at = items.indexOf(cover);
                if (at < 0) return 0;
                items.splice(at, 1);
                return 1;
            },
            items: items
        };
    }

    assert.strictEqual(art.listCovers([{ id: 1 }]).length, 1, 'an array is read as it is');
    assert.strictEqual(art.listCovers(fakeCoverList([{ id: 1 }, { id: 2 }])).length, 2,
        'a host list is read through its length and indexes');
    assert.deepStrictEqual(art.listCovers(null), [], 'and no list is no covers');

    const oldPng = {
        coverType: 0,
        coverStorage: 0,
        pictureType: 'image/png',
        persistentID: 'old-cover',
        bytes: TAG_BYTES,
        getSizeInfoAsync: async function () { return { size: this.bytes }; }
    };
    const hostList = fakeCoverList([oldPng]);
    const hostTrack = {
        path: 'C:\\Music\\A\\50.mp3',
        commits: 0,
        loadCoverListAsync: async () => hostList,
        addCoverAsync: async function (coverFile) {
            const cover = fakeCover(1);
            cover.source = coverFile;
            cover.persistentID = 'new-cover';
            hostList.items.push(cover);
            return cover;
        },
        commitAsync: async function () {
            this.commits++;
            hostList.items.forEach(function (cover) {
                if (cover.coverStorage === 1) cover.coverStorage = 0;
            });
        }
    };

    const hostListRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [hostTrack], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(hostListRun.choices[0].written, 1);
    assert.strictEqual(hostListRun.choices[0].replacedCovers, 1,
        'the front cover that was there is replaced, not joined');
    assert.strictEqual(hostList.items.length, 1, 'so the track is left with one front cover');
    assert.strictEqual(hostList.items[0].pictureType, 'image/jpeg',
        'the picture this press wrote');
    assert.strictEqual(hostListRun.choices[0].stored.tagType, 'image/jpeg',
        'and the report measures that picture, not the PNG it replaced');
    assert.strictEqual(hostListRun.choices[0].stored.tagBytes, IMAGE_BYTES);
    assert.strictEqual(hostListRun.choices[0].stored.addedType, 'image/jpeg',
        'what the add answered is kept, so a host that changes the picture later is placed');
    assert.strictEqual(hostListRun.choices[0].stored.addedBytes, IMAGE_BYTES);
    assert.strictEqual(hostListRun.choices[0].stored.givenType, 'image/jpeg');
    assert.strictEqual(hostTrack.commits, 1, 'one commit, after the swap');

    // The list read before the add is stale: a cover taken off through it
    // answers `0` and stays, so the tag kept two front covers and the report
    // went on measuring the PNG it had not replaced. The replace reads the
    // list again after the add and takes off every front cover but this
    // press's (0.9.0-rc22).
    const stalePng = {
        coverType: 0,
        coverStorage: 0,
        pictureType: 'image/png',
        persistentID: 'stale-cover',
        bytes: TAG_BYTES,
        getSizeInfoAsync: async function () { return { size: this.bytes }; }
    };
    const freshList = fakeCoverList([stalePng]);
    const freshItems = freshList.items;
    const staleList = {
        get length() { return freshItems.length; },
        getValue: (index) => freshItems[index],
        locked: (func) => func(),
        removeAsync: async () => 0,   // it does not hold the cover it is given
        items: freshItems
    };
    const staleTrack = {
        path: 'C:\\Music\\A\\52.mp3',
        commits: 0,
        loads: 0,
        loadCoverListAsync: async function () {
            this.loads++;
            return this.loads === 1 ? staleList : freshList;
        },
        addCoverAsync: async function (coverFile) {
            const cover = fakeCover(1);
            cover.source = coverFile;
            cover.persistentID = 'fresh-cover';
            freshItems.push(cover);
            return cover;
        },
        commitAsync: async function () {
            this.commits++;
            freshItems.forEach(function (cover) {
                if (cover.coverStorage === 1) cover.coverStorage = 0;
            });
        }
    };

    const staleRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [staleTrack], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(staleRun.choices[0].replacedCovers, 1,
        'the cover that was there is taken off through the list read after the add');
    assert.strictEqual(freshItems.length, 1, 'so the track is left with one front cover');
    assert.strictEqual(freshItems[0].persistentID, 'fresh-cover', 'the picture this press wrote');
    assert.strictEqual(staleRun.choices[0].stored.frontCovers, 1,
        'and the report knows the tag holds one');
    assert.strictEqual(staleRun.choices[0].stored.tagType, 'image/jpeg',
        'so it measures the JPEG, not the PNG it replaced');
    assert.strictEqual(staleTrack.commits, 1, 'one commit, after the swap');

    // A host that will not take the old cover off leaves two: the report says
    // that, rather than naming the format of whichever it happens to measure.
    const stuckPng = {
        coverType: 0,
        coverStorage: 0,
        pictureType: 'image/png',
        persistentID: 'stuck-cover',
        bytes: TAG_BYTES,
        getSizeInfoAsync: async function () { return { size: this.bytes }; }
    };
    const stuckList = fakeCoverList([stuckPng]);
    stuckList.removeAsync = async () => 0;
    const stuckTrack = {
        path: 'C:\\Music\\A\\53.mp3',
        commits: 0,
        loadCoverListAsync: async () => stuckList,
        addCoverAsync: async function (coverFile) {
            const cover = fakeCover(1);
            cover.source = coverFile;
            cover.persistentID = 'stuck-new';
            stuckList.items.push(cover);
            return cover;
        },
        commitAsync: async function () {
            this.commits++;
            stuckList.items.forEach(function (cover) {
                if (cover.coverStorage === 1) cover.coverStorage = 0;
            });
        }
    };

    const stuckRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [stuckTrack], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(stuckRun.choices[0].replacedCovers, 0,
        'a cover the host will not take off is not counted as replaced');
    assert.strictEqual(stuckRun.choices[0].stored.frontCovers, 2,
        'and the report is told the tag holds two front covers');

    // A host whose commit leaves the picture a file the tag only points at
    // still gets it in: the move into the tag is the fallback, it costs a
    // second commit, and the report says it was used (0.9.0-rc23).
    const fileOnly = fakeTrack('C:\\Music\\A\\54.mp3');
    fileOnly.commitAsync = async function () { this.commits++; };

    const fileOnlyRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [fileOnly], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(fileOnly.added[0].moved, true,
        'a picture the commit left a file is moved into the tag');
    assert.strictEqual(fileOnly.commits, 2, 'and committed again to write it');
    assert.strictEqual(fileOnlyRun.choices[0].stored.movedIntoTag, true,
        'which the report says, so the format a host changes is placed at the move');
    assert.strictEqual(fileOnlyRun.choices[0].stored.tagType, 'image/jpeg',
        'the picture the host was given');

    // A host that re-encodes at the add: its own answer, read before any commit,
    // already names the PNG. A report that only compared the tag with the file
    // could not tell this from a host that re-encodes at the commit (0.9.0-rc24).
    const addSidePng = fakeTrack('C:\\Music\\A\\55.mp3');
    addSidePng.addCoverAsync = async function (coverFile) {
        const cover = fakeCover(1);
        cover.source = coverFile;
        cover.pictureType = 'image/png';
        cover.bytes = TAG_BYTES;
        this.added.push(cover);
        this.covers.push(cover);
        return cover;
    };

    const addSideRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [addSidePng], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(addSideRun.choices[0].stored.addedType, 'image/png',
        'the add\'s own answer is what the report reads');
    assert.strictEqual(addSideRun.choices[0].stored.addedBytes, TAG_BYTES,
        'with the size the host named for it');
    assert.strictEqual(addSideRun.choices[0].stored.tagType, 'image/png',
        'so the add and the tag name one format');
    assert.strictEqual(addSideRun.choices[0].stored.givenType, 'image/jpeg',
        'and the file it was handed was still a JPEG: the picture changed with the add');

    // A front cover the host's own list holds keeps the track unless the tick
    // is set: the list has to be read for that to be seen at all.
    const keptList = fakeCoverList([{ coverType: 0, pictureType: 'image/png', bytes: TAG_BYTES }]);
    const keptTrack = {
        path: 'C:\\Music\\A\\51.mp3',
        commits: 0,
        loadCoverListAsync: async () => keptList,
        addCoverAsync: async () => { throw new Error('a kept cover must not be added to'); },
        commitAsync: async function () { this.commits++; }
    };

    const keptListRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [keptTrack], replace: false },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(keptListRun.choices[0].kept, 1,
        'a front cover the host list holds is seen and kept');
    assert.strictEqual(keptListRun.choices[0].written, 0);
    assert.strictEqual(keptTrack.commits, 0, 'and the track is not committed');

    // A format that cannot hold an image is skipped, never written elsewhere.
    const wav = fakeTrack('C:\\Music\\A\\04.wav', [{ coverType: 0 }]);
    const wavRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [wav], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(wavRun.choices[0].skippedFormat, 1, 'a WAV is reported as skipped');
    assert.strictEqual(wav.added.length, 0, 'and is not asked for a tag cover');

    // Two folder sizes with one name: the first file wins, the second is refused.
    const folderTracks = [fakeTrack('C:\\Music\\A\\05.mp3'), fakeTrack('C:\\Music\\A\\06.mp3')];
    const folderRun = await art.applyCoverAsync(
        { index: artIndex, tracks: folderTracks, folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover.jpg' },
            { size: '1200', where: 'folder', name: 'cover.jpg' }
        ]
    );

    assert.strictEqual(folderRun.choices[0].written, 1, 'the first name is written, once');
    assert.strictEqual(folderRun.choices[1].refused, 'name-taken',
        'the second size with the same file name is refused, not overwritten');
    assert.strictEqual(folderRun.choices[1].written, 0);

    // The file lands in the album folder: the image is downloaded into it, so
    // no path is taken from a track and nothing can land in a parent folder
    // (0.9.0-rc6).
    assert.ok(downloads.some((entry) => entry.file === 'C:\\Music\\A\\cover.jpg'),
        'the image is downloaded into the chosen folder');
    assert.strictEqual(folderRun.choices[0].file, 'C:\\Music\\A\\cover.jpg');
    assert.deepStrictEqual(folderRun.tempFiles, [],
        'a folder-only size downloads into the folder, not a temp file');
    assert.strictEqual(folderRun.choices[0].stored, null,
        'and measures nothing: a folder-only size writes no tag');

    // A folder-only size embeds nothing: no cover is made, no track is asked
    // for one, and nothing is committed, so its tag is left as it was.
    assert.deepStrictEqual(folderTracks[0].added, [],
        'the anchor is never asked for a cover');
    assert.deepStrictEqual(folderTracks[1].added, [],
        'and neither is the other track');
    assert.deepStrictEqual([folderTracks[0].covers.length, folderTracks[1].covers.length], [0, 0],
        'so no track holds a cover of its own');
    assert.deepStrictEqual([folderTracks[0].commits, folderTracks[1].commits], [0, 0],
        'and no track is committed: a folder-only size writes no tag');

    // A track that already has a front cover still gets the file: the "kept"
    // rule is about the tag, and a folder-only size was told not to write one.
    const alreadyCovered = [fakeTrack('C:\\Music\\C\\30.mp3', [{ coverType: 0 }])];
    const folderOnlyCovered = await art.applyCoverAsync(
        { index: artIndex, tracks: alreadyCovered, folder: 'C:\\Music\\C', replace: false },
        [{ size: '500', where: 'folder', name: 'front' }]
    );

    assert.strictEqual(folderOnlyCovered.choices[0].written, 1, 'the file is still written');
    assert.strictEqual(folderOnlyCovered.choices[0].kept, 0, 'and not counted as kept');
    assert.strictEqual(folderOnlyCovered.choices[0].file, 'C:\\Music\\C\\front.jpg',
        'the image is downloaded as the name set for the size');
    assert.strictEqual(alreadyCovered[0].covers.length, 1, 'its own cover is left alone');
    assert.strictEqual(alreadyCovered[0].covers[0].coverType, 0);
    assert.deepStrictEqual(alreadyCovered[0].added, [], 'and it is never asked for another');
    assert.strictEqual(alreadyCovered[0].commits, 0, 'and the track is never committed');

    // Two sizes for the folder only, as the tab can ask for: two files, and
    // still no tag write of either.
    const twoSizes = [fakeTrack('C:\\Music\\A\\14.mp3'), fakeTrack('C:\\Music\\A\\15.mp3')];
    const twoRun = await art.applyCoverAsync(
        { index: artIndex, tracks: twoSizes, folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.deepStrictEqual(twoRun.choices.map((choice) => choice.written), [1, 1],
        'both sizes write, one file each');
    assert.deepStrictEqual(twoRun.choices.map((choice) => choice.name),
        ['cover-500.jpg', 'cover-1200.jpg'], 'and each names its own file');
    assert.deepStrictEqual(twoRun.choices.map((choice) => choice.file),
        ['C:\\Music\\A\\cover-500.jpg', 'C:\\Music\\A\\cover-1200.jpg'],
        'the second size is not lost behind the first');
    assert.deepStrictEqual(twoSizes[0].added, [],
        'no cover is added for either save');
    assert.strictEqual(twoSizes[0].covers.length, 0, 'so the track holds no cover afterwards');
    assert.strictEqual(twoSizes[0].commits, 0, 'and no tag is committed for either size');
    assert.deepStrictEqual(twoSizes[1].added, [],
        'the other track is never asked for a cover');
    assert.strictEqual(twoSizes[1].commits, 0);

    // The archive's `1200` can be the `500` under another name: it lists a
    // `1200` thumbnail for a 500 px image and answers that URL with the very
    // bytes of the 500 px file. A press that asks for both writes one picture,
    // once, and says which file holds it (0.9.0-rc17).
    const smallIndex = art.parseIndex({ images: [{
        approved: true,
        front: true,
        image: 'https://archive.org/small.png',
        thumbnails: {
            '500': 'https://archive.org/small-500.jpg',
            '1200': 'https://archive.org/small-1200.jpg'
        }
    }] });

    imageAnswers.set('https://archive.org/small-500.jpg', { width: 500, height: 499 });
    imageAnswers.set('https://archive.org/small-1200.jpg', { width: 500, height: 499 });

    folderFiles.clear();
    downloads.length = 0;

    const smallRun = await art.applyCoverAsync(
        { index: smallIndex, tracks: [fakeTrack('C:\\Music\\A\\40.mp3')], folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.deepStrictEqual(smallRun.choices.map((choice) => choice.written), [1, 0],
        'the second size is not written: it is the picture the first one saved');
    assert.strictEqual(smallRun.choices[1].refused, 'same-art');
    assert.strictEqual(smallRun.choices[1].duplicates, '500',
        'and it names the size that holds the picture');
    assert.strictEqual(smallRun.choices[1].duplicateName, 'cover-500.jpg');
    assert.deepStrictEqual(downloads.map((entry) => entry.file),
        ['C:\\Music\\A\\cover-500.jpg'], 'so the picture is downloaded once and written once');
    assert.ok(!folderFiles.has('C:\\Music\\A\\cover-1200.jpg'),
        'and no second file is left behind');

    // A size that really is bigger is written: the probe says so.
    imageAnswers.set('https://archive.org/big-500.jpg', { width: 500, height: 500 });
    imageAnswers.set('https://archive.org/big-1200.jpg', { width: 1200, height: 1200 });

    const bigIndex = art.parseIndex({ images: [{
        approved: true,
        front: true,
        image: 'https://archive.org/big.png',
        thumbnails: {
            '500': 'https://archive.org/big-500.jpg',
            '1200': 'https://archive.org/big-1200.jpg'
        }
    }] });

    folderFiles.clear();
    downloads.length = 0;

    const bigRun = await art.applyCoverAsync(
        { index: bigIndex, tracks: [fakeTrack('C:\\Music\\A\\41.mp3')], folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.deepStrictEqual(bigRun.choices.map((choice) => choice.written), [1, 1],
        'a size that really is bigger is written');
    assert.deepStrictEqual(downloads.map((entry) => entry.file),
        ['C:\\Music\\A\\cover-500.jpg', 'C:\\Music\\A\\cover-1200.jpg']);

    // An index with no `1200` steps up to the original; when that is the 500 px
    // picture too, the second size is still the picture already saved.
    imageAnswers.set('https://archive.org/old-500.jpg', { width: 500, height: 500 });
    imageAnswers.set('https://archive.org/old-original.jpg', { width: 491, height: 500 });

    const oldIndex = art.parseIndex({ images: [{
        approved: true,
        front: true,
        image: 'https://archive.org/old-original.jpg',
        thumbnails: { '500': 'https://archive.org/old-500.jpg' }
    }] });

    folderFiles.clear();
    downloads.length = 0;

    const oldRun = await art.applyCoverAsync(
        { index: oldIndex, tracks: [fakeTrack('C:\\Music\\A\\42.mp3')], folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.strictEqual(oldRun.choices[0].written, 1, 'the 500 is written');
    assert.strictEqual(oldRun.choices[1].refused, 'same-art',
        'and the original a missing 1200 steps up to is the same picture');

    // A probe that cannot read the picture changes nothing: the size is written
    // as it always was, never guessed away.
    folderFiles.clear();
    downloads.length = 0;

    const unknownRun = await art.applyCoverAsync(
        { index: artIndex, tracks: [fakeTrack('C:\\Music\\A\\43.mp3')], folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.deepStrictEqual(unknownRun.choices.map((choice) => choice.written), [1, 1],
        'a size whose picture the probe could not read is written');

    // The overwrite tick replaces the file: `checkExistence` false did not do
    // that on the host, so the file of that name goes before the save.
    folderFiles.add('C:\\Music\\A\\folder.jpg');
    removedFiles.length = 0;

    const replaceFile = [fakeTrack('C:\\Music\\A\\20.mp3')];
    const overwriteRun = await art.applyCoverAsync(
        { index: artIndex, tracks: replaceFile, folder: 'C:\\Music\\A', overwrite: true },
        [{ size: '500', where: 'folder', name: 'folder' }]
    );

    assert.deepStrictEqual(removedFiles, ['C:\\Music\\A\\folder.jpg'],
        'the file of that name is deleted before the save');
    assert.strictEqual(overwriteRun.choices[0].file, 'C:\\Music\\A\\folder.jpg',
        'and the image is written as folder.jpg, not folder_2.jpg');
    assert.deepStrictEqual(replaceFile[0].added, [], 'no track is asked for a cover');
    assert.strictEqual(overwriteRun.choices[0].replaced, true, 'the report says the file was replaced');
    assert.strictEqual(overwriteRun.choices[0].name, 'folder.jpg');

    // A file that was kept, not replaced, is written beside it under the next
    // free name, and reported under that name — the name it was asked for would
    // have been a lie.
    folderFiles.add('C:\\Music\\A\\kept.jpg');

    const keptFile = [fakeTrack('C:\\Music\\A\\21.mp3')];
    const keptFileRun = await art.applyCoverAsync(
        { index: artIndex, tracks: keptFile, folder: 'C:\\Music\\A' },
        [{ size: '500', where: 'folder', name: 'kept' }]
    );

    assert.strictEqual(keptFileRun.choices[0].file, 'C:\\Music\\A\\kept_2.jpg');
    assert.strictEqual(keptFileRun.choices[0].name, 'kept_2.jpg',
        'the report names the file that is actually in the folder');
    assert.strictEqual(keptFileRun.choices[0].replaced, false, 'and nothing is called replaced');
    assert.ok(folderFiles.has('C:\\Music\\A\\kept.jpg'), 'the file that was there is kept');

    // A file that will not go — open in another program — is refused before
    // anything is downloaded, rather than reported as replaced.
    folderFiles.add('C:\\Music\\A\\locked.jpg');

    const canDelete = global.app.filesystem;
    global.app.filesystem = hostFilesystem(null, async () => { throw new Error('in use'); });

    const locked = [fakeTrack('C:\\Music\\A\\22.mp3')];
    const lockedRun = await art.applyCoverAsync(
        { index: artIndex, tracks: locked, folder: 'C:\\Music\\A', overwrite: true },
        [{ size: '500', where: 'folder', name: 'locked' }]
    );

    global.app.filesystem = canDelete;

    assert.strictEqual(lockedRun.choices[0].refused, 'file-locked', 'the size is refused');
    assert.match(lockedRun.choices[0].message, /could not be replaced/, 'with its own sentence');
    assert.strictEqual(lockedRun.choices[0].written, 0, 'and nothing is written beside it');
    assert.strictEqual(locked[0].added.length, 0, 'no track is asked for a cover');
    assert.ok(!downloads.some((entry) => entry.file === 'C:\\Music\\A\\locked.jpg'),
        'and nothing is downloaded over the file that would not go');

    // A chosen folder that is not the first track's: the file goes there, and
    // no track is asked for a cover either way.
    const spread = [fakeTrack('C:\\Music\\A\\10.mp3'), fakeTrack('C:\\Music\\B\\11.mp3')];
    const spreadRun = await art.applyCoverAsync(
        { index: artIndex, tracks: spread, folder: 'C:\\Music\\B' },
        [{ size: '500', where: 'folder', name: 'front.jpg' }]
    );

    assert.strictEqual(spreadRun.choices[0].written, 1, 'the file is written once');
    assert.strictEqual(spreadRun.choices[0].file, 'C:\\Music\\B\\front.jpg',
        'into the folder the tab chose, whichever track sits in it');
    assert.deepStrictEqual([spread[0].added, spread[1].added], [[], []],
        'and no track is touched: only the file is written');
    assert.deepStrictEqual([spread[0].commits, spread[1].commits], [0, 0],
        'nothing is committed for the folder-only size');

    // One size, both places: the tag copy on every track and one file in the
    // album folder, from the one download.
    folderFiles.clear();

    const duo = [fakeTrack('C:\\Music\\A\\12.mp3'), fakeTrack('C:\\Music\\A\\13.mp3')];
    const bothRun = await art.applyCoverAsync(
        { index: artIndex, tracks: duo, folder: 'C:\\Music\\A' },
        [{ size: '500', where: 'both', name: 'folder' }]
    );

    assert.strictEqual(bothRun.choices[0].where, 'both', 'the choice keeps its destination');
    assert.strictEqual(bothRun.choices[0].written, 2, 'both tracks are written');
    assert.strictEqual(bothRun.choices[0].name, 'folder.jpg', 'the file name is the one set for it');
    assert.strictEqual(duo[0].added.length, 1,
        'the track carries the tag copy and nothing else');
    assert.strictEqual(duo[0].added[0].source, 'C:\\Music\\A\\folder.jpg',
        'from the one download, which went into the album folder');
    assert.strictEqual(duo[0].added[0].coverStorage, 0, 'the tag copy is in the tag');
    assert.strictEqual(duo[0].added[0].moved, false, 'without a move of its own');
    assert.deepStrictEqual(duo[0].removed, [], 'and nothing is taken back off the track');
    assert.strictEqual(duo[1].added.length, 1, 'the other track gets the tag copy too');
    assert.strictEqual(duo[1].added[0].coverStorage, 0,
        'and the other track\'s copy is in its own tag');

    // A stored `both` is read back as it was written.
    const bothSetting = art.normalizeSetting({
        version: art.readCoverSetting().version,
        sizes: { '500': { where: 'both', name: 'folder' } }
    });

    assert.strictEqual(bothSetting.sizes['500'].where, 'both', 'the setting keeps a both size');

    // A folder size with no folder is refused, never written to a guessed path.
    const noFolder = await art.applyCoverAsync(
        { index: artIndex, tracks: [fakeTrack('C:\\Music\\A\\07.mp3')], folder: '' },
        [{ size: '500', where: 'folder', name: 'cover.jpg' }]
    );

    assert.strictEqual(noFolder.choices[0].refused, 'no-folder');

    // One failing track is reported while the rest still commit.
    const failing = fakeTrack('C:\\Music\\A\\08.mp3');
    failing.addCoverAsync = async () => { throw new Error('no'); };
    const survivor = fakeTrack('C:\\Music\\A\\09.mp3');
    const mixed = await art.applyCoverAsync(
        { index: artIndex, tracks: [failing, survivor], replace: true },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(mixed.choices[0].failed.length, 1, 'the failure is kept');
    assert.strictEqual(mixed.choices[0].written, 1, 'and the other track still writes');
    assert.strictEqual(survivor.commits, 1);

    console.log('cover-path regression test passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
