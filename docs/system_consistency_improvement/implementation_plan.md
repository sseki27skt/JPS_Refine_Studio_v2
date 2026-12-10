# JPS Refine Studio v2.0 全体整合性改善 実装計画書

## 1. 目的と方針
旧 Streamlit 実装（`01_cleansing_studio`）から FastAPI + React SPA（`backend/` + `frontend/`）への移行過程で生じた、バックエンド↔フロントエンド↔コアモジュール間の契約不一致・実行時クラッシュ・データ整合性バグ・未接続機能・ドキュメント乖離を優先度順に解消する。

### 制約と原則
- **最小限の破壊**: 既存のコアなフィルタリング・SPARQL クエリ生成ロジック（NDC 判定、正規表現、N-gram ロジック等）は挙動を保ったまま、呼び出し契約と整合性のみを修復する。
- **スコープ遵守**: `02_search_viewer/` の既存ソースコード、`archive/`、`01_cleansing_studio/rules/` 配下のマスターデータは変更しない。
- **検証の徹底**: 変更ごとに `uv run` による構文チェック・テスト、およびフロントエンドの `npx tsc --noEmit` / `npm run build` を実施する。

---

## 2. フェーズ別実装計画

### Phase 1: 実行時クラッシュ・機能停止バグの修復（最優先）

#### 1-A. バックエンド (`backend/app/`)
1. **`fetch_service.py` のコア関数呼び出しシグネチャ修正**
   - `expand_query`: `expand_query_with_llm(theme_prompt=..., provider=..., api_base=..., api_key=..., model=...)` に合わせて呼び出しを修正（`existing_keywords` はプロンプト補足またはマージで安全に反映）。`openrouter` 選択時は `api_base="https://openrouter.ai/api/v1"` を補完。
   - `start_fetch_job`:
     - `generate_sparql_queries(expansion_result={...})` の辞書引数渡しに修正し、戻り値 `(pattern_name, query_func)` を展開して `fetch_uris_with_query_func(query_func, pattern_name=...)` を呼び出し、戻り値タプル `(uris, is_success)` から URI リストを正しく取り出す。
     - `build_metadata_for_uris(uri_list=uris, output_jsonl_path=..., batch_size=..., resume=..., progress_callback=..., status_file=..., manifest_file=...)` へ修正し、`should_stop` との連携および `acquisition_manifest.json` の生成・保存を行う。
     - `get_fetch_params` に `blacklist_rdf_types` の読み込みを追加。
   - `start_llm_job`:
     - `_cb(*args, **kwargs)` と可変長引数対応にして Stage 1 / Stage 2 の5引数コールバックを安全に受け取る。
     - `provider == "openrouter"` 時に `api_base` がローカルデフォルトのままなら `https://openrouter.ai/api/v1` を自動補完。
2. **`job_manager.py` のスレッドセーフ SSE 配信 & ジョブ状態永続化修正**
   - `subscribe` 時に稼働中の `asyncio.get_running_loop()` をキューと組で保持し、ワーカースレッドからの `update_progress` では `loop.call_soon_threadsafe(q.put_nowait, data_json)` で安全に通知する。
   - `threading.RLock` を導入し、スレッド間で `_jobs` / `_subscribers` / `_stop_requested` を安全に保護。
   - ジョブ永続化ファイルをジョブ種別ごとに分離するか、少なくとも `sparql_fetch` 以外が `fetch_job_status.json` を上書きしないように整理（汎用 `job_status_{job_type}.json` に保存し、`sparql_fetch` のみ互換のため `fetch_job_status.json` にも反映）。
3. **`record_service.py` / `duckdb_manager.py` の契約修正**
   - `record_service.get_review_metrics`: `m.get("pass_cnt", m.get("passed_cnt", 0))` でキー不一致を解消。
   - `duckdb_manager.get_type_stats`: `type_uri`（`full_uri` と同値）・`pct`・`sample_titles` も付与し、既存キーとの後方互換を維持しつつフロントエンド型と完全一致させる。
   - `duckdb_manager.query_records`: `filter_status="未処理"` を判定保留（GREY）として受理可能にする。

#### 1-B. フロントエンド (`frontend/src/`)
1. **SSE 進捗監視 (`App.tsx`, `useJobStatus.ts`, 各 View)**
   - `App.tsx` で `activeJobId` を管理し、ワークスペース切替・リロード時に `api.getJobs(activeWsId)` / `getDashboardStats` から実行中ジョブを自動復元して `useJobStatus(activeJobId, ...)` へ渡す。
   - `FetchView`, `TypeFilterView`, `AboutFilterView`, `NgramFilterView`, `LlmFilterView` から `onJobStarted(jobId)` で起動したジョブ ID を `App.tsx` へ通知。
   - `useJobStatus.ts` の stale closure バグを `latestJobRef` で解消し、完了時にコールバックが確実に発火するように修正。
