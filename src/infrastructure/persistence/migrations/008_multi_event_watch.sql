-- 008_multi_event_watch.sql — allow multiple active event watches per
-- TelegramUser (at most one per user + event provider + event ID),
-- preserving all existing user_event_watches rows cleanly.

ALTER TABLE user_event_watches RENAME TO user_event_watches_v6;

CREATE TABLE user_event_watches (
  revision                 TEXT    PRIMARY KEY,
  telegram_id              INTEGER NOT NULL,
  event_id                 TEXT    NOT NULL,
  event_id_kind            TEXT    NOT NULL CHECK (event_id_kind IN ('number', 'riot')),
  event_name               TEXT    NOT NULL,
  event_username           TEXT    NOT NULL,
  registration_id          TEXT,
  registration_id_kind     TEXT    CHECK (registration_id_kind IN ('number', 'string')),
  has_observed_pairing     INTEGER NOT NULL DEFAULT 0,
  last_seen_round          INTEGER,
  last_seen_round_id       TEXT,
  last_seen_round_id_kind  TEXT    CHECK (last_seen_round_id_kind IN ('number', 'string')),
  last_seen_table          INTEGER,
  last_seen_opponent       TEXT,
  last_seen_result         TEXT,
  created_at               TEXT    NOT NULL,
  updated_at               TEXT    NOT NULL,
  last_checked_at          TEXT,
  consecutive_failures     INTEGER NOT NULL DEFAULT 0,
  consecutive_missing      INTEGER NOT NULL DEFAULT 0,
  UNIQUE (telegram_id, event_id_kind, event_id)
);

INSERT INTO user_event_watches (
  revision,
  telegram_id,
  event_id,
  event_id_kind,
  event_name,
  event_username,
  registration_id,
  registration_id_kind,
  has_observed_pairing,
  last_seen_round,
  last_seen_round_id,
  last_seen_round_id_kind,
  last_seen_table,
  last_seen_opponent,
  last_seen_result,
  created_at,
  updated_at,
  last_checked_at,
  consecutive_failures,
  consecutive_missing
)
SELECT
  CASE WHEN revision = '' THEN lower(hex(randomblob(16))) ELSE revision END,
  telegram_id,
  event_id,
  event_id_kind,
  event_name,
  event_username,
  registration_id,
  registration_id_kind,
  has_observed_pairing,
  last_seen_round,
  last_seen_round_id,
  last_seen_round_id_kind,
  last_seen_table,
  last_seen_opponent,
  last_seen_result,
  created_at,
  updated_at,
  last_checked_at,
  consecutive_failures,
  consecutive_missing
FROM user_event_watches_v6;

DROP TABLE user_event_watches_v6;

CREATE INDEX idx_user_event_watches_event_id
  ON user_event_watches (event_id_kind, event_id);

CREATE INDEX idx_user_event_watches_telegram_id
  ON user_event_watches (telegram_id);
