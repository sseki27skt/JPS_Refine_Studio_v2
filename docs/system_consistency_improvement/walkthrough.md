# JPS Refine Studio v2.0 全体整合性改善 ウォークスルー

## 1. 実施した主な修正内容

### Phase 1: 実行時クラッシュ・契約不整合の修復

1. **バックエンド非同期ジョブ・コアモジュール呼び出し契約の修復**
   - [fetch_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/fetch_service.py):
     - `expand_query_with_llm`、`generate_sparql_queries`、`fetch_uris_with_query_func`、`build_metadata_for_uris` の引数・戻り値タプル展開をコアモジュール実装に完全一致させた。
     - `start_llm_job` の進捗コールバック `_cb` を可変引数対応にし、Stage 1 / Stage 2 の5引数呼び出しでの `TypeError` を解消。
     - `openrouter` / `openai` / `local` / `gemini` の `api_base` と環境変数 API キーを自動解決するよう補完。
     - `get_fetch_params` の `blacklist_rdf_types` 読み込み漏れを修正し、`start_fetch_job` で `acquisition_manifest.json` を自動記録するよう接続。
   - [rule_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/rule_service.py):
     - E2E テスト検証時に発見した `safe_save_json(path, data)` の引数順逆転バグ（正: `safe_save_json(data, target_path)`）を `save_about_rules` / `save_ngram_rules` ともに修正。
     - ルール値の `'除外'` / `'合格'` を保存・読込時に `'NG'` / `'OK'` へ正規化する互換層を追加。
   - [job_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/job_manager.py):
     - `threading.RLock` を導入し、SSE サブスクライバーへ `loop.call_soon_threadsafe(q.put_nowait, ...)` でスレッドセーフに配信するよう修正。
     - 状態永続化ファイルをジョブ種別ごと（`job_status_{type}.json`）に分離し、`sparql_fetch` のみ互換のため `fetch_job_status.json` にも書き出すよう改善。

2. **フロントエンド SSE 監視・Step 2〜4 契約修復**
   - [App.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/App.tsx) & [useJobStatus.ts](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/hooks/useJobStatus.ts):
     - `useJobStatus(activeWsId)` の誤りを修正し、`activeJobId` 管理＋ワークスペース切替・リロード時の実行中ジョブ自動復元＋全ビューからの `onJobStarted` 通知を実装。`useJobStatus` の stale closure も `latestJobRef` で解消。
   - [TypeFilterView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/TypeFilterView.tsx):
     - `type_uri` / `full_uri` / `short_label` の互換解決によりクラッシュを解消。
   - [AboutFilterView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/AboutFilterView.tsx) & [NgramFilterView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/NgramFilterView.tsx):
     - ルール値を `'NG'` / `'OK'` に統一（OK 明示採択トグル追加）。
     - `AboutFilterView` のカテゴリフィルタを実カテゴリ（`ndc_tree`, `ndlsh_topic`, `ndlna_person`, `general`）へ一致させ、影響確認ドロワーへ実キーワードを渡すよう修正。
     - `NgramFilterView` の開閉状態 (`isExpanded`) 動作修正と絵文字除去。
   - [LlmFilterView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/LlmFilterView.tsx):
     - `stage2: true` 固定を廃止し、Stage 1（デフォルト） / Stage 2 の切替 UI、Gemini / OpenRouter / Local LLM の `api_base`・モデル連動、ワークスペース保存済み `domain_definition` 自動読込を追加。
   - [ReviewView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/ReviewView.tsx) & [record_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/record_service.py):
     - `get_review_metrics` の `pass_cnt` / `passed_cnt` キー不一致を修正。
     - `r.cur_status` 表示修正、外部リンク URI 二重連結修正、`null_cnt` ラベル修正、1件査読ごとの全件 JSONL 書き出し廃止。

---

### Phase 2: データ整合性改善 ＆ 欠落機能の接続

