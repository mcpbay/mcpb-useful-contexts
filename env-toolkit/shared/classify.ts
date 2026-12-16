/**
 * Strict naming convention for new projects:
 *
 * - A key is SECRET when its name contains "SECRET" anywhere
 *   (case-insensitive): SECRET, SECRET_KEY, MY_SECRET, MY_SECRET_KEY,
 *   CLIENT_SECRET, secretToken, ...
 * - Every other key is public/readable and must NOT contain "SECRET".
 *
 * There are no extra patterns and no policy file: the name is the policy.
 */
export function isSecretKey(key: string): boolean {
  return /secret/i.test(key);
}
