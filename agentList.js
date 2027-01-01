/* agentList.js
 *
 * Pure state of the coding agents shown in the panel (see agentPill.js).
 *
 * Agents report themselves over D-Bus (agentService.js); nothing here knows
 * which agent it is. This module deliberately has no `gi://…` imports so it
 * can be unit tested with plain Node.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// A session that exists but has nothing to show: just started, interrupted
// by the user, or done and removed from the list.
export const IDLE = 'idle';
export const RUNNING = 'running';
export const ASK = 'ask';
export const ERROR = 'error';
export const DONE = 'done';

// What to show first. Running comes last: it is the only one that does not
// wait for the user.
const ORDER = [ASK, ERROR, DONE, RUNNING];
const STATES = [IDLE, ...ORDER];

const MAX_AGENTS = 50;
const MAX_TEXT = 200;
const MAX_PIDS = 64;

function cleanText(value) {
    if (typeof value !== 'string')
        return '';
    const text = value.replace(/\s+/g, ' ').trim();
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function cleanPids(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter(pid => Number.isInteger(pid) && pid > 1).slice(0, MAX_PIDS);
}

/**
 * Take in a report from an agent.
 *
 * Reports may arrive out of order, as the agent does not wait for most of
 * them: `time` (any clock that only goes up) tells which one is newer.
 *
 * @param {Map<string, object>} agents - the known agents, changed in place
 * @param {string} id - which session
 * @param {object} props - what changed; anything left out stays as it was
 * @param {number} now - current time in ms
 * @returns {object|null} the agent, or null when the report was ignored
 */
export function updateAgent(agents, id, props, now) {
    const old = agents.get(id);
    if (!id || (!old && agents.size >= MAX_AGENTS))
        return null;
    if (props.state !== undefined && !STATES.includes(props.state))
        return null;

    const time = Number(props.time) || 0;
    if (old && time && time < old.time)
        return null;

    // A question stays until the one who asked it goes on. Something else
    // working in the same session (a subagent) does not answer it.
    const part = cleanText(props.part);
    if (old?.state === ASK && props.state === RUNNING && !props.prompt && part !== old.part)
        return null;

    const agent = old ?? {
        id, name: '', program: '', title: '', state: IDLE, activity: '',
        detail: '', part: '', pid: 0, pids: [], time: 0, since: now, seen: false,
    };
    agent.time = time || agent.time;
    for (const key of ['name', 'program', 'title']) {
        if (props[key] !== undefined)
            agent[key] = cleanText(props[key]);
    }
    if (props.pid !== undefined)
        agent.pid = cleanPids([props.pid])[0] ?? 0;
    if (props.pids !== undefined)
        agent.pids = cleanPids(props.pids);

    const before = agent.state;
    if (props.state !== undefined)
        agent.state = props.state;

    if (agent.state !== before || props.prompt) {
        // The running time is that of the whole task, questions included
        if (agent.state === RUNNING && (before !== ASK || props.prompt))
            agent.started = now;
        agent.since = agent.state === RUNNING ? agent.started ?? now : now;
        agent.activity = '';
        agent.detail = '';
        agent.seen = false;
    }
    if (props.activity !== undefined) {
        agent.activity = cleanText(props.activity);
        agent.detail = cleanText(props.detail);
    }
    if (props.state !== undefined)
        agent.part = part;

    agents.set(id, agent);
    return agent;
}

/**
 * The agents to show, the one that needs the user most first, and those that
 * ended and were looked at already last.
 */
export function visibleAgents(agents) {
    return [...agents.values()]
        .filter(agent => agent.state !== IDLE)
        .sort((a, b) =>
            Number(a.seen) - Number(b.seen) ||
            ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
            a.since - b.since);
}

/**
 * The agents the pill shows in turn. One that waits for an answer, or that
 * stopped with an error, is not swapped for the progress of others. Those
 * the user has looked at already only show when there is nothing else.
 *
 * @param {object[]} visible - from visibleAgents()
 * @returns {object[]}
 */
export function pillAgents(visible) {
    const unseen = visible.filter(agent => !agent.seen);
    for (const state of [ASK, ERROR]) {
        const waiting = unseen.filter(agent => agent.state === state);
        if (waiting.length)
            return waiting;
    }
    return unseen.length ? unseen : visible.slice(0, 1);
}

/** The one after the agent with @id, or the first. */
export function nextAgent(turns, id) {
    return turns[(turns.findIndex(agent => agent.id === id) + 1) % turns.length];
}

/** Whether @agent is done or stopped with an error. */
export function hasEnded(agent) {
    return agent.state === DONE || agent.state === ERROR;
}

/** The user has seen how @agent ended. It stays in the list until removed. */
export function markSeen(agent) {
    if (!hasEnded(agent) || agent.seen)
        return false;
    agent.seen = true;
    return true;
}

/** The user removes @agent from the list. It is back when it goes on. */
export function dismiss(agent) {
    if (!hasEnded(agent))
        return false;
    agent.state = IDLE;
    return true;
}

/** Whether another visible agent has the same name, so it needs its title. */
export function isAmbiguous(agent, visible) {
    return visible.some(other => other !== agent && other.name === agent.name);
}

/**
 * The start time of a process, to tell it from a later one with the same pid.
 *
 * @param {string} stat - contents of /proc/<pid>/stat
 * @returns {string} start time in clock ticks, or '' when unreadable
 */
export function processStart(stat) {
    // The second field, the name, may itself hold spaces and brackets
    const end = stat.lastIndexOf(')');
    return end < 0 ? '' : stat.slice(end + 2).split(' ')[19] ?? '';
}

/**
 * Pick the window an agent lives in.
 *
 * @param {object} agent - with `pids`, nearest ancestor first
 * @param {Array<{pid: number}>} windows - open windows, last used first
 * @returns {object|null} the window, or null when none belongs to the agent
 */
export function findAgentWindow(agent, windows) {
    for (const pid of agent.pids) {
        const window = windows.find(w => w.pid === pid);
        if (window)
            return window;
    }
    return null;
}
