import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchName, escapeCommitTitle, formatBody, formatCommitMessage, formatTitle, isGroupBranch, isOwnCommit } from '../src/text.js';

const single = { id: 'acme/skills', name: null };
const group = { id: 'vendors', name: 'vendors' };

function createVersion(source, commits = []) {
    return { source, ref: null, from: 'a'.repeat(40), to: 'b'.repeat(40), names: ['one'], commits };
}

test('writes the title of a single source', () => {
    const versions = [createVersion('acme/skills')];
    assert.equal(formatTitle(single, versions, ''), 'Bump acme/skills from `aaaaaaa` to `bbbbbbb`');
    assert.equal(formatTitle(single, versions, 'chore: '), 'chore: bump acme/skills from `aaaaaaa` to `bbbbbbb`');
});

test('writes the title of a group', () => {
    const versions = [createVersion('acme/a')];
    assert.equal(formatTitle(group, versions, ''), 'Bump the vendors group with 1 update');
    versions.push(createVersion('acme/b'));
    assert.equal(formatTitle(group, versions, 'chore: '), 'chore: bump the vendors group with 2 updates');
});

test('recognises only the branches of its own group', () => {
    const singleBranch = branchName(single, 'main', [createVersion('acme/skills')]);
    const groupBranch = branchName(group, 'main', [createVersion('acme/skills')]);
    assert.equal(singleBranch, 'agent-skills/main/acme/skills-bbbbbbb');
    assert.match(groupBranch, /^agent-skills\/main\/vendors-[0-9a-f]{10}$/);
    assert.equal(isGroupBranch(single, 'main', singleBranch), true);
    assert.equal(isGroupBranch(single, 'other', singleBranch), false);
    assert.equal(isGroupBranch({ id: 'acme/skills-extra', name: null }, 'main', singleBranch), false);
    assert.equal(isGroupBranch(single, 'main', 'agent-skills/main/acme/skills-extra-bbbbbbb'), false);
    assert.equal(isGroupBranch(group, 'main', groupBranch), true);
});

test('recognises its own commit until the files change', () => {
    const tree = 'c'.repeat(40);
    const message = formatCommitMessage(single, 'Bump', tree);
    assert.equal(isOwnCommit(single, { message, tree: { sha: tree } }), true);
    assert.equal(isOwnCommit(single, { message, tree: { sha: 'd'.repeat(40) } }), false);
    assert.equal(isOwnCommit(group, { message, tree: { sha: tree } }), false);
});

test('escapes upstream commit titles', () => {
    const text = escapeCommitTitle('Fixes #12 & acme/a#3 GH-4 @octocat https://github.com/a/b/issues/1 <b>\nCloses #5');
    assert.doesNotMatch(text, /@octocat|#\d|GH-\d|:\/\/|<b>|Closes/);
    assert.match(text, /&amp;.*&lt;b&gt;$/);
    assert.equal(escapeCommitTitle('a\u202eb\u0007c'), 'abc');
});

test('lists at most ten commits, newest first', () => {
    const commits = Array.from({ length: 12 }, (_, index) => {
        const sha = index.toString(16).padStart(40, '0');
        return { sha, commit: { message: `Change ${index}` } };
    });
    const body = formatBody(single, [createVersion('acme/skills', commits)], ['one']);
    assert.equal(body.match(/\/commit\//g).length, 10);
    assert.ok(body.indexOf('Change 11') < body.indexOf('Change 2<'));
    assert.match(body, /compare\/a{40}\.\.\.b{40}">compare view/);
});

test('stays below the size limit of a description', () => {
    const commits = Array.from({ length: 10 }, () => ({ sha: 'e'.repeat(40), commit: { message: '<'.repeat(500) } }));
    const versions = Array.from({ length: 40 }, (_, index) => createVersion(`acme/skills-${index}`, commits));
    const body = formatBody(group, versions, ['one']);
    assert.ok(body.length < 65_536);
    assert.match(body, /do not fit/);
    assert.match(body, /\| \[acme\/skills-39\]/);
});
