import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCooldown, readGroups } from '../src/config.js';
import { parseYaml } from '../src/yaml.js';

test('parses the options of the action', () => {
    const groups = parseYaml('vendors:\n    patterns:\n        - "acme/*"\n', 'groups');
    assert.deepEqual(readGroups(groups), [{ name: 'vendors', patterns: ['acme/*'], excludePatterns: [] }]);
    const cooldown = parseYaml('default-days: 0', 'cooldown');
    assert.equal(readCooldown(cooldown).days, 0);
});

test('reads an empty option as null', () => {
    assert.equal(parseYaml('', 'groups'), null);
});

test('names the option that is not valid YAML', () => {
    assert.throws(() => parseYaml('a: [', 'groups'), /The groups option is not valid YAML/);
});
