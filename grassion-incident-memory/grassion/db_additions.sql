-- ============================================================
-- GRASSION — INCIDENT MEMORY SYSTEM — DB ADDITIONS
-- Run this in Railway → your PostgreSQL service → Query tab
-- Safe to run multiple times (CREATE IF NOT EXISTS)
-- ============================================================

-- Team workspace (auto-created per user on first incident use)
CREATE TABLE IF NOT EXISTS workspaces (
  id            SERIAL PRIMARY KEY,
  owner_id      BIGINT REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  slug          TEXT UNIQUE,
  plan          TEXT DEFAULT 'free',
  created_at    TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS workspaces_owner_idx ON workspaces(owner_id);

-- Workspace members (owner + invited teammates)
CREATE TABLE IF NOT EXISTS workspace_members (
  id              SERIAL PRIMARY KEY,
  workspace_id    INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
  role            TEXT DEFAULT 'member', -- 'owner' | 'member'
  invited_email   TEXT,
  invite_token    TEXT UNIQUE,
  invite_accepted BOOLEAN DEFAULT FALSE,
  created_at      TIMESTAMP DEFAULT NOW(),
  UNIQUE(workspace_id, user_id)
);

-- Core incidents table
CREATE TABLE IF NOT EXISTS incidents (
  id                SERIAL PRIMARY KEY,
  workspace_id      INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  severity          TEXT DEFAULT 'P2',       -- P1 | P2 | P3
  service           TEXT,
  incident_date     TIMESTAMP DEFAULT NOW(),
  raw_text          TEXT,
  -- AI generated fields (stored as JSONB)
  summary           JSONB DEFAULT '[]',      -- array of bullet strings
  impact            JSONB DEFAULT '{}',      -- { description, duration, affected_users }
  root_cause        JSONB DEFAULT '{}',      -- { description, technical_details }
  fix               JSONB DEFAULT '{}',      -- { description, follow_up_actions[] }
  never_again_rules JSONB DEFAULT '[]',      -- array of 3 rule strings
  timeline          JSONB DEFAULT '[]',      -- array of { time, event }
  tags              TEXT[] DEFAULT '{}',
  status            TEXT DEFAULT 'open',     -- open | resolved
  ai_generated      BOOLEAN DEFAULT FALSE,
  created_at        TIMESTAMP DEFAULT NOW(),
  updated_at        TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS incidents_workspace_idx ON incidents(workspace_id);
CREATE INDEX IF NOT EXISTS incidents_service_idx   ON incidents(service);
CREATE INDEX IF NOT EXISTS incidents_severity_idx  ON incidents(severity);
CREATE INDEX IF NOT EXISTS incidents_date_idx      ON incidents(incident_date DESC);

-- Pull requests scored for risk by Risky Change Detector
CREATE TABLE IF NOT EXISTS pull_requests (
  id              SERIAL PRIMARY KEY,
  workspace_id    INTEGER,
  repo_full_name  TEXT,
  pr_number       INTEGER,
  pr_title        TEXT,
  pr_url          TEXT,
  author          TEXT,
  merged_at       TIMESTAMP,
  lines_added     INTEGER DEFAULT 0,
  lines_deleted   INTEGER DEFAULT 0,
  files_changed   INTEGER DEFAULT 0,
  reviews_count   INTEGER DEFAULT 0,
  risk_level      TEXT DEFAULT 'low',        -- low | medium | high
  risk_reasons    TEXT[] DEFAULT '{}',
  created_at      TIMESTAMP DEFAULT NOW(),
  UNIQUE(workspace_id, repo_full_name, pr_number)
);
CREATE INDEX IF NOT EXISTS pr_workspace_idx ON pull_requests(workspace_id);
CREATE INDEX IF NOT EXISTS pr_risk_idx      ON pull_requests(risk_level);

-- Links between incidents and pull requests
CREATE TABLE IF NOT EXISTS incident_prs (
  id           SERIAL PRIMARY KEY,
  incident_id  INTEGER REFERENCES incidents(id) ON DELETE CASCADE,
  pr_id        INTEGER REFERENCES pull_requests(id) ON DELETE SET NULL,
  pr_url       TEXT,   -- for manually pasted URLs (no PR record yet)
  pr_title     TEXT,
  author       TEXT,
  risk_level   TEXT,
  risk_reasons TEXT[] DEFAULT '{}',
  created_at   TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS incident_prs_incident_idx ON incident_prs(incident_id);

-- ── ADD onboarding_done column to users if missing ──
ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_done BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'user';
