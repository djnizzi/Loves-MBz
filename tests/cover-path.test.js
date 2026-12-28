'use strict';

/*
 * Regression guard for the artwork path (0.9.0).
 *
 * Artwork is the add-on's second write path, and in 0.9.0 it writes one thing:
 * a file in the album folder. MediaMonkey stores its own PNG in a tag whatever
 * picture it is handed — a 500 px JPEG of 76.9 kB went in through
 * `addCoverAsync` and the add itself answered 402.0 kB of `image/png`
 * (0.9.0-rc24) — and no artwork setting or documented call sets the stored
 * picture's format. So the guard pins both halves of that decision: the engine
 * downloads into the album folder, and neither it nor the window adds, moves or
 * commits a cover.
 *
 * Tags and native fields stay with `mbzApply.applySelectionAsync`, so this test
 * also pins the split: no cover call on the tag path, no tag write on the
 * artwork path, and never an album or artist row from the artwork.
 *
 * Run: node tests/cover-path.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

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
const dialogCode = stripComments(read(path.join('dialogs', 'dlgMBzTag.js')));
const dialogHtml = read(path.join('dialogs', 'dlgMBzTag.html'));
const configSource = read('config.js');
const configHtml = read('config.html');

/* -------------------------------------------------------------------------- *
 * Source shape
 * -------------------------------------------------------------------------- */

for (const name of ['coverSizes', 'readCoverSetting', 'writeCoverSetting', 'parseIndex',
    'chooseImage', 'proposeFolder', 'fileNameFor', 'applyCoverAsync', 'fetchIndexAsync',
    'fetchGroupIndexAsync', 'imageDimensions', 'measureAsync', 'typedTempPath', 'downloadAsync']) {
    assert.strictEqual(typeof art[name], 'function', name + ' must be exported');
}

// The split: the tag engine knows nothing about covers.
assert.doesNotMatch(applyCode, /coverartarchive|addCoverAsync|loadCoverListAsync|move2TagAsync/,
    'mbzApply must not touch cover art');
assert.doesNotMatch(artCode, /setExtendedTagsAsync|ExtendedTags/,
    'mbzArt must not write extended tags');

/*
 * 0.9.0 writes no tag. Not one cover call: no add, no move into the tag, no
 * commit, and no reading of a track's cover list to decide what to do with it.
 * A tag copy would be MediaMonkey's own PNG at five times the size of the JPEG
 * it was handed, and every release that shipped one did exactly that.
 */
assert.doesNotMatch(artCode, /addCoverAsync/,
    'the artwork path must not add a cover to a track in this release');
assert.doesNotMatch(artCode, /move2TagAsync/,
    'nor move a picture into the tag');
assert.doesNotMatch(artCode, /commitAsync/,
    'nor commit a track: a file in the folder writes no tag');
assert.doesNotMatch(artCode, /loadCoverListAsync|applyCovers2AlbumAsync/,
    'nor read or replace a track\'s cover list');
assert.doesNotMatch(dialogCode, /addCoverAsync|move2TagAsync|applyCovers2AlbumAsync/,
    'the window writes no cover either');

// Library rows belong to mbzMbgid, and artwork writes none of them.
assert.doesNotMatch(artCode, /setAlbumGuidAsync|setArtistGuidAsync/,
    'artwork must never write a library row');
assert.doesNotMatch(artCode, /\bAlbums\b|\bArtists\b/,
    'artwork must not name a library table');
assert.doesNotMatch(artCode, /UPDATE\s+|INSERT\s+INTO/i,
    'artwork must not write SQL');

