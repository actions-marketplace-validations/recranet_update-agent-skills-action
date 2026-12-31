import { encodePath } from './github.js';
import { COMMIT } from './lock.js';

const DAY = 24 * 60 * 60 * 1000;
const MAX_CANDIDATES = 20;
const NO_COMMIT = '0'.repeat(40);

export async function selectTarget(pushes, cutoff, isOnBranch) {
    let checked = 0;
    for await (const push of pushes) {
        const isCommit = COMMIT.test(push.after) && push.after !== NO_COMMIT;
        const isOldEnough = Date.parse(push.timestamp) <= cutoff;
        if (!isCommit || !isOldEnough) {
            continue;
        }
        if (await isOnBranch(push.after)) {
            return push.after;
        }
        checked += 1;
        if (checked === MAX_CANDIDATES) {
            return null;
        }
    }
    return null;
}

function splitBy(skills, key) {
    return Map.groupBy(skills, (skill) => skill[key]);
}

export async function findVersions({ github, source, skills, days, now, log }) {
    const versions = [];
    const repository = await github.find(`/repos/${source}`);
    if (repository === null || repository.private) {
        log.warning(`${source} is not a public GitHub repository, so its skills are not updated.`);
        return { versions, settled: false };
    }

    const compare = (from, to) => github.find(`/repos/${source}/compare/${from}...${to}`);
    const cutoff = now - days * DAY;
    const hasRecentPush = days > 0 && Date.parse(repository.pushed_at) > cutoff;
    let settled = true;

    for (const [ref, refSkills] of splitBy(skills, 'ref')) {
        const branch = ref === null ? repository.default_branch : ref;
        const head = await github.find(`/repos/${source}/git/ref/heads/${encodePath(branch)}`);
        if (head === null) {
            log.info(`${source}: "${branch}" is not a branch, so its skills stay on the locked version.`);
            continue;
        }

        const headCommit = head.object.sha;
        const isOnBranch = async (commit) => {
            const comparison = await compare(commit, headCommit);
            return comparison !== null && ['ahead', 'identical'].includes(comparison.status);
        };
        const pushPath = `/repos/${source}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=100`;
        const target = hasRecentPush
            ? await selectTarget(github.list(pushPath), cutoff, isOnBranch)
            : headCommit;
        if (target === null) {
            log.info(`${source}: "${branch}" has no version older than the cooldown of ${days} days.`);
            settled = false;
            continue;
        }

        for (const [from, versionSkills] of splitBy(refSkills, 'commit')) {
            const comparison = await compare(from, target);
            const status = comparison === null ? 'missing' : comparison.status;
            if (status === 'ahead') {
                const names = versionSkills.map((skill) => skill.name);
                versions.push({ source, ref, from, to: target, names, commits: comparison.commits });
            } else if (status === 'missing' || status === 'diverged') {
                log.warning(`${source}: locked commit ${from} is not part of "${branch}", so its skills are not updated.`);
                settled = false;
            } else {
                log.info(`${source}: no newer version for commit ${from}.`);
            }
        }
    }

    return { versions, settled };
}
