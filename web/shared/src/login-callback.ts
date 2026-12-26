import type { LoginProvider, LoginTransaction } from './api/iam';

// The browser supplies only an opaque reference. IAM verifies session binding
// and supplies the provider and the next step.
export async function resumeLoginCallback(
  id: unknown,
  providers: LoginProvider[],
  read: (id: string) => Promise<LoginTransaction>,
) {
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    throw new Error('Invalid login reference');
  const tx = await read(id);
  const provider = providers.find(
    (p) =>
      p.id === tx.provider.id && p.connectorType === tx.provider.connectorType,
  );
  if (
    tx.id !== id ||
    tx.purpose !== 'login' ||
    !provider ||
    tx.step.type === 'redirect'
  )
    throw new Error('Invalid callback transaction');
  return { provider, tx };
}
