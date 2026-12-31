import { fileURLToPath } from 'node:url';
import { readCooldown, readGroups, readLabels, readPrefix } from './config.js';
import { createGitHub } from './github.js';
import { log } from './log.js';
import { run } from './run.js';
import { parseYaml } from './yaml.js';

function requireVariable(name) {
    const value = process.env[name];
    if (value === undefined) {
        throw new Error(`The environment variable ${name} is missing.`);
    }
    return value;
}

function readBranch() {
    if (!requireVariable('GITHUB_REF').startsWith('refs/heads/')) {
        throw new Error('This action only runs on a branch. Start it with a schedule, push or workflow_dispatch event.');
    }
    return requireVariable('GITHUB_REF_NAME');
}

try {
    const groups = parseYaml(requireVariable('INPUT_GROUPS'), 'groups');
    const cooldown = parseYaml(requireVariable('INPUT_COOLDOWN'), 'cooldown');
    const prefix = requireVariable('INPUT_COMMIT_MESSAGE_PREFIX');
    const include = requireVariable('INPUT_COMMIT_MESSAGE_INCLUDE');
    const succeeded = await run({
        github: createGitHub(requireVariable('INPUT_GITHUB_TOKEN')),
        repository: requireVariable('GITHUB_REPOSITORY'),
        base: readBranch(),
        folder: requireVariable('GITHUB_WORKSPACE'),
        temporaryFolder: requireVariable('RUNNER_TEMP'),
        cliPath: fileURLToPath(new URL('../node_modules/skills/bin/cli.mjs', import.meta.url)),
        config: {
            prefix: readPrefix(prefix, include),
            labels: readLabels(requireVariable('INPUT_LABELS')),
            groups: readGroups(groups),
            cooldown: readCooldown(cooldown),
        },
        now: Date.now(),
        log,
    });
    process.exitCode = succeeded ? 0 : 1;
} catch (error) {
    log.error(error.message);
    process.exitCode = 1;
}
