// POST /api/billing/voucher — 받은 코드를 넣으면 그 요금제와 한 달 Take 를 넣는다(2026-10-27 오너 바우처).
//   코드 표를 먼저 읽어 없는 코드는 바로 거절하고(작업 공간도 만들지 않는다),
//   실제 쓰기는 DB 함수 redeem_voucher 가 잠금을 걸고 한 번에 한다: 쓴 기록 · 요금제 바꾸기 · Take 넣기.
//   자리를 다 채운 코드 · 이 계정이 이미 쓴 코드 · 무료가 아닌 계정은 그 함수가 거절한다(2026-10-29 여러 계정이 쓰는 코드).
//   p_expires_at 은 Take 만료이자 코드 요금제가 끝나는 시각이다(2026-11-12, 무료로 돌리는 일은 /api/cron/voucher-expire).
//   코드로 요금제를 쓰는 계정은 같은 요금제 코드로 한 달 더 이어 쓴다 — 끝나는 날은 DB 함수가 정해 돌려준다(2026-12-05).
//   약속: tests/billing/voucher.test.ts
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { ensureWorkspace } from '@/lib/supabase/workspace'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { normalizeVoucherCode, voucherTakeGrant, VOUCHER_CODE_PATTERN, type VoucherFailure } from '@/lib/billing/voucher'

export const runtime = 'nodejs'

const FAILURE_STATUS: Record<VoucherFailure, number> = { invalid: 404, used: 409, not_free: 409, other_plan: 409 }

function fail(code: VoucherFailure) {
  return NextResponse.json({ error: code }, { status: FAILURE_STATUS[code] })
}

export async function POST(req: Request) {
  const demo = demoWriteBlock(req)
  if (demo) return demo
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = (await req.json().catch(() => null)) as { code?: unknown } | null
    const code = normalizeVoucherCode(body?.code)
    if (!VOUCHER_CODE_PATTERN.test(code)) return fail('invalid')

    const { data: voucher, error: lookupError } = await supabaseAdmin
      .from('vouchers')
      .select('plan, duration_days, active, deleted_at')
      .eq('code', code)
      .maybeSingle()
    if (lookupError) throw lookupError
    if (!voucher || !voucher.active || voucher.deleted_at) return fail('invalid')

    const plan = String(voucher.plan)
    const workspace = await ensureWorkspace(user)
    const grant = voucherTakeGrant(plan, new Date(), voucher.duration_days)
    const { data, error } = await supabaseAdmin.rpc('redeem_voucher', {
      p_code: code,
      p_workspace: workspace.id,
      p_user: user.id,
      p_plan: plan,
      p_takes: grant.takes,
      p_expires_at: grant.expiresAt,
    })
    if (error) throw new Error(error.message)
    const result = data as { status?: unknown; plan_ends_at?: unknown } | null
    const status = result?.status
    if (status === 'ok') {
      // 이어 쓰기(12-05)면 DB 가 정한 끝나는 날(지금 끝나는 날 + 기간)이 grant.expiresAt 보다 뒤다.
      const endsAt = typeof result?.plan_ends_at === 'string' ? new Date(result.plan_ends_at) : null
      const takesExpireAt = endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt.toISOString() : grant.expiresAt
      return NextResponse.json({ ok: true, plan, takes: grant.takes, takesExpireAt })
    }
    if (status === 'invalid' || status === 'used' || status === 'not_free' || status === 'other_plan') return fail(status)
    throw new Error(`redeem_voucher returned ${String(status)}`)
  } catch (err) {
    console.error('[billing/voucher]', err instanceof Error ? err.message : String(err))
    return NextResponse.json({ error: 'voucher_failed' }, { status: 500 })
  }
}
