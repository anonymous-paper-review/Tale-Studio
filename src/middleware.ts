import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { sanitizeNextPath } from '@/lib/session-restore'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          )
        },
      },
    },
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // 공개 경로: 로그인 전에도 볼 수 있는 랜딩(홈)·로그인 페이지.
  // 그 외(스튜디오/디자인 등)는 로그인 필요 — 접근 시 /login 으로 보냄.
  const { pathname } = request.nextUrl
  // 정적 에셋(public/ 의 확장자 파일)은 로그인 불필요 — public/ 은 본래 공개 자산.
  //   fal.ai 가 익명으로 fetch 하는 character-template.png 가 /login 으로 리다이렉트되면 edit 모델이
  //   참조 이미지 대신 로그인 HTML 을 받아 캐릭터 턴어라운드가 정면샷으로 깨졌다 (2026-07-11 수정).
  const isPublicAsset = /\.(?:png|jpe?g|gif|svg|webp|avif|ico)$/i.test(pathname)
  // 공유 데모(project-share-demo-mode): /share 링크는 공개, demo_share 쿠키 또는 URL
  //   ?share=<티켓> 소지 시 /studio 도 로그인 없이 읽기전용 열람. 실제 백엔드 쓰기·생성은
  //   서버 403 가드 + 클라 seam 이 차단.
  // URL 티켓(2026-07-15): 쿠키가 전면 차단된 브라우저에서도 열리도록 주소의 토큰 자체를
  //   입장권으로 인정(노션 공유 방식). 클라(withDemoShare/layout)가 스테이지 이동·새로고침에도
  //   share 쿼리를 유지한다. 형태(64-hex)만 보고 통과 — 유효성은 /api/share/<token> 이 게이트.
  const isSharePath = pathname.startsWith('/share')
  const hasDemoShare = request.cookies.has('demo_share')
  const shareParam = request.nextUrl.searchParams.get('share')
  const hasShareTicket = !!shareParam && /^[0-9a-f]{64}$/i.test(shareParam)
  // 마케팅 표면(#landing-v2 2026-08-03): 랜딩·요금·문서·공개 갤러리 — 로그인 없이 접근.
  const isMarketingPath =
    pathname === '/' ||
    pathname.startsWith('/pricing') ||
    pathname.startsWith('/docs') ||
    pathname.startsWith('/playground') ||
    // 디자이너 랜딩(2026-11-24): public/landing 의 그림·영상·스크립트. 로그인 없이 열려야 첫 화면이 그려진다.
    pathname.startsWith('/landing/')
  // 정책은 가입·결제 전에 공개한다. 비슷한 이름이나 하위 보호 경로까지 열지 않는다.
  const isLegalPath = /^\/(?:terms|refunds?|privacy|acceptable-use)\/?$/.test(pathname)
  const isSignupPath = /^\/signup\/?$/.test(pathname)
  const isPublicPath =
    isMarketingPath ||
    isLegalPath ||
    isSignupPath ||
    pathname === '/checkout' ||
    // 홈 화면 앱 정보(app/manifest.ts): 브라우저가 쿠키 없이 받아 간다 — 로그인으로 돌리면 설치가 앱처럼 안 열린다(2026-12-02).
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/login') ||
    isPublicAsset ||
    isSharePath ||
    ((hasDemoShare || hasShareTicket) && pathname.startsWith('/studio'))

  // 서버측 쿠키 세팅(강건화): /share/<토큰> 진입·share 쿼리 요청에 Set-Cookie 로 직접 심음 —
  //   JS 쿠키 쓰기가 막힌 브라우저에서도 HTTP 쿠키만 허용되면 이후 요청이 쿠키로도 성립.
  //   쿠키까지 전면 차단이면 URL 티켓만으로 동작한다(위 hasShareTicket).
  const shareToken = isSharePath
    ? pathname.split('/')[2]
    : hasShareTicket
      ? shareParam
      : undefined
  if (shareToken && /^[0-9a-f]{64}$/i.test(shareToken)) {
    supabaseResponse.cookies.set('demo_share', shareToken, {
      path: '/',
      sameSite: 'lax',
    })
  }

  // 데모 탈출(project-share-demo-mode): demo_share 쿠키는 path=/ 무만료라 share 링크를 한 번 열면
  //   홈/로그인/실 스튜디오까지 사이트 전체가 데모모드(createClient→shim)로 오염된다. 데모는 /share·/studio
  //   에서만 유효하므로, 실제 진입면(홈·로그인)에 도달하면 쿠키를 만료시켜 실 세션/인증을 복구한다.
  //   (share 링크 재진입 시 /share 페이지가 쿠키를 다시 세팅한다.)
  //   (#landing-v2: 실 진입면이 홈·로그인에서 마케팅 표면 전체 + /projects 로 넓어졌다 —
  //   demo_share 가 남으면 playground 의 /api fetch 까지 데모 shim 에 중립화된다.)
  if (
    hasDemoShare &&
    (isMarketingPath || pathname.startsWith('/login') || isSignupPath || pathname.startsWith('/projects'))
  ) {
    supabaseResponse.cookies.set('demo_share', '', { path: '/', maxAge: 0 })
    request.cookies.delete('demo_share')
  }

  // 리다이렉트 응답에도 getUser()가 방금 갱신한 세션 쿠키를 실어 보낸다.
  // (누락 시 토큰 갱신 타이밍에 걸린 유저가 로그인 ↔ 목적지 무한루프에 빠짐 — Supabase SSR 필수 패턴)
  const redirectWithSession = (url: URL) => {
    const res = NextResponse.redirect(url)
    supabaseResponse.cookies.getAll().forEach((c) => res.cookies.set(c))
    return res
  }

  // Not logged in & 보호 경로 → /login (?next= 로 원래 위치 보존 — 세션 만료 후
  // 재로그인 시 보던 스테이지/프로젝트(?projectId 쿼리 포함)로 복귀)
  if (!user && !isPublicPath) {
    const url = request.nextUrl.clone()
    const next = sanitizeNextPath(
      request.nextUrl.pathname + request.nextUrl.search,
    )
    url.pathname = '/login'
    url.search = ''
    if (next && next !== '/') url.searchParams.set('next', next)
    return redirectWithSession(url)
  }

  // 로그인·가입 화면은 이미 로그인했으면 안전한 next 또는 프로젝트 목록으로 보낸다.
  if (user && (pathname.startsWith('/login') || isSignupPath)) {
    const next = sanitizeNextPath(request.nextUrl.searchParams.get('next'))
    return redirectWithSession(new URL(next ?? '/projects', request.url))
  }

  // 로그인 상태의 랜딩 진입 차단(#landing-v2) — `/` 는 순수 마케팅 페이지가 됐다.
  //   재방문 사용자에게 매번 랜딩을 보여주는 건 마찰이므로 프로젝트 페이지로 보낸다.
  if (user && pathname === '/') {
    return redirectWithSession(new URL('/projects', request.url))
  }

  // 로그인 전 첫 화면은 디자이너 랜딩(public/landing, 오너 2026-11-24). 주소는 / 그대로 두고 내용만 바꿔 보인다.
  //   약속: tests/login/landing-access.test.ts
  if (!user && pathname === '/') {
    const rewritten = NextResponse.rewrite(new URL('/landing/index.html', request.url))
    supabaseResponse.cookies.getAll().forEach((cookie) => rewritten.cookies.set(cookie))
    return rewritten
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    // 정적 이미지 에셋은 미들웨어 자체를 건너뛴다 (public/ 은 공개 + getUser 왕복 절약).
    // `_vercel/` 도 제외: Web Analytics 수집 경로(/_vercel/insights/*)가 여기 산다. 미들웨어를
    //   타면 비로그인 방문자의 비콘이 isPublicPath 에 안 걸려 /login 으로 리다이렉트되고,
    //   하필 랜딩(익명) 트래픽이 통째로 유실된다. 플랫폼 경로라 인증 판정 대상도 아니다.
    '/((?!_next/static|_next/image|_vercel/|favicon.ico|auth/callback|api/|.*\\.(?:png|jpg|jpeg|gif|svg|webp|avif|ico)$).*)',
  ],
}
