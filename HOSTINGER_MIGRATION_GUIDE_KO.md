# 고수랩(GosuLab) → Hostinger 이전 가이드 (Node.js 앱 + MariaDB)

타로 · 마인러시 · 뽑기판을 **Hostinger 한 곳**(Unlimited Web Hosting의 Node.js Web App + MariaDB)으로 모은 구성입니다.
예전의 Netlify(정적 + 서버 함수) + Supabase(Postgres)는 더 이상 쓰지 않습니다. (`boothform`, `meeting-interpreter` Supabase 프로젝트는 다른 서비스라 그대로 둡니다.)
`hostinger` 브랜치에 코드가 있고, **main/Netlify는 컷오버 전까지 건드리지 않습니다.**

## 구조

| 주소 | 앱 | 소스 |
|---|---|---|
| `/` | 고수랩 허브 | `apps/hub/` |
| `/tarot/` | 타로 | `apps/tarot/` |
| `/minerush/` | 마인러시 (+ `rt-shim.js` 실시간) | `apps/minerush/` |
| `/ppopgi/` | 뽑기판 | `apps/ppopgi/` |
| `/api/ppopgi` · `/api/minerush` · `/api/rt` | 게임 API | `routes/` |
| `/.netlify/functions/<이름>` | 타로 서버 함수(예전 코드를 그대로 실행하는 어댑터) | `netlify/functions/` |

- 서버는 `server.js`(Express) 하나. 정적 파일은 **허용목록**(`apps/*`, `assets/`, `ads.txt`)만 서빙하고 소스·설정·문서·백업은 404입니다.
- 브라우저는 DB에 직접 접속하지 않습니다. DB 접속정보와 API 키는 서버 환경변수(hPanel)에만 있고 코드·저장소에는 없습니다.
- 테이블(`users, sessions, journal_entries, progress, pp_games, mr_accounts, mr_sessions, mr_scores`)은 **앱이 시작할 때 자동으로 만들어집니다**(`db/schema.mariadb.sql`, 전부 `IF NOT EXISTS`). DB 계정에 CREATE 권한이 필요합니다(hPanel로 만든 DB는 기본 보유).

## 현재 상태 (임시 주소에서 완성)

임시 사이트: `first-lightgreen-chinchilla-47.hostingersite.com` (Node 22, GitHub `hostinger` 브랜치 자동 배포, MariaDB `u884629362_taro`).
같은 계정의 다른 사이트(`gfkbio.com`, goalingual)는 건드리지 않았습니다.

## 단계 A. DB (이미 만들어져 있음)

hPanel → 데이터베이스에 타로 전용 DB와 **전용 사용자**를 만들고, 그 사용자 권한은 이 DB 하나로만 제한합니다. 기존 사이트(gfkbio) DB/사용자는 재사용하지 마세요. `DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD`는 Hostinger 연결 도구가 앱 환경변수로 자동 등록했습니다.

## 단계 B. Node.js 앱 설정 (이미 되어 있음)

Framework **Express**, Node **22**, Build command 없음, Entry file **`server.js`**, Git 브랜치 **`hostinger`**(푸시하면 자동 배포).

### 환경변수 (값은 채팅/저장소에 올리지 말고 hPanel에만 입력)

| 이름 | 값 | 필수 |
|---|---|---|
| `DB_HOST` `DB_PORT` `DB_NAME` `DB_USER` `DB_PASSWORD` | 이미 등록됨 | ✅ |
| `GEMINI_API_KEY` | Google AI Studio 발급 키 | ✅ 타로 AI 해석 |
| `BREVO_API_KEY` · `MAIL_FROM` | Brevo API 키 / 발신 주소 | 마인러시 "비밀번호 찾기" 메일 (없으면 "메일 설정이 안 됨" 안내가 뜸) |
| `NODE_ENV` | `production` | 권장 |
| `GOOGLE_CLIENT_ID` | 구글 로그인 | 구글 로그인 쓸 때 |
| `NAVER_CLIENT_ID` · `NAVER_CLIENT_SECRET` | 네이버 로그인 | 네이버 로그인 쓸 때 |
| `TOSS_SECRET_KEY` | 토스 시크릿 키 | 결제 쓸 때 |
| `TRUST_PROXY_HOPS` | 기본 1 (Hostinger CDN 뒤에서 실제 접속자 IP가 잡히는 것을 확인함) | 선택 |

