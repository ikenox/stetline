import { RuleTester } from 'oxlint/plugins-dev';
import { describe, it } from 'vitest';

import plugin from './oxlint-plugin';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester().run('no-module-state', plugin.rules['no-module-state'], {
  valid: [
    'const ROOT = "packages"; export const LIMIT = 3;',
    'const url = new URL("https://example.com");',
    'export const open = () => { let seen = 0; const apps = new Map(); return { seen, apps }; };',
    'export class Store { #rows = new Map(); }',
    'import { join } from "node:path"; export const ROOT = join("a", "b");',
  ],
  invalid: [
    { code: 'let count = 0;', errors: 1 },
    { code: 'export var cache = {};', errors: 1 },
    { code: 'const apps = new Map();', errors: 1 },
    { code: 'export const seen = new Set(), names = new WeakMap();', errors: 2 },
    { code: 'setInterval(() => undefined, 1000);', errors: 1 },
    { code: 'const listeners = []; listeners.push(() => undefined);', errors: 1 },
    { code: 'await fetch("https://example.com");', errors: 1 },
  ],
});