// A tag destination is refused, not turned into a file the reader did not ask
// for: a window left open across the change can still hand one over.
assert.match(artCode, /if \(choice\.where === 'tag' \|\| choice\.where === 'both'\) \{\s*result\.refused = 'no-tag-write';/,
    'a tag row is refused, not silently written into the folder');
assert.match(dialogCode, /choice\.refused === 'no-tag-write'[\s\S]{0,300}?not into tags/,
    'and the window says so in its own words');

// The queue and spacing are shared: the archive is a second host, not a second
// way of asking.
assert.strictEqual(typeof mbzFetch.enqueueAsync, 'function', 'the queue must be exported');
assert.strictEqual(typeof mbzFetch.awaitSlotAsync, 'function', 'the spacing must be exported');
assert.match(mbzFetch.userAgent, /LovesMBz/, 'the User-Agent must be exported');
assert.match(artCode, /fetch\.enqueueAsync\(/, 'the archive request must join the queue');
assert.match(artCode, /fetch\.awaitSlotAsync\(/, 'and take a slot');

// A size is a download into the album folder, never a cover on a track:
// `saveToFileFolder` needs a `Cover`, a `Cover` belongs to a track's list, and
// every way of getting one for it wrote the image into that track's tag
// (0.9.0-rc12, rc14). The add → save → take-it-back-off sequence also stalled
// the second size of a press (0.9.0-rc15).
assert.doesNotMatch(artCode, /saveToFileFolder/,
    'a size never borrows the host cover API');
assert.doesNotMatch(artCode, /dropCoverAsync|cover-stuck/,
    'and no cover is added only to be taken back off');
assert.doesNotMatch(artCode, /canFileStoreImages/,
    'a file in the folder is not a track\'s format question');
assert.match(artCode, /async function saveFileAsync[\s\S]{0,2400}?downloadIntoAsync\(url, place\.path, sizeKey\)/,
    'the image is downloaded straight into the file the size names');
assert.match(artCode, /result\.written = 1;\s*\n\s*rememberPicture\(pictures, picture, sizeKey, result\.name\);/,
    'a size writes one file and touches no track');
assert.match(dialogCode, /var plan = \{\s*index: cover\.index,\s*folder: coverFolderValue\(\),\s*overwrite: cover\.overwrite\s*\};/,
    'the window hands the engine an index, a folder and the overwrite answer');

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

// The window's preview is downloaded into a temp file named for the image it
// holds, because `getTempFilePathAsync` names a temp file and not an image.
assert.match(artCode, /function typedTempPath\(temp, url\)/,
    'a temp file is named for the image its URL serves');
assert.match(artCode, /return downloadIntoAsync\(url, typedTempPath\(file, url\), sizeKey\);/,
    'and the preview downloads into that name');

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
assert.strictEqual(defaults.sizes['500'].where, 'folder', '500 into the album folder by default');
assert.strictEqual(defaults.sizes['500'].name, 'cover-500');
assert.strictEqual(defaults.sizes['250'].where, 'off', 'the other sizes are off by default');

const names = art.coverSizes().map((size) => size.name);
assert.deepStrictEqual(names, ['cover-250', 'cover-500', 'cover-1200', 'cover-original'],
    'the default names are distinct, so turning a second size on cannot share a file');

assert.deepStrictEqual(art.normalizeSetting({ version: 99, sizes: {} }).sizes['500'].where, 'folder',
    'a setting from another version falls back to the defaults');

// A destination this build does not write is off: `tag` and `both` were rc
// sizes, and turning one into a folder file would save what nobody asked for.
assert.strictEqual(art.normalizeSetting({
    version: 1,
    sizes: { '500': { where: 'somewhere', name: 'cover-500' } }
}).sizes['500'].where, 'off', 'an unknown destination is off');

for (const gone of ['tag', 'both']) {
    assert.strictEqual(art.normalizeSetting({
        version: 1,
        sizes: { '500': { where: gone, name: 'cover-500' } }
    }).sizes['500'].where, 'off', 'a stored ' + gone + ' size is off, not a file');
}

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

assert.deepStrictEqual(art.normalizeSetting({ version: 1, sizes: {
    '500': { where: 'folder', name: 'cover.jpg' }
} }).sizes['1200'], { where: 'off', name: 'cover-1200' },
    'a size the stored map leaves out is off, with its default name');

const roundTrip = art.normalizeSetting({
    version: 1,
    sizes: {
        '250': { where: 'off', name: 'cover-250' },
        '500': { where: 'folder', name: 'cover.jpg' },
        '1200': { where: 'off', name: 'cover-1200' },
        original: { where: 'folder', name: 'art' }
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

/* -------------------------------------------------------------------------- *
 * The archive index
 * -------------------------------------------------------------------------- */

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

// The preview's temp name says what the picture is, and nothing about a tag.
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

assert.strictEqual(art.parseIndex({ images: [{ approved: true, thumbnails: { small: 'a', large: 'b' } }] })
    .images[0].thumbnails['250'], 'a', 'the deprecated `small` alias reads as 250');
assert.strictEqual(art.parseIndex({ images: [{ approved: true, thumbnails: { large: 'b' } }] })
    .images[0].thumbnails['500'], 'b', 'and `large` as 500');

/* -------------------------------------------------------------------------- *
 * The gate
 * -------------------------------------------------------------------------- */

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

assert.strictEqual(art.parseIndex({
    images: [], release: 'https://musicbrainz.org/release/' + sourceMbid
}).sourceId, sourceMbid, 'a release-group index carries its source release');
assert.strictEqual(art.parseIndex({ images: [] }).kind, 'release', 'a bare payload is a release index');
assert.strictEqual(art.describeIndex({ kind: 'group', images: [{}], sourceId: sourceMbid }).from, 'group',
    'the tab can tell a borrowed cover from the release\'s own');

/* -------------------------------------------------------------------------- *
 * Names
 * -------------------------------------------------------------------------- */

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

/* -------------------------------------------------------------------------- *
 * The folder proposal
 * -------------------------------------------------------------------------- */

const proposal = art.proposeFolder([
    { path: 'C:\\Music\\Abbey Road\\01.mp3' },
    { path: 'C:\\Music\\Other\\02.mp3' },
    { path: 'C:\\Music\\Abbey Road\\03.mp3' },
    { path: 'C:\\Music\\Abbey Road\\04.mp3' }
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
assert.strictEqual(art.proposeFolder([{ track: 'no path' }]).total, 0, 'a track with no path is ignored');

/* -------------------------------------------------------------------------- *
 * The configuration page
 * -------------------------------------------------------------------------- */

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
// page its list.
assert.match(configSource, /function hostControl/, 'every host control is asked for through one guarded helper');
assert.doesNotMatch(stripComments(configSource),
    /if \(typeof initializeControl === 'function'\) initializeControl\(/,
    'and never called bare');
assert.match(configSource, /this\.drawCovers\(doc, coverHost, coverTable\(host\)\)/,
    'the cover group draws in its own container');
assert.doesNotMatch(stripComments(configSource), /mbzConfigNote|Each size is written once per album/,
    'the group carries no helper text');
assert.match(configSource, /function dressControl/, 'and dresses its own controls');
assert.match(configSource, /node\.appendChild\(dressControl\(input\)\)/,
    'the name field included');
assert.doesNotMatch(stripComments(configSource), /applyCoverAsync|addCoverAsync|commitAsync/,
    'the configuration page must not write artwork');

// The destination offers the folder and off, and nothing this release cannot
// write: a `tag` row would be a promise the add-on cannot keep.
assert.match(configSource, /var COVER_WHERE = \['off', 'folder'\]/,
    'the configuration page accepts only a size that goes to the folder');
assert.match(configSource, /value: 'folder', text: phrase\('Into the album folder'\)/,
    'and offers it in the destination dropdown');
assert.doesNotMatch(stripComments(configSource), /Into the tag|value: 'tag'|value: 'both'/,
    'no tag or both destination is drawn');
assert.match(configSource, /where !== 'folder'/,
    'only a folder size takes a file name, so only it can clash');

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
    { version: 1, sizes: { '500': { where: 'tag', name: 'cover.jpg' } } },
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

/* -------------------------------------------------------------------------- *
 * The window
 * -------------------------------------------------------------------------- */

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
assert.match(dialogCode, /art\.coverSizes\(\)/, 'the setting decides which sizes are offered');
assert.match(dialogCode, /art\.proposeFolder\(/, 'the folder is proposed from the selection');
assert.match(dialogCode, /art\.applyCoverAsync\(plan, choices\)\.then\(/, 'artwork is written by the engine');
assert.match(dialogCode, /function coverDestinationText\(\) \{\s*return _\('Into the album folder'\);/, 
    'the tab names the one destination this release writes');

// The folder picker is the window's own dropdown: the host's `Dropdown` came
// out in the cover tab as a bare white box under the row, and a native select's
// list belongs to the browser. The chosen path lives on the node, which is what
// the write reads.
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
// told to replace it. There is no replace-the-cover tick any more: a tag is not
// written, so a track's cover is not this window's to replace.
assert.match(dialogCode, /Replace a file of that name already in the album folder/, 'the tab offers the overwrite tick');
assert.match(dialogCode, /cover\.overwrite = coverChecked\(overwriteBox\)/, 'which is this press\'s answer');
assert.match(dialogCode, /overwrite: cover\.overwrite/, 'and is handed to the write');
assert.match(dialogCode, /if \(choice\.replaced && choice\.written\)/,
    'the replaced sentence is only said when a file really went');
assert.match(dialogCode, /show\(UI\.coverOverwriteRow, true\)/, 'shown with the sizes it applies to');
assert.doesNotMatch(stripComments(dialogCode), /coverReplace|Replace the front cover/,
    'the window offers no replace-the-cover tick: it writes no tag');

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

// The report says what was written, and nothing about a tag copy: there is no
// host picture to measure any more.
assert.match(dialogCode, /function coverReportText\(result\)/,
    'the report has one sentence per destination');
assert.match(dialogCode, /Wrote %s into the album folder as %s\./,
    'it names the file that was written');
assert.doesNotMatch(stripComments(dialogCode), /coverStoredText|tagBytes|tagType|MediaMonkey stored its own/,
    'and says nothing about what a tag holds');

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
assert.match(dialogCode, /sweepCoverTemps\(\);\s*start\(\);/, 'swept before the window reads anything');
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
assert.match(dialogCode, /art\.downloadAsync\(choice\.url\)\.then\(/, 'and so is the preview download');
assert.match(dialogCode, /typeof listed\.then !== 'function'/,
    'a host that hands back no promise leaves the library line empty');
assert.doesNotMatch(dialogCode, /return downloadPreviewAsync\(token\)/,
    'the preview is its own work, not a promise handed to the reader of the index');

/* -------------------------------------------------------------------------- *
 * The write path, against fake folders
 * -------------------------------------------------------------------------- */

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
    }
};

global.window.mbzFetch = mbzFetch;
global.window.mbzArt = art;

// The album folder as the host sees it: the names taken, and whether the file
// of that name is still there.
const folderFiles = new Set();
const removedFiles = [];

function hostFilesystem(exists, remove) {
    return {
        fileExistsAsync: async (path) => (exists ? exists(path) : folderFiles.has(path)),
        getFileSizeAsync: async () => 47000,
        deleteFileAsync: async (path) => {
            if (remove) return remove(path);
            if (!folderFiles.has(path)) throw new Error('no such file');
            folderFiles.delete(path);
            removedFiles.push(path);
        }
    };
}

global.app.filesystem = hostFilesystem();

/*
 * A track that refuses every artwork call.
 *
 * 0.9.0 writes a file and no tag, so the write is handed tracks only to know
 * where they are. A cover call on one of these is the bug this guard exists for,
 * so they throw instead of counting.
 */
function untouchableTrack(file) {
    const refuse = () => { throw new Error('the artwork path must not touch a track'); };

    return {
        path: file,
        addCoverAsync: refuse,
        commitAsync: refuse,
        loadCoverListAsync: refuse
    };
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
    const frontImage = (url) => ({
        approved: true, front: true, image: url, thumbnails: { '500': url + '-500.jpg' }
    });

    archiveAnswers.set(archiveUrl('release/' + ownMbid), { images: [frontImage('https://archive.org/own.png')] });
    archiveAnswers.set(archiveUrl('release/' + emptyMbid), { images: [] });
    archiveAnswers.set(archiveUrl('release-group/' + groupMbid), {
        images: [frontImage('https://archive.org/group.png')],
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

    // ---------------------------------------------------------------------
    // One size into the album folder
    // ---------------------------------------------------------------------

    const tracks = [untouchableTrack('C:\\Music\\A\\01.mp3'), untouchableTrack('C:\\Music\\A\\02.mp3')];
    const run = await art.applyCoverAsync(
        { index: artIndex, tracks: tracks, folder: 'C:\\Music\\A' },
        [{ size: '500', where: 'folder', name: 'cover-500' }]
    );

    assert.strictEqual(downloads.length, 1, 'one download per size, however many tracks');
    assert.strictEqual(run.choices[0].written, 1, 'the file is written once');
    assert.strictEqual(run.choices[0].where, 'folder');
    assert.strictEqual(run.choices[0].file, 'C:\\Music\\A\\cover-500.jpg');
    assert.strictEqual(run.choices[0].name, 'cover-500.jpg', 'the report names the file on disk');
    assert.ok(downloads.some((entry) => entry.file === 'C:\\Music\\A\\cover-500.jpg'),
        'the image is downloaded into the chosen folder');
    assert.strictEqual(tempFiles, 0, 'and not into a temp file: no tag is built from it');
    assert.strictEqual(run.tempFiles, undefined, 'so the press hands the window no temp file to sweep');
    assert.strictEqual(run.choices[0].stored, undefined, 'and measures nothing: there is no tag copy');

    // A tag row is refused rather than turned into a file nobody asked for: a
    // window left open across the change can still hand one over.
    downloads.length = 0;

    const tagRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
        [{ size: '500', where: 'tag', name: 'cover-500' }]
    );

    assert.strictEqual(tagRun.choices[0].refused, 'no-tag-write', 'a tag size is refused by name');
    assert.strictEqual(tagRun.choices[0].written, 0);
    assert.deepStrictEqual(downloads, [], 'and nothing is downloaded or written for it');

    const bothRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
        [{ size: '500', where: 'both', name: 'cover-500' }]
    );

    assert.strictEqual(bothRun.choices[0].refused, 'no-tag-write', 'a stored `both` size is refused too');

    // One refused size does not take the rest of the press with it.
    folderFiles.clear();

    const mixedWhere = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'tag', name: 'cover-500' },
            { size: '1200', where: 'folder', name: 'cover-1200' }
        ]
    );

    assert.deepStrictEqual(mixedWhere.choices.map((choice) => choice.refused),
        ['no-tag-write', '']);
    assert.strictEqual(mixedWhere.choices[1].written, 1, 'the folder size is still written');

    // A folder size with no folder is refused, never written to a guessed path.
    const noFolder = await art.applyCoverAsync(
        { index: artIndex, folder: '' },
        [{ size: '500', where: 'folder', name: 'cover.jpg' }]
    );

    assert.strictEqual(noFolder.choices[0].refused, 'no-folder');

    // Two sizes with one name: the first file wins, the second is refused.
    folderFiles.clear();
    downloads.length = 0;

    const folderRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
        [
            { size: '500', where: 'folder', name: 'cover.jpg' },
            { size: '1200', where: 'folder', name: 'cover.jpg' }
        ]
    );

    assert.strictEqual(folderRun.choices[0].written, 1, 'the first name is written, once');
    assert.strictEqual(folderRun.choices[1].refused, 'name-taken',
        'the second size with the same file name is refused, not overwritten');
    assert.strictEqual(folderRun.choices[1].written, 0);

    // Two sizes for the folder, as the tab can ask for: two files.
    folderFiles.clear();
    downloads.length = 0;

    const twoRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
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
        { index: smallIndex, folder: 'C:\\Music\\A' },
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
        { index: bigIndex, folder: 'C:\\Music\\A' },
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
        { index: oldIndex, folder: 'C:\\Music\\A' },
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
        { index: artIndex, folder: 'C:\\Music\\A' },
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

    const overwriteRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A', overwrite: true },
        [{ size: '500', where: 'folder', name: 'folder' }]
    );

    assert.deepStrictEqual(removedFiles, ['C:\\Music\\A\\folder.jpg'],
        'the file of that name is deleted before the save');
    assert.strictEqual(overwriteRun.choices[0].file, 'C:\\Music\\A\\folder.jpg',
        'and the image is written as folder.jpg, not folder_2.jpg');
    assert.strictEqual(overwriteRun.choices[0].replaced, true, 'the report says the file was replaced');
    assert.strictEqual(overwriteRun.choices[0].name, 'folder.jpg');

    // A file that was kept, not replaced, is written beside it under the next
    // free name, and reported under that name — the name it was asked for would
    // have been a lie.
    folderFiles.add('C:\\Music\\A\\kept.jpg');

    const keptFileRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A' },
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

    downloads.length = 0;

    const lockedRun = await art.applyCoverAsync(
        { index: artIndex, folder: 'C:\\Music\\A', overwrite: true },
        [{ size: '500', where: 'folder', name: 'locked' }]
    );

    global.app.filesystem = canDelete;

    assert.strictEqual(lockedRun.choices[0].refused, 'file-locked', 'the size is refused');
    assert.match(lockedRun.choices[0].message, /could not be replaced/, 'with its own sentence');
    assert.strictEqual(lockedRun.choices[0].written, 0, 'and nothing is written beside it');
    assert.ok(!downloads.some((entry) => entry.file === 'C:\\Music\\A\\locked.jpg'),
        'and nothing is downloaded over the file that would not go');

    // The preview is a temp file the window sweeps, downloaded under the name of
    // the picture it holds.
    const namelessTemp = global.app.utils.getTempFilePathAsync;
    global.app.utils.getTempFilePathAsync = async () => 'C:\\Temp\\mm_778812';

    const preview = await art.downloadAsync('https://archive.org/front-500.jpg', '500');

    global.app.utils.getTempFilePathAsync = namelessTemp;

    assert.strictEqual(preview, 'C:\\Temp\\mm_778812.jpg',
        'the preview is a temp file named for the JPEG it holds');
    assert.ok(downloads.some((entry) => entry.file === preview), 'and it is the file downloaded');

    console.log('cover-path regression test passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
