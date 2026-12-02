/*
 * SecureCall iframe host page.
 *
 * Runs inside the iframe embedded by the Lightning web component. It configures
 * the <securecall-client> element from the page URL, then accepts configuration
 * and credentials from the parent page over postMessage. Messages are accepted
 * only from Salesforce origins, or origins the admin has explicitly allowed.
 */
'use strict';

// Sandbox and Experience Cloud subdomains still end with these suffixes, so no separate entry is needed for them.
const DEFAULT_ORIGIN_SUFFIXES = ['.lightning.force.com', '.my.salesforce.com', '.visualforce.com', '.my.site.com'];

const pageParams = new URLSearchParams(location.search);
const debugEnabled = pageParams.get('debug') === 'true';

function debug(...args) {
  if (debugEnabled) console.debug(...args);
}

function parseAllowlist() {
  const raw = pageParams.get('allowedParentOrigins') || '';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function isAllowedOrigin(origin, allowlist) {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:') return false;
    if (DEFAULT_ORIGIN_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))) return true;
    return allowlist.includes(origin);
  } catch {
    return false;
  }
}

function showBanner(id) {
  const banner = document.getElementById(id);
  if (banner) banner.style.display = 'block';
}

const allowlist = parseAllowlist();

// The parent's origin, used as the postMessage target. Prefer the referrer; fall back to the origin the
// parent passed in the URL. Either must pass the same allow-list check as incoming messages, so messages
// are never posted to an unrecognised origin. Returns null when neither is usable.
function resolveParentOrigin() {
  const candidates = [];
  if (document.referrer) {
    try {
      candidates.push(new URL(document.referrer).origin);
    } catch {
      // ignore an unparseable referrer and try the next candidate
    }
  }
  const declared = pageParams.get('parentOrigin');
  if (declared) candidates.push(declared);
  return candidates.find((origin) => isAllowedOrigin(origin, allowlist)) || null;
}

// Must run before the deferred module script defines <securecall-client>:
// the element reads api-location once when it connects, so setting it later via postMessage is too late.
(function applyEarlyAttributes() {
  const el = document.getElementById('securecall');
  if (!el) return;
  const apiLocation = pageParams.get('apiLocation');
  const clientName = pageParams.get('clientName');
  const switchHint = pageParams.get('switchHint');
  if (apiLocation) el.setAttribute('api-location', apiLocation);
  // clientName is sent as a header and logged, so only accept plain identifier characters
  if (clientName && /^[A-Za-z0-9_.()/-]{1,64}$/.test(clientName)) el.setAttribute('client-name', clientName);
  if (switchHint && /^[A-Za-z0-9_.-]{1,64}$/.test(switchHint)) el.setAttribute('switch-hint', switchHint);
})();

function configureElement(el, data) {
  if (data.apiLocation) el.setAttribute('api-location', data.apiLocation);
  if (data.theme) el.setAttribute('theme', data.theme);
  if (typeof data.awaitActiveCall === 'boolean') el.awaitActiveCall = data.awaitActiveCall;
}

async function authenticateElement(el, username, password) {
  try {
    await el.authenticate(username, password);
    debug('Authentication initiated');
  } catch (error) {
    console.error('Authentication failed:', error);
    showBanner('auth-error');
  }
}

async function handleConfig(data) {
  const el = document.getElementById('securecall');
  if (!el) return;

  configureElement(el, data);

  if (data.username && data.password) {
    await authenticateElement(el, data.username, data.password);
  }
}

window.addEventListener('message', async (event) => {
  // event.source isn't always window.parent when popped out (extra Salesforce frame layer),
  // so origin is the real security boundary and is the only thing checked.
  if (!isAllowedOrigin(event.origin, allowlist)) {
    console.error('Ignoring message from unrecognized origin:', event.origin);
    showBanner('origin-error');
    return;
  }
  debug('Received message from parent');
  const data = event.data;
  if (data && typeof data === 'object') {
    await handleConfig(data);
  }
});

window.addEventListener('load', async () => {
  await customElements.whenDefined('securecall-client');
  const el = document.getElementById('securecall');
  const version = await el.version();
  if (globalThis.parent === globalThis) return;

  const parentOrigin = resolveParentOrigin();
  if (!parentOrigin) {
    console.error('Not announcing to parent: its origin is not recognized.');
    showBanner('origin-error');
    return;
  }
  globalThis.parent.postMessage({ type: 'componentVersion', version }, parentOrigin);
  globalThis.parent.postMessage({ type: 'ready', message: 'SecureCall app loaded' }, parentOrigin);
});
