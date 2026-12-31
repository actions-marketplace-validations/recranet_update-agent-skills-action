import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPulls } from '../src/pulls.js';
import { closeOutdated, publishUpdate } from '../src/run.js';
import { formatCommitMessage } from '../src/text.js';
import { createFakeGitHub } from './fake-github.js';

const group = { id: 'acme/skills', name: null, skills: [{ name: 'one' }] };
const base = 'main';
const config = { prefix: '', labels: ['dependencies'] };
const head = { commit: 'base-commit', tree: 'base-tree' };
const log = { info() {}, warning() {} };
const newBranch = 'agent-skills/main/acme/skills-bbbbbbb';
const oldBranch = 'agent-skills/main/acme/skills-ccccccc';
const ownCommit = { message: formatCommitMessage(group, 'Bump', 'tree'), tree: { sha: 'tree' } };
const update = {
    lock: { version: 2, skills: { one: { computedHash: 'new' } } },
    versions: [{ source: 'acme/skills', ref: null, from: 'a'.repeat(40), to: 'b'.repeat(40), names: ['one'], commits: [] }],
    changedNames: ['one'],
    changes: [
        { path: 'skills-lock.json', mode: '100644', content: Buffer.from('{}') },
        { path: '.agents/skills/one/image.png', mode: '100644', content: Buffer.from([255, 0]) },
        { path: '.agents/skills/one/old.md', mode: '100644', content: null },
    ],
    tree: 'new-tree',
};

async function publish(...existing) {
    const github = createFakeGitHub();
    existing.forEach((pull) => github.addPull({ commit: ownCommit, ...pull }));
    const open = github.pulls.filter((pull) => pull.state === 'open');
    const pulls = createPulls({ github, repository: 'acme/app', base, group, log, delay: 0 });
    const openPulls = await pulls.findOpen(open);
    if (openPulls !== null) {
        await publishUpdate({ pulls, openPulls, group, base, update, head, config, log });
    }
    return { github, pulls, openPulls, calls: github.calls, paths: github.calls.map(([method, path]) => `${method} ${path}`) };
}

test('opens a pull request with one commit', async () => {
    const { calls, paths } = await publish();
    assert.deepEqual(paths, [
        'POST /git/blobs',
        'POST /git/trees',
        'POST /git/commits',
        'POST /git/refs',
        'POST /pulls',
        'POST /issues/99/labels',
    ]);
    const { base_tree: baseTree, tree } = calls[1][2];
    assert.equal(baseTree, 'base-tree');
    assert.deepEqual(tree.map((entry) => [entry.content, entry.sha]), [['{}', undefined], [undefined, 'new-sha'], [undefined, null]]);
    assert.deepEqual(calls[2][2].parents, ['base-commit']);
    assert.deepEqual(Object.keys(calls[2][2]), ['message', 'tree', 'parents']);
    assert.equal(calls[3][2].ref, `refs/heads/${newBranch}`);
    assert.equal(calls[4][2].title, 'Bump acme/skills from `aaaaaaa` to `bbbbbbb`');
});

test('keeps a pull request with the same skills', async () => {
    const { calls } = await publish({ number: 1, branch: oldBranch, hash: 'new' });
    assert.deepEqual(calls, []);
});

test('leaves a pull request alone while its merge state is unknown', async () => {
    const { calls } = await publish({ number: 1, branch: oldBranch, hash: 'new', mergeable: null });
    assert.deepEqual(calls, []);
});

test('rebuilds a pull request with conflicts', async () => {
    const { calls, paths } = await publish({ number: 1, branch: oldBranch, hash: 'new', mergeable: false });
    assert.deepEqual(paths.slice(3), [`PATCH /git/refs/heads/${oldBranch}`, 'PATCH /pulls/1']);
    assert.deepEqual(calls[3][2], { sha: 'new-sha', force: true });
});

test('replaces a pull request with an older version', async () => {
    const { calls, paths } = await publish({ number: 1, branch: oldBranch, hash: 'old' });
    assert.deepEqual(paths.slice(4), [
        'POST /pulls',
        'POST /issues/99/labels',
        'POST /issues/1/comments',
        'PATCH /pulls/1',
        `DELETE /git/refs/heads/${oldBranch}`,
    ]);
    assert.equal(calls[6][2].body, 'Superseded by #99.');
});

test('does not open a declined pull request again', async () => {
    const same = await publish({ number: 1, branch: oldBranch, hash: 'new', state: 'closed' });
    assert.deepEqual(same.calls, []);
    const different = await publish({ number: 1, branch: oldBranch, hash: 'old', state: 'closed' });
    assert.ok(different.paths.includes('POST /pulls'));
});

test('leaves a pull request alone after someone else changed it', async () => {
    const extraCommit = [{ commit: ownCommit }, { commit: { message: 'Fix', tree: { sha: 'other' } } }];
    const amended = { ...ownCommit, tree: { sha: 'other' } };
    for (const commit of [extraCommit, amended]) {
        const { calls, openPulls } = await publish({ number: 1, branch: oldBranch, hash: 'old', commit });
        assert.equal(openPulls, null);
        assert.deepEqual(calls, []);
    }
});

test('ignores pull requests from forks', async () => {
    const { openPulls } = await publish({ number: 1, branch: oldBranch, hash: 'new', repository: 'someone/app' });
    assert.deepEqual(openPulls, []);
});

test('never overwrites a branch with a commit of someone else', async () => {
    const github = createFakeGitHub();
    github.branches.set(newBranch, 'foreign');
    github.commits.set('foreign', { message: 'Work', tree: { sha: 'tree' } });
    const pulls = createPulls({ github, repository: 'acme/app', base, group, log });
    await assert.rejects(publishUpdate({ pulls, openPulls: [], group, base, update, head, config, log }), /commit of someone else/);
    assert.ok(!github.calls.some(([method]) => method === 'PATCH'));
});

test('stops when the files on GitHub differ from the checked files', async () => {
    const github = createFakeGitHub();
    const pulls = createPulls({ github, repository: 'acme/app', base, group, log });
    const changed = { ...update, tree: 'other-tree' };
    await assert.rejects(publishUpdate({ pulls, openPulls: [], group, base, update: changed, head, config, log }), /differ from the checked files/);
    assert.equal(github.calls.at(-1)[1], '/git/trees');
});

test('closes a pull request that is up to date', async () => {
    const { github, pulls, openPulls } = await publish({ number: 1, branch: oldBranch, hash: 'new' });
    await closeOutdated(pulls, openPulls, group);
    assert.equal(github.calls[0][2].body, 'Looks like acme/skills is up-to-date now, so this is no longer needed.');
    assert.deepEqual(github.calls[1], ['PATCH', '/pulls/1', { state: 'closed' }]);
});
