# GosuTaro → Hostinger 이전 가이드 (Node.js 앱 + MariaDB)

Netlify(정적 + 서버 함수) + Supabase(Postgres) 로 돌던 타로를 **Hostinger 한 곳**(Unlimited Web Hosting의 Node.js Web App + MariaDB)으로 옮기는 절차입니다. `hostinger` 브랜치에 코드가 준비되어 있고, **main/Netlify는 컷오버 전까지 건드리지 않습니다.**

## 구조 (달라진 점)

| | 예전 | 지금 |
|---|---|---|
| 화면 | Netlify 정적 호스팅 | `server.js`(Express)가 `index.html`·`assets/`·`ads.txt`만 서빙 |
| 서버 함수 | Netlify Functions | **같은 코드**를 `server.js`가 `/.netlify/functions/<이름>`으로 그대로 실행 (주소가 안 바뀌어 화면 코드 수정 없음) |
| DB | Supabase Postgres | Hostinger **MariaDB** (`db/schema.mariadb.sql`) |
| 비밀값 | Netlify 환경변수 | **hPanel Node.js 앱 환경변수** |

브라우저는 DB에 직접 접속하지 않습니다. DB 접속정보는 서버 환경변수에만 있고 코드·저장소에는 없습니다.

## 단계 A. 타로 전용 MariaDB 만들기

1. hPanel → **데이터베이스 → MySQL 데이터베이스** → 새 DB + **새 사용자** 생성 (예: `…_taro`). **기존 사이트(gfkbio) DB/사용자는 재사용하지 마세요** — 서로 영향 주지 않도록 분리.
2. 그 사용자는 이 DB 하나에만 권한이 있어야 합니다(생성 화면에서 연결한 DB 하나만 선택).
3. 테이블 4개(`users`, `sessions`, `journal_entries`, `progress`)는 **앱이 시작할 때 자동으로 만들어집니다**([db/schema.mariadb.sql](db/schema.mariadb.sql), 전부 `IF NOT EXISTS`라 여러 번 실행해도 안전). 수동 실행이 필요하면 phpMyAdmin → SQL 탭에 그 파일 내용을 붙여넣으면 됩니다. (DB 계정에 CREATE 권한 필요 — hPanel로 만든 DB는 기본으로 가짐)
4. DB 화면에 표시된 **호스트명**을 메모(보통 `localhost`).

## 단계 B. Node.js 앱 만들기 (임시 도메인으로 먼저)

1. hPanel → **Websites → Add Website → Node.js Web App**.
2. 도메인은 우선 **임시 도메인(hostingersite.com)** 선택 — 최종 주소는 검증 후 연결합니다.
3. **Import Git repository → GitHub 연결 → `GosuTaro` 저장소 → Branch: `hostinger`**.
4. 설정값:
   - Framework preset: **Express**
   - Node.js version: **22**
   - Build command: 없음(비움)
   - Entry file: **`server.js`**
   - Package manager: npm (자동)
5. **Environment variables** 에 아래 표 입력 후 Deploy.

### 환경변수 표 (값은 채팅/저장소에 올리지 말고 hPanel에만 입력)

| 이름 | 값 | 필수 |
|---|---|---|
| `DB_NAME` / `DB_USER` / `DB_PASSWORD` | 단계 A에서 만든 값 | ✅ |
| `DB_HOST` | 단계 A에서 메모한 호스트 (기본 `localhost`) | ✅(다르면) |
| `GEMINI_API_KEY` | Google AI Studio에서 발급한 키 | ✅ (AI 해석) |
| `NODE_ENV` | `production` | 권장 |
| `GOOGLE_CLIENT_ID` | 구글 로그인용 | 구글 로그인 쓸 때 |
| `NAVER_CLIENT_ID` / `NAVER_CLIENT_SECRET` | 네이버 로그인용 | 네이버 로그인 쓸 때 |
| `TOSS_SECRET_KEY` | 토스 시크릿 키 | 결제 쓸 때 |
| `TRUST_PROXY_HOPS` | 기본 1. 로그인 제한이 이상하게 걸리면 조정 | 선택 |

> `SUPABASE_*` 변수는 더 이상 쓰지 않습니다.

## 단계 C. 임시 도메인에서 검증

임시 주소(`https://….hostingersite.com`)에서:

1. `/health` → `{"ok":true}` 가 보이는지.
2. **게스트로 시작 → 질문 → 카드 → "AI 해석 받기"** → "기본 해석" 문구 없이 AI 해석이 나오는지 (`GEMINI_API_KEY` 확인).
3. **이메일 회원가입 → 로그아웃 → 시크릿 창에서 같은 이메일로 로그인** → 일지/스트릭이 그대로 보이는지 (DB 확인).
4. phpMyAdmin에서 `users`, `journal_entries`, `progress` 에 행이 생겼는지, `users.password_hash`가 긴 해시 문자열(평문 아님)인지 확인.
5. 틀린 비밀번호 / 없는 이메일 → 각각 안내 메시지가 뜨는지.
6. 아래 주소들이 **404**인지 (외부에서 소스/설정이 보이면 안 됨):
   `/server.js`, `/package.json`, `/netlify/functions/auth-email.js`, `/db/schema.mariadb.sql`, `/.git/config`
