import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseStatus, requireSafeLink, selectFiles } from '../src/workspace.js';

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
