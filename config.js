/*
 * The add-on's configuration page.
 *
 * `info.json` names this file ("config": "config.js"), so MediaMonkey gives the
 * add-on a panel in Tools > Addons: the host calls load() when the panel opens
 * and save() when OK is pressed, passing the panel's node and the add-on.
 *
 * The whole page lives in its own function: MediaMonkey evaluates it inside the
 * Addons dialog, and a top-level name here would land on that dialog's window
 * beside MediaMonkey's own.
 *
 * It carries no field list. `tools/build-mmip.js` writes one into config.html
 * from `mbzApply.fieldCatalogue()`, so the only description of the fields is
 * the engine's, and the guard fails when the page's list is stale. The page
 * reads that list back and draws it.
 *
 * It cannot load the add-on's modules either. The host evaluates it from
 * dialogs/dlgAddonConfig.js, and `localRequirejs` there resolves against
 * MediaMonkey's own scripts — `localRequirejs('mbzApply')` asks for
 * `//mediamonkey5/mbzApply.js` and raises the host's exception dialog before
 * `window.configInfo` exists (rc1). The one rule the page needs — which keys a
 * stored set offers — is here in full, and the guard holds it to
 * `mbzApply.readFieldSet()` fixture for fixture. Where the engine happens to be
 * on this window, the page uses it instead.
 *
 * The page edits four settings: which fields the Tag from MusicBrainz window
 * offers, whether its toolbar button is drawn, whether the second icon — the
 * release page of the first selected track — is drawn beside it, and where each
 * size of the Cover Art Archive's front image goes. No track, no tag, no cover
 * and no native field is read or written here.
 */