7. 문제가 있으면 hPanel → 해당 앱 → **Runtime Logs** 확인. (`mysql`/`ECONNREFUSED` → DB 값·호스트, `403` → 재배포로 .htaccess 재생성)

## 단계 D. 최종 도메인 연결 + 로그인·결제 콘솔 재등록

도메인이 바뀌므로 아래 **허용 주소를 새 주소로 추가**해야 소셜 로그인이 동작합니다 (이메일/게스트는 영향 없음).

| 서비스 | 등록할 값 |
|---|---|
| Kakao Developers | 앱 → 플랫폼 → Web 도메인에 `https://새도메인` 추가 |
| Naver Developers | Callback URL에 `https://새도메인/.netlify/functions/auth-naver-callback` 추가 |
| Google Cloud Console | OAuth 클라이언트 → 승인된 JavaScript 원본에 `https://새도메인` 추가 |
| AdSense | 사이트 목록에 새 도메인 추가 (`ads.txt`는 루트에서 자동 서빙) |
| TossPayments | 결제 후 돌아오는 주소는 현재 도메인을 자동 사용 — 별도 등록 불필요 |

연결 후 **HTTPS(SSL)** 가 적용되는지, 한 번 더 단계 C의 2~3번을 새 주소로 확인하세요.

## 단계 E. 컷오버 (옛 환경 정리)

1. 검증이 끝나면 `hostinger` 브랜치를 `main`에 병합 (Hostinger를 `main` 배포로 바꾸거나, `hostinger` 브랜치를 그대로 배포해도 됨).
2. **Netlify 사이트 중지/삭제** (이 코드는 Netlify에서 DB가 없어 동작하지 않음). 옛 주소는 새 주소로 안내.
3. Supabase는 이 앱 기준으로는 더 필요 없음: `gosu-apps`의 `taro` 스키마는 확인 후 정리, **service_role 키는 폐기**. (`boothform`, `meeting-interpreter`는 다른 서비스라 그대로)
4. 로컬에 있는 `db_cluster-*.backup.gz`, `*.storage.zip` 은 회원정보가 담길 수 있으니 **저장소에 올리지 말고**(이미 `.gitignore`에 등록) 안전한 곳에 보관하거나 필요 없으면 삭제.

## 데이터 이전이 필요할까?

- 옛 프로젝트 백업(`db_cluster-04-08-2026…`)은 타로 4개 테이블이 **전부 0행**이라 옮길 데이터가 없습니다.
- 11/7 이후 데이터는 공용 `gosu-apps` 프로젝트의 `taro` 스키마에 있을 수 있으나 현재 일시정지 상태입니다. **실제 가입자가 있을 때만** 복원해서 내보내야 합니다 (비밀번호 해시는 같은 scrypt 방식이라 그대로 옮길 수 있고, 세션은 다시 로그인하면 됩니다).

## 보안 체크리스트

적용됨(코드):
- DB 비밀번호/API 키는 환경변수에만. 브라우저는 DB에 직접 접속하지 않음.
- 정적 파일 **허용목록**(`index.html`, `assets/`, `ads.txt`)만 서빙 — 소스·설정·문서·백업·`.git`은 404 (`npm run smoke`로 확인).
- 비밀번호는 솔트 포함 scrypt 해시, 세션은 무작위 32바이트 토큰(90일, 로그아웃 시 서버에서 삭제).
- 로그인 시도 제한: IP당 분당 8회 + **계정당 15분에 8회**.
- 보안 헤더(nosniff, X-Frame-Options, Referrer-Policy, HSTS), 오류 응답에 내부 정보/스택 미노출.
- DB 쿼리는 전부 파라미터 바인딩(SQL 인젝션 방지).

직접 해야 함:
- 타로 전용 DB 사용자(권한 최소화), 강한 DB 비밀번호.
- 이 대화/채팅에 노출됐던 키(Supabase anon·service_role, 이전 Gemini 키)는 **폐기/재발급 상태 유지**.
- (한계) Content-Security-Policy는 광고·결제·소셜 로그인 외부 스크립트 때문에 아직 적용하지 않았습니다.

## 롤백

컷오버 전에는 `main`/Netlify가 그대로라 언제든 되돌릴 수 있습니다(단, Supabase 일시정지 중이라 회원 기능은 동작 안 함). 컷오버 후 문제가 생기면 Hostinger 앱 Runtime Logs로 원인을 확인하세요.

## 로컬 점검

```powershell
npm install
npm run smoke      # DB 없이 라우팅/보안 동작 점검 (35개 항목)
```
