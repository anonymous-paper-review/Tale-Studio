-- 샷 소리 메모(만화 효과음, 오너 2026-12-20 "효과음은 영상 생성할 때 프롬프트로 들어가야 · editor 단계에 볼 수 있는 메모가 있어야").
--   원작 그대로 쓰는 대본(만화 원고에서 읽은 대본)의 "효과음:" 줄은 지금까지 씬 메모(source_directions)에만 남아 영상 · Editor 어디에도 안 보였다.
--   그 줄을 그 자리를 덮는 샷의 이 칸에 글자 그대로 싣는다 — 영상 지시문은 "Sound effects: …"로 읽고, Editor 소스 화면이 "효과음" 메모로 보인다.
--   빈 목록 = 소리 메모 없음(대사를 지은 작품 · 효과음 없는 샷 — 지금과 같다).
--   쓰기 = Writer 저장(persist_manifest, 서비스 키) — 지금 shots 쓰기 정책 그대로.
--   약속: tests/writer/script-sound.test.ts · tests/director/shot-sound-prompt.test.ts · tests/editor/sound-memo.test.ts
--   되돌리기: supabase/rollbacks/20261220120000_shots_sound_cues.rollback.sql(이 폴더 밖).
begin;

alter table public.shots add column if not exists sound_cues text[] not null default '{}';

comment on column public.shots.sound_cues is
  '샷 소리 메모(만화 효과음) — 원작 그대로 쓰는 대본의 효과음 줄. 영상 지시문(Sound effects) · Editor 메모가 읽는다. 빈 목록 = 없음.';

commit;