> ⚠️ hPanel에서 환경변수를 저장할 때 **DB 변수가 지워지지 않게** 기존 값을 유지한 채 추가하세요.
> `SUPABASE_*` 변수는 더 이상 쓰지 않습니다.

## 단계 C. 임시 도메인에서 검증 (코드 쪽은 완료)

자동 점검 (로컬, DB 없이):
```powershell
npm install
npm run smoke        # 라우팅·차단 경로·보안 헤더·실시간 허브 동작
npm run test:logic   # 뽑기판/마인러시 서버 로직, 실시간 허브 단위 테스트
```

임시 주소에서 확인한 것: 허브 · `/tarot/` 가입/로그인/일지 · 차단 경로 404 · 뽑기판(동시에 같은 칸 뽑기 → 1명만 성공, 두 탭 실시간 반영, 주사위 동점 재대결) ·
마인러시(가입/로그인/10회 실패 잠금/비밀번호 변경/로그아웃, 점수 등록·순위·데일리 1회 제한, 방 만들기·참가·시작·진행률 공유·퇴장).

사람이 직접 한 번 더 볼 것: 타로 **AI 해석**(`GEMINI_API_KEY` 등록 후), 마인러시 **비밀번호 찾기 메일**(Brevo 등록 후), 모바일 화면.

## 단계 D. 최종 도메인 연결 + 로그인·결제 콘솔 재등록

도메인이 바뀌므로 소셜 로그인 허용 주소를 새 주소로 추가해야 합니다 (이메일/게스트는 영향 없음).

| 서비스 | 등록할 값 |
|---|---|
| Kakao Developers | 앱 → 플랫폼 → Web 도메인에 `https://새도메인` |
| Naver Developers | Callback URL에 `https://새도메인/.netlify/functions/auth-naver-callback` |
| Google Cloud Console | OAuth 클라이언트 → 승인된 JavaScript 원본에 `https://새도메인` |
| AdSense | 사이트 목록에 새 도메인 (`ads.txt`는 루트에서 자동 서빙) |
| TossPayments | 결제 후 돌아오는 주소는 현재 도메인을 자동 사용 — 별도 등록 불필요 |

연결 후 HTTPS(SSL) 적용 여부를 확인하고, 허브 → 각 앱을 한 번씩 열어보세요.

## 단계 E. 출시 전 정리 (테스트 데이터)

검증하면서 DB에 테스트 데이터가 생겼습니다. 출시 전에 phpMyAdmin(hPanel → 데이터베이스 → phpMyAdmin → SQL 탭)에서 삭제하세요.
```sql
DELETE FROM users WHERE email LIKE '%@example.invalid';
DELETE FROM mr_accounts WHERE email LIKE '%@example.invalid';
DELETE FROM mr_scores WHERE nickname IN ('스모크', '둘째') OR nickname LIKE '<img%';
```
(마인러시 점수 테스트 계정은 아이디가 `t` + 숫자 + `한` 형태입니다. 위 `mr_accounts` 삭제로 같이 지워집니다. 뽑기판의 테스트 판은 이미 삭제했습니다.)

## 단계 F. 컷오버 (옛 환경 정리)

1. 검증이 끝나면 `hostinger` 브랜치를 `main`에 병합하거나 `hostinger`를 그대로 운영 브랜치로 씁니다.
2. **Netlify 사이트 중지/삭제**. 옛 주소는 새 주소로 안내.
3. Supabase 정리: `gosu-apps`(타로·마인러시·뽑기판 용) 프로젝트는 **service_role 키를 폐기**하고 더 필요 없으면 삭제. `boothform`, `meeting-interpreter`는 그대로.
4. 로컬의 `db_cluster-*.backup.gz`, `*.storage.zip`, `app/db-backups/` 는 회원정보가 담길 수 있으니 저장소에 올리지 말고(`.gitignore` 등록됨) 안전한 곳에 보관하세요.

