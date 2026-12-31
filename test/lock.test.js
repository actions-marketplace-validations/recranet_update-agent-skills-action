import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupSkills, parseLock, readSkills } from '../src/lock.js';

const commit = 'a'.repeat(40);

test('explains how to fix an old lock file', () => {
    assert.throws(() => parseLock('{"version":1,"skills":{}}'), /version 2 is needed.*npx skills update/);
});

test('skips skills that cannot be updated safely', () => {
    const entry = { source: 'acme/skills', sourceType: 'github', commit };
    const lock = {
        version: 2,
        skills: {
            good: { ...entry, ref: 'release/1.x' },
            local: { ...entry, sourceType: 'local' },
            unpinned: { source: 'acme/skills', sourceType: 'github' },
            '../evil': entry,
            traversal: { ...entry, source: 'acme/..' },
            url: { ...entry, source: 'acme/skills?x=/y' },
            option: { ...entry, ref: '--upload-pack' },
            dots: { ...entry, ref: 'a/../../b' },
            short: { ...entry, commit: 'abc1234' },
        },
    };
    const { skills, skipped } = readSkills(lock);
    assert.deepEqual(skills, [{ name: 'good', source: 'acme/skills', ref: 'release/1.x', commit }]);
    assert.equal(skipped.length, 8);
});

test('puts every source without a group in its own group', () => {
    const skills = ['acme/a', 'acme/b', 'other/c', 'acme/a'].map((source) => ({ source }));
    const groups = groupSkills(skills, [{ name: 'acme', patterns: ['acme/*'], excludePatterns: ['acme/b'] }]);
    assert.deepEqual(groups.map((group) => [group.id, group.name, group.skills.length]), [
        ['acme', 'acme', 2],
        ['acme/b', null, 1],
        ['other/c', null, 1],
    ]);
});
