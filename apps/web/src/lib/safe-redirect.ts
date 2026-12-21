/** Only same-site relative paths are allowed as post-login targets (prevents open redirects). */
export function safeNext(value: string | null, fallback = '/app'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return fallback;
  return value;
}
