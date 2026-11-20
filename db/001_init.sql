-- QuantDev Isolated PostgreSQL Schema (ADR-001)
-- Covers: QuantGit (GitHub CODE + HF MODEL/DATASET LFS), OpenHands Verification Receipts, QuantStore Marketplace
CREATE SCHEMA IF NOT EXISTS quant_dev;

CREATE TABLE IF NOT EXISTS quant_dev.repositories (
  repo_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('CODE', 'MODEL', 'DATASET', 'SPACE')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  description TEXT NOT NULL DEFAULT '',
  default_branch TEXT NOT NULL DEFAULT 'main',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner, name)
);

CREATE TABLE IF NOT EXISTS quant_dev.lfs_objects (
  repo_id TEXT NOT NULL REFERENCES quant_dev.repositories(repo_id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  oid TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  uploaded_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (repo_id, filename)
);

CREATE TABLE IF NOT EXISTS quant_dev.store_listings (
  listing_id TEXT PRIMARY KEY,
  publisher_id TEXT NOT NULL,
  app_type TEXT NOT NULL,
  spdx_license TEXT NOT NULL,
  price_minor BIGINT NOT NULL DEFAULT 0,
  creator_share_bps SMALLINT NOT NULL DEFAULT 8500,
  status TEXT NOT NULL DEFAULT 'PUBLISHED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
