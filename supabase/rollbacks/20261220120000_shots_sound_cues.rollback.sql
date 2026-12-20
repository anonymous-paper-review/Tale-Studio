-- 20261220120000_shots_sound_cues 되돌리기 — 샷 소리 메모 칸을 지운다(저장된 효과음 메모도 함께 사라진다).
begin;
alter table public.shots drop column if exists sound_cues;
commit;
