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
stay unpublished until the route matches; existing saved credentials remain unchanged. No recurring settings
listener is installed. This migration intentionally persists the default through
DSH, not through direct profile-file manipulation. A release carrying site trust
supplies an HTTPS dispatcher for the exact bound origin before loading DSH.
The native SDK continues to own the request and stream.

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

Only a successfully acquired, valid, changed raw model key updates the reserved
reference. Repeated identical keys renew lifecycle metadata without rewriting the
stored value. Startup, route deferral, logout, revoked sessions, expiry, detach,
and failed refreshes do not set or unset the reference, nor replace resolved reads
with a refusal marker. Invalid keys (including the legacy control-character marker)
are rejected before writing. An already-started valid credential write may finish,
but late responses from invalidated acquisition requests are ignored.

Authentication lifecycle status still reflects logout/expiry. Retaining a saved
key is not proof of authorization or continued model availability: actual model
credential expiry and revocation are enforced by the server. Existing stores that
were already overwritten by a legacy marker require a successful new key
acquisition; this policy cannot reconstruct an overwritten key.

Validation: native configuration helper tests; shipped public DSH `Config` and
`composeEntries` tests (set `AURIGA_DSH_PACKAGE` to the installed app package.json);
no alternative model discovery/management UI regression tests. This is source
validation, not signed release, installation or real model-generation acceptance.
