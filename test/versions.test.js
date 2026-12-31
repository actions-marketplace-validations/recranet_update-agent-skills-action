import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findVersions, selectTarget } from '../src/versions.js';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse('2030-01-10T00:00:00Z');
const [locked, older, removed, recent] = ['1', '2', '3', '4'].map((digit) => digit.repeat(40));
const pushes = [
    { after: recent, timestamp: '2030-01-09T00:00:00Z' },
    { after: '0'.repeat(40), timestamp: '2030-01-06T00:00:00Z' },
    { after: removed, timestamp: '2030-01-05T00:00:00Z' },
    { after: older, timestamp: '2030-01-04T00:00:00Z' },
];

function createSource(statuses, { isPrivate = false, history = pushes, pushedAt = '2030-01-09T00:00:00Z' }) {
    return {
        async find(path) {
            if (path === '/repos/acme/skills') {
                return { default_branch: 'main', private: isPrivate, pushed_at: pushedAt };
            }
            if (path.endsWith('/git/ref/heads/main')) {
                return { object: { sha: recent } };
            }
            const comparison = path.split('/compare/')[1];
            const status = statuses[comparison];
            return status === undefined ? null : { status, commits: [] };
        },
        async *list() {
            yield* history;
        },
    };
}

async function find(statuses, options = {}) {
    const warnings = [];
    const skills = [{ name: 'one', source: 'acme/skills', ref: null, commit: locked, ...options.skill }];
    const log = { info() {}, warning: (text) => warnings.push(text) };
    const github = createSource(statuses, options);
    const days = options.days ?? 3;
    const result = await findVersions({ github, source: 'acme/skills', skills, days, now, log });
    return { ...result, targets: result.versions.map((version) => version.to), warnings };
}

test('selects the newest version older than the cooldown', async () => {
    const target = await selectTarget(pushes, now - 3 * DAY, async () => true);
    assert.equal(target, removed);
});

test('passes over a commit that a force push removed', async () => {
    const result = await find({
        [`${removed}...${recent}`]: 'diverged',
        [`${older}...${recent}`]: 'ahead',
        [`${locked}...${older}`]: 'ahead',
    });
    assert.deepEqual(result.targets, [older]);
});

test('selects nothing when every version is too recent', async () => {
    const result = await find({}, { days: 30 });
    assert.deepEqual(result.targets, []);
    assert.equal(result.settled, false);
});

test('uses the branch head without a cooldown', async () => {
    const result = await find({ [`${locked}...${recent}`]: 'ahead' }, { days: 0 });
    assert.deepEqual(result.targets, [recent]);
});

test('uses the branch head when the last push is older than the cooldown and the push log is empty', async () => {
    const options = { history: [], pushedAt: '2029-01-01T00:00:00Z' };
    const result = await find({ [`${locked}...${recent}`]: 'ahead' }, options);
    assert.deepEqual(result.targets, [recent]);
});

test('never goes back to an older version', async () => {
    const result = await find({ [`${removed}...${recent}`]: 'ahead', [`${locked}...${removed}`]: 'behind' });
    assert.deepEqual(result.targets, []);
    assert.equal(result.settled, true);
});

test('warns when the locked commit is not on the branch', async () => {
    const result = await find({ [`${removed}...${recent}`]: 'ahead', [`${locked}...${removed}`]: 'diverged' });
    assert.deepEqual(result.targets, []);
    assert.equal(result.settled, false);
    assert.equal(result.warnings.length, 1);
});

test('skips a pinned tag', async () => {
    const result = await find({}, { skill: { ref: 'v1.0.0' } });
    assert.deepEqual(result.targets, []);
});

test('skips a private source', async () => {
    const result = await find({}, { isPrivate: true });
    assert.equal(result.settled, false);
    assert.equal(result.warnings.length, 1);
});
