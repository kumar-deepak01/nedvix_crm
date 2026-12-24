import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadWhatsAppPdf, sendWhatsAppPdf } from './meta-api'

const sender = { phoneNumberId: '123', accessToken: 'test-only' }
afterEach(() => { vi.unstubAllGlobals() })

describe('In-memory WhatsApp documents', () => {
  it('uses a separate PDF media ID for each employee and no public link', async () => {
    const calls = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'doc-A' }))
      .mockResolvedValueOnce(Response.json({ id: 'doc-B' }))
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 'msg-A' }] }))
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 'msg-B' }] }))
    vi.stubGlobal('fetch', calls)
    await Promise.all(['A', 'B'].map(async employee => {
      const filename = employee + '.pdf'
      const mediaId = await uploadWhatsAppPdf(sender, new TextEncoder().encode(employee), filename)
      await sendWhatsAppPdf({ ...sender, to: employee, filename, mediaId,
        template: { name: 'salary_slip', employee, period: 'December 2026' } })
    }))
    for (const [index, employee] of ['A', 'B'].entries()) {
      const file = calls.mock.calls[index][1].body.get('file')
      expect(file.type).toBe('application/pdf')
      expect(await file.text()).toBe(employee)
      const payload = calls.mock.calls.slice(2).map(call => JSON.parse(call[1].body))
        .find(message => message.to === employee)
      expect(payload.template.components[0].parameters[0].document)
        .toEqual({ id: 'doc-' + employee, filename: employee + '.pdf' })
      expect(payload.template.components[1].parameters.map((p: { text: string }) => p.text))
        .toEqual([employee, 'December 2026'])
    }
  })

  it('sends a plain document by ID with the invoice caption', async () => {
    const calls = vi.fn().mockResolvedValue(Response.json({ messages: [{ id: 'msg' }] }))
    vi.stubGlobal('fetch', calls)
    await sendWhatsAppPdf({ ...sender, to: '1234', mediaId: 'invoice', filename: 'inv.pdf', caption: 'Summary' })
    expect(JSON.parse(calls.mock.calls[0][1].body).document)
      .toEqual({ id: 'invoice', filename: 'inv.pdf', caption: 'Summary' })
  })

  it('rejects an upload that returns no ID', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})))
    await expect(uploadWhatsAppPdf(sender, new Uint8Array([1]), 'demo.pdf')).rejects.toThrow('media ID')
  })
})
