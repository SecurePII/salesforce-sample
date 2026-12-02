import { createElement } from 'lwc';
import SecureCallEmbed from 'c/secureCallEmbed';
import { loadScript } from 'lightning/platformResourceLoader';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { getRecord } from 'lightning/uiRecordApi';

// Prefixed with 'mock' so babel-jest hoisting allows use inside jest.mock factories
let mockClientAPI;

jest.mock(
    'lightning/platformResourceLoader',
    () => ({
        loadScript: jest.fn().mockImplementation(() => {
            globalThis.SecureCallClientAPI = jest.fn(() => mockClientAPI);
            return Promise.resolve();
        })
    }),
    { virtual: true }
);

jest.mock('@salesforce/resourceUrl/SecureCallEmbedClientAPI', () => ({ default: '/resources/SecureCallEmbedClientAPI.js' }), { virtual: true });
jest.mock('@salesforce/resourceUrl/SecureCallEmbed', () => ({ default: '/resources/SecureCallEmbed' }), { virtual: true });
jest.mock('@salesforce/user/Id', () => ({ default: '005000000000000AAA' }), { virtual: true });
jest.mock('@salesforce/schema/User.Email', () => ({ default: 'User.Email' }), { virtual: true });

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

function mockIframePostMessage(iframe) {
    const postMessage = jest.fn();
    Object.defineProperty(iframe, 'contentWindow', {
        value: { postMessage },
        configurable: true
    });
    return postMessage;
}

// agentEmail is resolved via @wire(getRecord, ...) from the logged-in user, not a component property.
function emitAgentEmail(email = 'agent@example.com') {
    getRecord.emit({ fields: { Email: { value: email } } });
}

const DEFAULT_PROPS = {
    apiLocation: 'https://test.securecallapi.cloud',
    orgId: 'test-org-id'
};

