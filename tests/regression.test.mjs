import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test('extension.js applies panel customization via St.Theme stylesheet (immune to Main.panel.style wipes)', () => {
    const src = readFileSync(join(ROOT, 'extension.js'), 'utf8');
    assert.match(src, /load_stylesheet/);
    assert.match(src, /unload_stylesheet/);
    assert.match(src, /add_style_class_name\(\s*'floating-topbar-styled'\s*\)/);
    assert.match(src, /remove_style_class_name\(\s*'floating-topbar-styled'\s*\)/);
    assert.doesNotMatch(
        src,
        /Main\.panel\.set_style\(/,
        'Inline Main.panel.set_style gets wiped by extensions like dash2dock-lite when dialogs/windows close',
    );
});

test('stylesheet preserves Space Bar workspace badge text color above panel text override', () => {
    const css = readFileSync(join(ROOT, 'stylesheet.css'), 'utf8');
    assert.match(
        css,
        /#panelBox\s+#panel\.floating-topbar-styled\s+\.panel-button\.space-bar\.workspace-label[\s\S]*?color:\s*#161820;/,
    );
});

test('prefs.js Adw.PreferencesGroup titles escape ampersands for Pango markup', () => {
    const src = readFileSync(join(ROOT, 'prefs.js'), 'utf8');
    const groupBlocks = src.match(/new\s+Adw\.PreferencesGroup\(\{[\s\S]*?\}\)/g) ?? [];
    assert.ok(groupBlocks.length >= 3, 'Expected at least 3 Adw.PreferencesGroup blocks');
    for (const block of groupBlocks) {
        assert.doesNotMatch(
            block,
            /&(?!amp;)/,
            `Adw.PreferencesGroup parses Pango markup; escape & as &amp; in:\n${block}`,
        );
    }
});

test('extension.js uses InjectionManager for Panel vfunc_allocate and cleans up classes', () => {
    const src = readFileSync(join(ROOT, 'extension.js'), 'utf8');
    assert.match(src, /new\s+InjectionManager\(\)/);
    assert.match(src, /overrideMethod\([^,]+,\s*'vfunc_allocate'/);
    assert.match(src, /this\._injectionManager\.clear\(\)/);
    assert.match(src, /Pango\.EllipsizeMode\.NONE/);
    assert.match(src, /floating-topbar-compact/);
    assert.match(src, /floating-topbar-dense/);
    assert.match(src, /GLib\.idle_add/);
});

test('stylesheet.css compacts indicators, Vitals, and clock while preserving Space Bar pill padding', () => {
    const css = readFileSync(join(ROOT, 'stylesheet.css'), 'utf8');
    assert.match(css, /\.floating-topbar-compact\s+\.panel-status-indicators-box\s+\.panel-status-indicators-box/);
    assert.match(css, /\.floating-topbar-compact\s+\.vitals-panel-menu/);
    assert.match(css, /\.floating-topbar-compact-clock\s+\.panel-button\.clock-display\s+\.clock-display-box\s+\.clock/);
    assert.match(
        css,
        /\.floating-topbar-compact\s+\.panel-button\.space-bar\.workspace-label[\s\S]*?-natural-hpadding:\s*0px\s*!important;/,
    );
});

test('prefs.js ALL_KEYS covers every key defined in the GSettings schema', () => {
    const schemaXml = readFileSync(
        join(ROOT, 'schemas/org.gnome.shell.extensions.floating-topbar.gschema.xml'),
        'utf8',
    );
    const prefsSrc = readFileSync(join(ROOT, 'prefs.js'), 'utf8');
    const schemaKeys = [...schemaXml.matchAll(/<key\s+name="([^"]+)"/g)].map(m => m[1]);
    assert.ok(schemaKeys.length >= 16);
    for (const key of schemaKeys) {
        assert.match(prefsSrc, new RegExp(`'${key}'`), `prefs.js missing key ${key} in ALL_KEYS/UI`);
    }
});

test('stylesheet.css uses valid single St box-shadow rules without large popover blurs', () => {
    const css = readFileSync(join(ROOT, 'stylesheet.css'), 'utf8');
    const shadowMatches = [...css.matchAll(/box-shadow\s*:\s*([^;]+);/g)];
    assert.ok(shadowMatches.length > 0);
    for (const [, rawValue] of shadowMatches) {
        const withoutRgba = rawValue.replace(/rgba?\([^)]*\)/g, 'color');
        assert.doesNotMatch(
            withoutRgba,
            /,/,
            `GNOME Shell St does not support comma-separated box-shadow values: ${rawValue}`,
        );
        const tokens = withoutRgba.replace(/\binset\b/g, '').trim().split(/\s+/);
        if (tokens.length >= 4) {
            const blurPx = Number.parseFloat(tokens[2]);
            if (Number.isFinite(blurPx)) {
                assert.ok(
                    blurPx <= 10,
                    `Large box-shadow blur (${blurPx}px) stalls BoxPointer offscreen rendering: ${rawValue}`,
                );
            }
        }
    }
});
