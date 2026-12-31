import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectChanges, findSkillFolders, parseStatus, requireSafeLink, selectFiles, updateCopies } from '../src/workspace.js';

test('reads file names with spaces from the status', () => {
    assert.deepEqual(parseStatus(' M skills-lock.json\0?? .agents/skills/one/a b.md\0'), [
        'skills-lock.json',
        '.agents/skills/one/a b.md',
    ]);
});

test('accepts only the lock file and folders of updated skills', () => {
    const files = ['skills-lock.json', '.agents/skills/one/SKILL.md', '.claude/skills/one', '.agents/skills/two/SKILL.md'];
    assert.deepEqual(selectFiles(files, ['one', 'two'], ['one']), files.slice(0, 3));
});

test('rejects every other changed path', () => {
    const paths = [
        'README.md',
        '.github/workflows/ci.yml',
        '.agents/skills/other/SKILL.md',
        '.agents/skills/other/skills/one/SKILL.md',
        'skills',
        'one/SKILL.md',
    ];
    for (const file of paths) {
        assert.throws(() => selectFiles([file], ['one'], ['one']), /not part of an updated skill/);
    }
});

test('rejects symlinks that leave the repository', async (context) => {
    const created = await mkdtemp(path.join(tmpdir(), 'skills-test-'));
    const folder = await realpath(created);
    context.after(() => rm(folder, { recursive: true }));
    await writeFile(path.join(folder, 'file'), '');
    const targets = { inside: 'file', outside: '../..', absolute: path.join(folder, 'file'), dangling: 'missing' };
    for (const [name, target] of Object.entries(targets)) {
        await symlink(target, path.join(folder, name));
    }
    await requireSafeLink(folder, 'inside', targets.inside);
    for (const name of ['outside', 'absolute', 'dangling']) {
        await assert.rejects(requireSafeLink(folder, name, targets[name]), /points outside the repository/);
    }
});

async function createRepository(context, { folders, links }) {
    const created = await mkdtemp(path.join(tmpdir(), 'skills-test-'));
    const folder = await realpath(created);
    context.after(() => rm(folder, { recursive: true }));
    await writeFile(path.join(folder, 'skills-lock.json'), 'old');
    for (const skillFolder of folders) {
        await mkdir(path.join(folder, skillFolder), { recursive: true });
        await writeFile(path.join(folder, skillFolder, 'SKILL.md'), 'old');
        await writeFile(path.join(folder, skillFolder, 'removed.md'), 'old');
    }
    for (const [link, target] of Object.entries(links)) {
        await mkdir(path.dirname(path.join(folder, link)), { recursive: true });
        await symlink(target, path.join(folder, link));
    }
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: folder });
    git('init', '--quiet');
    git('add', '--all');
    git('commit', '--quiet', '--message', 'Add skills');
    return folder;
}

async function installSkill(folder, name) {
    const skillFolder = path.join(folder, '.agents/skills', name);
    const location = await realpath(skillFolder).catch(() => skillFolder);
    const isLink = await lstat(skillFolder).then((stats) => stats.isSymbolicLink(), () => false);
    await rm(isLink ? skillFolder : location, { recursive: true, force: true });
    await mkdir(path.join(skillFolder, 'scripts'), { recursive: true });
    await writeFile(path.join(skillFolder, 'SKILL.md'), 'new');
    await writeFile(path.join(skillFolder, 'scripts/run.sh'), 'new');
    await chmod(path.join(skillFolder, 'scripts/run.sh'), 0o755);
    await writeFile(path.join(folder, 'skills-lock.json'), 'new');
}

async function updateSkill(folder, names = ['one']) {
    for (const name of names) {
        await installSkill(folder, name);
    }
    await updateCopies(folder, names);
    const { changes } = await collectChanges(folder, names, names);
    return changes.map(({ path: file, mode, content }) => `${content === null ? 'delete' : mode} ${file}`).sort();
}

function updatedFiles(skillFolder) {
    return [
        `100644 ${skillFolder}/SKILL.md`,
        `100755 ${skillFolder}/scripts/run.sh`,
        `delete ${skillFolder}/removed.md`,
    ];
}

function expectedChanges(...skillFolders) {
    return ['100644 skills-lock.json'].concat(skillFolders.flatMap(updatedFiles)).sort();
}

test('finds the agent folders that hold the files of a skill', () => {
    const files = [
        '.agents/skills/one/SKILL.md',
        '.claude/skills/one/SKILL.md',
        '.claude/skills/one/references/a.md',
        '.cursor/skills/one',
        '.claude/skills/two/SKILL.md',
        'docs/skills/one/SKILL.md',
        '.claude/other/one/SKILL.md',
    ];
    assert.deepEqual(findSkillFolders(files, 'one'), ['.agents/skills/one', '.claude/skills/one']);
});

test('updates a copy and leaves no second set of files', async (context) => {
    const folder = await createRepository(context, { folders: ['.claude/skills/one'], links: {} });
    assert.deepEqual(await updateSkill(folder), expectedChanges('.claude/skills/one'));
    assert.deepEqual(await readdir(path.join(folder, '.agents/skills')), []);
});

test('updates the copies of every agent and the files in .agents', async (context) => {
    const folders = ['.agents/skills/one', '.claude/skills/one', '.cursor/skills/one'];
    const folder = await createRepository(context, { folders, links: {} });
    assert.deepEqual(await updateSkill(folder), expectedChanges(...folders));
});

test('keeps links next to copies', async (context) => {
    const folder = await createRepository(context, {
        folders: ['.agents/skills/one', '.claude/skills/two'],
        links: { '.claude/skills/one': '../../.agents/skills/one' },
    });
    const expected = expectedChanges('.agents/skills/one', '.claude/skills/two');
    assert.deepEqual(await updateSkill(folder, ['one', 'two']), expected);
    assert.equal(await readlink(path.join(folder, '.claude/skills/one')), '../../.agents/skills/one');
});

test('keeps a link for the whole skills folder', async (context) => {
    const folder = await createRepository(context, {
        folders: ['.agents/skills/one'],
        links: { '.claude/skills': '../.agents/skills' },
    });
    assert.deepEqual(await updateSkill(folder), expectedChanges('.agents/skills/one'));
});

test('keeps links from .agents to the files of another agent', async (context) => {
    const layouts = [{ '.agents/skills/one': '../../.claude/skills/one' }, { '.agents/skills': '../.claude/skills' }];
    for (const links of layouts) {
        const folder = await createRepository(context, { folders: ['.claude/skills/one'], links });
        assert.deepEqual(await updateSkill(folder), expectedChanges('.claude/skills/one'));
        const content = await readFile(path.join(folder, '.agents/skills/one/SKILL.md'), 'utf8');
        assert.equal(content, 'new');
    }
});

test('leaves the copies of other skills alone', async (context) => {
    const folder = await createRepository(context, { folders: ['.claude/skills/one', '.claude/skills/own'], links: {} });
    assert.deepEqual(await updateSkill(folder), expectedChanges('.claude/skills/one'));
});
