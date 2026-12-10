# JPS Refine Studio - Development & Agent Guidelines

## プロジェクト概要
日本文化資源（Japan Search）等の数万〜数十万件規模の書誌・メタデータを収集・クレンジング・キュレーションし、学術監査パッケージおよび検索ビューワー用データを生成するためのデスクトップ Web アプリケーション。

- メインシステム (v2): `backend/` (Python, FastAPI, DuckDB) ＋ `frontend/` (React 18, TypeScript, Vite, Tailwind CSS)
- 公開ビューワー: `02_search_viewer/` (静的 Web: HTML, CSS, Vanilla JS)

---

## 基本行動規範
1. **最小限の破壊**: 既存の動作しているフィルタロジック（NDC判定、正規表現、N-gram判定、SPARQLクエリ等）を無断で書き換えない。
2. **スコープの遵守**: 明示的な指示がない限り、`02_search_viewer/`、`archive/`、`backend/app/data/default_rules/` 配下のマスターデータは触らない。
3. **ローカル検証の徹底**: ファイル変更後は必ず `uv run` を用いた Python 構文チェック・テスト、およびフロントエンド変更時は `npm run build`（`tsc && vite build`）を実行し、エラーのない状態を維持する。

---

## アーキテクチャ原則

### 1. データフローと状態管理（パフォーマンス規約）
- **DuckDB as Single Source of Truth**:
  - 全メタデータ、中間ステータス、フィルタ判定フラグ、手動査読結果はすべてワークスペース配下の DuckDB（`data/workspaces/<ws_id>/data/metadata_store.duckdb`）で一括管理する。
- **サーバーサイド・ページネーション**:
  - UI に表示するテーブル・影響確認ドロワー・査読一覧は、常に `LIMIT ? OFFSET ?` により DuckDB 側でスライスして取得する。
- **非同期ジョブと SSE 配信**:
  - SPARQL 取得、ルール一括適用、LLM 推論などの重い処理は `JobManager` のワーカースレッドで実行し、イベントループ経由（`call_soon_threadsafe`）で SSE ストリーミング配信する。
- **契約の一貫性**:
  - ルール値は `'OK'` / `'NG'`、手動判定値は `'合格'` / `'除外'` / `null` を正とし、フロントエンド・バックエンド・DuckDB 間で表記を統一する。

---

## UI / UX デザインシステム（脱「AIが作った感」の指針）

学術研究やデータエンジニアリングに適した、落ち着きと信頼感のある UI を維持する。

### 1. タイポグラフィとカラーパレット
- **ベースカラー**:
  - 背景: オフホワイト / スレート系ライトグレー (`#F8FAFC`, `#F1F5F9`)
  - サーフェス（カード背景）: ピュアホワイト (`#FFFFFF`)
  - ボーダー: 薄いスレートグレー (`#E2E8F0`)
  - テキスト: 濃いスレートグレー (`#0F172A`, `#334155`)
- **アクセントカラー**:
  - プライマリ（確定・進行）: 落ち着いたディープネイビー / ブルー (`#1E293B`, `#2563EB`)
  - サブ/アラート: 彩度を落としたアンバー（警告）、ローズ（除外）、エメラルド（合格）
- **装飾ルール**:
  - アイコン・バッジに絵文字（📊, 🚀, 💡, ⚠️ など）を原則使用せず、`lucide-react` の統一アイコンまたはテキストバッジを使用する。

### 2. ユーザーフィードバックと誘導
- 1秒以上かかる処理には常駐 `JobProgressBar`（SSE 進捗・件数・ETA・中断ボタン）でフィードバックを提供する。
- 破壊的処理（ワークスペース削除、スナップショット復元、ジョブ中断）には必ず確認ステップを設ける。

---

## 開発環境とコマンド体系

Python ランナーとして `uv`、フロントエンドに `npm` を使用する。

- **依存関係インストール**:
  ```bash
  uv pip install -r requirements.txt
  (cd frontend && npm install)
  ```
- **開発モード起動 (Backend + Frontend HMR)**:
  ```bash
  ./dev.sh
  ```
- **統合モード起動 (Port 8000)**:
  ```bash
  ./start.sh
  ```
- **バックエンド E2E テスト実行**:
  ```bash
  uv run python backend/test_e2e_pipeline.py
  ```
- **フロントエンド型チェック＆ビルド検証**:
  ```bash
  cd frontend && npm run build
  ```
