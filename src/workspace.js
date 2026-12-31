import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { LOCK_FILE, mergeSkills, parseLock, pickVersions, serializeLock } from './lock.js';

const execute = promisify(execFile);
const LIMITS = { maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60 * 1000 };
const SYMLINK = '120000';
const DELETED = '000000';
const FILE_MODES = ['100644', '100755', SYMLINK];

function childEnvironment(home) {
    return { PATH: process.env.PATH, HOME: home, CI: '1', DISABLE_TELEMETRY: '1' };
}

async function git(folder, args, encoding = 'utf8') {
    const env = {
        ...childEnvironment(process.env.HOME),
        GIT_LFS_SKIP_SMUDGE: '1',
        GIT_LITERAL_PATHSPECS: '1',
    };
    const fullArgs = ['-c', 'core.hooksPath=/dev/null', ...args];
    const { stdout } = await execute('git', fullArgs, { ...LIMITS, cwd: folder, env, encoding });
    return stdout;
}

export async function readHead(folder) {
    const commit = await git(folder, ['rev-parse', '--verify', 'HEAD']);
    const tree = await git(folder, ['rev-parse', '--verify', 'HEAD^{tree}']);
    return { commit: commit.trim(), tree: tree.trim() };
}

export async function withWorktree(folder, temporaryFolder, callback) {
    const created = await mkdtemp(path.join(temporaryFolder, 'update-agent-skills-'));
    const parent = await realpath(created);
    const worktree = path.join(parent, 'repository');
    const home = path.join(parent, 'home');
    try {
        await mkdir(home);
        await git(folder, ['worktree', 'add', '--detach', worktree, 'HEAD']);
        return await callback(worktree, home);
    } finally {
        await rm(parent, { recursive: true, force: true });
        await git(folder, ['worktree', 'prune']);
    }
}

async function runCli(cliPath, args, folder, home) {
    try {
        const { stdout, stderr } = await execute(process.execPath, [cliPath].concat(args), {
            ...LIMITS,
            cwd: folder,
            env: childEnvironment(home),
        });
        return { succeeded: true, stdout, output: `${stdout}${stderr}` };
    } catch (error) {
        if (typeof error.code !== 'number') {
            throw error;
        }
        return { succeeded: false, stdout: error.stdout, output: `${error.stdout}${error.stderr}` };
    }
}

export async function installVersions({ folder, home, cliPath, lock, versions, log }) {
    const lockPath = path.join(folder, LOCK_FILE);
    const requested = pickVersions(lock, versions);
    await writeFile(lockPath, serializeLock(requested));
    const { succeeded, output } = await runCli(cliPath, ['install', '--no-frozen-lockfile'], folder, home);
    log.output('skills install', output);

    const installedText = await readFile(lockPath, 'utf8');
    const installed = parseLock(installedText);
    const names = Object.keys(requested.skills);
    const failed = names.filter((name) => installed.skills[name].computedHash === '');
    if (!succeeded && failed.length === 0) {
        throw new Error('The skills CLI failed. Its output is in the log.');
    }
    for (const name of failed) {
        log.warning(`Skill "${name}" could not be installed from ${lock.skills[name].source}, so it is not updated.`);
    }

    const isChanged = (name) => {
        return !failed.includes(name) && installed.skills[name].computedHash !== lock.skills[name].computedHash;
    };
    const changedNames = names.filter(isChanged);
    const changedSources = changedNames.map((name) => lock.skills[name].source);
    const updatedVersions = versions.filter((version) => changedSources.includes(version.source));
    const requestedNames = updatedVersions.flatMap((version) => version.names);
    const updatedNames = requestedNames.filter((name) => !failed.includes(name));
    const updatedLock = mergeSkills(lock, installed, updatedNames);
    await writeFile(lockPath, serializeLock(updatedLock));
    return { lock: updatedLock, versions: updatedVersions, names, failed, changedNames, updatedNames };
}

export function parseStatus(text) {
    const records = text.split('\0').filter((record) => record !== '');
    return records.map((record) => record.slice(3));
}

export function findOwner(file) {
    const segments = file.split('/');
    const index = segments.indexOf('skills');
    return index === -1 || index === segments.length - 1 ? null : segments[index + 1];
}

export function selectFiles(files, names, updatedNames) {
    return files.filter((file) => {
        if (file === LOCK_FILE) {
            return true;
        }
        const owner = findOwner(file);
        if (!names.includes(owner)) {
            throw new Error(`The skills CLI changed "${file}", which is not part of an updated skill.`);
        }
        return updatedNames.includes(owner);
    });
}

