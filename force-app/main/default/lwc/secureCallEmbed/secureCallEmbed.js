import { LightningElement, api, wire } from 'lwc';
import { loadScript } from 'lightning/platformResourceLoader';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { getRecord, getFieldValue } from 'lightning/uiRecordApi';
import USER_ID from '@salesforce/user/Id';
import EMAIL_FIELD from '@salesforce/schema/User.Email';
import SECURECALL_CLIENT_API from '@salesforce/resourceUrl/SecureCallEmbedClientAPI';
import SECURECALL_RESOURCE from '@salesforce/resourceUrl/SecureCallEmbed';

const ACTIVE_CALL_KEY_PREFIX = 'securecall.activeCall.';
const ACTIVE_CALL_HEARTBEAT_MS = 10000;
const ACTIVE_CALL_MAX_AGE_MS = 30000;
// Authentication retry policy: fixed delay, give up after this many failed attempts.
const AUTH_RETRY_DELAY_MS = 2000;
const AUTH_MAX_FAILURES = 5;

export default class SecureCallEmbed extends LightningElement {
    @api mode = 'both';
    @api apiLocation;
    @api orgId;
    @api allowIconClick = false;
    @api dialPrefix;
    @api switchHint;
    @api theme = 'light';
    @api allowedParentOrigins = '';
    @api debugLoggingEnabled = false;

    @wire(getRecord, { recordId: USER_ID, fields: [EMAIL_FIELD] })
    wiredUser({ data, error }) {
        if (data) {
            this._resolvedEmail = getFieldValue(data, EMAIL_FIELD);
            if (this.showTelephony && !this.client_api) {
                this.initTelephony();
            }
            if (this.showClient) {
                this.sendConfigurationToChild();
            }
        } else if (error) {
            this.logger.error(this.randomId, 'wiredUser error:', error);
        }
    }

    get agentEmail() {
        return this._resolvedEmail;
    }

    get showTelephony() {
        return this.mode === 'telephony' || this.mode === 'both';
    }

    get showClient() {
        return this.mode === 'client' || this.mode === 'both';
    }

    // Identifies this client in the Client API log prefix: SalesforceLWC(<instance id>)
    get clientName() {
        return `SalesforceLWC(${this.randomId})`;
    }

    get awaitActiveCall() {
        return this.showTelephony && !this.activeCall;
    }

    get telephonyApiVersion() {
        return this.telephonyLibraryVersion;
    }

    get clientApiVersion() {
        return this.clientComponentVersion;
    }

    // Telephony state
    clientComponentVersion = '';
    telephonyLibraryVersion = '';
    desktopInitialised = false;
    connected = false;
    activeCall = false;
    callSecured = false;

    get logger() {
        const noop = () => {};
        return {
            debug: this.debugLoggingEnabled ? console.debug.bind(console) : noop,
            info: this.debugLoggingEnabled ? console.info.bind(console) : noop,
            warn: this.debugLoggingEnabled ? console.warn.bind(console) : noop,
            error: console.error.bind(console)
        };
    }

    authFailures = 0;
    randomId = Math.floor(Math.random() * 100000000); // NOSONAR javascript:S2245 - log correlation id only, not security-sensitive
    client_api;
    _dialPrefix = '';
    _pendingLegASession = null;
    _authRetryTimeoutId = null;

    // Client (iframe) state
    childReady = false;

    get stencilUrl() {
        const base = SECURECALL_RESOURCE + '/index.html';
        const params = new URLSearchParams();
        if (this.apiLocation) params.set('apiLocation', this.apiLocation);
        params.set('clientName', this.clientName);
        if (this.allowedParentOrigins) params.set('allowedParentOrigins', this.allowedParentOrigins);
        if (this.switchHint) params.set('switchHint', this.switchHint);
        params.set('parentOrigin', window.location.origin);
        if (this.debugLoggingEnabled) params.set('debug', 'true');
        const query = params.toString();
        return query ? base + '?' + query : base;
    }

    get childOrigin() {
        return new URL(SECURECALL_RESOURCE, window.location.origin).origin;
    }

