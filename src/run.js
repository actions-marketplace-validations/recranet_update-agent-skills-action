import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { cooldownDays } from './config.js';
import { groupSkills, LOCK_FILE, parseLock, readHashes, readSkills } from './lock.js';
import { chooseOpenPull, createPulls, isDeclined, listOpenPulls } from './pulls.js';
import { branchName, formatBody, formatCommitMessage, formatTitle } from './text.js';
import { findVersions } from './versions.js';
import {
    collectChanges,
    findEditedSkills,
    installVersions,
    readHead,
    updateCopies,
    withWorktree,
} from './workspace.js';

async function readLock(folder) {
    const text = await readFile(path.join(folder, LOCK_FILE), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') {
            throw new Error(`${LOCK_FILE} is missing. Add a skill with "npx skills add <owner>/<repo>" and commit the result.`);
        }
        throw error;
    });
    return parseLock(text);
}

export async function findGroupVersions({ github, group, cooldown, now, log }) {
    const versions = [];
    let settled = true;
    for (const [source, skills] of Map.groupBy(group.skills, (skill) => skill.source)) {
        const days = cooldownDays(source, cooldown);
        const result = await findVersions({ github, source, skills, days, now, log });
        versions.push(...result.versions);
        settled = settled && result.settled;
    }
    return { versions, settled };
}

export async function prepareUpdate({ folder, temporaryFolder, cliPath, lock, versions, log }) {
    return withWorktree(folder, temporaryFolder, async (worktree, home) => {
        const installed = await installVersions({ folder: worktree, home, cliPath, lock, versions, log });
        if (installed.changedNames.length === 0) {
            return { ...installed, changes: [], tree: null };
        }
        await updateCopies(worktree, installed.updatedNames);
        const { changes, tree } = await collectChanges(worktree, installed.names, installed.updatedNames);
        return { ...installed, changes, tree };
    });
}

export async function closeOutdated(pulls, openPulls, group) {
    const subject = group.name === null ? `${group.id} is` : 'these skills are';
    for (const pull of openPulls) {
        await pulls.close(pull, `Looks like ${subject} up-to-date now, so this is no longer needed.`);
    }
}

export async function publishUpdate({ pulls, openPulls, group, base, update, head, config, log }) {
    const names = group.skills.map((skill) => skill.name);
    const hashes = readHashes(update.lock, names);
    const branch = branchName(group, base, update.versions);
    const { action, pull } = chooseOpenPull(openPulls, branch, hashes);

    if (action === 'create') {
        const closedPull = await pulls.findClosed();
        if (isDeclined(closedPull, openPulls, hashes)) {
            log.info(`${group.id}: #${closedPull.number} offered the same skills and was closed, so it is not opened again.`);
            return;
        }
    }

    let number = pull === null ? null : pull.number;
    if (action === 'keep' && !(await pulls.hasConflict(pull))) {
        log.info(`${group.id}: pull request #${number} already offers these skills.`);
    } else {
        const title = formatTitle(group, update.versions, config.prefix);
        const body = formatBody(group, update.versions, update.changedNames);
        await pulls.createTree({ baseTree: head.tree, changes: update.changes, tree: update.tree });
        const message = formatCommitMessage(group, title, update.tree);
        const commit = await pulls.createCommit({ baseCommit: head.commit, tree: update.tree, message });
        if (pull === null) {
            await pulls.pushBranch(branch, commit);
            number = await pulls.open({ branch, title, body, labels: config.labels });
        } else {
            await pulls.pushBranch(pull.branch, commit);
            await pulls.edit(pull, { title, body });
        }
    }

    const superseded = openPulls.filter((openPull) => openPull.number !== number);
    for (const openPull of superseded) {
        await pulls.close(openPull, `Superseded by #${number}.`);
    }
}

export function requireUnedited(group, editedNames) {
    const names = group.skills.map((skill) => skill.name);
    const edited = names.filter((name) => editedNames.includes(name));
    if (edited.length > 0) {
        throw new Error(
            `These skills were edited by hand: ${edited.join(', ')}. ` +
                `Undo the edits, or remove the skills from ${LOCK_FILE}.`,
        );
    }
}

async function updateGroup({ context, group, lock, head, allOpenPulls }) {
    const { github, repository, base, config, folder, temporaryFolder, cliPath, now, log } = context;
    const pulls = createPulls({ github, repository, base, group, log });
    const openPulls = await pulls.findOpen(allOpenPulls);
    if (openPulls === null) {
        return;
    }

    const { versions, settled } = await findGroupVersions({ github, group, cooldown: config.cooldown, now, log });
    if (versions.length === 0) {
        if (settled) {
            await closeOutdated(pulls, openPulls, group);
        }
        return;
    }

    const update = await prepareUpdate({ folder, temporaryFolder, cliPath, lock, versions, log });
    if (update.changedNames.length === 0) {
        log.info(`${group.id}: the skills are the same in the latest version.`);
        if (settled && update.failed.length === 0) {
            await closeOutdated(pulls, openPulls, group);
        }
        return;
    }
    await publishUpdate({ pulls, openPulls, group, base, update, head, config, log });
}

export async function run(context) {
    const { github, repository, base, config, folder, temporaryFolder, cliPath, log } = context;
    const lock = await readLock(folder);
    const { skills, skipped } = readSkills(lock);
    for (const { name, reason } of skipped) {
        log.info(`Skipped skill ${JSON.stringify(name)}: ${reason}.`);
    }

    const names = skills.map((skill) => skill.name);
    const editedNames = await withWorktree(folder, temporaryFolder, (worktree, home) => {
        return findEditedSkills({ folder: worktree, home, cliPath, lock, names, log });
    });
    const head = await readHead(folder);
    const allOpenPulls = await listOpenPulls(github, repository, base);
    let succeeded = true;
    for (const group of groupSkills(skills, config.groups)) {
        try {
            requireUnedited(group, editedNames);
            await updateGroup({ context, group, lock, head, allOpenPulls });
        } catch (error) {
            log.error(`${group.id}: ${error.message}`);
            succeeded = false;
        }
    }
    return succeeded;
}
