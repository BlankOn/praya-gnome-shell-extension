// Pure helper for sessionRepair.js, kept apart so it can be tested with
// Node (no gi imports).

// Whether a user service (xdg-desktop-portal) belongs to a previous session
// of this account: it is running, starting or stopping, and began starting
// before this shell did. @unit is {activeState, startedAt}, @shellStartedAt
// the shell's own start; both on systemd's monotonic clock. An inactive or
// failed unit is fine: D-Bus starts it again on demand, for this session.
export function isLeftoverUnit(unit, shellStartedAt) {
    if (!unit || unit.activeState === 'inactive' || unit.activeState === 'failed')
        return false;
    return Boolean(shellStartedAt) && unit.startedAt > 0 && unit.startedAt < shellStartedAt;
}
