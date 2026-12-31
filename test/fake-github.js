const REPOSITORY = 'acme/app';
const ROOT = `/repos/${REPOSITORY}`;

export function createFakeGitHub() {
    const pulls = [];
    const branches = new Map();
    const commits = new Map();
    const locks = new Map();
    const calls = [];

    function addPull({ number, branch, commit, hash, state = 'open', mergeable = true, repository = REPOSITORY }) {
        const sha = `head-${number}`;
        pulls.push({ number, state, mergeable, base: { ref: 'main' }, head: { ref: branch, sha, repo: { full_name: repository } } });
        commits.set(sha, commit);
        branches.set(branch, sha);
        locks.set(sha, JSON.stringify({ version: 2, skills: { one: { computedHash: hash } } }));
    }

    function findPull(number) {
        return pulls.find((pull) => pull.number === Number(number));
    }

    async function get(path) {
        if (path.startsWith('/search/issues')) {
            const closed = pulls.filter((pull) => pull.state === 'closed').reverse();
            return { items: closed.map(({ number }) => ({ number })) };
        }
        const [, commitsOf] = /\/pulls\/(\d+)\/commits$/.exec(path) ?? [];
        if (commitsOf !== undefined) {
            const commit = commits.get(findPull(commitsOf).head.sha);
            return Array.isArray(commit) ? commit : [{ commit }];
        }
        const [, sha] = /\/git\/commits\/(.+)$/.exec(path) ?? [];
        return sha === undefined ? findPull(path.split('/').at(-1)) : commits.get(sha);
    }

    return {
        addPull,
        branches,
        calls,
        commits,
        pulls,
        get,
        async find(path) {
            const sha = branches.get(path.slice(`${ROOT}/git/ref/heads/`.length));
            return sha === undefined ? null : { object: { sha } };
        },
        async getRaw(path) {
            return locks.get(path.split('ref=')[1]);
        },
        async post(path, body) {
            calls.push(['POST', path.slice(ROOT.length), body]);
            if (path.endsWith('/git/trees')) {
                return { sha: 'new-tree' };
            }
            return path.endsWith('/pulls') ? { number: 99 } : { sha: 'new-sha' };
        },
        async patch(path, body) {
            calls.push(['PATCH', path.slice(ROOT.length), body]);
        },
        async remove(path) {
            calls.push(['DELETE', path.slice(ROOT.length)]);
        },
    };
}
