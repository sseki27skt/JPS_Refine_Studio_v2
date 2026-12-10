# グループ 1・2 残課題解消 実装計画書

## 1. 目的
V2 独立リポジトリにおける残課題（グループ 1：実運用信頼性・機能完結、グループ 2：UI 統一性・コード衛生）を一掃し、慎重なテスト設計によって境界条件・異常系まで検証済みの状態に仕上げる。

---

## 2. 実装項目と設計方針

### グループ 1：実運用の信頼性・機能完結

#### 1-1. ルール判定・影響プレビュー・N-gram の厳密一致
- **[duckdb_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/modules/duckdb_manager.py)**:
  - `query_impact_records(rule_type="about")`: DB のユニーク About 語彙に対して `rule_filter.match_about_keyword` を直接適用して一致語彙集合を求め、DuckDB の `list_has_any`（フォールバック `unnest`）で検索する。これにより NDC 前方一致（`76`→`768`一致、`976`不一致）や3文字以上部分一致など、`apply_rules_fast` と 100% 完全一致する。
  - `query_impact_records(rule_type="ngram")`: `contains(title, ?)` に統一し、`apply_rules_fast` の `re.escape` 部分一致（大文字小文字区別、ワイルドカード文字誤解釈なし）と完全一致させる。
  - `extract_ngrams`: 空白・記号・数字を除去連結（`sub('')`）するのではなく、区切りとして分割（`re.split`）した各セグメントから N-gram を抽出する。これにより抽出された全 N-gram が必ず生タイトルの部分文字列として存在し、ルール適用・影響確認で 0 件になる現象を防ぐ。
- **[rule_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/rule_service.py)**:
  - `get_about_clusters` の `prefetch_about_keywords_batch` 対象上限を 300 件から全取得分（最大 3000 件のうち未キャッシュ分のみバッチ解決、ローカルキャッシュ済みのものはネットワーク通信ゼロ）へ拡張。

#### 1-2. ジョブ状態の起動時復元 ＆ ダッシュボード例外ハンドリング
- **[job_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/job_manager.py)**:
  - 初期化時（および明示リロードメソッド `load_persisted_jobs()`）に `data/workspaces/*/data/job_status_*.json` を走査して履歴を復元。
  - サーバー再起動前に `PENDING` / `RUNNING` のままプロセスが終了していたジョブは、安全に `STOPPED`（`error_message="サーバー再起動により中断されました。必要に応じて再開してください。"`）へ遷移させ永続化更新する。
- **[workspace_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/workspace_service.py)**:
  - `get_dashboard_stats` の `except Exception: pass` を廃止し、`logger.warning(..., exc_info=True)` で原因を確実に記録する。

#### 1-3. 未接続 UI / API の穴埋め
- **ZIP パッケージのインポート API & UI**:
  - [workspace_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/workspace_service.py) / [workspaces.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/api/workspaces.py): `POST /api/workspaces/import`（`UploadFile` + 任意 `ws_id`, `name`）を実装。拡張子チェック（`.zip`）、ファイルサイズ上限チェック、一時ファイル経由の安全な `WorkspaceManager.import_package` 実行と後始末（`finally` で一時ファイル削除）を行う。
  - `requirements.txt`: `python-multipart>=0.0.9` を明示追記。
  - [client.ts](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/api/client.ts) / [WorkspaceView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/WorkspaceView.tsx): ZIP ファイル選択・任意 ID/表示名入力・アップロード復元 UI を追加。
- **Step 1 クエリ拡張の LLM プロバイダ・モデル・APIキー設定 UI**:
  - [FetchView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/FetchView.tsx): 折りたたみ式の「LLM 拡張詳細設定」（プロバイダ: Gemini / OpenRouter / Local、モデル名、API エンドポイント、API キー）を追加し、`api.expandQuery` へ正しく送信。

---

### グループ 2：UI 統一性・コード衛生

#### 2-1. カラーパレットの一括統一（`GEMINI.md` 規約準拠）
- プライマリカラーを `slate-900` / `blue-600`（ホバー `blue-700`、淡色ハイライト `blue-50` / `blue-100` / `blue-200`）へ統一し、全 14 コンポーネントの `sky-*` / `indigo-*` 混在を解消する。

#### 2-2. `ViewType` 内部 ID 統一 ＆ 未使用依存削除
- [Sidebar.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/components/Sidebar.tsx), [App.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/App.tsx), [DashboardView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/DashboardView.tsx):
  - `step2_type` → `step2a_type`
  - `step2a_about` → `step2b_about`
  - `step2b_ngram` → `step2c_ngram`
- [frontend/package.json](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/package.json):
  - 未使用の `@tanstack/react-table`, `@tanstack/react-virtual` を削除し `npm install`（lockfile 整合）＋ `npm run build` で検証。

---

## 3. テスト計画（慎重な検証）
既存の E2E テストに加え、以下のユニット・結合・異常系テストを `backend/test_e2e_pipeline.py` および新規 `backend/test_consistency_edge_cases.py` にて網羅検証する：
1. **About 影響プレビュー vs 実適用の完全一致テスト**:
   - NDC `'76'` が `'768.2'` に一致し、`'976'` には**一致しない**こと（プレビュー件数 === 実適用 NG 件数）。
   - 2文字語彙 `'雅楽'` が `'雅楽譜'` に誤部分一致しないこと（完全一致・階層区切り一致のみ）、3文字以上語彙は部分一致すること。
2. **N-gram 抽出 vs 影響プレビュー vs 実適用の完全一致テスト**:
   - 空白・括弧・数字を含むタイトル（例: `雅楽 (1820) 笛譜`）から「`雅楽笛`」のような存在しない結合 N-gram が生成されないこと。
   - 抽出されたすべての N-gram について、`query_impact_records` 件数 > 0 かつ `apply_rules_fast` 適用件数と完全一致すること。
   - 特殊記号（`%`, `_`, `(`, `[`）を含む N-gram でも SQL ワイルドカード誤爆・正規表現エラーが起きないこと。
3. **JobManager 再起動復元テスト**:
   - `RUNNING` 状態で永続化された JSON と `COMPLETED` 状態で永続化された JSON を読み込み、`RUNNING` → `STOPPED`（再起動中断メッセージ付き）へ安全回復し、`COMPLETED` はそのまま復元されること。
4. **ZIP パッケージ Export → Import 往復テスト & 異常系テスト**:
   - レシピ ZIP をダウンロード → `POST /api/workspaces/import` で別 ID へインポート → ルール・パラメータが完全復元されること。
   - 非 ZIP ファイルや不正 ZIP（`package_manifest.json` なし）アップロード時に 400 エラーが返ること。
   - ディレクトリトラバーサルを含む悪意ある ZIP エントリが展開されないこと。
5. **フロントエンド検証**:
   - `sky-*` / `indigo-*` 残存ゼロ確認（規約統一）。
   - `npx tsc --noEmit` & `npm run build` のゼロエラー確認。
