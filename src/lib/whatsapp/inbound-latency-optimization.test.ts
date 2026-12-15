import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPerfTracker } from './perf'
import { markMessageAsRead } from './meta-api'

describe('createPerfTracker', () => {
  const prevEnv = process.env.WHATSAPP_PERF_LOGS

  afterEach(() => {
    if (prevEnv === undefined) {
      delete process.env.WHATSAPP_PERF_LOGS
    } else {
      process.env.WHATSAPP_PERF_LOGS = prevEnv
    }
    vi.restoreAllMocks()
  })

  it('is disabled by default and emits no logs', async () => {
    delete process.env.WHATSAPP_PERF_LOGS
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const perf = createPerfTracker('test_scope', 'cid-1')
    perf.mark('step_a')
    await perf.measure('step_b', async () => 42)
    perf.finish({ ok: true })
    expect(infoSpy).not.toHaveBeenCalled()
  })

  it('logs monotonic stage timings with correlationId when enabled', async () => {
    process.env.WHATSAPP_PERF_LOGS = '1'
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const perf = createPerfTracker('test_scope', 'cid-xyz')
    perf.mark('sig_ok')
    const val = await perf.measure('db_read', async () => 'done')
    expect(val).toBe('done')
    perf.finish()

    expect(infoSpy).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(infoSpy.mock.calls[0][1] as string)
    expect(payload.correlationId).toBe('cid-xyz')
    expect(payload.totalMs).toBeGreaterThanOrEqual(0)
    expect(payload.stages).toHaveLength(2)
    expect(payload.stages[0].stage).toBe('sig_ok')
    expect(payload.stages[1].stage).toBe('db_read')
  })
})

describe('markMessageAsRead', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('posts status=read without typing_indicator', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await markMessageAsRead({
      phoneNumberId: 'pn-123',
      accessToken: 'secret-tok',
      messageId: 'wamid.in-1',
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/pn-123/messages')
    const body = JSON.parse(init.body as string)
    expect(body).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.in-1',
    })
    expect(body.typing_indicator).toBeUndefined()
  })
})

import { readFileSync } from 'node:fs'
import path from 'node:path'

describe('070_whatsapp_auto_read_receipts migration', () => {
  it('adds auto_read_receipts boolean default true and grants authenticated SELECT', () => {
    const sql = readFileSync(
      path.join(process.cwd(), 'supabase/migrations/070_whatsapp_auto_read_receipts.sql'),
      'utf8',
    )
    const rollback = readFileSync(
      path.join(process.cwd(), 'supabase/rollbacks/070_whatsapp_auto_read_receipts.rollback.sql'),
      'utf8',
    )
    expect(sql).toContain('auto_read_receipts BOOLEAN NOT NULL DEFAULT true')
    expect(sql).toContain('GRANT SELECT (auto_read_receipts) ON whatsapp_config TO authenticated')
    expect(rollback).toContain('DROP COLUMN IF EXISTS auto_read_receipts')
  })
})
