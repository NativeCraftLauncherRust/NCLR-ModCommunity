import { describe, expect, it, vi } from 'vitest'
import { fetchNoRedirect } from './fetch-no-redirect'

describe('portable redirect rejection', () => {
  it.each([301,302,303,307,308])('never follows HTTP %s', async status => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {status, headers:{Location:'https://untrusted.example/'}}))
    await expect(fetchNoRedirect('https://trusted.example/', {headers:{Authorization:'Bearer fixture'}}, request)).rejects.toThrow('Unexpected upstream redirect')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('https://trusted.example/', {headers:{Authorization:'Bearer fixture'},redirect:'manual'})
  })
  it('preserves 304 for registry conditional requests', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:304}))
    expect((await fetchNoRedirect('https://trusted.example/',{},request)).status).toBe(304)
  })
  it('returns successful responses without altering the body', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:true}))
    expect(await (await fetchNoRedirect('https://trusted.example/',{},request)).json()).toEqual({ok:true})
  })
})
