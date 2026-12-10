# グループ 1・2 残課題解消 ウォークスルー

## 1. 実装した修正内容

### グループ 1：実運用の信頼性・機能完結
1. **ルール影響プレビュー・N-gram抽出・実適用の 100% 厳密一致**
   - [duckdb_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/modules/duckdb_manager.py):
     - `query_impact_records(rule_type="about")` でユニーク About 語彙に対し `match_about_keyword` を直接適用し、NDC 前方一致（`76`→`768`一致・`976`非一致）、2文字厳密一致、3文字以上部分一致を `apply_rules_fast` と完全一致化。
     - `query_impact_records(rule_type="ngram")` を `contains(title, ?)` へ変更し、SQL ワイルドカード（`%`, `_`）誤爆の排除と大小文字区別の厳密一致を実現。
     - `extract_ngrams` を記号・数字・空白でのトークン分割（`re.split`）方式へ変更し、生タイトルに存在しない架空結合 N-gram の生成を根絶。
   - [rule_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/rule_service.py): `prefetch_about_keywords_batch` の上限を 300 件から全取得リスト対象（未キャッシュ分最大 1000 件）へ緩和。
2. **ジョブ状態の起動時復元 ＆ 例外ログ可視化**
   - [job_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/job_manager.py): `load_persisted_jobs` を実装し、起動時に `job_status_*.json` を復元。`PENDING`/`RUNNING` のままプロセス終了していたジョブは `STOPPED` へ安全回復し、永続化ファイル自体も更新（`workspaces_root` 引数渡しによりテスト分離も保証）。
   - [workspace_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/workspace_service.py): `get_dashboard_stats` のサイレント例外握りつぶしを `logger.warning(..., exc_info=True)` に変更。
3. **未接続 UI / API の接続**
   - [workspaces.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/api/workspaces.py) / [workspace_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/modules/workspace_manager.py) / [client.ts](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/api/client.ts) / [WorkspaceView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/WorkspaceView.tsx): `POST /api/workspaces/import`（拡張子チェック・500MB上限・厳格な `realpath` Zip Slip 防御・一時ファイル後始末）と UI アップロードフォームを接続。[requirements.txt](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/requirements.txt) に `python-multipart>=0.0.9` を明記。
   - [FetchView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/FetchView.tsx): 折りたたみ式の LLM 接続設定（Gemini / OpenRouter / Local、モデル名、API Base URL、API キー）を追加。

### グループ 2：UI 統一性・コード衛生
- [Sidebar.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/components/Sidebar.tsx) / [App.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/App.tsx) / [DashboardView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/DashboardView.tsx): `ViewType` 内部 ID を `step2a_type` / `step2b_about` / `step2c_ngram` へ統一。
- `frontend/src/` 全ファイルで 155 箇所の `sky-*` / `indigo-*` クラスを `slate-900` / `blue-*` 系へ統一（残存 0 件）。
- [frontend/package.json](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/package.json): 未使用の `@tanstack/react-table`・`@tanstack/react-virtual` を削除し `package-lock.json` を同期。

---

## 2. テスト・検証結果

| 検証スイート | 検証内容 | 結果 |
| :--- | :--- | :--- |
| [test_consistency_edge_cases.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/test_consistency_edge_cases.py) | Test 1: About プレビュー vs 実適用（NDC `76`/`976`、2文字厳密一致、3文字部分一致）<br>Test 2: N-gram トークン分割抽出・全語一致・`%`/`_` ワイルドカード耐性・大小文字一致<br>Test 3: `JobManager` 起動時復元・`RUNNING`→`STOPPED` 自動回復・永続化更新確認<br>Test 4: ZIP Export→Import 往復復元・非ZIP/破損/マニフェスト欠損 400・Zip Slip 防御<br>Test 5: 破損 DuckDB 時の警告ログ＋安全フォールバック応答 | **全 5 テスト合格**（本番ワークスペースへの副作用ゼロ確認済） |
| [test_e2e_pipeline.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/test_e2e_pipeline.py) | Step 1〜5 全 7 ステージ統合回帰テスト | **全 7 ステージ合格** |
| `uv run python -m py_compile` | バックエンド・テスト・ビューア CLI 全ファイル構文チェック | **合格** |
| `cd frontend && npm run build` | TypeScript 型チェック (`tsc`) ＋ Vite 本番ビルド | **型エラー 0・ビルド成功 (1.71s)** |
| `grep -rn "sky-\|indigo-" frontend/src/` | カラーパレット規約統一確認 | **残存 0 件** |

---

## 3. 残る最終ステップ（グループ 3）
- `./start.sh` または `./dev.sh` 起動による実ネットワーク・実ブラウザでのライブ疎通検証（Japan Search SPARQL 実取得 SSE、実 LLM API 推論、Step 5 → `viewer/` 実画面表示）。
