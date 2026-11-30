# Native DSH model route

Auriga Desktop installs the `auriga/auriga` route into the DSH-provided
`llm-pi-ai` instance. Requests, message projection, OpenAI completions transport,
stream parsing, reasoning, tools and model settings remain owned by DSH.
No Auriga model adapter or model-management card is installed.

`native-provider-config.mjs` derives the initial `/ai/v1` endpoint from the
verified install binding at `AURIGA_DESKTOP_ROOT/desktop-origin.json` (the same
origin authentication uses). Packaged `auriga/defaults.json` alone does not
count: without that binding there is no platform connection, so Desktop neither
migrates `providers.auriga` nor selects `auriga/auriga`. Provider `auriga`,
protocol `openai-completions`, model `auriga`, and credential reference
`AURIGA_MODEL_API_KEY`. It never receives a key value. Desktop does not inject a
startup-only provider layer: native ConfigEditor recomposes from disk on later
writes, which would lose a transient layer. After real startup (not check mode),
Desktop uses the shipped public `settings.mutate` API to ensure `providers.auriga`
matches that current binding origin. When absent it is added; when the
product-owned fields (`baseURL`, `apiKeyEnv`, `api`, model id) drift after a
rebind they are corrected. Display names and personal providers stay untouched.
The writer owns file locking, atomic writes, rollback and live reconciliation;
the migration supplies `expectedRevision` and retries at most three CAS conflicts.
No final providers overlay is installed, because it would reject later
personal-provider edits. Removing Auriga is temporary: next Desktop startup
restores the product route. Missing APIs or failed writes produce only a fixed,
non-secret diagnostic; startup remains available, and usable model credentials
stay unpublished (refusal marker) until the route matches. No recurring settings
listener or custom transport is installed. This migration intentionally persists
the default through DSH, not through direct profile-file manipulation.

The product default selection is a Desktop-injected `agent-default-model`
patch, applied only when the install has a verified platform binding. It is not
shipped in the plugin `cordis.patch.yml`, so unbound / plain DSH installs do not
select a missing `auriga/auriga` model. Desktop deliberately does not promote
that patch into its final overlay, so a user-saved DSH default selection still
wins. No Auriga-specific context or output limits are configured: the shipped
DSH implementation owns its defaults.

Auriga authentication obtains and rotates the three-day model credential using
DSH's `credentials.set` reference API. Native pi-ai resolves the reference again
for every operation; updating it needs no provider restart. Configuration contains
only the reference. The current DSH local credential provider stores values in its
permission-restricted credentials document, not in configuration or browser state.

A normal `unset` exposes environment and `.env` fallbacks. For the reserved model
reference, signed-out/expired state must instead be represented by a non-secret,
nonempty control-character marker that DSH's native key validator refuses locally.
An isolated test against the shipped DSH confirms `INVALID_CREDENTIAL` with zero
fetch requests for `\u0001auriga-signed-out`. This marker is state, not a real key.
Authentication lifecycle, expiry and server-side revocation remain Auriga's
responsibility; changing a reference does not itself cancel an already-started
native request.

Validation: native configuration helper tests; shipped public DSH `Config` and
`composeEntries` tests (set `AURIGA_DSH_PACKAGE` to the installed app package.json);
no alternative model discovery/management UI regression tests. This is source
validation, not signed release, installation or real model-generation acceptance.
