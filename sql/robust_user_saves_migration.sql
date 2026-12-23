-- =============================================================================
-- けんちこワールド：ユーザーセーブデータ堅牢化マイグレーション SQL
-- =============================================================================
-- 【目的】
-- 1. api.user_saves に楽観的ロック用 revision カラムを追加
-- 2. 追記専用（Append-Only）の履歴テーブル api.user_save_history を作成
-- 3. UPDATE / DELETE 実行前に必ず変更前データを自動退避する DB トリガーを設定
--    （game_client からは履歴の削除・改ざん不可）
-- 4. 進行度の破壊的後退や競合上書きをサーバー側で拒否する安全保存 RPC
--    api.save_user_progress() を作成
--
-- 【適用方法】
-- Synology PostgreSQL の管理ツール（Adminer / psql）で本SQLをそのまま実行してください。
-- べき等（IF NOT EXISTS / CREATE OR REPLACE）のため、再実行しても安全です。
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. api.user_saves に revision カラム（楽観的ロック用）を追加
-- -----------------------------------------------------------------------------
ALTER TABLE api.user_saves
  ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1;

-- -----------------------------------------------------------------------------
-- 2. ヘルパー関数（発見済みにゃんこ数・JSON配列長の安全集計）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.count_discovered_nyans(p_nyan_progress JSONB)
RETURNS INTEGER
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT COALESCE(
    (
      SELECT COUNT(*)::INTEGER
      FROM jsonb_each(COALESCE(p_nyan_progress, '{}'::jsonb)) AS kv(k, v)
      WHERE jsonb_typeof(kv.v) = 'object'
        AND (
          (kv.v->>'discovered') = 'true'
          OR COALESCE(kv.v->>'discoveryDate', '') <> ''
        )
    ),
    0
  );
$$;

CREATE OR REPLACE FUNCTION api.count_jsonb_array(p_arr JSONB)
RETURNS INTEGER
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_arr IS NOT NULL AND jsonb_typeof(p_arr) = 'array'
    THEN jsonb_array_length(p_arr)
    ELSE 0
  END;
$$;

