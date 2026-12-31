import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHub } from '../src/github.js';

test('follows the pages of a list', async () => {
    const pages = {
        'https://api.github.com/items': new Response('[1,2]', {
            headers: { link: '<https://api.github.com/items?after=x>; rel="next"' },
        }),
        'https://api.github.com/items?after=x': new Response('[3]'),
    };
    const github = createGitHub('test-token', async (url) => pages[url]);
    const items = [];
    for await (const item of github.list('/items')) {
        items.push(item);
    }
    assert.deepEqual(items, [1, 2, 3]);
});

test('returns null for a missing item and throws other errors without the token', async () => {
    const github = createGitHub('test-token', async (url) => new Response('No access', { status: url.endsWith('/a') ? 404 : 403 }));
    assert.equal(await github.find('/a'), null);
    await assert.rejects(github.find('/b'), (error) => {
        return error.message.includes('GET /b failed with status 403: No access') && !error.message.includes('test-token');
    });
});

test('rejects an invalid token without showing it', () => {
    assert.throws(() => createGitHub('secret\n'), (error) => !error.message.includes('secret'));
});
