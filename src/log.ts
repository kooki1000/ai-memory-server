/**
 * Security events, kept in the Worker's logs. Never pass a password, a token or
 * anything from a memory.
 */
export function logSecurityEvent(event: string, details: Record<string, string> = {}): void {
  console.log(JSON.stringify({ security: event, ...details }));
}