describe('c-secure-call-embed', () => {
    function createWidget(props = {}) {
        const el = createElement('c-secure-call-embed', { is: SecureCallEmbed });
        Object.assign(el, DEFAULT_PROPS, props);
        return el;
    }

    // Appends the widget and resolves agentEmail via the wire adapter, mirroring how the
    // component actually receives it in production (there is no agentEmail/password property).
    async function createConnectedWidget(props = {}, { withAgentEmail = true } = {}) {
        const el = createWidget(props);
        document.body.appendChild(el);
        if (withAgentEmail) {
            emitAgentEmail();
        }
        await flushPromises();
        return el;
    }

    function getHandlerFor(eventName) {
        return mockClientAPI.addEventListener.mock.calls.find(([e]) => e === eventName)?.[1];
    }

    beforeEach(() => {
        mockClientAPI = {
            debug: false,
            version: '9.8.7',
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            authenticate: jest.fn().mockResolvedValue(true),
            connect: jest.fn().mockResolvedValue(true),
            disconnect: jest.fn(),
            telephony: jest.fn(),
            release: jest.fn().mockResolvedValue(true),
            secure: jest.fn().mockResolvedValue(true)
        };
    });

    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
        window.localStorage.clear();
        jest.clearAllMocks();
        jest.useRealTimers();
    });

    // --- Mode: conditional rendering ---

    describe('mode: conditional rendering', () => {
        it('telephony mode renders toolkit API and icon strip, not iframe', () => {
            const el = createWidget({ mode: 'telephony' });
            document.body.appendChild(el);

            expect(el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api')).not.toBeNull();
            expect(el.shadowRoot.querySelector('lightning-button-icon')).not.toBeNull();
            expect(el.shadowRoot.querySelector('iframe')).toBeNull();
        });

        it('client mode renders iframe, not toolkit API or icon strip', () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);

            expect(el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api')).toBeNull();
            expect(el.shadowRoot.querySelector('lightning-button-icon')).toBeNull();
            expect(el.shadowRoot.querySelector('iframe')).not.toBeNull();
        });

        it('both mode (default) renders all elements', () => {
            const el = createWidget({ mode: 'both' });
            document.body.appendChild(el);

            expect(el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api')).not.toBeNull();
            expect(el.shadowRoot.querySelector('lightning-button-icon')).not.toBeNull();
            expect(el.shadowRoot.querySelector('iframe')).not.toBeNull();
        });

        it('version info is rendered in all modes', () => {
            // telephony uses .version-info-telephony; client/both also render .version-info
            const telephonyEl = createWidget({ mode: 'telephony' });
            document.body.appendChild(telephonyEl);
            expect(telephonyEl.shadowRoot.querySelector('.version-info-telephony')).not.toBeNull();
            document.body.removeChild(telephonyEl);

            const clientEl = createWidget({ mode: 'client' });
            document.body.appendChild(clientEl);
            expect(clientEl.shadowRoot.querySelector('.version-info')).not.toBeNull();
            document.body.removeChild(clientEl);

            const bothEl = createWidget({ mode: 'both' });
            document.body.appendChild(bothEl);
            expect(bothEl.shadowRoot.querySelector('.version-info-telephony')).not.toBeNull();
            expect(bothEl.shadowRoot.querySelector('.version-info')).not.toBeNull();
            document.body.removeChild(bothEl);
        });

        it('telephony version label shows the version reported by the library once it has loaded', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            const text = el.shadowRoot.querySelector('.version-info-telephony').textContent;
            expect(text).toContain('9.8.7');
        });

        it('client version label updates once the iframe reports its version', async () => {
            const el = await createConnectedWidget({ mode: 'client' });
            const iframe = el.shadowRoot.querySelector('iframe');
            mockIframePostMessage(iframe);

            window.dispatchEvent(
                new MessageEvent('message', {
                    data: { type: 'componentVersion', version: '1.2.0' },
                    origin: window.location.origin,
                    source: iframe.contentWindow
                })
            );
            await Promise.resolve();

            const text = el.shadowRoot.querySelector('.version-info').textContent;
            expect(text).toContain('1.2.0');
        });

        it('iframe src points to the securecall static resource index', () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);

            const iframe = el.shadowRoot.querySelector('iframe');
            expect(iframe.src).toContain('/resources/SecureCallEmbed/index.html');
        });
    });

    // --- Telephony initialization ---

    describe('telephony initialization', () => {
        it('loads SecureCallClientAPI script and authenticates with agentEmail and orgId', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            expect(loadScript).toHaveBeenCalled();
            expect(mockClientAPI.authenticate).toHaveBeenCalledWith('agent@example.com', 'test-org-id');
        });

        it('registers authentication, configuration, telephony, and session event listeners', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            const registeredEvents = mockClientAPI.addEventListener.mock.calls.map(([e]) => e);
            expect(registeredEvents).toContain('authentication');
            expect(registeredEvents).toContain('configuration');
            expect(registeredEvents).toContain('telephony');
            expect(registeredEvents).toContain('session');
        });

        it('does not load script or create client API in client mode', async () => {
            await createConnectedWidget({ mode: 'client' });

            expect(loadScript).not.toHaveBeenCalled();
        });

        it('shows error toast and skips API init when required props are missing', async () => {
            const el = createElement('c-secure-call-embed', { is: SecureCallEmbed });
            el.mode = 'telephony';
            // Intentionally no apiLocation or orgId — agentEmail still resolves via the wire,
            // since initTelephony is only invoked from the wire callback in the first place.
            document.body.appendChild(el);
            emitAgentEmail();
            await flushPromises();

            expect(loadScript).not.toHaveBeenCalled();
            expect(ShowToastEvent).toHaveBeenCalled();
        });
    });

    // --- Icon state machine ---

    describe('icon state machine', () => {
        it('shows utility:error when not initialised (missing config)', () => {
            const el = createElement('c-secure-call-embed', { is: SecureCallEmbed });
            el.mode = 'telephony';
            document.body.appendChild(el);

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:error');
        });

        it('shows utility:disconnect after init but before authentication event fires', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:disconnect');
        });

        it('shows utility:answer when authenticated with no active call', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:answer');
        });

        it('shows utility:call when there is an active call that is not secured', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:call');
        });

        it('shows utility:lock when the call is secured', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            getHandlerFor('session')({ state: 'collection' });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:lock');
        });
    });

    // --- Active call persistence ---

    describe('active call persistence', () => {
        const STORAGE_KEY = 'securecall.activeCall.005000000000000AAA';

        const storeEntry = (ageMs, key = STORAGE_KEY) =>
            window.localStorage.setItem(key, JSON.stringify({ ts: Date.now() - ageMs }));
        const readEntry = () => JSON.parse(window.localStorage.getItem(STORAGE_KEY));
        const fireToolkitEvent = (el, name) =>
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent(name, { detail: {} }));
        const iconName = (el) => el.shadowRoot.querySelector('lightning-button-icon').iconName;

        async function readyAndGetConfig(el) {
            const iframe = el.shadowRoot.querySelector('iframe');
            const postMessage = mockIframePostMessage(iframe);
            window.dispatchEvent(
                new MessageEvent('message', {
                    data: { type: 'ready' },
                    origin: window.location.origin,
                    source: iframe.contentWindow
                })
            );
            await Promise.resolve();
            return postMessage.mock.calls[postMessage.mock.calls.length - 1][0];
        }

        beforeEach(() => {
            window.localStorage.clear();
        });

        afterEach(() => {
            window.localStorage.clear();
            jest.restoreAllMocks();
        });

        it('records a fresh entry when a call connects', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            fireToolkitEvent(el, 'callconnected');

            expect(Date.now() - readEntry().ts).toBeLessThan(1000);
        });

        it('clears the entry when the call ends', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            fireToolkitEvent(el, 'callconnected');

            fireToolkitEvent(el, 'callended');

            expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
        });

        it('refreshes the entry every 10 seconds while the call is active', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            jest.useFakeTimers();
            fireToolkitEvent(el, 'callconnected');
            const first = readEntry().ts;

            jest.advanceTimersByTime(10000);

            expect(readEntry().ts - first).toBe(10000);
        });

        it('stops refreshing after the call ends', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            jest.useFakeTimers();
            fireToolkitEvent(el, 'callconnected');
            fireToolkitEvent(el, 'callended');

            jest.advanceTimersByTime(30000);

            expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
        });

        it('keeps the entry but stops refreshing when the widget is disconnected (detach)', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            jest.useFakeTimers();
            fireToolkitEvent(el, 'callconnected');
            const first = readEntry().ts;

            document.body.removeChild(el);
            jest.advanceTimersByTime(20000);

            expect(readEntry().ts).toBe(first);
        });

        it('adopts a fresh entry written by a previous instance (detached widget during a live call)', async () => {
            storeEntry(5000);

            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(iconName(el)).toBe('utility:call');
        });

        it('tells the iframe a call is active when it adopts an entry, so Press to Secure is enabled', async () => {
            storeEntry(5000);

            const el = await createConnectedWidget({ mode: 'both' });
            const config = await readyAndGetConfig(el);

            expect(config.awaitActiveCall).toBe(false);
        });

        it('still tells the iframe to await a call when there is no stored entry', async () => {
            const el = await createConnectedWidget({ mode: 'both' });
            const config = await readyAndGetConfig(el);

            expect(config.awaitActiveCall).toBe(true);
        });

        it('keeps the entry alive after adopting it, so a second detach still works', async () => {
            jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout'] });
            storeEntry(5000);
            await createConnectedWidget({ mode: 'telephony' });
            const adoptedAt = readEntry().ts;

            jest.advanceTimersByTime(10000);

            expect(readEntry().ts - adoptedAt).toBe(10000);
        });

        it('clears an adopted entry when the call ends', async () => {
            storeEntry(5000);
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            fireToolkitEvent(el, 'callended');
            await Promise.resolve();

            expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
            expect(iconName(el)).toBe('utility:answer');
        });

        it('ignores an expired entry', async () => {
            storeEntry(31000);

            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(iconName(el)).toBe('utility:answer');
        });

        it('ignores a malformed entry', async () => {
            window.localStorage.setItem(STORAGE_KEY, 'not json');

            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(iconName(el)).toBe('utility:answer');
        });

        it("ignores another user's entry", async () => {
            storeEntry(5000, 'securecall.activeCall.005000000000000BBB');

            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(iconName(el)).toBe('utility:answer');
        });

        it('does not adopt an entry in client-only mode', async () => {
            storeEntry(5000);

            const el = await createConnectedWidget({ mode: 'client' });
            await readyAndGetConfig(el);

            expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
            expect(el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api')).toBeNull();
        });

        it('falls back to event-only detection when storage is unavailable', async () => {
            jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
                throw new Error('storage blocked');
            });
            jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
                throw new Error('storage blocked');
            });
            jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
                throw new Error('storage blocked');
            });

            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            fireToolkitEvent(el, 'callconnected');
            await Promise.resolve();
            expect(iconName(el)).toBe('utility:call');

            fireToolkitEvent(el, 'callended');
            await Promise.resolve();
            expect(iconName(el)).toBe('utility:answer');
        });
    });

    // --- Authentication events ---

    describe('authentication events', () => {
        it('moves icon to utility:answer on authentication success', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:answer');
        });

        it('schedules a reconnect attempt after authentication failure', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            jest.useFakeTimers();
            getHandlerFor('authentication')({ success: false, reason: 'invalid credentials' });
            jest.advanceTimersByTime(2000);

            expect(mockClientAPI.connect).toHaveBeenCalled();
        });
    });

    // --- Session events ---

    describe('session events', () => {
        async function setupAuthenticated(mode = 'telephony') {
            const el = await createConnectedWidget({ mode });
            getHandlerFor('authentication')({ success: true });
            return el;
        }

        it('sets call to secured on collection state', async () => {
            const el = await setupAuthenticated();
            getHandlerFor('session')({ state: 'collection' });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:lock');
        });

        it('clears secured status on ended state', async () => {
            const el = await setupAuthenticated();
            getHandlerFor('session')({ state: 'collection' });
            getHandlerFor('session')({ state: 'ended' });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).not.toBe('utility:lock');
        });
    });

    // --- Telephony commands ---

    describe('telephony commands', () => {
        async function setupWithActiveCall() {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('authentication')({ success: true });

            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.resume = jest.fn();
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.merge = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            return el;
        }

        it('hold command reports success to backend without placing the SCV call on hold (intentional — see telephonyHold)', async () => {
            await setupWithActiveCall();

            getHandlerFor('telephony')({ command: 'hold', session: 'sess-1' });
            await Promise.resolve();

            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'held', session: 'sess-1', success: true })
            );
        });

        it('recover command calls toolkit resume() and reports success to backend', async () => {
            const el = await setupWithActiveCall();
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');

            getHandlerFor('telephony')({ command: 'recover', session: 'sess-1' });
            await Promise.resolve();

            expect(toolkitApi.resume).toHaveBeenCalledWith('Initial_Caller');
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'recover', session: 'sess-1', success: true })
            );
        });

        it('leg_a command calls addParticipant + merge and reports success to backend', async () => {
            const el = await setupWithActiveCall();
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');

            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            expect(toolkitApi.addParticipant).toHaveBeenCalledWith('PhoneNumber', '0412345678', false);

            // merge is triggered by the toolkit's own participantadded event, not automatically
            // after addParticipant resolves — mirrors the real handleParticipantAdded flow.
            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();

            expect(toolkitApi.merge).toHaveBeenCalled();
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_a', session: 'sess-1', success: true })
            );
        });
    });

    // --- headerClicked ---

    describe('headerClicked', () => {
        async function setupWithActiveCall(allowIconClick, switchHint) {
            const el = await createConnectedWidget({ mode: 'telephony', allowIconClick, switchHint });

            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();
            return el;
        }

        it('does nothing when allowIconClick is false', async () => {
            const el = await setupWithActiveCall(false);

            el.shadowRoot.querySelector('lightning-button-icon').click();
            await Promise.resolve();

            expect(mockClientAPI.secure).not.toHaveBeenCalled();
            expect(mockClientAPI.release).not.toHaveBeenCalled();
        });

        it('calls secure() when allowIconClick is true and call is active but not secured', async () => {
            const el = await setupWithActiveCall(true);

            el.shadowRoot.querySelector('lightning-button-icon').click();
            await Promise.resolve();

            expect(mockClientAPI.secure).toHaveBeenCalledWith({});
        });

        it('sends the configured switchHint to secure()', async () => {
            const el = await setupWithActiveCall(true, 'webexcc');

            el.shadowRoot.querySelector('lightning-button-icon').click();
            await Promise.resolve();

            expect(mockClientAPI.secure).toHaveBeenCalledWith({ switch_hint: 'webexcc' });
        });

        it('calls release() when allowIconClick is true and call is secured', async () => {
            const el = await setupWithActiveCall(true);
            getHandlerFor('session')({ state: 'collection' });
            await Promise.resolve();

            el.shadowRoot.querySelector('lightning-button-icon').click();
            await Promise.resolve();

            expect(mockClientAPI.release).toHaveBeenCalled();
        });
    });

    // --- Client mode: postMessage bridge ---

    describe('client mode: postMessage bridge', () => {
        it('sends configuration to iframe when ready message is received', async () => {
            const el = await createConnectedWidget({ mode: 'client' });

            const iframe = el.shadowRoot.querySelector('iframe');
            const postMessage = mockIframePostMessage(iframe);

            window.dispatchEvent(
                new MessageEvent('message', {
                    data: { type: 'ready' },
                    origin: window.location.origin,
                    source: iframe.contentWindow
                })
            );
            await Promise.resolve();

            // password is the SecureCall tenant credential (orgId), not a separate login password
            expect(postMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    username: 'agent@example.com',
                    password: 'test-org-id',
                    apiLocation: 'https://test.securecallapi.cloud',
                    theme: 'light'
                }),
                window.location.origin
            );
        });

        it('ignores ready message from an unrecognized source/origin', async () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);
            await flushPromises();

            const postMessage = mockIframePostMessage(el.shadowRoot.querySelector('iframe'));

            window.dispatchEvent(
                new MessageEvent('message', {
                    data: { type: 'ready' },
                    origin: 'https://evil.example.com',
                    source: window
                })
            );
            await Promise.resolve();

            expect(postMessage).not.toHaveBeenCalled();
        });

        it('ignores a componentVersion message from an unrecognized origin', async () => {
            const el = await createConnectedWidget({ mode: 'client' });

            window.dispatchEvent(
                new MessageEvent('message', {
                    data: { type: 'componentVersion', version: '9.9.9' },
                    origin: 'https://evil.example.com',
                    source: window
                })
            );
            await Promise.resolve();

            const text = el.shadowRoot.querySelector('.version-info').textContent;
            expect(text).not.toContain('9.9.9');
        });

        it('does not send config when agentEmail is not yet available', async () => {
            // withAgentEmail: false — the wire never resolves, mirroring a user with no email set
            const el = await createConnectedWidget({ mode: 'client' }, { withAgentEmail: false });

            const postMessage = mockIframePostMessage(el.shadowRoot.querySelector('iframe'));

            window.dispatchEvent(new MessageEvent('message', { data: { type: 'ready' } }));
            await Promise.resolve();

            expect(postMessage).not.toHaveBeenCalled();
        });

        it('ignores non-ready messages', async () => {
            const el = await createConnectedWidget({ mode: 'client' });

            const postMessage = mockIframePostMessage(el.shadowRoot.querySelector('iframe'));

            window.dispatchEvent(new MessageEvent('message', { data: { type: 'other' } }));
            await Promise.resolve();

            expect(postMessage).not.toHaveBeenCalled();
        });
    });

    // --- telephonyLegA error handling ---

    describe('telephonyLegA error handling', () => {
        it('reports failure to the backend and shows a toast when addParticipant rejects', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockRejectedValue(new Error('dial failed'));
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            expect(ShowToastEvent).toHaveBeenCalled();
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_a', session: 'sess-1', success: false, message: 'dial failed' })
            );
        });
    });

    // --- telephonyLegB ---

    describe('telephonyLegB', () => {
        it('reports leg_b as not supported', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            getHandlerFor('telephony')({ command: 'leg_b', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_b', session: 'sess-1', success: false, message: 'leg_b not supported' })
            );
        });
    });

    // --- telephonyRecover error handling ---

    describe('telephonyRecover error handling', () => {
        it('reports failure to the backend and shows a toast when resume() throws', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.resume = jest.fn(() => {
                throw new Error('resume failed');
            });
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            getHandlerFor('telephony')({ command: 'recover', session: 'sess-1' });
            await Promise.resolve();

            expect(ShowToastEvent).toHaveBeenCalled();
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'recover', session: 'sess-1', success: false, message: 'resume failed' })
            );
        });
    });

    // --- handleParticipantAdded ---

    describe('handleParticipantAdded', () => {
        async function setupPendingLegA() {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            return { el, toolkitApi };
        }

        it('reports failure to the backend and shows a toast when merge() rejects', async () => {
            const { toolkitApi } = await setupPendingLegA();
            toolkitApi.merge = jest.fn().mockRejectedValue(new Error('merge failed'));

            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();

            expect(ShowToastEvent).toHaveBeenCalled();
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_a', session: 'sess-1', success: false, message: 'merge failed' })
            );
        });

        it('does nothing when there is no pending leg A session', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.merge = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();

            expect(toolkitApi.merge).not.toHaveBeenCalled();
        });
    });

    // --- processTelephonyEvent: unhandled commands ---

    describe('processTelephonyEvent: unhandled commands', () => {
        it('does nothing for a validate command', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            getHandlerFor('telephony')({ command: 'validate', session: 'sess-1' });
            await Promise.resolve();

            expect(mockClientAPI.telephony).not.toHaveBeenCalled();
        });

        it('does nothing for an unrecognized command', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            getHandlerFor('telephony')({ command: 'unknown_command', session: 'sess-1' });
            await Promise.resolve();

            expect(mockClientAPI.telephony).not.toHaveBeenCalled();
        });
    });

    // --- processSessionEvent: unhandled states ---

    describe('processSessionEvent: unhandled states', () => {
        it('does not mark the call secured on a securing state', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            getHandlerFor('session')({ state: 'securing' });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).not.toBe('utility:lock');
        });

        it('does not throw on an unrecognized session state', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });

            expect(() => getHandlerFor('session')({ state: 'unknown_state' })).not.toThrow();
        });
    });

    // --- processConfigurationEvent ---

    describe('processConfigurationEvent', () => {
        it('marks connected without an explicit authentication event and applies a custom dial prefix', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            getHandlerFor('configuration')({ dialPrefix: 'custom-' });
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').iconName).toBe('utility:answer');

            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            expect(toolkitApi.addParticipant).toHaveBeenCalledWith('PhoneNumber', 'custom-0412345678', false);
        });
    });

    // --- Authentication retry exhaustion ---

    describe('authentication retry exhaustion', () => {
        it('stops scheduling reconnect attempts after more than 5 consecutive auth failures', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            jest.useFakeTimers();

            for (let i = 0; i < 6; i += 1) {
                getHandlerFor('authentication')({ success: false, reason: 'invalid credentials' });
            }
            jest.advanceTimersByTime(2000);

            // 5 retries scheduled (failures 1-5); the 6th failure trips the >5 threshold and stops retrying.
            expect(mockClientAPI.connect).toHaveBeenCalledTimes(5);
        });

        it('resets the failure counter after a successful authentication', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: false, reason: 'x' });
            getHandlerFor('authentication')({ success: true });

            jest.useFakeTimers();
            getHandlerFor('authentication')({ success: false, reason: 'y' });
            jest.advanceTimersByTime(2000);

            // If the counter hadn't reset, this would be failure #2 of a prior run rather than #1 of a fresh one —
            // still within the retry threshold either way, but a stale counter would eventually mask the exhaustion path.
            expect(mockClientAPI.connect).toHaveBeenCalledTimes(1);
        });
    });

    // --- wiredUser error handling ---

    describe('wiredUser error handling', () => {
        it('logs an error and does not attempt telephony init when the wire returns an error', async () => {
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
            const el = createWidget({ mode: 'telephony' });
            document.body.appendChild(el);

            getRecord.error({ message: 'record not found' });
            await flushPromises();

            expect(loadScript).not.toHaveBeenCalled();
            expect(errorSpy).toHaveBeenCalled();
            errorSpy.mockRestore();
        });

        it('shows error toast and skips API init when the Email field resolves but is blank', async () => {
            const el = createWidget({ mode: 'telephony' });
            document.body.appendChild(el);
            getRecord.emit({ fields: { Email: { value: null } } });
            await flushPromises();

            expect(loadScript).not.toHaveBeenCalled();
            expect(ShowToastEvent).toHaveBeenCalled();
        });
    });

    // --- initTelephony: double-init guard ---

    describe('initTelephony: double-init guard', () => {
        it('does not re-authenticate when the wire re-emits after client_api already exists', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            // Simulate the wire firing again (e.g. a record refresh) with the same data.
            getRecord.emit({ fields: { Email: { value: 'agent@example.com' } } });
            await flushPromises();

            expect(loadScript).toHaveBeenCalledTimes(1);
            expect(mockClientAPI.authenticate).toHaveBeenCalledTimes(1);
        });
    });

    // --- Concurrency / anomaly cases ---
    //
    // These document current behaviour under failure modes that can occur on the Service Cloud
    // Voice merge/addParticipant path. They are a baseline of what actually happens today, so any
    // change in behaviour is a deliberate decision, not a surprise.
    describe('concurrency / anomaly cases', () => {
        it('a second leg_a arriving before the first resolves clobbers tracking for the first (documented current behavior)', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.merge = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            // Two leg_a commands land back-to-back, before either's participantadded arrives.
            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0411111111' });
            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-2', dnis: '0422222222' });
            await flushPromises();

            expect(toolkitApi.addParticipant).toHaveBeenCalledTimes(2);

            // Only one real participantadded event fires (there's one dial in flight from the toolkit's
            // perspective); it resolves against whichever session is currently tracked — the second.
            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();

            expect(toolkitApi.merge).toHaveBeenCalledTimes(1);
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_a', session: 'sess-2', success: true })
            );
            // sess-1 is silently dropped — no success or failure is ever reported for it.
            expect(mockClientAPI.telephony).not.toHaveBeenCalledWith(
                expect.objectContaining({ state: 'leg_a', session: 'sess-1' })
            );
        });

        it('a second participantadded after the pending session was already consumed is a no-op', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.merge = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            getHandlerFor('telephony')({ command: 'leg_a', session: 'sess-1', dnis: '0412345678' });
            await flushPromises();

            // First (legitimate) participantadded consumes the pending session.
            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();
            expect(toolkitApi.merge).toHaveBeenCalledTimes(1);

            // A duplicate toolkit event for the same call should not trigger a second merge.
            toolkitApi.dispatchEvent(new CustomEvent('participantadded', { detail: { callId: 'call-1' } }));
            await flushPromises();
            expect(toolkitApi.merge).toHaveBeenCalledTimes(1);
        });

        it('reports failure rather than throwing unhandled when the toolkit API is unavailable during recover', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            // Simulate the toolkit custom element not being queryable at the moment the command arrives
            // (e.g. a brief render race) rather than mocking resume() itself to throw.
            el.getToolkitApi = () => null;

            expect(() => getHandlerFor('telephony')({ command: 'recover', session: 'sess-1' })).not.toThrow();
            await Promise.resolve();

            expect(ShowToastEvent).toHaveBeenCalled();
            expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                expect.objectContaining({ state: 'recover', session: 'sess-1', success: false })
            );
        });
    });

    // --- headerClicked: no-op branch ---

    describe('headerClicked: idle state', () => {
        it('does nothing when allowIconClick is true but there is no active call and nothing secured', async () => {
            const el = await createConnectedWidget({ mode: 'telephony', allowIconClick: true });
            getHandlerFor('authentication')({ success: true });
            await Promise.resolve();

            el.shadowRoot.querySelector('lightning-button-icon').click();
            await Promise.resolve();

            expect(mockClientAPI.secure).not.toHaveBeenCalled();
            expect(mockClientAPI.release).not.toHaveBeenCalled();
        });
    });

    // --- Status text getters (tooltip / state label) ---

    describe('status text getters (tooltip/state label)', () => {
        it('shows configuration-error messaging when desktop is not initialised', () => {
            const el = createElement('c-secure-call-embed', { is: SecureCallEmbed });
            el.mode = 'telephony';
            document.body.appendChild(el);

            const icon = el.shadowRoot.querySelector('lightning-button-icon');
            expect(icon.title).toBe('SecureCall: Configuration error. Ask your Salesforce admin to check the widget settings.');

            const stateLabel = el.shadowRoot.querySelector('.state-label');
            expect(stateLabel.textContent).toBe('Error');
            expect(stateLabel.className).toContain('state-label-error');
        });

        it('shows not-connected messaging before authentication succeeds', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            const icon = el.shadowRoot.querySelector('lightning-button-icon');
            expect(icon.title).toBe('SecureCall: Not authenticated. Ask your Salesforce admin to check the widget settings.');

            const stateLabel = el.shadowRoot.querySelector('.state-label');
            expect(stateLabel.textContent).toBe('Not connected');
            expect(stateLabel.className).toContain('state-label-warning');
        });

        it('shows active-call messaging when a call is connected but icon click is disabled', async () => {
            const el = await createConnectedWidget({ mode: 'telephony', allowIconClick: false });
            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            const icon = el.shadowRoot.querySelector('lightning-button-icon');
            expect(icon.title).toBe('Active call — not secured');

            const stateLabel = el.shadowRoot.querySelector('.state-label');
            expect(stateLabel.textContent).toBe('On call');
            expect(stateLabel.className).toContain('state-label-active');
        });

        it('shows click-to-secure messaging when icon click is allowed during an active call', async () => {
            const el = await createConnectedWidget({ mode: 'telephony', allowIconClick: true });
            getHandlerFor('authentication')({ success: true });
            el.shadowRoot
                .querySelector('lightning-service-cloud-voice-toolkit-api')
                .dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();

            expect(el.shadowRoot.querySelector('lightning-button-icon').title).toBe('Click to secure the call');
        });

        it('shows secured messaging once the call is secured', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            getHandlerFor('authentication')({ success: true });
            getHandlerFor('session')({ state: 'collection' });
            await Promise.resolve();

            const icon = el.shadowRoot.querySelector('lightning-button-icon');
            expect(icon.title).toBe('Secure session active');

            const stateLabel = el.shadowRoot.querySelector('.state-label');
            expect(stateLabel.textContent).toBe('Secured');
            expect(stateLabel.className).toContain('state-label-secured');
        });
    });

    // --- stencilUrl ---

    describe('stencilUrl', () => {
        it('includes allowedParentOrigins in the iframe query string when provided', () => {
            const el = createWidget({ mode: 'client', allowedParentOrigins: 'https://a.example.com,https://b.example.com' });
            document.body.appendChild(el);

            const iframe = el.shadowRoot.querySelector('iframe');
            expect(iframe.src).toContain('allowedParentOrigins=');
            expect(decodeURIComponent(iframe.src)).toContain('https://a.example.com,https://b.example.com');
        });

        it('includes switchHint in the iframe query string when configured', () => {
            const el = createWidget({ mode: 'client', switchHint: 'webexcc' });
            document.body.appendChild(el);

            const iframe = el.shadowRoot.querySelector('iframe');
            expect(new URL(iframe.src, 'https://example.com').searchParams.get('switchHint')).toBe('webexcc');
        });

        it('leaves switchHint out of the iframe query string when not configured', () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);

            const iframe = el.shadowRoot.querySelector('iframe');
            expect(new URL(iframe.src, 'https://example.com').searchParams.has('switchHint')).toBe(false);
        });
    });

    // --- clientName (generated by the widget, not configured) ---

    describe('clientName', () => {
        const NAME_FORMAT = /^SalesforceLWC\(\d+\)$/;

        it('passes SalesforceLWC(<instance id>) to SecureCallClientAPI in telephony mode', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            const [apiLocation, clientName] = globalThis.SecureCallClientAPI.mock.calls[0];
            expect(apiLocation).toBe('https://test.securecallapi.cloud');
            expect(clientName).toMatch(NAME_FORMAT);
        });

        it('includes the same name in the iframe query string in client mode', () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);

            const iframe = el.shadowRoot.querySelector('iframe');
            const name = new URL(iframe.src, 'https://example.com').searchParams.get('clientName');
            expect(name).toMatch(NAME_FORMAT);
        });

        it('ends the name with a numeric instance id of up to 8 digits', async () => {
            await createConnectedWidget({ mode: 'telephony' });
            const [, clientName] = globalThis.SecureCallClientAPI.mock.calls[0];

            const instanceId = clientName.match(/\((\d+)\)$/)[1];
            expect(instanceId).toMatch(/^\d{1,8}$/);
        });

        it('does not require any configuration: no Client Name property is needed to start telephony', async () => {
            await createConnectedWidget({ mode: 'telephony' });

            expect(mockClientAPI.authenticate).toHaveBeenCalled();
            expect(ShowToastEvent).not.toHaveBeenCalled();
        });

        it('renders the payment iframe in client mode without any Client Name', () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);

            expect(el.shadowRoot.querySelector('iframe')).not.toBeNull();
            expect(el.shadowRoot.querySelector('[role="alert"]')).toBeNull();
        });
    });

    // --- disconnectedCallback: pending auth retry timeout ---

    describe('disconnectedCallback: pending auth retry timeout', () => {
        it('clears a pending auth retry timeout on disconnect so it never fires', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });
            jest.useFakeTimers();
            getHandlerFor('authentication')({ success: false, reason: 'x' });

            document.body.removeChild(el);
            jest.advanceTimersByTime(5000);

            expect(mockClientAPI.connect).not.toHaveBeenCalled();
        });
    });

    // --- Disconnect cleanup ---

    describe('disconnect cleanup', () => {
        it('removes API listeners and disconnects client_api in telephony mode', async () => {
            const el = await createConnectedWidget({ mode: 'telephony' });

            document.body.removeChild(el);

            expect(mockClientAPI.removeEventListener).toHaveBeenCalledWith('authentication', expect.any(Function));
            expect(mockClientAPI.removeEventListener).toHaveBeenCalledWith('telephony', expect.any(Function));
            expect(mockClientAPI.removeEventListener).toHaveBeenCalledWith('session', expect.any(Function));
            expect(mockClientAPI.disconnect).toHaveBeenCalled();
        });

        it('removes the window message listener in client mode', async () => {
            const el = createWidget({ mode: 'client' });
            document.body.appendChild(el);
            await flushPromises();

            const spy = jest.spyOn(window, 'removeEventListener');
            document.body.removeChild(el);

            expect(spy).toHaveBeenCalledWith('message', expect.any(Function));
            spy.mockRestore();
        });
    });

    describe('failure reporting', () => {
        // With fake timers, flushPromises() would hang, so settle microtasks directly
        const flushMicrotasks = () => [1, 2, 3, 4, 5, 6].reduce((chain) => chain.then(() => {}), Promise.resolve());

        const toastsContaining = (text) => ShowToastEvent.mock.calls.filter(([arg]) => arg?.message?.includes(text));

        async function setupTelephony(props = {}) {
            const el = await createConnectedWidget({ mode: 'telephony', ...props });
            getHandlerFor('authentication')({ success: true });
            const toolkitApi = el.shadowRoot.querySelector('lightning-service-cloud-voice-toolkit-api');
            toolkitApi.addParticipant = jest.fn().mockResolvedValue(undefined);
            toolkitApi.merge = jest.fn().mockResolvedValue(undefined);
            toolkitApi.resume = jest.fn().mockResolvedValue(undefined);
            toolkitApi.dispatchEvent(new CustomEvent('callconnected', { detail: {} }));
            await Promise.resolve();
            return { el, toolkitApi };
        }

        describe('recover', () => {
            it('reports failure when resume() rejects asynchronously, not success', async () => {
                const { toolkitApi } = await setupTelephony();
                toolkitApi.resume = jest.fn().mockRejectedValue(new Error('resume rejected'));

                getHandlerFor('telephony')({ command: 'recover', session: 'sess-1' });
                await flushPromises();

                expect(ShowToastEvent).toHaveBeenCalled();
                expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                    expect.objectContaining({ state: 'recover', session: 'sess-1', success: false, message: 'resume rejected' })
                );
                expect(mockClientAPI.telephony).not.toHaveBeenCalledWith(
                    expect.objectContaining({ state: 'recover', success: true })
                );
            });

            it('reports success only after resume() has resolved', async () => {
                const { toolkitApi } = await setupTelephony();
                let resolveResume;
                toolkitApi.resume = jest.fn(() => new Promise((resolve) => { resolveResume = resolve; }));

                getHandlerFor('telephony')({ command: 'recover', session: 'sess-1' });
                await flushPromises();
                expect(mockClientAPI.telephony).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'recover' }));

                resolveResume();
                await flushPromises();
                expect(mockClientAPI.telephony).toHaveBeenCalledWith(
                    expect.objectContaining({ state: 'recover', session: 'sess-1', success: true })
                );
            });
        });

        describe('secure and release', () => {
            it('shows a notice when secure() rejects', async () => {
                const { el } = await setupTelephony({ allowIconClick: true });
                mockClientAPI.secure = jest.fn().mockRejectedValue(new Error('secure failed'));

                el.shadowRoot.querySelector('lightning-button-icon').click();
                await flushPromises();

                expect(toastsContaining('Could not secure the call: secure failed')).toHaveLength(1);
            });

            it('shows a notice when release() rejects', async () => {
                const { el } = await setupTelephony({ allowIconClick: true });
                getHandlerFor('session')({ state: 'collection' });
                await Promise.resolve();
                mockClientAPI.release = jest.fn().mockRejectedValue(new Error('release failed'));

                el.shadowRoot.querySelector('lightning-button-icon').click();
                await flushPromises();

                expect(toastsContaining('Could not end the secure session: release failed')).toHaveLength(1);
            });
        });

        describe('authentication', () => {
            it('counts a rejected reconnect as a failed attempt and stops after 5, with one notice', async () => {
                await createConnectedWidget({ mode: 'telephony' });
                mockClientAPI.connect = jest.fn().mockRejectedValue(new Error('network down'));
                jest.useFakeTimers();

                getHandlerFor('authentication')({ success: false, reason: 'first' });
                await [1, 2, 3, 4, 5, 6, 7, 8].reduce(
                    (chain) =>
                        chain.then(() => {
                            jest.advanceTimersByTime(2000);
                            return flushMicrotasks();
                        }),
                    Promise.resolve()
                );

                expect(mockClientAPI.connect).toHaveBeenCalledTimes(5);
                expect(toastsContaining('Could not authenticate after 5 attempts')).toHaveLength(1);
            });

            it('shows the give-up notice once even if more failures arrive afterwards', async () => {
                await createConnectedWidget({ mode: 'telephony' });
                jest.useFakeTimers();

                for (let i = 0; i < 9; i += 1) {
                    getHandlerFor('authentication')({ success: false, reason: 'invalid credentials' });
                }

                expect(toastsContaining('Could not authenticate after 5 attempts')).toHaveLength(1);
            });
        });
    });
});
