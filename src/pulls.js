import { setTimeout as wait } from 'node:timers/promises';
import { encodePath } from './github.js';
import { LOCK_FILE, parseLock, readHashes } from './lock.js';
import { branchPrefix, isGroupBranch, isOwnCommit } from './text.js';

const MERGEABLE_ATTEMPTS = 5;

function isSame(left, right) {
    return left.length === right.length && left.every((hash, index) => hash === right[index]);
}

export function chooseOpenPull(pulls, branch, hashes) {
    const samePull = pulls.find((pull) => isSame(pull.hashes, hashes));
    if (samePull !== undefined) {
        return { action: 'keep', pull: samePull };
    }
    const sameBranch = pulls.find((pull) => pull.branch === branch);
    if (sameBranch !== undefined) {
        return { action: 'rebuild', pull: sameBranch };
    }
    return { action: 'create', pull: null };
}

export function isDeclined(closedPull, openPulls, hashes) {
    if (closedPull === null || !isSame(closedPull.hashes, hashes)) {
        return false;
    }
    return openPulls.every((pull) => pull.number < closedPull.number);
}

export async function listOpenPulls(github, repository, base) {
    const pulls = [];
    const path = `/repos/${repository}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`;
    for await (const pull of github.list(path)) {
        pulls.push(pull);
    }
    return pulls;
}

function belongsToGroup(pull, repository, base, group) {
    return pull.head.repo?.full_name === repository && isGroupBranch(group, base, pull.head.ref);
}

export function createPulls({ github, repository, base, group, log, delay = 2000 }) {
    const root = `/repos/${repository}`;
    const names = group.skills.map((skill) => skill.name);

    async function describe(pull) {
        const lockText = await github.getRaw(`${root}/contents/${LOCK_FILE}?ref=${pull.head.sha}`);
        const lock = parseLock(lockText);
        return { number: pull.number, branch: pull.head.ref, hashes: readHashes(lock, names) };
    }

    async function isTouched(pull) {
        const commits = await github.get(`${root}/pulls/${pull.number}/commits`);
        return commits.length !== 1 || !isOwnCommit(group, commits[0].commit);
    }

    async function findOpen(openPulls) {
        const own = openPulls.filter((pull) => belongsToGroup(pull, repository, base, group));
        const pulls = [];
        for (const pull of own) {
            if (await isTouched(pull)) {
                log.info(`${group.id}: someone else changed pull request #${pull.number}, so it is left alone.`);
                return null;
            }
            pulls.push(await describe(pull));
        }
        return pulls;
    }

    async function findClosed() {
        const query = `repo:${repository} is:pr is:closed is:unmerged head:${branchPrefix(group, base)}`;
        const path = `/search/issues?q=${encodeURIComponent(query)}&sort=created&order=desc&per_page=10`;
        const result = await github.get(path);
        for (const { number } of result.items) {
            const pull = await github.get(`${root}/pulls/${number}`);
            if (belongsToGroup(pull, repository, base, group) && pull.base.ref === base) {
                return describe(pull);
            }
        }
        return null;
    }

    async function hasConflict(pull) {
        for (let attempt = 1; attempt <= MERGEABLE_ATTEMPTS; attempt += 1) {
            const { mergeable } = await github.get(`${root}/pulls/${pull.number}`);
            if (mergeable !== null) {
                return !mergeable;
            }
            await wait(delay);
        }
        log.info(`${group.id}: GitHub does not say yet whether #${pull.number} has conflicts.`);
        return false;
    }

    async function createTree({ baseTree, changes, tree }) {
        const entries = [];
        for (const { path, mode, content } of changes) {
            const entry = { path, mode, type: 'blob' };
            if (content === null) {
                entries.push({ ...entry, sha: null });
                continue;
            }
            const text = content.toString('utf8');
            const isText = text !== '' && !text.includes('\0') && Buffer.from(text).equals(content);
            if (isText) {
                entries.push({ ...entry, content: text });
                continue;
            }
            const blob = await github.post(`${root}/git/blobs`, {
                content: content.toString('base64'),
                encoding: 'base64',
            });
            entries.push({ ...entry, sha: blob.sha });
        }
        const created = await github.post(`${root}/git/trees`, { base_tree: baseTree, tree: entries });
        if (created.sha !== tree) {
            throw new Error('The files on GitHub differ from the checked files, so nothing is committed.');
        }
    }

    async function createCommit({ baseCommit, tree, message }) {
        const commit = await github.post(`${root}/git/commits`, { message, tree, parents: [baseCommit] });
        return commit.sha;
    }

    async function pushBranch(branch, commit) {
        const path = `${root}/git/ref/heads/${encodePath(branch)}`;
        const existing = await github.find(path);
        if (existing === null) {
            await github.post(`${root}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit });
            return;
        }
        const current = await github.get(`${root}/git/commits/${existing.object.sha}`);
        if (!isOwnCommit(group, current)) {
            throw new Error(`Branch "${branch}" exists and holds a commit of someone else.`);
        }
        await github.patch(`${root}/git/refs/heads/${encodePath(branch)}`, { sha: commit, force: true });
    }

    async function open({ branch, title, body, labels }) {
        const pull = await github.post(`${root}/pulls`, { title, body, base, head: branch });
        log.info(`${group.id}: opened pull request #${pull.number}.`);
        if (labels.length > 0) {
            try {
                await github.post(`${root}/issues/${pull.number}/labels`, { labels });
            } catch (error) {
                log.warning(`${group.id}: could not add the labels to #${pull.number}. ${error.message}`);
            }
        }
        return pull.number;
    }

    async function edit(pull, { title, body }) {
        await github.patch(`${root}/pulls/${pull.number}`, { title, body });
        log.info(`${group.id}: rebuilt pull request #${pull.number}.`);
    }

    async function close(pull, comment) {
        await github.post(`${root}/issues/${pull.number}/comments`, { body: comment });
        await github.patch(`${root}/pulls/${pull.number}`, { state: 'closed' });
        const reference = await github.find(`${root}/git/ref/heads/${encodePath(pull.branch)}`);
        if (reference !== null) {
            await github.remove(`${root}/git/refs/heads/${encodePath(pull.branch)}`);
        }
        log.info(`${group.id}: closed pull request #${pull.number}.`);
    }

    return { findOpen, findClosed, hasConflict, createTree, createCommit, pushBranch, open, edit, close };
}
