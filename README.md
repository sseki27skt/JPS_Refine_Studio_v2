# JPS-Refine Studio (ジャパンサーチ・メタデータ精緻化＆構造化システム) v2.0

文化資源メタデータ（ジャパンサーチ / Japan Search 等）からノイズを高精度に除外・精緻化し、特定主題の高品質サブセットを構築・検証・エクスポートするための統合研究プラットフォームです。

**FastAPI（非同期バックエンド + DuckDB）＋ React 18 SPA（Vite + TypeScript + Tailwind CSS）** 構成で動作する独立リポジトリ（v2 系）です。旧 Streamlit 実装（v1）は別リポジトリ（`JPS_Refine_Studio`）にて再現性保全用として管理されています。

---

## クイックスタート

### 動作環境
- **Python**: 3.10 以上（`uv` または `.venv` 推奨）
- **Node.js**: v18 / v20 / v22 (npm)

### 1. 依存パッケージのインストール

```bash
# Python 依存パッケージのインストール (uv 推奨)
uv pip install -r requirements.txt

# または venv + pip の場合
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# フロントエンド依存パッケージのインストール
cd frontend
npm install
cd ..
```

### 2. 開発モードでの起動 (ホットリロード対応)

```bash
./dev.sh
```
- **Web UI (React SPA)**: http://localhost:5173
- **FastAPI バックエンド**: http://localhost:8000
- **API ドキュメント (Swagger UI)**: http://localhost:8000/docs

### 3. 統合本番モードでの起動 (単一ポート 8000)

```bash
./start.sh
```
- **統合 Web UI / API**: http://localhost:8000 （ビルド済み SPA と API を一体提供）

---

## 主な特徴とパイプライン

1. **Step 1: LLM クエリ拡張 ＆ SPARQL 非同期収集**
   - 自然言語の研究テーマから検索語彙・包含/除外 NDC・正規表現を自動生成し、ワークスペース別パラメータ保存およびプリセット管理に対応。
   - Japan Search 全 `rdf:type` カタログ・代表資料プレビューからの事前除外（Blacklist）と、取得条件マニフェスト（`acquisition_manifest.json`）自動記録に対応。
2. **Step 2-A / 2-B / 2-C: 多段階ルールベース・フィルタリング**
   - **データ種別 (`rdf:type`) 除外**、**主題 (`schema:about`) フィルタ**（NDC 3段階階層ツリー・Web NDL Authorities SPARQL 典拠解決）、**タイトル語彙・N-gram 接尾辞クラスタリング**を DuckDB 上で高速実行。
   - 各ルールの影響を受ける全レコード（上限打ち切りなし）と、確定合格資料の巻き添えリスクを検知する「衝突警告」ドロワーを標準装備。
3. **Step 3: LLM セマンティック適合判定**
   - ルールで合否を断定できなかった判定保留（GREY）群を対象に、Google Gemini / OpenRouter / Local LLM（OpenAI 互換）で Stage 1 初回判定および Stage 2（判定不能 `null` 再推論）を実行。
4. **Step 4: 専門家査読ポータル**
   - DuckDB サーバーサイド・ページネーション、ファセット絞り込み、キーボードショートカット（`J`/`K` 移動、`A` 採択、`D` 除外）による高速検証と手動オーバーライド／リセットに対応。
5. **Step 5: 確定データセット ＆ 学術監査パッケージ出力**
   - 確定メタデータ（`human_verified_cleaned.jsonl`）、母集団全件の完全監査証跡（`complete_audit_trail.csv`）、PRISMA 2020 準拠フローレポート（JSON / Markdown）、公開ビューア用 JSON（`scores_data.json`）、および共有用 ZIP パッケージ（軽量レシピ / 完全アーカイブ）を一括出力・ダウンロード可能。
6. **非同期ジョブ制御 ＆ SSE 進捗配信**
   - 重い処理はバックグラウンドワーカーで実行し、Server-Sent Events (SSE) で常駐プログレスバーへリアルタイム配信。リロードやワークスペース切替時も実行中ジョブへ自動再接続します。

---

## ディレクトリ構成

```text
JPS_Refine_Studio_v2/
├── backend/                        # FastAPI バックエンド (v2 メイン)
│   ├── app/
│   │   ├── main.py                 # FastAPI エントリーポイント
│   │   ├── config.py               # パス・環境変数設定
│   │   ├── api/                    # REST API ルーター (workspaces, fetch, rules, llm, records, jobs, ndc)
│   │   ├── schemas/                # Pydantic スキーマ定義
│   │   ├── services/               # ビジネスロジック & JobManager (SSE)
│   │   ├── modules/                # DuckDB・SPARQL・LLM・ルール・ワークスペースコアモジュール
│   │   └── data/default_rules/     # 新規ワークスペース用デフォルトルールテンプレート
│   ├── run.py                      # バックエンド単体起動スクリプト
│   └── test_e2e_pipeline.py        # 自己完結型 E2E 統合テストスイート
├── frontend/                       # React 18 SPA (Vite + TypeScript + Tailwind CSS)
│   ├── src/
│   │   ├── api/client.ts           # API クライアント
│   │   ├── types/api.ts            # TypeScript API 型定義
│   │   ├── hooks/                  # useJobStatus (SSE), useWorkspace
│   │   ├── components/             # Header, Sidebar, JobProgressBar, NdcSelector, RuleImpactDrawer
│   │   └── views/                  # Workspace, Dashboard, Fetch, Type/About/Ngram/LLM, Review, Export
│   └── package.json
├── viewer/                         # 静的検索ビューア (HTML / CSS / Vanilla JS)
├── data/
│   ├── presets/fetch/              # 取得条件プリセット
│   └── workspaces/<ws_id>/         # ワークスペース別データ (data/, rules/, snapshots/, exports/)
├── docs/                           # v2 設計・改修ドキュメント
├── requirements.txt                # Python 依存関係一覧
├── dev.sh                          # 開発用一括起動スクリプト (HMR)
└── start.sh                        # 本番用単一ポート統合起動スクリプト (Port 8000)
```

---

## 検証・テストコマンド

```bash
# バックエンド E2E 統合テスト（一時ワークスペースで全工程を自動検証）
uv run python backend/test_e2e_pipeline.py

# フロントエンド型チェック ＆ 本番ビルド検証
cd frontend && npm run build
```

## 検索ビューア (`viewer/`) のローカル確認

```bash
# 任意: CLIから最新ワークスペースのデータを viewer/ へ反映する場合
uv run python viewer/build_viewer_data.py

cd viewer
python3 -m http.server 8080
```
ブラウザで http://localhost:8080 を開くと、Step 5 で `viewer/scores_data.json` へ反映したデータセットおよび PRISMA 監査証跡を閲覧できます。
