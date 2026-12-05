-- 코드 요금제 이어 쓰기(2026-12-05 오너): 코드로 P10 을 쓰는 계정(예: Guru Online)에 다음 달 코드를 넣으면 같은 계정이 한 달 더 간다.
--   - 계정이 코드로 받은 요금제를 아직 쓰는 중이고(끝나지 않은 쓴 기록이 있고) 새 코드가 같은 요금제면:
--     끝나는 날 = 지금 끝나는 날 + 새 코드 기간(남은 날을 버리지 않는다). 새 Take 도 그날까지 쓴다.
--   - 결제 중인 계정, 코드로 받지 않은 유료 요금제(관리자가 준 것 등)는 지금처럼 not_free 로 거절한다.
--   - 코드로 쓰는 요금제와 다른 요금제의 코드는 other_plan 으로 거절한다.
--   - 무료 계정은 20261118090000 과 같다(끝나는 날 = p_expires_at).
--   하루 한 번 정리 잡(voucher_plan_expire_due)은 "아직 끝나지 않은 다른 쓴 기록"이 있으면 내리지 않으므로 고치지 않는다.
--   약속: tests/billing/voucher.test.ts
begin;

create or replace function public.redeem_voucher(
  p_code text,
  p_workspace uuid,
  p_user uuid,
  p_plan text,
  p_takes integer,
  p_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_voucher public.vouchers%rowtype;
  v_workspace_plan text;
  v_uses integer;
  v_redemption uuid;
  v_current_end timestamptz;
  v_ends_at timestamptz;
begin
  select * into v_voucher from public.vouchers where code = p_code for update;
  if not found or not v_voucher.active or v_voucher.deleted_at is not null then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_voucher.plan is distinct from p_plan then
    raise exception 'redeem_voucher: plan mismatch for voucher (expected %, found %)', p_plan, v_voucher.plan;
  end if;

  if exists (
    select 1 from public.voucher_redemptions where code = p_code and redeemed_workspace_id = p_workspace
  ) then
    return jsonb_build_object('status', 'used');
  end if;
  select count(*) into v_uses from public.voucher_redemptions where code = p_code;
  if v_uses >= v_voucher.max_uses then
    return jsonb_build_object('status', 'used');
  end if;

  select plan into v_workspace_plan from public.workspaces where id = p_workspace for update;
  if not found then
    raise exception 'redeem_voucher: workspace % not found', p_workspace;
  end if;

  if v_workspace_plan is distinct from 'free' then
    if exists (
      select 1 from public.subscriptions s
       where s.workspace_id = p_workspace
         and s.status in ('active', 'trialing', 'past_due')
    ) then
      return jsonb_build_object('status', 'not_free', 'plan', v_workspace_plan);
    end if;

    select max(r.plan_ends_at) into v_current_end
      from public.voucher_redemptions r
     where r.redeemed_workspace_id = p_workspace
       and r.plan = v_workspace_plan
       and r.plan_ended_at is null
       and r.plan_ends_at > now();
    if v_current_end is null then
      return jsonb_build_object('status', 'not_free', 'plan', v_workspace_plan);
    end if;
    if v_voucher.plan is distinct from v_workspace_plan then
      return jsonb_build_object('status', 'other_plan', 'plan', v_workspace_plan);
    end if;

    v_ends_at := v_current_end + make_interval(days => v_voucher.duration_days);
  else
    v_ends_at := p_expires_at;
  end if;

  insert into public.voucher_redemptions (code, redeemed_by, redeemed_workspace_id, plan_ends_at, plan)
  values (p_code, p_user, p_workspace, v_ends_at, v_voucher.plan)
  returning id into v_redemption;

  update public.workspaces set plan = v_voucher.plan where id = p_workspace;

  if p_takes is not null and p_takes > 0 then
    insert into public.take_ledger (workspace_id, delta, kind, expires_at, ref_kind, ref_id, reason)
    values (p_workspace, p_takes, 'grant_plan', v_ends_at, 'voucher_redemption', v_redemption::text, 'voucher -> ' || v_voucher.plan);
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'plan', v_voucher.plan,
    'takes', greatest(coalesce(p_takes, 0), 0),
    'plan_ends_at', v_ends_at
  );
end;
$$;

revoke all on function public.redeem_voucher(text, uuid, uuid, text, integer, timestamptz) from public, anon, authenticated;

commit;
