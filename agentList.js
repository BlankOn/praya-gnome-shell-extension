/* agentList.js
 *
 * Pure state of the AI agents shown in the panel (see agentPill.js).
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
// Cut off by the end of the user's session. Only set here, when the list is
// restored at the next login.
export const STOPPED = 'stopped';

// What to show first: what waits for the user, then what is running, then
// what ended.
const ORDER = [ASK, RUNNING, ERROR, DONE, STOPPED];
// What an agent can report
const STATES = [IDLE, ASK, ERROR, DONE, RUNNING];

const MAX_AGENTS = 50;
const MAX_TEXT = 200;
const MAX_PIDS = 64;
// How long a session that ended is still saved. Logging out ends them all
// shortly before the shell itself.
export const GONE_MS = 60000;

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
    // What is going on now comes before what ended
    const running = visible.filter(agent => agent.state === RUNNING);
    if (running.length)
        return running;
    return unseen.length ? unseen : visible.slice(0, 1);
}

/**
 * The agents that get an icon in the pill, from left to right: the first of
 * the list is the rightmost, next to the name.
 *
 * @param {object[]} visible - from visibleAgents()
 * @param {number} count - how many icons fit
 */
export function iconAgents(visible, count) {
    return visible.slice(0, Math.max(0, count)).reverse();
}

/** The one after the agent with @id, or the first. */
export function nextAgent(turns, id) {
    return turns[(turns.findIndex(agent => agent.id === id) + 1) % turns.length];
}

/** Whether @agent is done, or stopped by an error or the end of the session. */
export function hasEnded(agent) {
    return [DONE, ERROR, STOPPED].includes(agent.state);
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

const SAVED = ['id', 'name', 'program', 'title', 'state', 'activity', 'detail',
    'part', 'since', 'started', 'seen', 'app', 'pid', 'pids', 'processStart'];

/**
 * What to write to disk to have the list again at the next login.
 *
 * @param {Map<string, object>} agents
 * @param {Map<string, {agent: object, at: number}>} gone - sessions that
 *   ended, and when
 * @param {number} now - current time in ms
 * @returns {object}
 */
export function saveAgents(agents, gone, now) {
    const pick = agent => Object.fromEntries(SAVED
        .filter(key => agent[key] !== undefined).map(key => [key, agent[key]]));
    const ended = [...gone.values()].filter(({ at }) => now - at < GONE_MS);
    return {
        saved: now,
        agents: [
            ...visibleAgents(agents).map(pick),
            ...ended.map(({ agent, at }) => ({ ...pick(agent), gone: at })),
        ],
    };
}

/**
 * The list as saved. Those that no longer run were stopped, unless they had
 * ended by themselves.
 *
 * @param {object} data - from saveAgents()
 * @param {Function} isAlive - whether the process of an agent still runs
 * @returns {Map<string, object>}
 */
export function restoreAgents(data, isAlive) {
    const agents = new Map();
    const list = Array.isArray(data?.agents) ? data.agents : [];
    for (const item of list.slice(0, MAX_AGENTS)) {
        if (typeof item?.id !== 'string' || !item.id || !ORDER.includes(item.state))
            continue;
        const agent = {
            id: item.id, state: item.state, seen: item.seen === true, time: 0,
            since: Number(item.since) || 0, pid: 0, pids: [],
        };
        for (const key of ['name', 'program', 'title', 'activity', 'detail', 'part', 'app'])
            agent[key] = cleanText(item[key]);
        if (!item.gone && isAlive(item)) {
            agent.pid = cleanPids([item.pid])[0] ?? 0;
            agent.pids = cleanPids(item.pids);
            agent.processStart = item.processStart;
            agent.started = Number(item.started) || undefined;
        } else if (!hasEnded(agent)) {
            agent.state = STOPPED;
            agent.since = Number(item.gone ?? data.saved) || agent.since;
            agent.seen = false;
        }
        agents.set(agent.id, agent);
    }
    return agents;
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
