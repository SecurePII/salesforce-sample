# SecureCall (Self-Managed) for Salesforce

A reference sample showing how to embed the SecureCall Client Component in a Salesforce Lightning page. It adds a secure payment capture to a Service Cloud Voice call, so card details are collected by SecureCall and never pass through your agents or your Salesforce org.

This is a **reference sample, provided as-is. It is not a supported product**, and it may not be kept up to date with later SecureCall releases. Use it as a starting point for your own component. To find out more about SecureCall, see https://www.securepii.cloud/home/securecall/.

Tested with Genesys, Amazon Connect and Webex.

## What it does

The `secureCallEmbed` Lightning web component has two parts, which you can use together or separately:

- **Telephony bridge.** Signs the agent in to SecureCall and connects SecureCall to the active Service Cloud Voice call when the agent secures it. A status icon shows whether the agent is connected, on a call, or on a secured call.
- **Payment UI.** The SecureCall payment screen, shown to the agent during a secured call. It runs in an iframe served from a static resource, and the component and the iframe pass messages to each other with `postMessage`.

```
Lightning page
├── secureCallEmbed (LWC)
│     ├── Service Cloud Voice toolkit      call events, add SecureCall to the call
│     ├── SecureCallEmbedClientAPI         signs in and drives the call (static resource)
│     └── iframe ── SecureCallEmbed        payment UI (static resource)
```

## Prerequisites

- A Salesforce org with Service Cloud Voice, for the telephony bridge. The telephony bridge only works in a Lightning **console** app.
- [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) (`sf`).
- Node.js 22 or later, with npm. The SecureCall libraries are downloaded from npm and built into the static resources before you deploy.
- Values issued by SecurePII, listed below.

## What you need from SecurePII

SecurePII issues the following values. You cannot complete setup without them.

| Value | Used for |
|---|---|
| API Location | The `apiLocation` property |
| SecureCall Org ID | The `orgId` property (shown as "Organisation ID" in App Builder) |
| Dial prefix, if one applies to you | The `dialPrefix` property. Leave it blank if you were not given one. |

SecurePII will also confirm your agent setup. Agents sign in with the email address on their Salesforce user record.

## Setup

1. **Get the SecureCall libraries.** The component needs two SecureCall libraries, which are not stored in this repository. Download the latest from npm and build them into the static resources:

   ```
   npm install --no-save @securecall/client-api @securecall/client-component
   npm run build
   ```

2. **Deploy to a sandbox first.** The sample contains only the component, its two static resources and the trusted sites it needs. The deploy fails if you skipped step 1.

   ```
   sf project deploy start --source-dir force-app --target-org <your-sandbox>
   ```

3. **Check the CSP Trusted Sites.** The deploy creates four active trusted sites, one for each SecureCall endpoint: `SecureCallEmbed_Global`, `SecureCallEmbed_AU`, `SecureCallEmbed_UK` and `SecureCallEmbed_US`. Your API Location is one of these endpoints. In Setup, search for **CSP Trusted Sites** and confirm they are active. You can deactivate the ones you do not use.

4. **Add the component to a page** in Lightning App Builder. It appears as **SecureCall (Self-Managed)** (API name `secureCallEmbed`). It can be placed in three ways:

   | Placement | Notes |
   |---|---|
   | Utility bar | Set the panel width and height to 700 px. |
   | App page | |
   | Record page | |

5. **Set the properties** (below), save and activate the page, then open the app as an agent.

## Properties

| Property | App Builder label | Description |
|---|---|---|
| `mode` | Display Mode | `telephony` (icon and status only), `client` (payment UI only) or `both`. Default `both`. |
| `apiLocation` | API Location | Required. Issued by SecurePII. |
| `orgId` | Organisation ID | Required. The SecureCall Org ID, issued by SecurePII. |
| `allowIconClick` | Allow Manual Secure Toggle | Lets the agent click the icon to secure or release a call. Default off. |
| `dialPrefix` | Dial Prefix | Optional. Issued by SecurePII if one applies. A value sent by SecureCall at sign-in takes precedence. |
| `switchHint` | Switch Hint | Optional. Leave blank, except for Webex: set it to `webexcc`. |
| `theme` | Theme | `light` or `dark`. Applies to the payment UI. |
| `allowedParentOrigins` | Allowed Parent Origins (advanced) | Extra origins allowed to host the payment UI, for custom domains the default Salesforce domain patterns do not recognise. Leave blank for standard orgs and sandboxes. |
| `debugLoggingEnabled` | Enable Debug Logging | Verbose browser console logging for troubleshooting. Leave off in production. |

## Checking that it works

The status icon shows the state of the telephony bridge:

| Icon | State |
|---|---|
| Answer | Connected, no active call |
| Call | On a call, not secured |
| Lock | Secured |
| Disconnect | Not connected |
| Error | Configuration error |

Make a test call, secure it, and check that the payment UI appears.

## Troubleshooting

- **The payment UI is blank, or the browser console reports a blocked request.** A CSP Trusted Site is missing or inactive. Check step 3 of the setup.
- **"Not connected", or a "sign-in failed" message.** Check the API Location and Organisation ID, and that SecurePII has confirmed the agent's setup. The component retries a few times before giving up.
- **A message that the page's origin is not recognised.** Add the origin that hosts the page to Allowed Parent Origins.
- **No status icon.** The telephony bridge needs `mode` set to `telephony` or `both`, in a console app with Service Cloud Voice.

Turn on Enable Debug Logging and check the browser console for more detail.

## Known limitations

- Leg B is not supported. Only the flow where SecureCall is added to the call as a participant is available.
- Only the utility bar, app page and record page placements are included. Other targets, such as Experience Cloud, have not been tested.

## Security notes

- Card details are collected inside the SecureCall payment UI. They are not handled by the component or by Salesforce.
- The payment UI accepts messages only from Salesforce domains, or from origins you list in Allowed Parent Origins, and posts only to a recognised parent origin.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Updating the SecureCall libraries

To pick up a newer release of the SecureCall libraries, run the two commands in step 1 of the setup again, then redeploy.

## Licence

The sample code is licensed under the [MIT licence](LICENSE). The SecureCall libraries are not part of this repository. They are downloaded from npm and are covered by their own licence.