2. **`TypeFilterView.tsx` のクラッシュ解消**
   - `item.type_uri || item.full_uri || item.short_label` で安全にキー・識別子を扱う（空URIの「未定義 / 種別なし」も安全にチェック可能に）。
3. **`AboutFilterView.tsx` / `NgramFilterView.tsx` のルール値・カテゴリ・影響確認修正**
   - ルール値をバックエンド仕様どおり `'NG'` / `'OK'` に統一（既存 `'除外'` があれば読み取り時互換吸収し、保存時は `'NG'`）。UI から OK（明示採択）も切替可能にする。
   - `AboutFilterView.tsx` のクラスタ分類をバックエンド実カテゴリ（`ndc_tree`, `ndlsh_topic`, `ndlna_person`, `general`）に一致させる。
   - `AboutFilterView.tsx` の影響確認ドロワーへはクラスタ見出しではなく実キーワード（単一キーワードまたは代表語）を渡し、各キーワード個別のトグル・影響確認も可能にする。
   - `NgramFilterView.tsx` のアコーディオン開閉 (`isExpanded`) を正しく機能させ、絵文字（💡）を除去。
4. **`LlmFilterView.tsx` の Stage 1 / Stage 2 選択・OpenRouter / Gemini / Local 対応**
   - `stage2` をハードコードせず「Stage 1: 初回セマンティック判定（デフォルト `false`）」と「Stage 2: 判定不能(null)の再推論（`true`）」を選択可能にする。
   - プロバイダに `gemini` / `openrouter` / `local` を揃え、プロバイダ切替時に適切なデフォルトモデルと `api_base` をセット。
   - ワークスペースの保存済み `FetchParams.domain_definition` を自動読み込み。
5. **`ReviewView.tsx` の表示・リンク・フィルタ修正**
   - テーブルの判定状態表示に `r.cur_status` を使用し、楽観的更新時も `cur_status` と `is_override`（`decision !== null && decision !== r.status`）を正確に更新。
   - 外部リンク生成を URI 判定付きヘルパーに統一（`http` 始まりならそのまま、それ以外なら `https://jpsearch.go.jp/item/${id}`）。
   - `null_cnt` のカード表記を実態に合わせて「LLM判定不能 (null)」へ修正。

---

### Phase 2: データ整合性改善 ＆ 欠落機能の接続

#### 2-A. DuckDB・ルール・スナップショット整合性
1. **`duckdb_manager.py` の整備**
   - 二重定義メソッド（`get_active_record_count`, `get_about_keyword_counts`, `get_records_by_about_keyword`）を統合し、バインド変数を使った安全な単一定義に整理。
   - `apply_type_filter_fast([])` 時に全件の `type_status = 'PASS'`, `type_reason = NULL` および `drop_stage = 'TYPE'` 由来の除外状態を正しくクリアできるように修正。`rule_service.start_apply_rules_job` でも `ng_types` が空でも必ず実行。
   - `set_human_decision(item_id, None)` 時に `human_decision = NULL` とし、`adopted_stage`/`drop_stage` の `'HUMAN'` や `primary_reason` を自動判定由来へ戻すよう修正。
   - `extract_ngrams` が前段除外（`type_status != 'NG'` 等）を反映するオプションを持つように修正。
   - `query_impact_records` の About 照合を `match_about_keyword` 相当（NDC前方一致等）に近づけ、`rule_action == "OK"` 時は衝突警告を過剰表示しないよう改善。
   - `apply_rules_fast` 実行時、ルールで確定せず `GREY` に戻ったレコードの古い `llm_status`/`llm_evaluated` の整合性を維持（ルールで `OK`/`NG` に決まった場合のみ明示更新、あるいは `llm_evaluated` 済みレコードは `final_decision` 上書き時に矛盾が残らないよう整理）。
   - `backend/app/modules/duckdb_manager.py` から不要な `streamlit` 依存を除去。
2. **`rule_service.py` の `unassigned` クラスタ返却**
   - `get_about_clusters` で分類漏れしていた通常キーワード群（`unassigned` および単一 `prefix_items`）を「一般主題キーワード」クラスタとして返却。
3. **`workspace_manager.py` の整合性修正**
   - `save_snapshot` の集計条件を `'合格'` / `'除外'` に修正（旧 `'ADOPT'` / `'DISCARD'` 互換も `IN` で維持）。
   - `get_workspace()` でも `has_raw_metadata` / `has_duckdb` を算出。
   - `export_package` / `import_package` 内の相対インポート修正。
   - `clone_from`, `snapshot_id` のサニタイズ追加。
4. **`record_service.py` のパフォーマンス改善**
   - `update_decision` の1クリック毎の全件 JSONL 書き出しを廃止し、DuckDB を Single Source of Truth として即時更新（JSONL 同期は Step 5 エクスポートまたは明示エンドポイントで実行）。

