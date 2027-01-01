/* favouriteOrder.js
 *
 * Pure logic for rearranging the favourites by dragging them.
 *
 * This module deliberately has no `gi://…` imports so its logic can be unit
 * tested with plain Node. The GNOME Shell glue lives in dragReorder.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// A copy of @list with the item at @from moved to @to.
export function moveItem(list, from, to) {
    let result = [...list];
    result.splice(to, 0, ...result.splice(from, 1));
    return result;
}

// The place of item @index while the item at @from is held over @to.
export function placeWhileDragging(index, from, to) {
    if (index === from)
        return to;
    if (from < index && index <= to)
        return index - 1;
    if (to <= index && index < from)
        return index + 1;
    return index;
}

// The slot that is nearest to the point, or -1 when it is more than the size
// of a slot away from all of them. A slot is { x, y, width, height }.
export function slotAt(slots, x, y) {
    let best = -1;
    let bestDistance = Infinity;
    slots.forEach((slot, i) => {
        let dx = Math.abs(x - (slot.x + slot.width / 2));
        let dy = Math.abs(y - (slot.y + slot.height / 2));
        if (dx > slot.width * 1.5 || dy > slot.height * 1.5)
            return;
        let distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
            best = i;
            bestDistance = distance;
        }
    });
    return best;
}

// Move a favourite, where @from and @to count the @shown ones only. Apps that
// are not installed at the moment are not shown, but keep their place.
export function moveFavourite(favourites, shown, from, to) {
    if (from === to || !favourites.includes(shown[from]))
        return [...favourites];
    let result = favourites.filter(id => id !== shown[from]);
    let neighbour = result.indexOf(shown[to]);
    result.splice(to > from ? neighbour + 1 : neighbour, 0, shown[from]);
    return result;
}
