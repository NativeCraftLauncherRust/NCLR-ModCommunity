// Fail closed without requiring the newest workerd compatibility flag.
// The initial request may reach its intended host, but never follows a redirect.
const redirectStatuses = new Set([301, 302, 303, 307, 308])

export async function fetchNoRedirect(input: RequestInfo | URL, init?: RequestInit, request: typeof fetch = fetch): Promise<Response> {
  const response = await request(input, {...init, redirect: 'manual'})
  if (redirectStatuses.has(response.status)) {
    await response.body?.cancel().catch(() => {})
    throw new TypeError('Unexpected upstream redirect')
  }
  return response
}
