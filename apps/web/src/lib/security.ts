let activeCsrf = ''

export function setActiveCsrf(token: string): void {
  activeCsrf = token
}

export function getActiveCsrf(): string {
  return activeCsrf
}

export async function refreshActiveCsrf(): Promise<string> {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin' })
  if (!response.ok) return activeCsrf
  const payload = (await response.json().catch(() => null)) as { csrf?: unknown } | null
  if (payload && typeof payload.csrf === 'string' && payload.csrf) {
    activeCsrf = payload.csrf
  }
  return activeCsrf
}
