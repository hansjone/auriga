import { parseStrictJson } from './json.js';
import { schemaValid } from './schema.js';
import { invalid } from './submission-files.js';

export const submissionManifestName = 'auriga-resource.json';
export const submissionManifestLimit = 262144;

/** @param {Uint8Array | undefined} bytes @param {{kind:string,name:string}} [expected] */
export function readSubmissionMarket(bytes, expected) {
  if (!bytes || !bytes.length || bytes.length > submissionManifestLimit)
    invalid(
      submissionManifestName,
      'expected a root JSON manifest up to 256 KiB',
    );
  let manifest;
  try {
    manifest = parseStrictJson(bytes);
  } catch {
    invalid(
      submissionManifestName,
      'expected UTF-8 JSON without duplicate keys',
    );
  }
  if (
    expected &&
    ((manifest?.kind !== undefined && manifest.kind !== expected.kind) ||
      (manifest?.name !== undefined && manifest.name !== expected.name))
  )
    invalid(
      submissionManifestName,
      'manifest does not match the selected resource',
    );
  if (!schemaValid('package', 'BilingualTags', manifest?.localizedTags))
    invalid(
      submissionManifestName,
      'localizedTags must contain distinct tags in English and Chinese',
    );
  if (!schemaValid('package', 'BilingualUsage', manifest?.usage))
    invalid(
      submissionManifestName,
      'usage must contain instructions in English and Chinese',
    );
  return {
    localizedTags: { ...manifest.localizedTags },
    usage: { ...manifest.usage },
  };
}
