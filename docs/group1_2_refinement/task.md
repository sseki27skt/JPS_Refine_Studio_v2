# グループ 1・2 残課題解消 タスクリスト

## グループ 1：実運用の信頼性・機能完結
- [x] `duckdb_manager.py`: `query_impact_records` の About 照合を `match_about_keyword` と完全一致化
- [x] `duckdb_manager.py`: `query_impact_records` の N-gram 照合を `contains(title, ?)` へ厳密一致化
- [x] `duckdb_manager.py`: `extract_ngrams` をトークン分割抽出へ変更（生タイトル非存在語句の生成防止）
- [x] `rule_service.py`: `get_about_clusters` の典拠一括解決 300 件制限を緩和（未キャッシュ分最大 1000 件）
- [x] `job_manager.py`: 起動時 `job_status_*.json` 復元＆中断ジョブの `STOPPED` 自動回復（`workspaces_root` 分離対応）
- [x] `workspace_service.py`: `get_dashboard_stats` の例外ログ記録化、`import_workspace_package` メソッド追加
- [x] `workspaces.py` / `workspace_manager.py`: `POST /api/workspaces/import` 実装と Zip Slip 防御強化
- [x] `requirements.txt`: `python-multipart>=0.0.9` 明記
- [x] `client.ts` / `WorkspaceView.tsx`: ZIP パッケージインポート UI 実装
- [x] `FetchView.tsx`: LLM クエリ拡張のモデル・プロバイダ・APIキー設定 UI 追加

## グループ 2：UI 統一性・コード衛生
- [x] `Sidebar.tsx` / `App.tsx` / `DashboardView.tsx`: `ViewType` ID を `step2a_type` / `step2b_about` / `step2c_ngram` へ統一
- [x] 全フロントエンドコンポーネントの `sky-*` / `indigo-*`（155 箇所）を `slate-900` / `blue-*` 系へ一括統一
- [x] `frontend/package.json`: 未使用 `@tanstack/react-table`, `@tanstack/react-virtual` 削除と `package-lock.json` 更新

## 検証・完了
- [x] `backend/test_consistency_edge_cases.py` 新規作成・実行（境界条件・復元・ZIP異常系・Zip Slip・破損DB）
- [x] `backend/test_e2e_pipeline.py` 実行（全工程回帰確認）
- [x] `uv run python -m py_compile` 全ファイル構文検証
- [x] `cd frontend && npm run build` 型チェック＆本番ビルド検証
- [x] `docs/group1_2_refinement/walkthrough.md` 作成・コミット＆GitHub プッシュ
