import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serializeLock } from '../src/lock.js';
import { prepareUpdate, requireUnedited } from '../src/run.js';
import { findEditedSkills } from '../src/workspace.js';

const cliPath = fileURLToPath(new URL('../node_modules/skills/bin/cli.mjs', import.meta.url));
const skip = existsSync(cliPath) ? false : 'node_modules is missing, run npm install first';
const from = 'fb461d70b5227ca49389f9ad5b4f2fe3a4ff6efa';
const to = 'd7fa647197e2f4dc35cb66db4d1b0c2d86be13a5';

test('updates a skill with the real CLI and keeps a skill that is gone', { skip }, async (context) => {
    const root = await mkdtemp(path.join(tmpdir(), 'skills-test-'));
    context.after(() => rm(root, { recursive: true }));
    const folder = path.join(root, 'repository');
    const temporaryFolder = path.join(root, 'temporary');
    const skillFolder = path.join(folder, '.agents/skills/angular-developer');
    await mkdir(skillFolder, { recursive: true });
    await mkdir(path.join(folder, '.claude/skills'), { recursive: true });
    await mkdir(temporaryFolder);
    await writeFile(path.join(skillFolder, 'SKILL.md'), 'old');
    await symlink('../../.agents/skills/angular-developer', path.join(folder, '.claude/skills/angular-developer'));

    const entry = { source: 'angular/skills', sourceType: 'github', commit: from, computedHash: 'a'.repeat(64) };
    const lock = {
        version: 2,
        skills: {
            'angular-developer': { ...entry, skillPath: 'angular-developer/SKILL.md' },
            gone: { ...entry, skillPath: 'gone/SKILL.md' },
            untouched: { source: './local', sourceType: 'local', computedHash: 'b'.repeat(64) },
        },
    };
    await writeFile(path.join(folder, 'skills-lock.json'), serializeLock(lock));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: folder });
    git('init', '--quiet');
    git('add', '--all');
    git('commit', '--quiet', '--message', 'Add skills');

    const warnings = [];
    const log = { output() {}, warning: (text) => warnings.push(text) };
    const names = ['angular-developer', 'gone'];
    const versions = [{ source: 'angular/skills', ref: null, from, to, names, commits: [] }];
    const update = await prepareUpdate({ folder, temporaryFolder, cliPath, lock, versions, log });

    assert.deepEqual(update.changedNames, ['angular-developer']);
    assert.equal(update.lock.skills['angular-developer'].commit, to);
    assert.match(update.lock.skills['angular-developer'].computedHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(update.lock.skills.gone, lock.skills.gone);
    assert.deepEqual(update.lock.skills.untouched, lock.skills.untouched);
    assert.match(warnings[0], /"gone" could not be installed/);
    const files = update.changes.map((change) => change.path);
    assert.ok(files.includes('skills-lock.json'));
    assert.ok(files.includes('.agents/skills/angular-developer/SKILL.md'));
    assert.deepEqual(await readdir(temporaryFolder), []);
    assert.equal(git('status', '--porcelain').toString(), '');
});

function hashSkill(content) {
    return createHash('sha256').update(`SKILL.md\0${content.length}\0${content}`).digest('hex');
}

test('finds skills that were edited by hand', { skip }, async (context) => {
    const root = await mkdtemp(path.join(tmpdir(), 'skills-test-'));
    context.after(() => rm(root, { recursive: true }));
    const folder = path.join(root, 'repository');
    const home = path.join(root, 'home');
    await mkdir(home);
    const describe = (name) => `---\nname: ${name}\ndescription: Test\n---\n`;
    const write = async (agent, name, content) => {
        const skillFolder = path.join(folder, agent, 'skills', name);
        await mkdir(skillFolder, { recursive: true });
        await writeFile(path.join(skillFolder, 'SKILL.md'), content);
    };
    const skills = {};
    const names = ['linked', 'copied', 'edited-link', 'edited-copy', 'edited-second-copy', 'unknown'];
    for (const name of names) {
        const computedHash = name === 'unknown' ? '' : hashSkill(describe(name));
        skills[name] = { source: 'owner/repo', sourceType: 'github', skillPath: `${name}/SKILL.md`, commit: from, computedHash };
    }
    await write('.agents', 'linked', describe('linked'));
    await write('.agents', 'edited-link', `${describe('edited-link')}edited`);
    await write('.agents', 'edited-second-copy', describe('edited-second-copy'));
    await write('.claude', 'edited-second-copy', `${describe('edited-second-copy')}edited`);
    await write('.claude', 'copied', describe('copied'));
    await write('.claude', 'edited-copy', `${describe('edited-copy')}edited`);
    await write('.claude', 'unknown', describe('unknown'));
    await write('.claude', 'own', describe('own'));
    await symlink('../../.agents/skills/linked', path.join(folder, '.claude/skills/linked'));
    await symlink('../../.agents/skills/edited-link', path.join(folder, '.claude/skills/edited-link'));
    const lock = { version: 2, skills };
    await writeFile(path.join(folder, 'skills-lock.json'), serializeLock(lock));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: folder });
    git('init', '--quiet');
    git('add', '--all');
    git('commit', '--quiet', '--message', 'Add skills');

    const warnings = [];
    const log = { output() {}, warning: (text) => warnings.push(text) };
    const editedNames = await findEditedSkills({ folder, home, cliPath, lock, names, log });
    assert.deepEqual(editedNames, ['edited-link', 'edited-copy', 'edited-second-copy']);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /"unknown" has no hash/);
    assert.equal(git('status', '--porcelain').toString(), '');
});

test('stops a group with an edited skill', () => {
    const group = { skills: [{ name: 'one' }, { name: 'two' }] };
    requireUnedited(group, ['other']);
    assert.throws(() => requireUnedited(group, ['other', 'two']), /edited by hand: two\. Undo the edits/);
});
