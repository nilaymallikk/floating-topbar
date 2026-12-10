export const DENSE_ENTER_THRESHOLD = 0.85;
export const DENSE_EXIT_THRESHOLD = 0.70;

function sanitizeSize(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0)
        return 0;
    return Math.ceil(num);
}

function waterFillWidths(targets, budget) {
    const n = targets.length;
    if (n === 0)
        return [];
    const widths = new Array(n).fill(0);
    let remaining = Math.max(0, Math.floor(budget));
    const active = new Set(targets.map((_, i) => i));

    while (active.size > 0 && remaining > 0) {
        const share = remaining / active.size;
        let settledAny = false;
        for (const i of [...active]) {
            if (targets[i] <= share) {
                widths[i] = targets[i];
                remaining -= targets[i];
                active.delete(i);
                settledAny = true;
            }
        }
        if (!settledAny) {
            const base = Math.floor(remaining / active.size);
            let rem = remaining - base * active.size;
            for (const i of active) {
                widths[i] = base + (rem > 0 ? 1 : 0);
                if (rem > 0)
                    rem--;
            }
            remaining = 0;
            active.clear();
        }
    }

    return widths;
}

function allocateWidths(items, budget) {
    const avail = Math.max(0, Math.floor(budget));
    const sumNat = items.reduce((acc, item) => acc + item.nat, 0);
    if (sumNat <= avail)
        return items.map(item => item.nat);

    const sumMin = items.reduce((acc, item) => acc + item.min, 0);
    if (sumMin > avail)
        return waterFillWidths(items.map(item => item.min), avail);

    const extra = avail - sumMin;
    const flexes = items.map(item => Math.max(0, item.nat - item.min));
    const totalFlex = flexes.reduce((acc, f) => acc + f, 0);

    if (totalFlex === 0)
        return waterFillWidths(items.map(item => item.min), avail);

    const widths = items.map((item, i) =>
        item.min + Math.min(flexes[i], Math.floor((extra * flexes[i]) / totalFlex)));
    let leftover = avail - widths.reduce((acc, w) => acc + w, 0);

    // Give rounding leftovers to items that still have unmet natural width
    while (leftover > 0) {
        let bestIdx = -1;
        let bestDeficit = 0;
        for (let i = 0; i < items.length; i++) {
            const deficit = items[i].nat - widths[i];
            if (deficit > bestDeficit) {
                bestDeficit = deficit;
                bestIdx = i;
            }
        }
        if (bestIdx === -1)
            break;
        widths[bestIdx]++;
        leftover--;
    }

    return widths;
}

/**
 * Collapse GNOME WallClock's wide Unicode date-to-time separator spaces
 * (e.g. EN SPACE + FIGURE SPACE) into a single normal space.
 */
export function compactClockText(text) {
    if (typeof text !== 'string')
        return '';
    return text
        .replace(/[\u2000-\u200a\u205f]+/g, ' ')
        .replace(/ {2,}/g, ' ')
        .trim();
}

/**
 * Hysteresis check for switching adaptive dense styling on/off without
 * triggering a relayout oscillation loop.
 */
export function computeNextDenseState(currentDense, occupancy) {
    if (!Number.isFinite(occupancy) || occupancy <= 0)
        return false;
    if (!currentDense && occupancy >= DENSE_ENTER_THRESHOLD)
        return true;
    if (currentDense && occupancy <= DENSE_EXIT_THRESHOLD)
        return false;
    return Boolean(currentDense);
}

/**
 * Compute responsive bounding boxes for GNOME Shell Panel's _leftBox,
 * _centerBox, and _rightBox without artificially capping side boxes at 50%.
 */
export function computePanelBoxesLayout({
    allocWidth,
    allocHeight,
    leftMin = 0,
    leftNat = 0,
    centerMin = 0,
    centerNat = 0,
    rightMin = 0,
    rightNat = 0,
    centerOffset = 0,
    isRtl = false,
    gap = 8,
}) {
    const width = Math.max(0, Math.floor(allocWidth));
    const height = Math.max(0, Math.floor(allocHeight));
    const boxGap = Math.max(0, Math.floor(gap));

    const norm = (minRaw, natRaw) => {
        const nat = sanitizeSize(natRaw);
        const min = Math.min(nat, sanitizeSize(minRaw));
        return {min, nat};
    };

    const left = norm(leftMin, leftNat);
    const center = norm(centerMin, centerNat);
    const right = norm(rightMin, rightNat);

    const start = isRtl ? right : left;
    const end = isRtl ? left : right;

    const hasStart = start.nat > 0;
    const hasCenter = center.nat > 0;
    const hasEnd = end.nat > 0;

    let startWidth = 0;
    let centerWidth = 0;
    let endWidth = 0;
    let centerX = Math.ceil(width / 2);

    const totalGaps = hasCenter
        ? (hasStart ? boxGap : 0) + (hasEnd ? boxGap : 0)
        : (hasStart && hasEnd ? boxGap : 0);
    const totalNatural = start.nat + center.nat + end.nat + totalGaps;
    const occupancy = width > 0 ? totalNatural / width : 0;

    if (!hasCenter) {
        const active = [];
        if (hasStart)
            active.push(start);
        if (hasEnd)
            active.push(end);

        const allocated = allocateWidths(active, Math.max(0, width - totalGaps));
        let idx = 0;
        if (hasStart)
            startWidth = allocated[idx++];
        if (hasEnd)
            endWidth = allocated[idx++];
    } else {
        const gStart = hasStart ? boxGap : 0;
        const gEnd = hasEnd ? boxGap : 0;

        if (totalNatural <= width) {
            startWidth = start.nat;
            centerWidth = center.nat;
            endWidth = end.nat;

            const rawCenterX = Math.ceil(Math.max(0, (width - centerWidth + centerOffset) / 2));
            const minCenterX = hasStart ? startWidth + gStart : 0;
            const maxCenterX = width - centerWidth - (hasEnd ? endWidth + gEnd : 0);
            centerX = Math.min(maxCenterX, Math.max(minCenterX, rawCenterX));
        } else {
            const active = [];
            if (hasStart)
                active.push(start);
            active.push(center);
            if (hasEnd)
                active.push(end);

            const allocated = allocateWidths(active, Math.max(0, width - totalGaps));
            let idx = 0;
            if (hasStart)
                startWidth = allocated[idx++];
            centerWidth = allocated[idx++];
            if (hasEnd)
                endWidth = allocated[idx++];

            centerX = hasStart ? startWidth + gStart : 0;
        }
    }

    const startBox = {x1: 0, y1: 0, x2: startWidth, y2: height};
    const centerBox = {x1: centerX, y1: 0, x2: centerX + centerWidth, y2: height};
    const endBox = {x1: Math.max(0, width - endWidth), y1: 0, x2: width, y2: height};

    return {
        leftBox: isRtl ? endBox : startBox,
        centerBox,
        rightBox: isRtl ? startBox : endBox,
        occupancy,
    };
}
