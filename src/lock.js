import { findGroupName } from './config.js';

export const LOCK_FILE = 'skills-lock.json';
export const COMMIT = /^[0-9a-f]{40}$/;

const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const SOURCE = /^[A-Za-z0-9][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const REF = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function parseLock(text) {
    const lock = JSON.parse(text);
    if (lock.version !== 2) {
        throw new Error(
            `${LOCK_FILE} has version ${lock.version}, but version 2 is needed. ` +
                'Run "npx skills update --project --yes" and commit the result.',
        );
    }
    if (lock.skills === null || typeof lock.skills !== 'object') {
        throw new Error(`${LOCK_FILE} has no "skills" object.`);
    }
    return lock;
}

export function serializeLock(lock) {
    return `${JSON.stringify(lock, null, 2)}\n`;
}

function findSkipReason(name, entry) {
    if (entry.sourceType !== 'github') {
        return 'its source is not on GitHub';
    }
    if (entry.commit === undefined) {
        return 'it has no commit';
    }
    if (!NAME.test(name)) {
        return 'its name is not supported';
    }
    if (!SOURCE.test(entry.source)) {
        return 'its source is not in the form owner/repo';
    }
    if (!COMMIT.test(entry.commit)) {
        return 'its commit is not a full SHA';
    }
    if (entry.ref !== undefined && !REF.test(entry.ref)) {
        return 'its ref is not supported';
    }
    return null;
}

export function readSkills(lock) {
    const skills = [];
    const skipped = [];
    for (const [name, entry] of Object.entries(lock.skills)) {
        const reason = findSkipReason(name, entry);
        if (reason === null) {
            const ref = entry.ref === undefined ? null : entry.ref;
            skills.push({ name, source: entry.source, ref, commit: entry.commit });
        } else {
            skipped.push({ name, reason });
        }
    }
    return { skills, skipped };
}

export function groupSkills(skills, groups) {
    const result = new Map();
    for (const skill of skills) {
        const name = findGroupName(skill.source, groups);
        const id = name === null ? skill.source : name;
        if (!result.has(id)) {
            result.set(id, { id, name, skills: [] });
        }
        result.get(id).skills.push(skill);
    }
    return Array.from(result.values());
}

export function pickVersions(lock, versions) {
    const skills = {};
    for (const version of versions) {
        for (const name of version.names) {
            skills[name] = { ...lock.skills[name], commit: version.to, computedHash: '' };
        }
    }
    return { version: lock.version, skills };
}

export function mergeSkills(lock, installed, names) {
    const skills = { ...lock.skills };
    for (const name of names) {
        skills[name] = installed.skills[name];
    }
    return { ...lock, skills };
}

export function readHashes(lock, names) {
    return names.map((name) => {
        const entry = lock.skills[name];
        return entry === undefined ? null : entry.computedHash;
    });
}
