// @ts-nocheck — entry only wires ModuleLoader bundles; see appearance/UPSTREAM.md
/**
 * Auriga DSH browser entry: load the vendored appearance factory first, then
 * the Auriga shell client. Both register through ModuleLoader; Auriga's apply
 * explicitly installs appearance (the appearance module's own apply is a no-op).
 */
import './appearance/client-bundle.js';
import './client.js';
