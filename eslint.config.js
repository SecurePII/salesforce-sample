'use strict';

const lwcConfig = require('@salesforce/eslint-config-lwc');

module.exports = [
    {
        ignores: ['node_modules/**', 'force-app/main/default/staticresources/**', 'coverage/**']
    },
    ...lwcConfig.configs.recommended.map((config) => ({
        ...config,
        files: ['**/lwc/**/*.js']
    })),
    {
        // Jest tests run in jsdom, not the LWC engine, so LWC-runtime restrictions
        // don't apply to test-only patterns: setTimeout in flushPromises, and
        // calling `.emit()` on a mocked wire adapter to simulate a wire push.
        files: ['**/lwc/**/__tests__/**/*.js'],
        rules: {
            '@lwc/lwc/no-async-operation': 'off',
            '@lwc/lwc/no-unexpected-wire-adapter-usages': 'off'
        }
    }
];