    constructor() {
        super();
        this._processAuthenticationEvent = this.processAuthenticationEvent.bind(this);
        this._processConfigurationEvent = this.processConfigurationEvent.bind(this);
        this._processTelephonyEvent = this.processTelephonyEvent.bind(this);
        this._processSessionEvent = this.processSessionEvent.bind(this);
        this._handleCall = this.handleCall.bind(this);
        this._endCall = this.endCall.bind(this);
        this._handleParticipantAdded = this.handleParticipantAdded.bind(this);
        this._handleChildMessage = this.handleChildMessage.bind(this);
    }

    connectedCallback() {
        if (this.showClient) {
            window.addEventListener('message', this._handleChildMessage);
        }
        if (this.showTelephony && this.readStoredActiveCall()) {
            this.logger.info(this.randomId, 'connectedCallback: adopting active call recorded by a previous instance');
            this.activeCall = true;
            this.startActiveCallHeartbeat();
        }
    }

    async initTelephony() {
        if (this.client_api) return;
        this.logger.debug(this.constructor.name, this.randomId, 'initTelephony');
        if (!this.apiLocation || !this.agentEmail || !this.orgId) {
            this.logger.error(this.randomId, 'Required parameters missing: apiLocation, agentEmail, orgId');
            this.showNotification('SecureCall: Configuration error. Ask your Salesforce admin to check the widget settings.');
            return;
        }

        this.logger.info(this.randomId, 'Initialised');
        this.logger.info(this.randomId, 'allowIconClick:', this.allowIconClick);

        this.desktopInitialised = true;
        try {
            await loadScript(this, SECURECALL_CLIENT_API);
            // esbuild bundles @securecall/client-api as a named export, so the IIFE assigns the module
            // namespace object to window.SecureCallClientAPI rather than the class itself.
            // package.json build script compensates with: window.SecureCallClientAPI = SecureCallClientAPI.SecureCallClientAPI
            // If @securecall/client-api ever publishes a dedicated IIFE build with globalName configured,
            // that footer line can be removed from the build script and this will work without it.
            this.client_api = new globalThis.SecureCallClientAPI(this.apiLocation, this.clientName);
            this.client_api.debug = this.debugLoggingEnabled;
            this.telephonyLibraryVersion = this.client_api.version;
            this.client_api.addEventListener('authentication', this._processAuthenticationEvent);
            this.client_api.addEventListener('configuration', this._processConfigurationEvent);
            this.client_api.addEventListener('telephony', this._processTelephonyEvent);
            this.client_api.addEventListener('session', this._processSessionEvent);
            await this.client_api.authenticate(this.agentEmail, this.orgId);
        } catch (err) {
            this.logger.error(this.randomId, 'initTelephony failed:', err);
            this.showNotification('SecureCall: Telephony could not start. Ask your Salesforce admin to check the widget settings and the browser console.');
        }
    }

    renderedCallback() {
        if (!this.showTelephony) return;
        const toolkitApi = this.getToolkitApi();
        if (!toolkitApi) return;
        toolkitApi.removeEventListener('callconnected', this._handleCall);
        toolkitApi.removeEventListener('callended', this._endCall);
        toolkitApi.removeEventListener('participantadded', this._handleParticipantAdded);
        toolkitApi.addEventListener('callconnected', this._handleCall);
        toolkitApi.addEventListener('callended', this._endCall);
        toolkitApi.addEventListener('participantadded', this._handleParticipantAdded);
    }

    disconnectedCallback() {
        this.stopActiveCallHeartbeat();

        if (this._authRetryTimeoutId) {
            clearTimeout(this._authRetryTimeoutId);
            this._authRetryTimeoutId = null;
        }

        if (this.showClient) {
            window.removeEventListener('message', this._handleChildMessage);
        }

        if (this.showTelephony && this.client_api) {
            this.logger.debug(this.randomId, 'disconnectedCallback');
            this.client_api.removeEventListener('authentication', this._processAuthenticationEvent);
            this.client_api.removeEventListener('configuration', this._processConfigurationEvent);
            this.client_api.removeEventListener('telephony', this._processTelephonyEvent);
            this.client_api.removeEventListener('session', this._processSessionEvent);
            this.client_api.disconnect();
            const toolkitApi = this.getToolkitApi();
            if (toolkitApi) {
                toolkitApi.removeEventListener('callconnected', this._handleCall);
                toolkitApi.removeEventListener('callended', this._endCall);
                toolkitApi.removeEventListener('participantadded', this._handleParticipantAdded);
            }
        }
    }

