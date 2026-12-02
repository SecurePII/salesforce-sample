const vm = require('vm');
const fs = require('fs');
const path = require('path');

/**
 * Loads the real app.js into a sandboxed vm context with a fake DOM, so the
 * 'load' and 'message' handlers can be driven directly.
 */
function loadPage({ search = '', referrer = '', authenticate = () => Promise.resolve() } = {}) {
    const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');

    const errors = [];
    const debugs = [];
    const posted = [];
    const banners = {};
    const handlers = {};

    const element = { style: {}, setAttribute: () => {}, authenticate, version: async () => '9.9.9' };
    const sandbox = {
        location: { search },
        URL,
        URLSearchParams,
        console: {
            error: (...args) => errors.push(args.join(' ')),
            debug: (...args) => debugs.push(args.join(' '))
        },
        document: {
            referrer,
            getElementById: (id) => {
                if (id === 'securecall') return element;
                banners[id] = banners[id] || { style: {} };
                return banners[id];
            }
        },
        customElements: { whenDefined: () => Promise.resolve() }
    };
    const parent = { postMessage: (message, target) => posted.push({ message, target }) };
    sandbox.window = {
        addEventListener: (type, handler) => {
            handlers[type] = handler;
        },
        parent
    };
    sandbox.globalThis = sandbox.window;

    vm.createContext(sandbox);
    new vm.Script(source).runInContext(sandbox);

    return {
        errors,
        debugs,
        posted,
        banners,
        load: () => handlers.load(),
        message: (origin, data) => handlers.message({ origin, data })
    };
}

describe('SecureCallEmbed/app.js announcing to the parent page', () => {
    test('posts to the referrer origin when it is allowed', async () => {
        const page = loadPage({ referrer: 'https://acme.lightning.force.com/lightning/page/home' });
        await page.load();
        expect(page.posted.map((p) => p.target)).toEqual([
            'https://acme.lightning.force.com',
            'https://acme.lightning.force.com'
        ]);
        expect(page.posted.map((p) => p.message.type)).toEqual(['componentVersion', 'ready']);
    });

    test('falls back to the origin declared in the URL when there is no referrer', async () => {
        const page = loadPage({ search: '?parentOrigin=https%3A%2F%2Facme.my.salesforce.com' });
        await page.load();
        expect(page.posted.map((p) => p.target)).toEqual([
            'https://acme.my.salesforce.com',
            'https://acme.my.salesforce.com'
        ]);
    });

    test('never posts with a wildcard target', async () => {
        const page = loadPage({ referrer: 'https://acme.lightning.force.com/' });
        await page.load();
        expect(page.posted.every((p) => p.target !== '*')).toBe(true);
    });

    test('does not post, and shows the origin banner, when no origin is recognised', async () => {
        const page = loadPage({ referrer: 'https://evil.example.com/', search: '?parentOrigin=https%3A%2F%2Fevil.example.com' });
        await page.load();
        expect(page.posted).toHaveLength(0);
        expect(page.banners['origin-error'].style.display).toBe('block');
    });

    test('an allow-listed custom origin is accepted from the URL declaration', async () => {
        const origin = 'https://portal.customercompany.com';
        const page = loadPage({
            search: `?allowedParentOrigins=${encodeURIComponent(origin)}&parentOrigin=${encodeURIComponent(origin)}`
        });
        await page.load();
        expect(page.posted.map((p) => p.target)).toEqual([origin, origin]);
    });
});

describe('SecureCallEmbed/app.js authentication and logging', () => {
    test('shows the sign-in banner when authentication fails', async () => {
        const page = loadPage({ authenticate: () => Promise.reject(new Error('401')) });
        await page.message('https://acme.lightning.force.com', { username: 'a@b.com', password: 'x' });
        expect(page.banners['auth-error'].style.display).toBe('block');
    });

    test('does not show the sign-in banner when authentication succeeds', async () => {
        const page = loadPage();
        await page.message('https://acme.lightning.force.com', { username: 'a@b.com', password: 'x' });
        expect(page.banners['auth-error']).toBeUndefined();
    });

    test('is quiet by default', async () => {
        const page = loadPage();
        await page.message('https://acme.lightning.force.com', { username: 'a@b.com', password: 'x' });
        expect(page.debugs).toHaveLength(0);
    });

    test('logs debug output when the debug flag is passed', async () => {
        const page = loadPage({ search: '?debug=true' });
        await page.message('https://acme.lightning.force.com', { username: 'a@b.com', password: 'x' });
        expect(page.debugs.length).toBeGreaterThan(0);
    });
});
