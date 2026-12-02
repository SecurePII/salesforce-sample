const vm = require('vm');
const fs = require('fs');
const path = require('path');

/**
 * Loads the real app.js into a sandboxed vm context
 * and wires up a fake window so the registered 'message' listener can be
 * invoked directly with synthetic MessageEvents — exercises the actual
 * shipped isAllowedOrigin()/message-handler logic, not a re-implementation.
 */
function loadWidget(allowedParentOriginsQuery = '') {
    const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');

    const errors = [];
    let messageHandler;

    const sandbox = {
        location: { search: allowedParentOriginsQuery },
        URL,
        URLSearchParams,
        console: { ...console, error: (...args) => errors.push(args.join(' ')), log: () => {} },
        document: {
            getElementById: () => ({ style: {}, setAttribute: () => {}, authenticate: () => Promise.resolve() })
        },
        customElements: { whenDefined: () => new Promise(() => {}) } // never resolves; keeps 'load' handler inert
    };
    sandbox.window = {
        addEventListener: (type, handler) => {
            if (type === 'message') messageHandler = handler;
        },
        parent: {} // distinct object identity used as the expected message source
    };
    sandbox.globalThis = sandbox.window;

    vm.createContext(sandbox);
    new vm.Script(source).runInContext(sandbox);

    return {
        parentWindow: sandbox.window.parent,
        errors,
        dispatch: (origin, data, source = sandbox.window.parent) => messageHandler({ source, origin, data })
    };
}

describe('SecureCallEmbed/app.js postMessage origin validation', () => {
    test('standard org', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('https://acme.lightning.force.com', { theme: 'light' });
        expect(errors).toHaveLength(0);
    });

    test('sandbox', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('https://acme--devsandbox.sandbox.lightning.force.com', { theme: 'light' });
        expect(errors).toHaveLength(0);
    });

    test('Experience Cloud, default *.my.site.com domain', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('https://acme.my.site.com', { theme: 'light' });
        expect(errors).toHaveLength(0);
    });

    test('Experience Cloud, custom vanity domain — rejected with no allowlist entry', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('https://portal.customercompany.com', { theme: 'light' });
        expect(errors).toHaveLength(1);
    });

    test('Experience Cloud, custom vanity domain — accepted once allowlisted', () => {
        const { dispatch, errors } = loadWidget('allowedParentOrigins=https%3A%2F%2Fportal.customercompany.com');
        dispatch('https://portal.customercompany.com', { theme: 'light' });
        expect(errors).toHaveLength(0);
    });

    test('mobile app webview, non-standard origin — rejected with no allowlist entry', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('https://embedded.mobileapp.local', { theme: 'light' });
        expect(errors).toHaveLength(1);
    });

    test('mobile app webview — accepted once allowlisted', () => {
        const { dispatch, errors } = loadWidget('allowedParentOrigins=https%3A%2F%2Fembedded.mobileapp.local');
        dispatch('https://embedded.mobileapp.local', { theme: 'light' });
        expect(errors).toHaveLength(0);
    });

    test('non-HTTPS origin rejected even if hostname would otherwise match', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('http://acme.lightning.force.com', { theme: 'light' });
        expect(errors).toHaveLength(1);
    });

    test('malformed origin rejected', () => {
        const { dispatch, errors } = loadWidget();
        dispatch('not-a-valid-origin', { theme: 'light' });
        expect(errors).toHaveLength(1);
    });

    test('correct origin is accepted regardless of event.source identity', () => {
        // Salesforce's popped-out utility panel wraps this iframe an extra frame
        // deeper than the docked view, so a legitimate parent message's event.source
        // isn't always window.parent — checking source identity broke that case.
        // event.origin is browser-enforced and unspoofable, so origin alone is the
        // security boundary here; source is intentionally not part of the check.
        const { dispatch, errors } = loadWidget();
        dispatch('https://acme.lightning.force.com', { theme: 'light' }, /* source */ {});
        expect(errors).toHaveLength(0);
    });
});