#### 2-B. FetchView 連携 & Step 5 監査出力 API/UI 実装
1. **`FetchView.tsx` の永続化・プリセット・NDCセレクタ接続**
   - ワークスペース変更時に `api.getFetchParams(wsId)` でパラメータを復元し、保存ボタン・プリセット読込/保存/削除・`NdcSelector`・`resume` トグル・`desc_regex`・プロバイダ/APIキー設定を接続。
2. **Step 5（Export & 学術監査パッケージ）の完全実装**
   - バックエンドに以下エンドポイントを追加（`records.py` / `workspaces.py`）:
     - `POST /api/workspaces/{ws_id}/export/bundle`: `human_verified_cleaned.jsonl`, `complete_audit_trail.csv`, `prisma_flow_summary.json`, `prisma_flow_report.md`, `exports/scores_data.json`（および任意で `02_search_viewer/scores_data.json` への反映フラグ）を一括生成。
     - `GET /api/workspaces/{ws_id}/export/prisma`: PRISMA フロー統計と Markdown レポートを取得。
     - `GET /api/workspaces/{ws_id}/export/download/{artifact}`: 生成済み成果物（CSV / JSONL / JSON / MD / ZIP）をブラウザから直接ダウンロード。
   - `ExportView.tsx` の誤ったファイルパス表示を修正し、PRISMA サマリー表示・一括生成・各成果物ダウンロード UI を整備。
   - `App.tsx` クローンモーダルの説明文を実態（ルール設定の複製）に合わせて修正。

---

### Phase 3: アーキテクチャ整理・テスト・ドキュメント・UI統一

1. **デフォルトルールの脱 `01_cleansing_studio` 依存**
   - `backend/app/data/default_rules/` へ初期ルールテンプレートを配置し、`config.py` / `workspace_manager.py` が `01_cleansing_studio/rules` に直接依存しないようフォールバック付きで切り替え（`01_cleansing_studio/rules` は無変更）。
2. **セキュリティ・設定・依存関係の整理**
   - `backend/app/main.py` の CORS 設定を `allow_credentials=False` または明示的ローカルオリジン許可へ整理。
   - `requirements.txt` の不正パッケージ名 `httpx2` を確認・修正。
   - デフォルトモデル名を実在・統一された設定へ整理。
   - `preset_id` 等のパスサニタイズ追加。
3. **E2E テストスイートの刷新 (`backend/test_e2e_pipeline.py`)**
   - 特定のローカルワークスペース（`score4gagaku`）に依存せず、一時ワークスペースを自動作成→テスト→クリーンアップする自己完結型テストへ刷新。今回修正した全契約（シグネチャ、Type/About/N-gram ルール適用・解除、査読メトリクス `passed_cnt`、手動判定＆リセット、スナップショット、Step 5 一括出力・ダウンロード）を網羅検証。
4. **ドキュメント・UI 統一**
   - `README.md` の重複した旧 v1 記述を整理し、存在しない `backend/requirements.txt` を `requirements.txt` に修正。
   - `GEMINI.md` の構成・起動コマンド記述を v2 アーキテクチャに合わせて最新化。
   - `tailwind.config.js` に未定義ユーティリティ（`text-2xs` 等）または標準クラス置換を適用し、プライマリカラーをディープネイビー / スレートブルー系に統一。

---

## 3. 変更対象ファイル一覧（予定）

### Backend
- `backend/app/config.py`
- `backend/app/main.py`
- `backend/app/services/fetch_service.py`
- `backend/app/services/job_manager.py`
- `backend/app/services/record_service.py`
- `backend/app/services/rule_service.py`
- `backend/app/services/workspace_service.py`
- `backend/app/api/records.py`
- `backend/app/api/workspaces.py`
- `backend/app/api/fetch.py`
- `backend/app/schemas/fetch.py`
- `backend/app/schemas/record.py`
- `backend/app/modules/duckdb_manager.py`
- `backend/app/modules/workspace_manager.py`
- `backend/app/modules/llm_classifier.py`（プロバイダ OpenRouter 補完等、最小限）
- `backend/test_e2e_pipeline.py`

### Frontend
- `frontend/tailwind.config.js`
- `frontend/src/App.tsx`
- `frontend/src/api/client.ts`
- `frontend/src/types/api.ts`
- `frontend/src/hooks/useJobStatus.ts`
- `frontend/src/components/Sidebar.tsx`
- `frontend/src/components/RuleImpactDrawer.tsx`
- `frontend/src/views/FetchView.tsx`
- `frontend/src/views/TypeFilterView.tsx`
- `frontend/src/views/AboutFilterView.tsx`
- `frontend/src/views/NgramFilterView.tsx`
- `frontend/src/views/LlmFilterView.tsx`
- `frontend/src/views/ReviewView.tsx`
- `frontend/src/views/ExportView.tsx`

### Root / Docs
- `requirements.txt`
- `README.md`
- `GEMINI.md`
- `docs/system_consistency_improvement/{implementation_plan.md,task.md,walkthrough.md}`