1. **DuckDB・クラスタリング・スナップショットの整合性修正**
   - [duckdb_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/modules/duckdb_manager.py):
     - クラス内二重定義メソッド3件（`get_active_record_count`, `get_about_keyword_counts`, `get_records_by_about_keyword`）を統合。
     - `apply_type_filter_fast([])` による Type 除外の全解除対応、`set_human_decision(id, None)` のクリーンリセット対応、`extract_ngrams` の前段 NG 除外、`query_impact_records` の `rule_action='OK'` 非警告対応、`"未処理"` フィルタ対応、`streamlit` 依存除去を実施。
   - [rule_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/rule_service.py):
     - `get_about_clusters` で `unassigned` キーワード群を「一般主題・フリーキーワード」クラスタとして返却。
     - `start_apply_rules_job` で `ng_types` 空リスト時も `apply_type_filter_fast` を常時実行。
   - [workspace_manager.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/modules/workspace_manager.py):
     - スナップショット集計の `human_decision` 条件を `'合格'` / `'除外'` に対応、`get_workspace` への `has_raw_metadata` / `has_duckdb` 付与、相対インポート修正、ID サニタイズ強化。
2. **FetchView 連携 ＆ Step 5 学術監査パッケージ出力**
   - [FetchView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/FetchView.tsx): 保存済みパラメータ復元・保存、プリセット読込/保存/削除、`NdcSelector` 接続、`resume` 切替、`desc_regex` 入力を接続。
   - [records.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/api/records.py) & [record_service.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/services/record_service.py) & [ExportView.tsx](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/src/views/ExportView.tsx):
     - `GET /records/prisma`、`POST /records/export-bundle`、`GET /records/export-download/{artifact}` を実装し、PRISMA 2020 サマリー・一括監査パッケージ生成・各成果物および共有 ZIP ダウンロード UI を接続。

---

### Phase 3: 構造整理・テスト・ドキュメント・UI統一

- デフォルトルールテンプレートを `backend/app/data/default_rules/` へ配置し、[config.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/config.py) / `workspace_manager.py` の `01_cleansing_studio` 依存をフォールバック化。
- [main.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/app/main.py) の CORS 設定を `allow_credentials=False` に是正。
- [tailwind.config.js](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/frontend/tailwind.config.js) に未定義ユーティリティ（`text-2xs`, `text-3xs`, `shadow-xs`, `shadow-2xs`, `backdrop-blur-xs`）を定義。
- [test_e2e_pipeline.py](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/backend/test_e2e_pipeline.py) を一時ワークスペース生成・クリーンアップ型の自己完結テストへ刷新。
- [README.md](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/README.md) と [GEMINI.md](file:///Users/shint/Desktop/JPS_Refine_Studio_v2/GEMINI.md) を v2 構成へ最新化。

---

## 2. 検証結果

| 検証項目 | コマンド | 結果 |
| :--- | :--- | :--- |
| バックエンド全ファイル構文検証 | `uv run python -m py_compile backend/app/**/*.py` | 合格（エラー 0） |
| 自己完結型 E2E 統合テスト（全7工程） | `uv run python backend/test_e2e_pipeline.py` | 合格（全アサーション通過・自動クリーンアップ確認） |
| 既存ワークスペース読み取りスモークテスト | `TestClient` で `/dashboard`, `/rules/type`, `/records/metrics`, `/records/prisma` を検証 | 合格（HTTP 200） |
| フロントエンド型チェック ＆ 本番ビルド | `cd frontend && npm run build` (`tsc && vite build`) | 合格（1.54s・型エラー 0） |

---

## 3. 今後の課題・補足

- **旧 Streamlit 実装 (`01_cleansing_studio/`) との整理**: 現状は比較・検証用として温存しつつ、バックエンドのデフォルトルール依存を分離済み。将来的に v1 を廃止する場合は `archive/` へ移設可能。
- **`02_search_viewer/build_viewer_data.py` の扱い**: スコープ規約に従い `02_search_viewer/` 配下は変更していないが、Step 5 の `export-bundle`（`sync_to_viewer=true`）から `02_search_viewer/scores_data.json` を直接更新できるため、CLI スクリプトなしでも v2 から完結する。
- **UI カラーパレットのさらなる細部統一**: Tailwind カスタムユーティリティおよび主要ボタンの整理は完了したが、各画面の `sky-*` / `indigo-*` アクセントの完全統一は今後のデザイン磨き込み時に一括置換するとさらに一体感が高まる。
