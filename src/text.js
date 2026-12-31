import { createHash } from 'node:crypto';

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 60_000;
const MAX_COMMITS = 10;
const MAX_NAMES = 100;
const GROUP_TRAILER = 'Agent-Skills-Group';
const TREE_TRAILER = 'Agent-Skills-Tree';

function unique(values) {
    return Array.from(new Set(values));
}

function shorten(commit) {
    return commit.slice(0, 7);
}

function hash(text) {
    return createHash('sha256').update(text).digest('hex');
}

function groupBySource(versions) {
    return Map.groupBy(versions, (version) => version.source);
}

function formatCommits(commits) {
    const shortCommits = unique(commits).map((commit) => `\`${shorten(commit)}\``);
    return shortCommits.join(', ');
}

function formatRange(versions) {
    const from = formatCommits(versions.map((version) => version.from));
    const to = formatCommits(versions.map((version) => version.to));
    return { from, to };
}

export function branchName(group, base, versions) {
    const targets = versions.map((version) => `${version.source}@${version.ref}:${version.to}`);
    const targetHash = hash(unique(targets).sort().join('\n'));
    if (group.name !== null) {
        return `${branchPrefix(group, base)}${targetHash.slice(0, 10)}`;
    }
    const commits = unique(versions.map((version) => version.to));
    const suffix = commits.length === 1 ? shorten(commits[0]) : targetHash.slice(0, 7);
    return `${branchPrefix(group, base)}${suffix}`;
}

export function branchPrefix(group, base) {
    return `agent-skills/${base}/${group.id}-`;
}

export function isGroupBranch(group, base, branch) {
    const prefix = branchPrefix(group, base);
    const suffix = branch.slice(prefix.length);
    const pattern = group.name === null ? /^[0-9a-f]{7}$/ : /^[0-9a-f]{10}$/;
    return branch.startsWith(prefix) && pattern.test(suffix);
}

export function formatTitle(group, versions, prefix) {
    const verb = prefix === '' ? 'Bump' : `${prefix}bump`;
    if (group.name === null) {
        const { from, to } = formatRange(versions);
        return `${verb} ${group.id} from ${from} to ${to}`;
    }
    const count = groupBySource(versions).size;
    return `${verb} the ${group.name} group with ${count} ${count === 1 ? 'update' : 'updates'}`;
}

export function formatCommitMessage(group, title, tree) {
    return `${title}\n\n${GROUP_TRAILER}: ${group.id}\n${TREE_TRAILER}: ${tree}`;
}

export function isOwnCommit(group, commit) {
    const lines = commit.message.split('\n');
    return lines.includes(`${GROUP_TRAILER}: ${group.id}`) && lines.includes(`${TREE_TRAILER}: ${commit.tree.sha}`);
}

export function escapeCommitTitle(message) {
    const [firstLine] = message.split('\n');
    const visible = firstLine.replace(/[\p{Cc}\p{Cf}]/gu, '');
    const characters = Array.from(visible);
    const shortened = characters.slice(0, MAX_TITLE_LENGTH).join('');
    return shortened
        .replace(/@|#|:(?=\/\/)|\bGH-|\bwww\./gi, '$&\u200b')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

function formatSourceLink(source) {
    return `[${source}](https://github.com/${source})`;
}

function formatCommitList(version, hasMore) {
    const url = `https://github.com/${version.source}`;
    const range = hasMore ? ` from ${shorten(version.from)} to ${shorten(version.to)}` : '';
    const latest = version.commits.slice(-MAX_COMMITS).reverse();
    const items = latest.map(({ sha, commit }) => {
        const link = `<a href="${url}/commit/${sha}"><code>${shorten(sha)}</code></a>`;
        return `<li>${link} ${escapeCommitTitle(commit.message)}</li>`;
    });
    const compareUrl = `${url}/compare/${version.from}...${version.to}`;
    return [
        '<details>',
        `<summary>Commits${range}</summary>`,
        '<ul>',
        ...items,
        `<li>See full diff in <a href="${compareUrl}">compare view</a></li>`,
        '</ul>',
        '</details>',
    ].join('\n');
}

function formatNames(names) {
    const shown = names.slice(0, MAX_NAMES).map((name) => `\`${name}\``);
    const rest = names.length - shown.length;
    return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ');
}

function formatSource(source, versions, changedNames) {
    const { from, to } = formatRange(versions);
    const versionNames = versions.flatMap((version) => version.names);
    const names = versionNames.filter((name) => changedNames.includes(name));
    const commitLists = versions.map((version) => formatCommitList(version, versions.length > 1));
    return [
        `Bumps ${formatSourceLink(source)} from ${from} to ${to}.`,
        `Updated skills: ${formatNames(names)}`,
        ...commitLists,
    ].join('\n\n');
}

export function formatBody(group, versions, changedNames) {
    const sources = Array.from(groupBySource(versions));
    const parts = [];
    if (group.name !== null) {
        const rows = sources.map(([source, sourceVersions]) => {
            const { from, to } = formatRange(sourceVersions);
            return `| ${formatSourceLink(source)} | ${from} | ${to} |`;
        });
        const count = `${sources.length} ${sources.length === 1 ? 'update' : 'updates'}`;
        parts.push(`Bumps the ${group.name} group with ${count}:`);
        parts.push(['| Source | From | To |', '| --- | --- | --- |', ...rows].join('\n'));
    }
    const footer = 'This action resolves conflicts in this pull request as long as nobody else changes it.';
    let length = parts.join('\n\n').length + footer.length;
    for (const [source, sourceVersions] of sources) {
        const section = formatSource(source, sourceVersions, changedNames);
        length += section.length;
        if (length > MAX_BODY_LENGTH) {
            parts.push('The details of the other sources do not fit in this description.');
            break;
        }
        parts.push(section);
    }
    parts.push(footer);
    return parts.join('\n\n');
}
