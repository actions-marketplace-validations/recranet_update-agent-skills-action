const API_URL = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const TIMEOUT = 30_000;

export class GitHubError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

export function encodePath(path) {
    const segments = path.split('/').map((segment) => encodeURIComponent(segment));
    return segments.join('/');
}

export function createGitHub(token, fetchUrl = fetch) {
    if (!/^[\x21-\x7e]+$/.test(token)) {
        throw new Error('github-token is empty or holds characters that are not allowed.');
    }

    async function send(method, url, body, accept) {
        const headers = {
            Accept: accept,
            Authorization: `Bearer ${token}`,
            'User-Agent': 'update-agent-skills-action',
            'X-GitHub-Api-Version': API_VERSION,
        };
        const options = { method, headers, signal: AbortSignal.timeout(TIMEOUT) };
        if (body !== null) {
            options.body = JSON.stringify(body);
        }
        const response = await fetchUrl(url, options);
        if (!response.ok) {
            const details = await response.text();
            const summary = `GitHub API ${method} ${url.slice(API_URL.length)} failed with status ${response.status}`;
            throw new GitHubError(`${summary}: ${details.slice(0, 500)}`, response.status);
        }
        return response;
    }

    async function sendJson(method, path, body) {
        const response = await send(method, `${API_URL}${path}`, body, 'application/vnd.github+json');
        return response.status === 204 ? null : response.json();
    }

    async function find(path) {
        try {
            return await sendJson('GET', path, null);
        } catch (error) {
            if (error.status === 404) {
                return null;
            }
            throw error;
        }
    }

    async function* list(path) {
        let url = `${API_URL}${path}`;
        while (url !== null) {
            const response = await send('GET', url, null, 'application/vnd.github+json');
            yield* await response.json();
            const link = /<([^>]+)>; rel="next"/.exec(response.headers.get('link') ?? '');
            url = link === null ? null : link[1];
        }
    }

    async function getRaw(path) {
        const response = await send('GET', `${API_URL}${path}`, null, 'application/vnd.github.raw+json');
        return response.text();
    }

    return {
        find,
        list,
        getRaw,
        get: (path) => sendJson('GET', path, null),
        post: (path, body) => sendJson('POST', path, body),
        patch: (path, body) => sendJson('PATCH', path, body),
        remove: (path) => sendJson('DELETE', path, null),
    };
}
