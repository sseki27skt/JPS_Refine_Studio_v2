# JPS Refine Studio v2.0 全体整合性改善 タスクリスト

## Phase 1: 実行時クラッシュ・機能停止バグの修復（最優先）
- [x] **1-A: バックエンド契約・SSEバグ修正**
  - [x] `fetch_service.py`: `expand_query_with_llm`, `generate_sparql_queries`, `fetch_uris_with_query_func`, `build_metadata_for_uris` の呼び出しシグネチャ・戻り値修正
  - [x] `fetch_service.py`: LLM 進捗コールバック可変引数化、OpenRouter `api_base` 自動補完、`get_fetch_params` の `blacklist_rdf_types` 復元、`acquisition_manifest.json` 保存
  - [x] `job_manager.py`: `loop.call_soon_threadsafe` によるスレッドセーフ SSE 配信、`threading.RLock` 導入、ジョブ種別ごとの状態ファイル分離
  - [x] `record_service.py`: `get_review_metrics` の `pass_cnt` / `passed_cnt` キー不一致修正
  - [x] `rule_service.py`: `safe_save_json` 引数順逆転バグ修正（テスト検証時に追加発見）
  - [x] `duckdb_manager.py`: `get_type_stats` の `type_uri`/`pct`/`sample_titles` 互換付与、`query_records` の `"未処理"` フィルタ対応
- [x] **1-B: フロントエンド契約・SSE・UIバグ修正**
  - [x] `App.tsx` / `useJobStatus.ts`: `activeJobId` 管理・実行中ジョブ自動復元・各ビューからの `onJobStarted` 通知・stale closure 修正
  - [x] `TypeFilterView.tsx`: `full_uri`/`type_uri` 統一によるクラッシュ解消・空種別対応
  - [x] `AboutFilterView.tsx`: ルール値 `'NG'`/`'OK'` 統一、カテゴリ名一致（`ndc_tree`, `ndlsh_topic`, `ndlna_person`, `general`）、影響確認ドロワー引数修正、個別キーワード操作追加
  - [x] `NgramFilterView.tsx`: ルール値 `'NG'`/`'OK'` 統一、アコーディオン開閉動作修正、絵文字削除
  - [x] `LlmFilterView.tsx`: Stage 1 / Stage 2 選択 UI、プロバイダ切替時のモデル/`api_base` 連動、`domain_definition` 自動読込
  - [x] `ReviewView.tsx`: `cur_status` 表示修正、外部 URL 二重連結修正、`null_cnt` ラベル修正

## Phase 2: データ整合性・欠落機能の接続
- [x] **2-A: DuckDB・ルール・スナップショット整合性修正**
  - [x] `duckdb_manager.py`: 二重定義メソッド統合、`apply_type_filter_fast([])` 解除対応、`set_human_decision(id, None)` リセット修正、`extract_ngrams` の前段除外対応、`query_impact_records` の精度改善と `rule_action='OK'` 対応、`streamlit` 依存除去
  - [x] `rule_service.py`: `ng_types` 空時の適用修正、`get_about_clusters` で `unassigned` キーワード返却
  - [x] `workspace_manager.py`: スナップショット集計の `'合格'`/`'除外'` 対応、`get_workspace` の `has_raw_metadata`/`has_duckdb` 付与、相対インポート修正、ID サニタイズ強化
  - [x] `record_service.py`: 1クリック毎の全件 JSONL 再書き出し廃止
- [x] **2-B: FetchView 連携 & Step 5 監査出力実装**
  - [x] `FetchView.tsx`: `getFetchParams`/`saveFetchParams`・プリセット管理・`NdcSelector`・`resume` トグル・`desc_regex` 接続
  - [x] Step 5 Export API 実装（一括監査パッケージ生成・PRISMA レポート・ファイルダウンロード・ZIP パッケージ）および `ExportView.tsx` 刷新
  - [x] `App.tsx`: クローンモーダル説明文の実態合わせ

## Phase 3: アーキテクチャ整理・テスト・ドキュメント・UI統一
- [x] デフォルトルールテンプレートの `backend/app/data/default_rules/` への独立配置（フォールバック付き）
- [x] CORS 設定、モデル既定値統一、パスサニタイズ整備
- [x] `backend/test_e2e_pipeline.py` の自己完結型総合テスト化と実行検証
- [x] `README.md` / `GEMINI.md` の v2 最新化
- [x] Tailwind クラス定義（`text-2xs`, `shadow-xs`, `backdrop-blur-xs` 等）整備とフロントエンドビルド検証
- [x] `walkthrough.md` の作成と最終報告
