// This repository's own lint rules, loaded by oxlint as a JS plugin (.oxlintrc.json `jsPlugins`).

import type { RuleTester } from 'oxlint/plugins-dev';

/** A rule, as oxlint takes it (oxlint publishes the type only through its rule tester). */
type Rule = Parameters<RuleTester['run']>[1];

/** Collections whose instances are made to be changed. */
const MUTABLE_COLLECTIONS: readonly string[] = ['Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef'];

const MESSAGE =
  'at the top level of a module: keep state in what a function makes, so that loading the module again starts afresh (docs/architecture.md).';

/**
 * No state, and nothing done, at the top level of a module: no `let` or `var` there, no Map, Set or
 * other collection made there, and no statement there that does something when the module is
 * loaded (a call, an assignment, an `await`; the packages also say `"sideEffects": false`). Such
 * state, and what such a statement started, outlives what a module does when it is loaded again
 * in the same process. A `const` object or array changed later is not caught, nor a call in the
 * value of a `const` (`const timer = setInterval(...)`).
 */
const noModuleState: Rule = {
  meta: { type: 'problem', docs: { description: 'Disallow state at the top level of a module' } },
  create(context) {
    return {
      Program(program) {
        for (const statement of program.body) {
          if (statement.type === 'ExpressionStatement') {
            context.report({
              node: statement,
              message: `No statement that does something when the module is loaded ${MESSAGE}`,
            });
            continue;
          }
          const declaration =
            statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
          if (declaration?.type !== 'VariableDeclaration') {
            continue;
          }
          if (declaration.kind === 'let' || declaration.kind === 'var') {
            context.report({ node: declaration, message: `No \`${declaration.kind}\` ${MESSAGE}` });
            continue;
          }
          for (const declarator of declaration.declarations) {
            const { init } = declarator;
            if (
              init?.type === 'NewExpression' &&
              init.callee.type === 'Identifier' &&
              MUTABLE_COLLECTIONS.includes(init.callee.name)
            ) {
              context.report({
                node: declarator,
                message: `No \`new ${init.callee.name}\` ${MESSAGE}`,
              });
            }
          }
        }
      },
    };
  },
};

export default { meta: { name: 'local' }, rules: { 'no-module-state': noModuleState } };