export async function requireSafeLink(folder, file, target) {
    const location = path.join(folder, file);
    const isAbsolute = path.isAbsolute(target);
    const destination = isAbsolute ? target : await realpath(location).catch(() => null);
    const relative = destination === null ? '..' : path.relative(folder, destination);
    const [firstSegment] = relative.split(path.sep);
    if (isAbsolute || firstSegment === '..' || firstSegment === '.git') {
        throw new Error(`The symlink "${file}" points outside the repository.`);
    }
}

async function listFiles(folder) {
    const listing = await git(folder, ['ls-files', '-z']);
    return listing.split('\0');
}

export function findSkillFolders(files, name) {
    const folders = new Set();
    for (const file of files) {
        const [agent, directory, owner, ...rest] = file.split('/');
        if (agent.startsWith('.') && directory === 'skills' && owner === name && rest.length > 0) {
            folders.add(`${agent}/skills/${name}`);
        }
    }
    return Array.from(folders);
}

async function hasDifferentCopies(folder, files, name) {
    const trees = new Set();
    for (const skillFolder of findSkillFolders(files, name)) {
        const tree = await git(folder, ['rev-parse', '--verify', `HEAD:${skillFolder}`]);
        trees.add(tree.trim());
    }
    return trees.size > 1;
}

export async function findEditedSkills({ folder, home, cliPath, lock, names, log }) {
    const { succeeded, stdout, output } = await runCli(cliPath, ['list', '--json'], folder, home);
    if (!succeeded) {
        log.output('skills list', output);
        throw new Error('The skills CLI could not list the installed skills. Its output is in the log.');
    }
    const modifiedSkills = JSON.parse(stdout).filter((skill) => skill.status === 'modified');
    const modifiedNames = modifiedSkills.map((skill) => skill.name);
    const files = await listFiles(folder);
    const editedNames = [];
    for (const name of names) {
        const hasHash = lock.skills[name].computedHash !== '';
        if (!hasHash) {
            log.warning(`Skill "${name}" has no hash in ${LOCK_FILE}, so it is not checked for manual edits.`);
        }
        const isModified = hasHash && modifiedNames.includes(name);
        if (isModified || (await hasDifferentCopies(folder, files, name))) {
            editedNames.push(name);
        }
    }
    return editedNames;
}

export async function updateCopies(folder, names) {
    const files = await listFiles(folder);
    for (const name of names) {
        const installed = `.agents/skills/${name}`;
        const folders = findSkillFolders(files, name);
        const copies = folders.filter((skillFolder) => skillFolder !== installed);
        if (copies.length === 0) {
            continue;
        }

        const installedPath = path.join(folder, installed);
        const installedLocation = await realpath(installedPath);
        let isStored = folders.includes(installed);
        for (const copy of copies) {
            const copyPath = path.join(folder, copy);
            const copyLocation = await realpath(copyPath);
            if (copyLocation === installedLocation) {
                isStored = true;
                continue;
            }
            await rm(copyPath, { recursive: true });
            await cp(installedPath, copyPath, { recursive: true, verbatimSymlinks: true });
        }
        if (!isStored) {
            await rm(installedPath, { recursive: true });
        }
        if (files.includes(installed)) {
            await git(folder, ['checkout', '--', installed]);
        }
    }
}

export async function collectChanges(folder, names, updatedNames) {
    const status = await git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
    const changedFiles = parseStatus(status);
    const files = selectFiles(changedFiles, names, updatedNames);
    if (!files.includes(LOCK_FILE)) {
        throw new Error(`${LOCK_FILE} is not tracked by Git. Commit it first.`);
    }
    await git(folder, ['add', '--all', '--', ...files]);
    const diff = await git(folder, ['diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', 'HEAD']);
    const fields = diff.split('\0');
    const changes = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const [, mode, , blob] = fields[index].split(' ');
        const file = fields[index + 1];
        if (mode === DELETED) {
            changes.push({ path: file, mode: '100644', content: null });
            continue;
        }
        if (!FILE_MODES.includes(mode)) {
            throw new Error(`"${file}" is not a file or symlink.`);
        }
        const content = await git(folder, ['cat-file', 'blob', blob], 'buffer');
        if (mode === SYMLINK) {
            await requireSafeLink(folder, file, content.toString('utf8'));
        }
        changes.push({ path: file, mode, content });
    }
    const tree = await git(folder, ['write-tree']);
    return { changes, tree: tree.trim() };
}