    // --- Telephony ---

    getToolkitApi() {
        return this.template.querySelector('lightning-service-cloud-voice-toolkit-api');
    }

    showNotification(msg) {
        this.logger.error(this.randomId, msg);
        this.dispatchEvent(new ShowToastEvent({ title: 'SecureCall', message: msg, variant: 'error' }));
    }

    // Hold is acknowledged without holding the call, by design. When SecureCall adds itself to the
    // call, addParticipant() already places the customer on hold at the Service Cloud Voice layer,
    // so there is nothing further to do here.
    async telephonyHold(session) {
        this.logger.debug('telephonyHold:', session);
        this.client_api.telephony({ state: 'held', session, success: true });
    }

    async telephonyLegA(session, dnis) {
        this.logger.debug('telephonyLegA: session=', session);
        const dialAddress = `${this._dialPrefix}${dnis}`;

        try {
            this._pendingLegASession = session;
            await this.getToolkitApi().addParticipant('PhoneNumber', dialAddress, false);

            this.logger.info(this.randomId, 'telephonyLegA: dial dispatched — awaiting participantadded to merge');
        } catch (err) {
            this.logger.error('Leg A error:', err);
            this._pendingLegASession = null;
            this.showNotification('SecureCall: Could not add SecureCall to the call: ' + err?.message);
            this.client_api.telephony({ state: 'leg_a', session, success: false, message: err?.message });
        }
    }

    // Leg B is not supported: it is not viable with the Service Cloud Voice toolkit, so SecureCall is told
    // the request failed. Only the leg A flow (addParticipant, then merge) is available.
    async telephonyLegB(session) {
        this.logger.warn(this.randomId, 'telephonyLegB: received — not supported');
        this.client_api.telephony({ state: 'leg_b', session, success: false, message: 'leg_b not supported' });
    }

    async telephonyRecover(session) {
        this.logger.debug('telephonyRecover:', session);
        try {
            await this.getToolkitApi().resume('Initial_Caller');
            this.logger.info('telephonyRecover: resumed call');
            this.client_api.telephony({ state: 'recover', session, success: true });
        } catch (err) {
            this.logger.error('Recover error:', err);
            this.showNotification('SecureCall: Could not resume the customer: ' + err?.message);
            this.client_api.telephony({ state: 'recover', session, success: false, message: err?.message });
        }
    }

    handleCall() {
        this.logger.info(this.randomId, 'callconnected event');
        this.activeCall = true;
        this.startActiveCallHeartbeat();
        this.sendConfigurationToChild();
    }

    // --- Active call persistence ---

    get activeCallStorageKey() {
        return ACTIVE_CALL_KEY_PREFIX + USER_ID;
    }

    readStoredActiveCall() {
        try {
            const raw = window.localStorage.getItem(this.activeCallStorageKey);
            const ts = raw ? JSON.parse(raw)?.ts : undefined;
            return Number.isFinite(ts) && Date.now() - ts < ACTIVE_CALL_MAX_AGE_MS;
        } catch {
            return false;
        }
    }

    storeActiveCall() {
        try {
            window.localStorage.setItem(this.activeCallStorageKey, JSON.stringify({ ts: Date.now() }));
        } catch (err) {
            this.logger.debug(this.randomId, 'storeActiveCall failed:', err);
        }
    }

    clearStoredActiveCall() {
        try {
            window.localStorage.removeItem(this.activeCallStorageKey);
        } catch (err) {
            this.logger.debug(this.randomId, 'clearStoredActiveCall failed:', err);
        }
    }

