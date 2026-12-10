import test from 'node:test';
import assert from 'node:assert/strict';

import {
    compactClockText,
    computeNextDenseState,
    computePanelBoxesLayout,
} from '../layoutHelper.js';

test('compactClockText collapses wide GNOME WallClock date-time gaps', () => {
    assert.equal(compactClockText('Thu Dec 10\u2002\u20076:12 PM'), 'Thu Dec 10 6:12 PM');
    assert.equal(compactClockText('Thu Dec 10\u2002\u200212:45 PM'), 'Thu Dec 10 12:45 PM');
    assert.equal(compactClockText('Thu  Dec  10\u2003\u200918:05'), 'Thu Dec 10 18:05');
    assert.equal(compactClockText('Thu Dec 10\u20026:12\u202fPM'), 'Thu Dec 10 6:12\u202fPM');
    assert.equal(compactClockText(''), '');
    assert.equal(compactClockText(null), '');
});

test('computeNextDenseState applies hysteresis band to prevent relayout flicker', () => {
    assert.equal(computeNextDenseState(false, 0.78), false);
    assert.equal(computeNextDenseState(false, 0.85), true);
    assert.equal(computeNextDenseState(true, 0.78), true);
    assert.equal(computeNextDenseState(true, 0.71), true);
    assert.equal(computeNextDenseState(true, 0.70), false);
    assert.equal(computeNextDenseState(true, 0), false);
    assert.equal(computeNextDenseState(false, Number.NaN), false);
});

test('computePanelBoxesLayout lets rightBox expand past 50% when centerBox is empty', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1520,
        allocHeight: 38,
        leftMin: 42,
        leftNat: 42,
        centerMin: 0,
        centerNat: 0,
        rightMin: 700,
        rightNat: 980,
    });

    assert.deepEqual(layout.leftBox, {x1: 0, y1: 0, x2: 42, y2: 38});
    assert.deepEqual(layout.rightBox, {x1: 1520 - 980, y1: 0, x2: 1520, y2: 38});
    assert.ok(layout.rightBox.x1 > layout.leftBox.x2, 'rightBox should not overlap leftBox');
});

test('computePanelBoxesLayout keeps centerBox centered when both sides fit', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1520,
        allocHeight: 38,
        leftMin: 42,
        leftNat: 42,
        centerMin: 160,
        centerNat: 160,
        rightMin: 400,
        rightNat: 500,
    });

    assert.deepEqual(layout.leftBox, {x1: 0, y1: 0, x2: 42, y2: 38});
    assert.deepEqual(layout.centerBox, {x1: 680, y1: 0, x2: 840, y2: 38});
    assert.deepEqual(layout.rightBox, {x1: 1020, y1: 0, x2: 1520, y2: 38});
});

test('computePanelBoxesLayout dynamically shifts centerBox left when rightBox grows', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1520,
        allocHeight: 38,
        leftMin: 42,
        leftNat: 42,
        centerMin: 160,
        centerNat: 160,
        rightMin: 720,
        rightNat: 900,
        gap: 8,
    });

    assert.deepEqual(layout.leftBox, {x1: 0, y1: 0, x2: 42, y2: 38});
    assert.deepEqual(layout.rightBox, {x1: 620, y1: 0, x2: 1520, y2: 38});
    assert.deepEqual(layout.centerBox, {x1: 452, y1: 0, x2: 612, y2: 38});
    assert.ok(layout.centerBox.x1 >= layout.leftBox.x2 + 8);
    assert.ok(layout.rightBox.x1 >= layout.centerBox.x2 + 8);
});

test('computePanelBoxesLayout shifts centerBox right when leftBox grows', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1520,
        allocHeight: 38,
        leftMin: 800,
        leftNat: 850,
        centerMin: 160,
        centerNat: 160,
        rightMin: 300,
        rightNat: 350,
        gap: 8,
    });

    assert.deepEqual(layout.leftBox, {x1: 0, y1: 0, x2: 850, y2: 38});
    assert.deepEqual(layout.centerBox, {x1: 858, y1: 0, x2: 1018, y2: 38});
    assert.deepEqual(layout.rightBox, {x1: 1170, y1: 0, x2: 1520, y2: 38});
});

test('computePanelBoxesLayout protects tiny side box when total width overflows', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1200,
        allocHeight: 38,
        leftMin: 42,
        leftNat: 42,
        centerMin: 0,
        centerNat: 0,
        rightMin: 1400,
        rightNat: 1400,
        gap: 8,
    });

    assert.deepEqual(layout.leftBox, {x1: 0, y1: 0, x2: 42, y2: 38});
    assert.deepEqual(layout.rightBox, {x1: 50, y1: 0, x2: 1200, y2: 38});
    assert.ok(layout.occupancy > 1.0);
});

test('computePanelBoxesLayout mirrors cleanly in RTL', () => {
    const layout = computePanelBoxesLayout({
        allocWidth: 1520,
        allocHeight: 38,
        leftMin: 42,
        leftNat: 42,
        centerMin: 160,
        centerNat: 160,
        rightMin: 700,
        rightNat: 900,
        isRtl: true,
        gap: 8,
    });

    assert.deepEqual(layout.rightBox, {x1: 0, y1: 0, x2: 900, y2: 38});
    assert.deepEqual(layout.centerBox, {x1: 908, y1: 0, x2: 1068, y2: 38});
    assert.deepEqual(layout.leftBox, {x1: 1478, y1: 0, x2: 1520, y2: 38});
});
