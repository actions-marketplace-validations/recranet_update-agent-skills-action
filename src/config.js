const DEFAULT_COOLDOWN_DAYS = 3;
const MAX_PREFIX_LENGTH = 50;
const GROUP_NAME = /^[A-Za-z](?:[A-Za-z|_-]*[A-Za-z])?$/;

function requireMapping(value, label) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${label} must be a YAML mapping.`);
    }
}

function requireKnownKeys(value, keys, label) {
    for (const key of Object.keys(value)) {
        if (!keys.includes(key)) {
            throw new Error(`${label} has an unknown key "${key}". Use: ${keys.join(', ')}.`);
        }
    }
}

function requirePatterns(value, label) {
    const isList = Array.isArray(value) && value.length > 0;
    if (!isList || !value.every((pattern) => typeof pattern === 'string' && pattern !== '')) {
        throw new Error(`${label} must be a list of owner/repo patterns.`);
    }
    return value;
}

export function readPrefix(prefix, include) {
    if (include !== '' && include !== 'scope') {
        throw new Error('commit-message-include only accepts "scope".');
    }
    if (prefix.length > MAX_PREFIX_LENGTH) {
        throw new Error(`commit-message-prefix is longer than ${MAX_PREFIX_LENGTH} characters.`);
    }
    if (/[\r\n]/.test(prefix)) {
        throw new Error('commit-message-prefix must be a single line.');
    }
    if (prefix.trim() === '') {
        if (include === 'scope') {
            throw new Error('commit-message-include needs a commit-message-prefix.');
        }
        return '';
    }
    const fullPrefix = include === 'scope' ? `${prefix}(skills)` : prefix;
    if (/\s$/.test(fullPrefix)) {
        return fullPrefix;
    }
    return /[\p{L}\p{N})\]]$/u.test(fullPrefix) ? `${fullPrefix}: ` : `${fullPrefix} `;
}

export function readLabels(text) {
    const labels = text.split(',').map((label) => label.trim());
    return labels.filter((label) => label !== '');
}

export function readGroups(value) {
    if (value === null) {
        return [];
    }
    requireMapping(value, 'groups');
    return Object.entries(value).map(([name, rules]) => {
        const label = `groups.${name}`;
        if (!GROUP_NAME.test(name)) {
            throw new Error(`${label}: a name starts and ends with a letter and holds only letters, "|", "_" and "-".`);
        }
        requireMapping(rules, label);
        requireKnownKeys(rules, ['patterns', 'exclude-patterns'], label);
        const hasExclude = Object.hasOwn(rules, 'exclude-patterns');
        return {
            name,
            patterns: requirePatterns(rules.patterns, `${label}.patterns`),
            excludePatterns: hasExclude ? requirePatterns(rules['exclude-patterns'], `${label}.exclude-patterns`) : [],
        };
    });
}

export function readCooldown(value) {
    const rules = value === null ? {} : value;
    requireMapping(rules, 'cooldown');
    requireKnownKeys(rules, ['default-days', 'include', 'exclude'], 'cooldown');
    const days = Object.hasOwn(rules, 'default-days') ? rules['default-days'] : DEFAULT_COOLDOWN_DAYS;
    if (!Number.isInteger(days) || days < 0) {
        throw new Error('cooldown.default-days must be a whole number of 0 or more.');
    }
    return {
        days,
        include: Object.hasOwn(rules, 'include') ? requirePatterns(rules.include, 'cooldown.include') : ['*'],
        exclude: Object.hasOwn(rules, 'exclude') ? requirePatterns(rules.exclude, 'cooldown.exclude') : [],
    };
}

export function matchesAny(source, patterns) {
    return patterns.some((pattern) => {
        const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
        const wildcard = escaped.replaceAll('*', '.*');
        const expression = new RegExp(`^${wildcard}$`, 'i');
        return expression.test(source);
    });
}

export function findGroupName(source, groups) {
    const group = groups.find(({ patterns, excludePatterns }) => {
        return matchesAny(source, patterns) && !matchesAny(source, excludePatterns);
    });
    return group === undefined ? null : group.name;
}

export function cooldownDays(source, cooldown) {
    const applies = matchesAny(source, cooldown.include) && !matchesAny(source, cooldown.exclude);
    return applies ? cooldown.days : 0;
}
