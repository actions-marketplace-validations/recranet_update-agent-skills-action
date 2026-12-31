import { parse } from 'yaml';

export function parseYaml(text, label) {
    try {
        return parse(text);
    } catch (error) {
        throw new Error(`The ${label} option is not valid YAML: ${error.message}`);
    }
}
