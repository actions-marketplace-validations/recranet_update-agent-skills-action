import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cooldownDays, findGroupName, matchesAny, readCooldown, readGroups, readLabels, readPrefix } from '../src/config.js';

test('adds a colon after a letter, number or closing bracket', () => {
    assert.equal(readPrefix('chore', ''), 'chore: ');
    assert.equal(readPrefix('chore', 'scope'), 'chore(skills): ');
    assert.equal(readPrefix('[skills]', ''), '[skills]: ');
    assert.equal(readPrefix('build:', ''), 'build: ');
    assert.equal(readPrefix('', ''), '');
});

test('keeps trailing whitespace instead of adding a colon', () => {
    assert.equal(readPrefix('chore ', ''), 'chore ');
});

test('rejects invalid commit message options', () => {
    assert.throws(() => readPrefix('chore', 'all'), /only accepts "scope"/);
    assert.throws(() => readPrefix('', 'scope'), /needs a commit-message-prefix/);
    assert.throws(() => readPrefix('a'.repeat(51), ''), /longer than 50/);
    assert.throws(() => readPrefix('chore\n', ''), /single line/);
});

test('reads labels', () => {
    assert.deepEqual(readLabels('dependencies, skills ,'), ['dependencies', 'skills']);
    assert.deepEqual(readLabels(''), []);
});

test('matches wildcards on the whole source', () => {
    assert.equal(matchesAny('angular/skills', ['angular/*']), true);
    assert.equal(matchesAny('angular/skills', ['*skills']), true);
    assert.equal(matchesAny('angular/skills', ['angular']), false);
    assert.equal(matchesAny('angular/a.b', ['angular/a?b']), false);
    assert.equal(matchesAny('angular/axb', ['angular/a.b']), false);
});

test('uses the first group that matches', () => {
    const groups = readGroups({
        first: { patterns: ['acme/*'], 'exclude-patterns': ['acme/private-*'] },
        second: { patterns: ['*'] },
    });
    assert.equal(findGroupName('acme/skills', groups), 'first');
    assert.equal(findGroupName('acme/private-skills', groups), 'second');
    assert.equal(findGroupName('acme/skills', []), null);
});

test('rejects invalid groups', () => {
    assert.throws(() => readGroups(['a']), /must be a YAML mapping/);
    assert.throws(() => readGroups({ 'group-1': { patterns: ['*'] } }), /starts and ends with a letter/);
    assert.throws(() => readGroups({ all: { patterns: ['*'], pattern: 'x' } }), /unknown key "pattern"/);
    assert.throws(() => readGroups({ all: {} }), /groups.all.patterns must be a list/);
});

test('reads the cooldown and its defaults', () => {
    assert.deepEqual(readCooldown(null), { days: 3, include: ['*'], exclude: [] });
    assert.throws(() => readCooldown({ days: 3 }), /unknown key "days"/);
    assert.throws(() => readCooldown({ 'default-days': -1 }), /whole number/);
});

test('lets exclude win over include', () => {
    const cooldown = readCooldown({ 'default-days': 5, include: ['acme/*'], exclude: ['acme/own'] });
    assert.equal(cooldownDays('acme/skills', cooldown), 5);
    assert.equal(cooldownDays('acme/own', cooldown), 0);
    assert.equal(cooldownDays('other/skills', cooldown), 0);
});