## 알려진 한계 · 달라진 점

- **마인러시 기존 계정은 옮기지 못했습니다**: 옛 비밀번호가 bcrypt 해시이고 백업에도 계정 표가 없어서, 새로 가입해야 합니다. 백업에 있던 점수 2건·뽑기판 9건도 옮기지 않았습니다(필요하면 일회성으로 옮길 수 있음).
- **마인러시 멀티플레이는 폴링 방식**입니다. Hostinger 공유 호스팅은 웹소켓을 받지 못해 0.5초 주기로 서버를 확인합니다(예전 Realtime보다 0.2~0.5초 느림). 서버가 재시작되면 진행 중인 방이 몇 초간 끊겼다가 자동으로 복구됩니다. 방 목록(로비)은 2초 주기.
- **점수는 클라이언트가 보낸 시간을 믿습니다**(원본과 동일). 서버에서 범위(0.1초~2시간)와 데일리 날짜(한국 기준 어제~오늘), 하루 1회만 검증합니다. 부정 기록을 완전히 막으려면 서버에서 판을 다시 재생해 검증하는 별도 작업이 필요합니다.
- **뽑기판은 링크를 아는 누구나 판을 삭제할 수 있습니다**(원본 정책 유지). 대신 입력 검증·속도 제한·최대 3,000개 보관(오래된 판부터 정리)을 추가했습니다.
- 마인러시: 로그인 잠금이 풀린 뒤에는 실패 횟수를 새로 셉니다(원본은 한 번만 틀려도 바로 다시 잠겼음).
- 서버 한 프로세스의 메모리를 쓰는 부분(속도 제한, 실시간 방)은 서버를 여러 개로 늘리면 공유되지 않습니다. 지금 구성(앱 1개)에서는 문제없습니다.
- Content-Security-Policy는 광고·결제·소셜 로그인 외부 스크립트 때문에 아직 적용하지 않았습니다.

## 보안 체크리스트

적용됨(코드):
- DB 비밀번호/API 키는 환경변수에만. 브라우저는 DB에 직접 접속하지 않음. HTML에 남아 있던 Supabase 주소·키는 모두 제거.
- 정적 파일 허용목록 + 소스·설정·문서·백업·`.git` 404 (`npm run smoke`로 확인).
- 비밀번호는 솔트 포함 scrypt 해시, 세션은 무작위 토큰(타로 90일 / 마인러시 180일, 로그아웃 시 서버에서 삭제).
- 로그인 제한: 타로 IP당 분당 8회 + 계정당 15분 8회, 마인러시 IP당 분당 20회 + 계정당 10회 실패 시 10분 잠금.
- 가입·점수 등록·비밀번호 찾기·뽑기판 쓰기 등 IP당 속도 제한, 요청 본문 크기 제한, 실시간 방 수/참가자 수/이벤트 크기 상한.
- 보안 헤더(nosniff, X-Frame-Options, Referrer-Policy, HSTS), 오류 응답에 내부 정보/스택 미노출.
- 모든 DB 쿼리는 파라미터 바인딩(SQL 인젝션 방지). 사용자가 입력하는 문자열(닉네임·이름·판 제목)은 화면에 그릴 때 이스케이프하거나 `textContent`로만 넣음(저장형 XSS 방지), 서버도 허용 필드만 저장.
- 실제 접속자 IP 확인 완료(위조한 `X-Forwarded-For`는 무시됨).

직접 해야 함:
- 타로 전용 DB 사용자(권한 최소화), 강한 DB 비밀번호.
- 이 대화/채팅에 노출됐던 키(Supabase anon·service_role, 이전 Gemini 키)는 **폐기/재발급 상태 유지**.
- `GEMINI_API_KEY`, `BREVO_API_KEY`는 hPanel에만 입력.

## 롤백

컷오버 전에는 `main`/Netlify가 그대로라 언제든 되돌릴 수 있습니다(단, Supabase 일시정지 중이라 회원 기능은 동작 안 함). 컷오버 후 문제가 생기면 Hostinger 앱 **Runtime Logs**로 원인을 확인하세요 (`mysql`/`ECONNREFUSED` → DB 값·호스트 확인).