    startActiveCallHeartbeat() {
        this.stopActiveCallHeartbeat();
        this.storeActiveCall();
        // eslint-disable-next-line @lwc/lwc/no-async-operation -- interval is cleared in stopActiveCallHeartbeat
        this._activeCallHeartbeatId = setInterval(() => this.storeActiveCall(), ACTIVE_CALL_HEARTBEAT_MS);
    }

    stopActiveCallHeartbeat() {
        if (this._activeCallHeartbeatId) {
            clearInterval(this._activeCallHeartbeatId);
            this._activeCallHeartbeatId = null;
        }
    }

    endCall() {
        this.logger.info(this.randomId, 'callended event');
        this.activeCall = false;
        this.stopActiveCallHeartbeat();
        this.clearStoredActiveCall();
        this.sendConfigurationToChild();

        if (this.callSecured) {
            this.hangupSecureCall();
        }
    }

    handleParticipantAdded(event) {
        const { callId } = event.detail ?? {};
        this.logger.info(this.randomId, 'participantadded:', callId);

        if (this._pendingLegASession) {
            const session = this._pendingLegASession;
            this._pendingLegASession = null;
            this.getToolkitApi().merge()
                .then(() => {
                    this.logger.info(this.randomId, 'handleParticipantAdded: merge complete');
                    this.client_api.telephony({ state: 'leg_a', session, success: true });
                })
                .catch(err => {
                    this.logger.error(this.randomId, 'handleParticipantAdded: merge failed:', err);
                    this.showNotification('SecureCall: Could not add SecureCall to the call: ' + err?.message);
                    this.client_api.telephony({ state: 'leg_a', session, success: false, message: err?.message });
                });
        }
    }

    processAuthenticationEvent(msg) {
        this.logger.debug(this.randomId, 'processAuthenticationEvent:', msg);
        if (msg.success) {
            this.connected = true;
            this.authFailures = 0;
        } else {
            this.logger.debug(this.randomId, 'authenticationFailure:', msg.reason, ': retry:', this.authFailures);
            this.authFailures += 1;
            if (this.authFailures > AUTH_MAX_FAILURES) {
                this.logger.debug(this.randomId, `authenticationFailure: retries greater than ${AUTH_MAX_FAILURES}. Stopping`);
                this.connected = false;
                // Tell the agent once, on the first failure past the limit, not on every later event.
                if (this.authFailures === AUTH_MAX_FAILURES + 1) {
                    this.showNotification(
                        `SecureCall: Could not authenticate after ${AUTH_MAX_FAILURES} attempts. Ask your Salesforce admin to check the widget settings.`
                    );
                }
            } else {
                // eslint-disable-next-line @lwc/lwc/no-async-operation -- retry timer is cleared in disconnectedCallback
                this._authRetryTimeoutId = setTimeout(() => {
                    this.client_api
                        .connect()
                        .then(() => {
                            this.logger.debug(this.randomId, 'authenticating');
                        })
                        .catch((err) => {
                            this.processAuthenticationEvent({ success: false, reason: err?.message });
                        });
                }, AUTH_RETRY_DELAY_MS);
            }
        }
    }

    processConfigurationEvent(evt) {
        this.logger.debug(this.randomId, 'processConfigurationEvent:', evt);
        this.connected = true;
        this.authFailures = 0;
        this._dialPrefix = evt.dialPrefix ?? this.dialPrefix ?? '';
    }

    processTelephonyEvent(j) {
        this.logger.debug(this.randomId, 'processTelephonyEvent:', j);
        switch (j.command) {
            case 'hold':
                this.telephonyHold(j.session);
                break;
            case 'recover':
                this.telephonyRecover(j.session);
                break;
            case 'leg_a':
                this.telephonyLegA(j.session, j.dnis);
                break;
            case 'leg_b':
                this.telephonyLegB(j.session, j.dnis);
                break;
            case 'validate':
                break;
            default:
                this.logger.debug(this.randomId, 'processTelephonyEvent: unknown command:', j.command);
        }
    }