-- -----------------------------------------------------------------------------
-- 3. 追記専用（Append-Only）履歴テーブル api.user_save_history
--    本体レコードが上書き・削除されても、過去状態が別テーブルに確実に残る
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS api.user_save_history (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1,
  operation TEXT NOT NULL, -- 'INITIAL_CREATE' | 'BEFORE_UPDATE' | 'BEFORE_DELETE' | 'BEFORE_RESET' | 'MANUAL_SNAPSHOT'
  reason TEXT,
  discovered_count INTEGER NOT NULL DEFAULT 0,
  diary_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER,
  stats JSONB,
  inventory JSONB,
  rewards JSONB,
  nyan_progress JSONB,
  diary JSONB,
  raw_save JSONB,
  original_updated_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_save_history_user_archived
  ON api.user_save_history (user_id, archived_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_save_history_user_revision
  ON api.user_save_history (user_id, revision DESC);

-- -----------------------------------------------------------------------------
-- 4. 自動退避トリガー関数（UPDATE / DELETE 前に旧レコードを自動保存）
--    - 削除時・進行度減少時・主要データ変更時は無条件で退避
--    - 変化がない定時保存でも最低10分ごとに1件退避し、肥大化を防止
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.trg_archive_user_save_before_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = api, pg_catalog
AS $$
DECLARE
  v_old_discovered INTEGER;
  v_new_discovered INTEGER;
  v_old_diary INTEGER;
  v_new_diary INTEGER;
  v_old_lifetime NUMERIC;
  v_new_lifetime NUMERIC;
  v_should_archive BOOLEAN := FALSE;
  v_reason TEXT := NULL;
  v_compact_raw JSONB;
BEGIN
  IF current_setting('app.skip_history_trigger', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  -- raw_save 内の旧 snapshots 配列は入れ子肥大化を避けるため履歴行から除外
  v_compact_raw := COALESCE(OLD.raw_save, '{}'::jsonb) - 'snapshots';
  v_old_discovered := api.count_discovered_nyans(OLD.nyan_progress);
  v_old_diary := api.count_jsonb_array(OLD.diary);

  IF TG_OP = 'DELETE' THEN
    INSERT INTO api.user_save_history (
      user_id, revision, operation, reason,
      discovered_count, diary_count, version,
      stats, inventory, rewards, nyan_progress, diary, raw_save,
      original_updated_at
    ) VALUES (
      OLD.user_id, COALESCE(OLD.revision, 1), 'BEFORE_DELETE', 'レコード削除前の自動退避',
      v_old_discovered, v_old_diary, OLD.version,
      OLD.stats, OLD.inventory, OLD.rewards, OLD.nyan_progress, OLD.diary, v_compact_raw,
      OLD.updated_at
    );
    RETURN OLD;
  END IF;

  -- UPDATE の場合
  v_new_discovered := api.count_discovered_nyans(NEW.nyan_progress);
  v_new_diary := api.count_jsonb_array(NEW.diary);
  v_old_lifetime := COALESCE((OLD.rewards->>'lifetimePoints')::NUMERIC, 0);
  v_new_lifetime := COALESCE((NEW.rewards->>'lifetimePoints')::NUMERIC, 0);

  IF v_new_discovered < v_old_discovered
     OR v_new_diary < LEAST(v_old_diary, 50)
     OR v_new_lifetime < v_old_lifetime THEN
    v_should_archive := TRUE;
    v_reason := '進行度減少を検知したため変更前を緊急退避';
  ELSIF v_new_discovered <> v_old_discovered
     OR v_new_diary <> v_old_diary
     OR COALESCE(OLD.rewards->'tickets', '[]'::jsonb) IS DISTINCT FROM COALESCE(NEW.rewards->'tickets', '[]'::jsonb)
     OR COALESCE(OLD.rewards->'readStoryIds', '[]'::jsonb) IS DISTINCT FROM COALESCE(NEW.rewards->'readStoryIds', '[]'::jsonb) THEN
    v_should_archive := TRUE;
    v_reason := '進行度変更前の自動退避';
  ELSIF NOT EXISTS (
    SELECT 1
    FROM api.user_save_history h
    WHERE h.user_id = OLD.user_id
      AND h.archived_at > NOW() - INTERVAL '10 minutes'
  ) THEN
    v_should_archive := TRUE;
    v_reason := '定期自動退避';
  END IF;

  IF v_should_archive THEN
    INSERT INTO api.user_save_history (
      user_id, revision, operation, reason,
      discovered_count, diary_count, version,
      stats, inventory, rewards, nyan_progress, diary, raw_save,
      original_updated_at
    ) VALUES (
      OLD.user_id, COALESCE(OLD.revision, 1), 'BEFORE_UPDATE', v_reason,
      v_old_discovered, v_old_diary, OLD.version,
      OLD.stats, OLD.inventory, OLD.rewards, OLD.nyan_progress, OLD.diary, v_compact_raw,
      OLD.updated_at
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_saves_archive_before_change ON api.user_saves;
CREATE TRIGGER trg_user_saves_archive_before_change
  BEFORE UPDATE OR DELETE ON api.user_saves
  FOR EACH ROW
  EXECUTE FUNCTION api.trg_archive_user_save_before_change();

-- -----------------------------------------------------------------------------
-- 5. 安全保存 RPC: api.save_user_progress(...)
--    PostgREST から POST /rpc/save_user_progress で呼び出される
--    - 行ロック（FOR UPDATE）で同時書き込み競合を直列化
--    - revision 不一致時は上書きせず 'conflict' と最新サーバー行を返却
--    - 進行度の破壊的減少時は上書きせず 'regression_blocked' と最新サーバー行を返却
--    - raw_save.snapshots が空/欠落している場合はサーバー既存の snapshots を保護
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.save_user_progress(
  p_user_id TEXT,
  p_expected_revision BIGINT DEFAULT NULL,
  p_force_reset BOOLEAN DEFAULT FALSE,
  p_version INTEGER DEFAULT 1,
  p_stats JSONB DEFAULT '{}'::jsonb,
  p_inventory JSONB DEFAULT '[]'::jsonb,
  p_rewards JSONB DEFAULT '{}'::jsonb,
  p_nyan_progress JSONB DEFAULT '{}'::jsonb,
  p_diary JSONB DEFAULT '[]'::jsonb,
  p_raw_save JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = api, pg_catalog
AS $$
DECLARE
  v_clean_id TEXT;
  v_old api.user_saves%ROWTYPE;
  v_new_rev BIGINT;
  v_now TIMESTAMPTZ := NOW();
  v_old_discovered INTEGER;
  v_new_discovered INTEGER;
  v_old_diary INTEGER;
  v_new_diary INTEGER;
  v_old_lifetime NUMERIC;
  v_new_lifetime NUMERIC;
  v_old_tickets INTEGER;
  v_new_tickets INTEGER;
  v_merged_raw_save JSONB;
  v_incoming_snaps JSONB;
  v_existing_snaps JSONB;
BEGIN
  v_clean_id := lower(btrim(COALESCE(p_user_id, '')));
  IF v_clean_id = '' THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'reason', 'Invalid user_id'
    );
  END IF;

  -- 行ロックを取得して競合を直列化
  SELECT * INTO v_old
  FROM api.user_saves
  WHERE user_id = v_clean_id
  FOR UPDATE;

  -- 新規ユーザー作成
  IF NOT FOUND THEN
    v_new_rev := 1;
    INSERT INTO api.user_saves (
      user_id, version, revision, updated_at,
      stats, inventory, rewards, nyan_progress, diary, raw_save
    ) VALUES (
      v_clean_id,
      COALESCE(p_version, 1),
      v_new_rev,
      v_now,
      COALESCE(p_stats, '{}'::jsonb),
      COALESCE(p_inventory, '[]'::jsonb),
      COALESCE(p_rewards, '{}'::jsonb),
      COALESCE(p_nyan_progress, '{}'::jsonb),
      COALESCE(p_diary, '[]'::jsonb),
      COALESCE(p_raw_save, '{}'::jsonb)
    );

    INSERT INTO api.user_save_history (
      user_id, revision, operation, reason,
      discovered_count, diary_count, version,
      stats, inventory, rewards, nyan_progress, diary, raw_save,
      original_updated_at
    ) VALUES (
      v_clean_id, v_new_rev, 'INITIAL_CREATE', '新規レコード作成',
      api.count_discovered_nyans(p_nyan_progress),
      api.count_jsonb_array(p_diary),
      COALESCE(p_version, 1),
      COALESCE(p_stats, '{}'::jsonb),
      COALESCE(p_inventory, '[]'::jsonb),
      COALESCE(p_rewards, '{}'::jsonb),
      COALESCE(p_nyan_progress, '{}'::jsonb),
      COALESCE(p_diary, '[]'::jsonb),
      COALESCE(p_raw_save, '{}'::jsonb) - 'snapshots',
      v_now
    );

    RETURN jsonb_build_object(
      'status', 'created',
      'revision', v_new_rev,
      'updated_at', v_now
    );
  END IF;

  -- 明示的な初期化リセット（事前に必ず BEFORE_RESET 履歴へ退避）
  IF p_force_reset IS TRUE THEN
    INSERT INTO api.user_save_history (
      user_id, revision, operation, reason,
      discovered_count, diary_count, version,
      stats, inventory, rewards, nyan_progress, diary, raw_save,
      original_updated_at
    ) VALUES (
      v_old.user_id,
      COALESCE(v_old.revision, 1),
      'BEFORE_RESET',
      '明示的なユーザーデータ初期化前の退避',
      api.count_discovered_nyans(v_old.nyan_progress),
      api.count_jsonb_array(v_old.diary),
      v_old.version,
      v_old.stats, v_old.inventory, v_old.rewards, v_old.nyan_progress, v_old.diary,
      COALESCE(v_old.raw_save, '{}'::jsonb) - 'snapshots',
      v_old.updated_at
    );

    PERFORM set_config('app.skip_history_trigger', 'on', true);
    v_new_rev := COALESCE(v_old.revision, 1) + 1;

    UPDATE api.user_saves
    SET
      version = COALESCE(p_version, 1),
      revision = v_new_rev,
      updated_at = v_now,
      stats = COALESCE(p_stats, '{}'::jsonb),
      inventory = COALESCE(p_inventory, '[]'::jsonb),
      rewards = COALESCE(p_rewards, '{}'::jsonb),
      nyan_progress = COALESCE(p_nyan_progress, '{}'::jsonb),
      diary = COALESCE(p_diary, '[]'::jsonb),
      raw_save = COALESCE(p_raw_save, '{}'::jsonb)
    WHERE user_id = v_clean_id;

    RETURN jsonb_build_object(
      'status', 'reset',
      'revision', v_new_rev,
      'updated_at', v_now
    );
  END IF;

  -- 楽観的ロック検査（別端末・別タブが先に更新していた場合は上書きせず競合返却）
  IF p_expected_revision IS NOT NULL AND COALESCE(v_old.revision, 1) <> p_expected_revision THEN
    RETURN jsonb_build_object(
      'status', 'conflict',
      'revision', COALESCE(v_old.revision, 1),
      'reason', format('Revision mismatch: expected %s, server has %s', p_expected_revision, COALESCE(v_old.revision, 1)),
      'server_record', to_jsonb(v_old)
    );
  END IF;

  -- 破壊的後退ガード（通常保存で進行度が減る書き込みをサーバー側で強制拒否）
  v_old_discovered := api.count_discovered_nyans(v_old.nyan_progress);
  v_new_discovered := api.count_discovered_nyans(p_nyan_progress);
  v_old_diary := api.count_jsonb_array(v_old.diary);
  v_new_diary := api.count_jsonb_array(p_diary);
  v_old_lifetime := COALESCE((v_old.rewards->>'lifetimePoints')::NUMERIC, 0);
  v_new_lifetime := COALESCE((p_rewards->>'lifetimePoints')::NUMERIC, 0);
  v_old_tickets := api.count_jsonb_array(v_old.rewards->'tickets');
  v_new_tickets := api.count_jsonb_array(p_rewards->'tickets');

  IF v_new_discovered < v_old_discovered THEN
    RETURN jsonb_build_object(
      'status', 'regression_blocked',
      'revision', COALESCE(v_old.revision, 1),
      'reason', format('発見にゃんこ数の減少をブロックしました (%s -> %s)', v_old_discovered, v_new_discovered),
      'server_record', to_jsonb(v_old)
    );
  END IF;

  IF v_new_diary + 2 < LEAST(v_old_diary, 50) THEN
    RETURN jsonb_build_object(
      'status', 'regression_blocked',
      'revision', COALESCE(v_old.revision, 1),
      'reason', format('絵日記件数の急減をブロックしました (%s -> %s)', v_old_diary, v_new_diary),
      'server_record', to_jsonb(v_old)
    );
  END IF;

  IF v_new_lifetime < v_old_lifetime THEN
    RETURN jsonb_build_object(
      'status', 'regression_blocked',
      'revision', COALESCE(v_old.revision, 1),
      'reason', format('累計ポイントの減少をブロックしました (%s -> %s)', v_old_lifetime, v_new_lifetime),
      'server_record', to_jsonb(v_old)
    );
  END IF;

  IF v_new_tickets < v_old_tickets THEN
    RETURN jsonb_build_object(
      'status', 'regression_blocked',
      'revision', COALESCE(v_old.revision, 1),
      'reason', format('チケット履歴数の減少をブロックしました (%s -> %s)', v_old_tickets, v_new_tickets),
      'server_record', to_jsonb(v_old)
    );
  END IF;

  -- raw_save.snapshots の保護（別ブラウザからの空保存で既存スナップショットを消さない）
  v_merged_raw_save := COALESCE(p_raw_save, '{}'::jsonb);
  v_incoming_snaps := v_merged_raw_save->'snapshots';
  v_existing_snaps := COALESCE(v_old.raw_save, '{}'::jsonb)->'snapshots';

  IF (v_incoming_snaps IS NULL OR jsonb_typeof(v_incoming_snaps) <> 'array' OR jsonb_array_length(v_incoming_snaps) = 0)
     AND v_existing_snaps IS NOT NULL
     AND jsonb_typeof(v_existing_snaps) = 'array'
     AND jsonb_array_length(v_existing_snaps) > 0 THEN
    v_merged_raw_save := jsonb_set(v_merged_raw_save, '{snapshots}', v_existing_snaps, true);
  END IF;

  v_new_rev := COALESCE(v_old.revision, 1) + 1;

  UPDATE api.user_saves
  SET
    version = COALESCE(p_version, v_old.version, 1),
    revision = v_new_rev,
    updated_at = v_now,
    stats = COALESCE(p_stats, '{}'::jsonb),
    inventory = COALESCE(p_inventory, '[]'::jsonb),
    rewards = COALESCE(p_rewards, '{}'::jsonb),
    nyan_progress = COALESCE(p_nyan_progress, '{}'::jsonb),
    diary = COALESCE(p_diary, '[]'::jsonb),
    raw_save = v_merged_raw_save
  WHERE user_id = v_clean_id;

  RETURN jsonb_build_object(
    'status', 'saved',
    'revision', v_new_rev,
    'updated_at', v_now
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. 手動スナップショットを履歴テーブルに記録する RPC（任意利用）
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.record_manual_user_snapshot(
  p_user_id TEXT,
  p_reason TEXT DEFAULT '手動スナップショット'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = api, pg_catalog
AS $$
DECLARE
  v_clean_id TEXT;
  v_cur api.user_saves%ROWTYPE;
  v_hist_id BIGINT;
BEGIN
  v_clean_id := lower(btrim(COALESCE(p_user_id, '')));
  IF v_clean_id = '' THEN
    RETURN jsonb_build_object('status', 'error', 'reason', 'Invalid user_id');
  END IF;

  SELECT * INTO v_cur FROM api.user_saves WHERE user_id = v_clean_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  INSERT INTO api.user_save_history (
    user_id, revision, operation, reason,
    discovered_count, diary_count, version,
    stats, inventory, rewards, nyan_progress, diary, raw_save,
    original_updated_at
  ) VALUES (
    v_cur.user_id,
    COALESCE(v_cur.revision, 1),
    'MANUAL_SNAPSHOT',
    COALESCE(NULLIF(btrim(p_reason), ''), '手動スナップショット'),
    api.count_discovered_nyans(v_cur.nyan_progress),
    api.count_jsonb_array(v_cur.diary),
    v_cur.version,
    v_cur.stats, v_cur.inventory, v_cur.rewards, v_cur.nyan_progress, v_cur.diary,
    COALESCE(v_cur.raw_save, '{}'::jsonb) - 'snapshots',
    v_cur.updated_at
  )
  RETURNING id INTO v_hist_id;

  RETURN jsonb_build_object('status', 'ok', 'history_id', v_hist_id);
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. 権限設定（最小権限の原則）
--    - 匿名ロール（PUBLIC）からは一切アクセス不可
--    - game_client は履歴テーブルを「読み取り専用」（削除・改ざん不可）
--    - game_client に安全保存 RPC の実行権限を付与
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE api.user_save_history FROM PUBLIC;
REVOKE ALL ON FUNCTION api.save_user_progress(TEXT, BIGINT, BOOLEAN, INTEGER, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION api.record_manual_user_snapshot(TEXT, TEXT) FROM PUBLIC;

GRANT SELECT ON TABLE api.user_save_history TO game_client;
GRANT EXECUTE ON FUNCTION api.save_user_progress(TEXT, BIGINT, BOOLEAN, INTEGER, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) TO game_client;
GRANT EXECUTE ON FUNCTION api.record_manual_user_snapshot(TEXT, TEXT) TO game_client;

-- PostgREST にスキーマ再読込を通知
NOTIFY pgrst, 'reload schema';

COMMIT;
