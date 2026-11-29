-- GosuTaro — MariaDB 스키마 (Hostinger hPanel → 데이터베이스 → phpMyAdmin → 해당 DB 선택 → SQL 탭에 붙여넣고 실행)
--
-- 보안 메모
--  * hPanel에서 "타로 전용 DB + 전용 사용자"를 따로 만들고, 그 사용자 권한은 이 DB 하나로만 제한하세요.
--  * DB 비밀번호는 코드/저장소에 넣지 않고 Node.js 앱의 환경변수(DB_PASSWORD)에만 넣습니다.
--  * 비밀번호는 평문이 아니라 scrypt(솔트 포함) 해시로만 저장됩니다.
--
-- 여러 번 실행해도 안전합니다(IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS users (
  id               CHAR(36)     NOT NULL,
  provider         VARCHAR(20)  NOT NULL,              -- 'email' | 'kakao' | 'naver' | 'google'
  provider_user_id VARCHAR(255) NOT NULL,              -- 소셜: 플랫폼 고유ID / 이메일: 소문자 이메일
  name             VARCHAR(255) NULL,
  email            VARCHAR(255) NULL,
  sign             VARCHAR(40)  NULL,
  birth            VARCHAR(20)  NULL,
  password_hash    VARCHAR(255) NULL,                  -- provider='email' 일 때만
  password_salt    VARCHAR(64)  NULL,
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_provider_user (provider, provider_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token      CHAR(64) NOT NULL,                        -- 랜덤 32바이트 hex
  user_id    CHAR(36) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (token),
  KEY idx_sessions_user (user_id),
  KEY idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS journal_entries (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  user_id        CHAR(36)     NOT NULL,
  question       TEXT         NULL,
  spread_name    VARCHAR(80)  NULL,
  spread_icon    VARCHAR(10)  NULL,
  spread_pos     LONGTEXT     NULL,                    -- JSON 문자열
  cards          LONGTEXT     NULL,                    -- JSON 문자열
  interpretation TEXT         NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_journal_user_created (user_id, created_at),
  CONSTRAINT fk_journal_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS progress (
  user_id        CHAR(36)    NOT NULL,
  streak         INT         NOT NULL DEFAULT 1,
  total_readings INT         NOT NULL DEFAULT 0,
  today_read     TINYINT(1)  NOT NULL DEFAULT 0,
  today_date     VARCHAR(40) NULL,
  today_card_key VARCHAR(80) NULL,
  free_used      INT         NOT NULL DEFAULT 0,
  premium        TINYINT(1)  NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_progress_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ───── 뽑기판 (ppopgi) ─────
-- 주의: 이 파일은 세미콜론(문장 끝)으로 문장을 나눠 실행하므로 주석 안에 세미콜론을 쓰지 마세요.
CREATE TABLE IF NOT EXISTS pp_games (
  id         VARCHAR(24)  NOT NULL,
  created_at BIGINT       NOT NULL,
  doc        LONGTEXT     NOT NULL,
  picks      LONGTEXT     NOT NULL,
  status     VARCHAR(8)   NOT NULL DEFAULT 'open',
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_pp_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