    processSessionEvent(j) {
        this.logger.debug(this.randomId, 'processSessionEvent:', j);
        switch (j.state) {
            case 'securing':
                break;
            case 'collection':
                this.callSecured = true;
                this.logger.info(this.randomId, 'processSessionEvent: collection — secure channel ready');
                break;
            case 'ended':
                this.callSecured = false;
                break;
            default:
                this.logger.debug(this.randomId, 'processSessionEvent: unknown state:', j.state);
        }
    }

    hangupSecureCall() {
        this.client_api
            .release()
            .then(() => {
                this.logger.debug(this.randomId, 'Attempting to hangup the call');
            })
            .catch((err) => {
                this.showNotification('SecureCall: Could not end the secure session: ' + err?.message);
            });
    }

    secureCall() {
        const body = this.switchHint ? { switch_hint: this.switchHint } : {};
        this.logger.debug(this.randomId, 'secureCall: switchHint =', JSON.stringify(this.switchHint), 'body =', JSON.stringify(body));
        this.client_api
            .secure(body)
            .then(() => {
                this.logger.debug(this.randomId, 'Attempting to secure call');
            })
            .catch((err) => {
                this.showNotification('SecureCall: Could not secure the call: ' + err?.message);
            });
    }

    headerClicked() {
        this.logger.debug(this.randomId, 'headerClicked');
        if (this.allowIconClick) {
            if (this.callSecured) {
                this.hangupSecureCall();
            } else if (this.activeCall) {
                this.secureCall();
            }
        }
    }

    get tooltipMessage() {
        if (!this.desktopInitialised) return 'SecureCall: Configuration error. Ask your Salesforce admin to check the widget settings.';
        if (!this.connected) return 'SecureCall: Not authenticated. Ask your Salesforce admin to check the widget settings.';
        if (this.callSecured) return this.allowIconClick ? 'Click to end secure session' : 'Secure session active';
        if (this.activeCall) return this.allowIconClick ? 'Click to secure the call' : 'Active call — not secured';
        return 'Ready — no active call';
    }

    get currentIconName() {
        if (!this.desktopInitialised) return 'utility:error';
        if (!this.connected) return 'utility:disconnect';
        if (this.callSecured) return 'utility:lock';
        if (this.activeCall) return 'utility:call';
        return 'utility:answer';
    }

    get stateLabel() {
        if (!this.desktopInitialised) return 'Error';
        if (!this.connected) return 'Not connected';
        if (this.callSecured) return 'Secured';
        if (this.activeCall) return 'On call';
        return 'Connected';
    }

    get stateLabelClass() {
        if (!this.desktopInitialised) return 'state-label state-label-error';
        if (!this.connected) return 'state-label state-label-warning';
        if (this.callSecured) return 'state-label state-label-secured';
        if (this.activeCall) return 'state-label state-label-active';
        return 'state-label state-label-idle';
    }

    // --- Client (iframe) ---

    handleChildMessage(event) {
        const iframe = this.template.querySelector('iframe');
        if (!iframe?.contentWindow || event.source !== iframe.contentWindow || event.origin !== this.childOrigin) {
            this.logger.debug(this.randomId, 'ignoring message from unrecognized source/origin:', event.origin);
            return;
        }

        if (event.data?.type === 'ready') {
            this.logger.debug(this.randomId, 'child app ready:', event.data.message);
            this.childReady = true;
            this.sendConfigurationToChild();
        } else if (event.data?.type === 'componentVersion') {
            this.clientComponentVersion = event.data.version;
        }
    }

    sendConfigurationToChild() {
        if (!this.childReady || !this.agentEmail) {
            this.logger.debug(this.randomId, 'waiting for child ready and email', {
                childReady: this.childReady,
                agentEmailAvailable: Boolean(this.agentEmail)
            });
            return;
        }
        const iframe = this.template.querySelector('iframe');
        if (iframe?.contentWindow) {
            iframe.contentWindow.postMessage(
                {
                    username: this.agentEmail,
                    password: this.orgId,
                    apiLocation: this.apiLocation,
                    theme: this.theme,
                    awaitActiveCall: this.awaitActiveCall
                },
                this.childOrigin
            );
            this.logger.debug(this.randomId, 'configuration sent to child');
        }
    }
}
