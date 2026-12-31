import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

function escapeData(text) {
    return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

export const log = {
    info(text) {
        console.log(text.replace(/[\r\n]+/g, ' '));
    },
    warning(text) {
        console.log(`::warning::${escapeData(text)}`);
    },
    error(text) {
        console.log(`::error::${escapeData(text)}`);
    },
    output(title, text) {
        const marker = randomUUID();
        console.log(`::group::${escapeData(title)}`);
        console.log(`::stop-commands::${marker}`);
        console.log(stripVTControlCharacters(text));
        console.log(`::${marker}::`);
        console.log('::endgroup::');
    },
};