(function () {
    var SETTINGS_KEY = 'lovesMBzFieldSet';
    var SETTINGS_VERSION = 1;
    var TOOLBAR_SETTING_KEY = 'lovesMBzToolbarButton';
    var RELEASE_LINK_SETTING_KEY = 'lovesMBzReleaseLinkButton';
    var STRAIGHTEN_SETTING_KEY = 'lovesMBzStraightenTypography';
    var CAPITALIZE_SETTING_KEY = 'lovesMBzCapitalizeWords';
    var COVER_SETTING_KEY = 'lovesMBzCoverArt';
    var COVER_SETTING_VERSION = 1;
    /*
     * The folder is the only place a cover is written in 0.9.0. MediaMonkey
     * stores its own PNG in a tag whatever picture it is handed, and no artwork
     * setting or documented call changes that, so a tag size is not offered
     * and a stored `tag` or `both` reads as off.
     */
    var COVER_WHERE = ['off', 'folder'];

    /* A file name, not a path: no separator, no drive letter, no `..`. */
    var COVER_NAME_PROBLEM = /[\\/:*?"<>|]|\.\./;

    /** The host's localiser, or the plain sentence on a host that has none. */
    function phrase(text) {
        return typeof _ === 'function' ? _(text) : text;
    }

    /** The engine, when this window happens to have it. */
    function engine() {
        return (typeof window !== 'undefined' && window.mbzApply) || null;
    }

    /**
     * The list the package wrote into the page, as
     * `{ key, label, scope, target }`. No list, no rows: a page that lost its
     * list must say so rather than look like an add-on with no fields.
     */
    function fieldTable(host) {
        var raw = host && host.getAttribute ? host.getAttribute('data-fields') : '';

        if (!raw) return [];

        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    /** The same rule `mbzApply.readFieldSet` applies. */
    function offered(stored, all) {
        if (!stored || typeof stored !== 'object') return all;
        if (stored.version !== SETTINGS_VERSION || !Array.isArray(stored.keys)) return all;

        for (var i = 0; i < stored.keys.length; i++) {
            if (all.indexOf(stored.keys[i]) === -1) return all;
        }

        return stored.keys.slice();
    }

    /**
     * The setting as the host hands it back. MediaMonkey's persistent store
     * keeps an object written with `app.setValue`, but `getValue` hands back
     * only scalars: the object read as `undefined`, so the panel drew every
     * field ticked again on every open (0.7.2-rc3). The set is JSON text now;
     * an object, from a host that does hand it back, is still read.
     */
    function storedSet() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) stored = app.getValue(SETTINGS_KEY, null);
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

    function readSet(all) {
        var apply = engine();

        if (apply && typeof apply.readFieldSet === 'function') return apply.readFieldSet();

        return offered(storedSet(), all);
    }

    function writeSet(keys) {
        var apply = engine();

        if (apply && typeof apply.writeFieldSet === 'function') return apply.writeFieldSet(keys);

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(SETTINGS_KEY, JSON.stringify({ version: SETTINGS_VERSION, keys: keys.slice() }));
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * The toolbar switch, the same rule `init.js` applies: only a stored
     * `false` turns the button off, so a missing or unreadable value leaves it
     * where a fresh install puts it. The button is added at start-up, so the
     * answer is read when MediaMonkey next starts.
     */
    function readToolbarButton() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(TOOLBAR_SETTING_KEY, true);
            }
        } catch (e) {
            stored = null;
        }

        return stored !== false;
    }

    function writeToolbarButton(on) {
        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(TOOLBAR_SETTING_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * The release-link switch, the same rule `init.js` applies but the other way
     * round: this icon is opt-in, so only a stored `true` adds it and a missing
     * or unreadable value leaves a fresh install without a second button.
     */
    function readReleaseLinkButton() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(RELEASE_LINK_SETTING_KEY, false);
            }
        } catch (e) {
            stored = null;
        }

        return stored === true;
    }

    function writeReleaseLinkButton(on) {
        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(RELEASE_LINK_SETTING_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * MusicBrainz's curly quotes, apostrophes and dashes are written as the
     * plain three characters when this is on, and left exactly as the release
     * spells them when it is off. Off is the default: only a stored `true`
     * changes a value, so an install that never asked writes what it always
     * wrote. The engine reads the same setting when it describes a release.
     */
    function readStraighten() {
        var apply = engine();

        if (apply && typeof apply.readStraighten === 'function') return apply.readStraighten();

        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(STRAIGHTEN_SETTING_KEY, false);
            }
        } catch (e) {
            stored = null;
        }

        return stored === true;
    }

    function writeStraighten(on) {
        var apply = engine();

        if (apply && typeof apply.writeStraighten === 'function') return apply.writeStraighten(on);

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(STRAIGHTEN_SETTING_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * The second text switch: every word's first letter raised, instead of the
     * sentence case MusicBrainz writes. Off is the default and only a stored
     * `true` changes a value, so an install that never asked writes what it
     * always wrote. The engine reads the same setting when it describes a
     * release, after the straightening switch.
     */
    function readCapitalize() {
        var apply = engine();

        if (apply && typeof apply.readCapitalize === 'function') return apply.readCapitalize();

        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(CAPITALIZE_SETTING_KEY, false);
            }
        } catch (e) {
            stored = null;
        }

        return stored === true;
    }

    function writeCapitalize(on) {
        var apply = engine();

        if (apply && typeof apply.writeCapitalize === 'function') return apply.writeCapitalize(on);

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(CAPITALIZE_SETTING_KEY, !!on);
        } catch (e) {
            return false;
        }

        return true;
    }

    /**
     * The cover list the package wrote into the page: four sizes, each with the
     * destination and name the setting holds and the default it falls back to.
     * No list, no rows: the page says so rather than offering nothing.
     */
    function coverTable(host) {
        var raw = host && host.getAttribute ? host.getAttribute('data-covers') : '';

        if (!raw) return [];

        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function cleanCoverName(value) {
        var name = String(value === undefined || value === null ? '' : value).trim();

        if (!name || name.length > 120) return '';
        if (COVER_NAME_PROBLEM.test(name)) return '';
        if (name === '.' || name === '..') return '';

        return name;
    }

    /** The setting as the host hands it back: JSON text, or an object. */
    function storedCoverSetting() {
        var stored = null;

        try {
            if (typeof app !== 'undefined' && app.getValue) {
                stored = app.getValue(COVER_SETTING_KEY, null);
            }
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

    /**
     * The same rule as `mbzArt.normalizeSetting`, with the defaults taken from
     * the generated table instead of the engine's tables: a missing setting and
     * a setting from another version fall back to the defaults; an unknown
     * destination and a name that is not a file name each fall back one value at
     * a time. A stored map is the user's answer, so a size it leaves out is off.
     */
    function normalizeCovers(stored, table) {
        var value = stored;
        var map = (value && typeof value === 'object' && value.version === COVER_SETTING_VERSION
            && value.sizes && typeof value.sizes === 'object') ? value.sizes : null;
        var sizes = {};

        table.forEach(function (size) {
            if (!map) {
                sizes[size.key] = { where: size.defaultWhere, name: size.defaultName };
                return;
            }

            var entry = map[size.key];

            if (!entry || typeof entry !== 'object') {
                sizes[size.key] = { where: 'off', name: size.defaultName };
                return;
            }

            sizes[size.key] = {
                where: COVER_WHERE.indexOf(entry.where) === -1 ? 'off' : entry.where,
                name: cleanCoverName(entry.name) || size.defaultName
            };
        });

        return { version: COVER_SETTING_VERSION, sizes: sizes };
    }

    function readCovers(table) {
        var art = (typeof window !== 'undefined' && window.mbzArt) || null;

        if (art && typeof art.readCoverSetting === 'function') return art.readCoverSetting();

        return normalizeCovers(storedCoverSetting(), table);
    }

    function writeCovers(setting) {
        var art = (typeof window !== 'undefined' && window.mbzArt) || null;

        if (art && typeof art.writeCoverSetting === 'function') return art.writeCoverSetting(setting);

        try {
            if (typeof app === 'undefined' || !app.setValue) return false;
            app.setValue(COVER_SETTING_KEY, JSON.stringify(setting));
        } catch (e) {
            return false;
        }

        return true;
    }

    /** Off / into the album folder, as the engine words them. */
    function coverOptions() {
        return [
            { value: 'off', text: phrase('Off') },
            { value: 'folder', text: phrase('Into the album folder') }
        ];
    }

    /**
     * The page's own control, dressed like the window's.
     *
     * The Addons panel's skin paints a bare `select` as a white box with text
     * the skin's own colour, which is nothing you can read. The Tag from
     * MusicBrainz window's fields are a rule under the text and no fill, so the
     * page pins that look here; `!important` because the host applies its skin
     * sheet after this page's rules.
     */
    function dressControl(node) {
        var looks = {
            'background-color': 'transparent',
            'background-image': 'none',
            'color': 'inherit',
            'border': '0',
            'border-bottom': '1px solid rgba(128, 128, 128, 0.55)',
            'border-radius': '0',
            'box-shadow': 'none',
            'font-family': 'inherit',
            'font-size': 'inherit',
            'padding': '1px 2px',
            'margin': '0',
            'height': 'auto',
            'line-height': 'inherit',
            'vertical-align': 'middle',
            'width': '100%',
            'min-width': '0'
        };

        Object.keys(looks).forEach(function (property) {
            try {
                node.style.setProperty(property, looks[property], 'important');
            } catch (e) {
                node.style[property] = looks[property];
            }
        });

        return node;
    }

    /**
     * The destination dropdown, drawn by the page.
     *
     * The Addons panel carries the host's `Checkbox` but not its `Dropdown`,
     * and a native select's list is drawn by the browser — white panel, blue
     * row, nothing a stylesheet can reach. So this is the window's dropdown
     * made here: the value with a chevron, and a list of the choices under it
     * in the skin's own colours. The chosen value lives on the node, which is
     * what `save` reads.
     */
    function dropdown(doc, options, value) {
        var node = doc.createElement('div');
        var button = doc.createElement('div');
        var chevron = doc.createElement('span');
        var list = doc.createElement('div');
        var current = 0;
        var open = false;

        options.forEach(function (option, index) {
            if (option.value === value) current = index;
        });

        node.className = 'mbzConfigPick';
        node.mbzValue = options[current].value;

        button.className = 'mbzConfigPickValue';
        button.style.cursor = 'pointer';
        button.style.padding = '1px 2px';
        button.style.borderBottom = '1px solid rgba(128, 128, 128, 0.55)';
        button.style.whiteSpace = 'nowrap';
        button.style.overflow = 'hidden';
        button.textContent = options[current].text;

        chevron.className = 'mbzConfigPickArrow';
        chevron.textContent = '\u25be';
        chevron.style.float = 'right';
        chevron.style.marginLeft = '6px';
        chevron.style.opacity = '0.8';
        button.appendChild(chevron);

        list.className = 'mbzConfigPickList';
        list.style.display = 'none';
        list.style.position = 'fixed';
        list.style.zIndex = '1000';
        list.style.padding = '2px 0';
        list.style.background = 'var(--backgroundColor, #3c3c3c)';
        list.style.border = '1px solid rgba(128, 128, 128, 0.6)';
        list.style.borderRadius = '3px';
        list.style.boxShadow = '0 6px 16px rgba(0, 0, 0, 0.45)';

        options.forEach(function (option, index) {
            var item = doc.createElement('div');

            item.className = 'mbzConfigPickItem';
            item.textContent = option.text;
            item.style.padding = '3px 10px';
            item.style.cursor = 'pointer';
            item.style.whiteSpace = 'nowrap';
            if (index === current) item.style.background = 'rgba(128, 128, 128, 0.28)';

            item.addEventListener('click', function (event) {
                if (event && event.stopPropagation) event.stopPropagation();

                current = index;
                node.mbzValue = option.value;
                button.textContent = option.text;
                button.appendChild(chevron);
                close();
            });

            list.appendChild(item);
        });

        function place() {
            if (typeof button.getBoundingClientRect !== 'function') return;

            var rect = button.getBoundingClientRect();

            list.style.minWidth = Math.max(rect.width || 0, 140) + 'px';
            list.style.left = rect.left + 'px';
            list.style.top = (rect.bottom + 2) + 'px';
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

        button.addEventListener('click', function (event) {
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

    function dropdownValue(node) {
        var options = coverOptions();

        if (node && node.mbzValue) return node.mbzValue;

        return options[0].value;
    }

    /** The page's own text field, for the same reason as the dropdown. */
    function editField(doc, value) {
        var node = doc.createElement('div');
        var input = doc.createElement('input');

        input.type = 'text';
        input.value = value;
        node.appendChild(dressControl(input));

        return node;
    }

    function editValue(node) {
        var input = node && node.querySelector ? node.querySelector('input') : null;

        return input ? String(input.value || '') : '';
    }

    function group(doc, title) {
        var box = doc.createElement('fieldset');
        var legend = doc.createElement('legend');

        legend.textContent = title;
        box.appendChild(legend);

        return box;
    }

    /** A checkbox the host draws, or a plain one if the host will not make it. */
    function checkbox(doc, checked) {
        var box = doc.createElement('div');

        box.setAttribute('data-control-class', 'Checkbox');

        var control = hostControl(box);

        if (control) {
            control.checked = !!checked;
            return box;
        }

        var input = doc.createElement('input');
        input.type = 'checkbox';
        input.checked = !!checked;
        box.appendChild(input);

        return box;
    }

    function isChecked(box) {
        if (!box) return false;
        if (box.controlClass) return !!box.controlClass.checked;

        var input = box.querySelector ? box.querySelector('input') : null;

        return !!(input && input.checked);
    }

    /**
     * The host's control for `node`, or null when this window will not make one.
     *
     * `initializeControl` throws for a control class the page does not carry —
     * the Addons dialog has its own set, and it is not the dialog's — and that
     * must cost one control its skin, never the page its list. 0.9.0-rc2 asked
     * it for a `Dropdown` here and the page drew nothing but its failure note.
     */
    function hostControl(node) {
        if (!node.controlClass && typeof initializeControl === 'function') {
            try {
                initializeControl(node);
            } catch (e) {
                // no such control here: the plain one below stands in
            }
        }

        return node.controlClass || null;
    }

    /** One drawn option: the host's checkbox, its sentence, and the row. */
    function controlRow(doc, checked, text) {
        var row = doc.createElement('div');
        var box = checkbox(doc, checked);
        var label = doc.createElement('label');

        row.className = 'mbzConfigRow';
        row.style.padding = '2px 0';
        label.textContent = text;

        row.appendChild(box);
        row.appendChild(label);

        return { box: box, label: label, text: text, row: row };
    }

    /** Says why the list is not there, in the place the list would have been. */
    function drawMessage(target, message) {
        if (!target) return;

        var doc = target.ownerDocument || (typeof document === 'undefined' ? null : document);

        target.textContent = '';

        if (!doc || typeof doc.createElement !== 'function') return;

        var line = null;

        try {
            line = doc.createElement('div');
        } catch (e) {
            return;
        }

        line.className = 'mbzConfigError';
        line.textContent = message;
        line.style.color = '#d9534f';

        target.appendChild(line);
    }

    window.configInfo = {
        /* The list of the last draw: { key, box, text }, in catalogue order. */
        rows: [],

        /* The table the package wrote into the page, as it was read. */
        fields: [],

        /* The toolbar switch: { box, label, text, row }, or null. */
        toolbar: null,

        /* The release-link switch: { box, label, text, row }, or null. */
        releaseLink: null,

        /* The straight-typography switch: { box, label, text, row }, or null. */
        straighten: null,

        /* The capitalization switch: { box, label, text, row }, or null. */
        capitalize: null,

        /* The cover rows: { key, label, where, name, defaultName }, or []. */
        covers: [],

        /* The line that names two folder sizes sharing a file name. */
        coverStatus: null,

        load: function (pnlDiv) {
            var doc = pnlDiv && (pnlDiv.ownerDocument
                || (typeof document === 'undefined' ? null : document));
            var rows = pnlDiv && pnlDiv.querySelector
                ? pnlDiv.querySelector('[data-id="mbzConfigRows"]')
                : null;
            var host = rows || pnlDiv;

            this.rows = [];
            this.fields = [];
            this.toolbar = null;
            this.releaseLink = null;
            this.straighten = null;
            this.capitalize = null;
            this.covers = [];
            this.coverStatus = null;

            if (!doc || !host) return;

            try {
                this.draw(doc, host);
            } catch (e) {
                // A list that will not draw must not leave a blank panel, and
                // the rows it managed to draw are not a list to save.
                this.rows = [];
                this.toolbar = null;
                this.releaseLink = null;
                this.straighten = null;
                this.capitalize = null;
                this.covers = [];
                this.coverStatus = null;
                drawMessage(host, phrase('The field list could not be drawn. Nothing was changed.'));
            }
        },

        draw: function (doc, host) {
            var fields = fieldTable(host);
            var all = fields.map(function (field) { return field.key; });
            var keys = readSet(all);
            var options = group(doc, phrase('This window'));
            var list = doc.createElement('div');
            var album = group(doc, phrase('Album fields'));
            var track = group(doc, phrase('Track fields'));
            var textGroup = group(doc, phrase('MusicBrainz text'));
            var coverHost = doc.createElement('div');
            var self = this;

            this.rows = [];
            this.fields = [];
            this.toolbar = null;
            this.releaseLink = null;
            this.straighten = null;
            this.capitalize = null;
            this.covers = [];
            this.coverStatus = null;

            host.textContent = '';

            // Both toolbar switches need nothing from the generated list, so
            // they are drawn even when that list is missing or will not draw.
            this.toolbar = controlRow(doc, readToolbarButton(),
                phrase('Show Tag from MusicBrainz on the MediaMonkey toolbar'));

            this.releaseLink = controlRow(doc, readReleaseLinkButton(),
                phrase('Show the MusicBrainz release page of the first selected track on the MediaMonkey toolbar'));

            // The typography switch needs nothing from the generated list
            // either, so it is drawn and saved like the toolbar switches.
            this.straighten = controlRow(doc, readStraighten(),
                phrase('Write straight quotes, apostrophes and dashes (" \' -) in place of the curly ones MusicBrainz sends'));

            this.capitalize = controlRow(doc, readCapitalize(),
                phrase('Capitalize every word (The, In) instead of the sentence case MusicBrainz writes'));

            options.appendChild(this.toolbar.row);
            options.appendChild(this.releaseLink.row);
            textGroup.appendChild(this.straighten.row);
            textGroup.appendChild(this.capitalize.row);
            host.appendChild(options);
            host.appendChild(textGroup);
            host.appendChild(list);

            // Cover art is its own group, after the fields, and it needs
            // nothing from the generated field list: one group per setting, so
            // a page that lost one still draws the other. It draws into its own
            // container, inside its own try: a cover row that will not draw must
            // not take the field list with it.
            host.appendChild(coverHost);

            try {
                this.drawCovers(doc, coverHost, coverTable(host));
            } catch (e) {
                this.covers = [];
                this.coverStatus = null;
                drawMessage(coverHost, phrase('The cover art rows could not be drawn. The field list above is unaffected and no cover setting was changed.')
                    + (e && e.message ? ' (' + e.message + ')' : ''));
            }

            if (!fields.length) {
                drawMessage(list, phrase('This build carries no field list, so there is nothing to configure here. Nothing was changed.'));
                return;
            }

            this.fields = fields;

            fields.forEach(function (field) {
                // Where the value goes, and which kind of destination it is:
                // MediaMonkey's own field, or a tag the file carries.
                var row = controlRow(doc, keys.indexOf(field.key) !== -1,
                    phrase(field.label) + '  \u2014  '
                    + phrase(field.kind === 'tag' ? 'extended tag' : 'MediaMonkey field')
                    + ': ' + field.target);

                (field.scope === 'album' ? album : track).appendChild(row.row);

                self.rows.push({ key: field.key, box: row.box, text: row.text });
            });

            list.appendChild(album);
            list.appendChild(track);
        },

        /**
         * The Cover art group: one row per size, with its destination and the
         * file name it is saved under. The name field is inert for a size that
         * does not go to the folder, but keeps its value for when it does.
         */
        drawCovers: function (doc, host, table) {
            var self = this;

            this.covers = [];
            this.coverStatus = null;

            if (!table || !table.length) return;

            var setting = readCovers(table);
            var box = group(doc, phrase('Cover art'));
            var head = doc.createElement('div');
            var rows = doc.createElement('div');
            var status = doc.createElement('div');

            // Divs, not a table: the Addons panel rendered the rows of a table
            // as nothing at all, and the group threw on the way (rc2/rc3).
            head.className = 'mbzConfigCoverHead';
            head.style.display = 'flex';
            head.style.gap = '8px';
            head.style.fontWeight = 'bold';
            head.style.padding = '2px 0';

            ['Size', 'Where it goes', 'File name'].forEach(function (title, index) {
                var cell = doc.createElement('span');

                cell.style.flex = index === 2 ? '1 1 auto' : '0 0 190px';
                cell.textContent = phrase(title);
                head.appendChild(cell);
            });

            table.forEach(function (size) {
                var entry = setting.sizes[size.key] || { where: 'off', name: size.defaultName };
                var row = doc.createElement('div');
                var label = doc.createElement('span');
                var whereCell = doc.createElement('span');
                var nameCell = doc.createElement('span');
                var where = dropdown(doc, coverOptions(), entry.where);
                var name = editField(doc, entry.name);

                row.className = 'mbzConfigCoverRow';
                row.style.display = 'flex';
                row.style.gap = '8px';
                row.style.alignItems = 'center';
                row.style.padding = '2px 0';

                label.className = 'mbzConfigCoverSize';
                label.style.flex = '0 0 190px';
                label.textContent = phrase(size.label);

                whereCell.style.flex = '0 0 190px';
                nameCell.style.flex = '1 1 auto';

                whereCell.appendChild(where);
                nameCell.appendChild(name);

                row.appendChild(label);
                row.appendChild(whereCell);
                row.appendChild(nameCell);
                rows.appendChild(row);

                self.covers.push({
                    key: size.key,
                    label: size.label,
                    where: where,
                    name: name,
                    defaultName: size.defaultName
                });
            });

            status.className = 'mbzConfigError';
            status.style.color = '#d9534f';

            box.appendChild(head);
            box.appendChild(rows);
            box.appendChild(status);
            host.appendChild(box);

            this.coverStatus = status;
            this.updateCoverStatus();
        },

        /** Names two folder sizes that resolve to one file, before OK is pressed. */
        updateCoverStatus: function () {
            if (!this.coverStatus) return;

            var seen = {};
            var clashes = [];

            (this.covers || []).forEach(function (row) {
                var where = dropdownValue(row.where);

                // Only a size that writes a file takes a name, so only it can
                // clash with another size's file.
                if (where !== 'folder') return;

                var name = cleanCoverName(editValue(row.name)) || row.defaultName;
                var key = name.toLowerCase();

                if (seen[key]) clashes.push([seen[key], row, name]);
                else seen[key] = row;
            });

            this.coverStatus.textContent = clashes.length
                ? phrase(clashes[0][0].key + ' and ' + clashes[0][1].key + ' both write ' + clashes[0][2] + '.')
                : '';
        },

        save: function () {
            var keys = [];
            var rows = this.rows || [];

            // The toolbar switches are the page's own, so they are written even
            // when the field list drew nothing. A page that drew no rows has no
            // answer for the set: an empty list is a real answer and must never
            // be produced by a failure.
            if (this.toolbar) writeToolbarButton(isChecked(this.toolbar.box));
            if (this.releaseLink) writeReleaseLinkButton(isChecked(this.releaseLink.box));
            if (this.straighten) writeStraighten(isChecked(this.straighten.box));
            if (this.capitalize) writeCapitalize(isChecked(this.capitalize.box));

            // The covers this page drew, exactly as they are on screen: a size
            // the setting does not offer is not in the table, and one the reader
            // turned off is written as off rather than dropped.
            if ((this.covers || []).length) {
                var sizes = {};

                this.covers.forEach(function (row) {
                    sizes[row.key] = {
                        where: dropdownValue(row.where),
                        name: cleanCoverName(editValue(row.name)) || row.defaultName
                    };
                });

                writeCovers({ version: COVER_SETTING_VERSION, sizes: sizes });
            }

            if (!rows.length) return;

            rows.forEach(function (row) {
                if (isChecked(row.box)) keys.push(row.key);
            });

            writeSet(keys);
        }
    };
})();
