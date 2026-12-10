# JPS Refine Studio v2.0 独立リポジトリ移管計画書

## 1. 目的
旧 Streamlit 実装（V1: `01_cleansing_studio/`）と FastAPI + React SPA 実装（V2: `backend/` + `frontend/`）の同一リポジトリ内での二重管理・worktree 共存を解消し、`/Users/shint/Desktop/JPS_Refine_Studio_v2` を完全独立した V2 専用 Git リポジトリへ移管する。

## 2. 現状構成と安全方針
- **V1 リポジトリ**: `/Users/shint/Desktop/JPS_Refine_Studio`（`main` ブランチ、`origin: https://github.com/sseki27skt/JPS_Refine_Studio.git`）
  - V1 のコード・履歴・`01_cleansing_studio/` は一切破壊せず保全する。
- **V2 ディレクトリ**: `/Users/shint/Desktop/JPS_Refine_Studio_v2`（現在 V1 の worktree `feat/v2-fastapi-react` として接続中）
  - 既存ローカルデータ（`data/workspaces/`、`data/presets/`、`data/backups/`、`.venv/`、`frontend/node_modules/`）は 1 バイトも失わずに維持する。

## 3. 移管作業ステップ

### Step 1: V1 資産・残存依存の完全撤去
1. V2 ディレクトリ配下の `01_cleansing_studio/` を削除（V1 本体 `/Users/shint/Desktop/JPS_Refine_Studio/01_cleansing_studio` に保全済）。
2. `backend/app/config.py`: `DEFAULT_RULES_DIR` を `APP_DIR / "data" / "default_rules"` 単独参照へ整理。
3. `backend/app/modules/workspace_manager.py`: `01_cleansing_studio` 参照・フォールバックを削除し、`backend/app/data/default_rules` へ統一。
4. `requirements.txt`: V1 専用の `streamlit` 依存を削除。
5. `.gitignore`: V2 専用に最適化（`01_cleansing_studio` 記述削除、`*.bak`・`data/backups/`・`backend/app/logs/*.log` を追加除外）。
6. `README.md` / `GEMINI.md`: 独立した V2 リポジトリ前提のドキュメント・規約へ更新。

### Step 2: V2 単独稼働のローカル検証
- `01_cleansing_studio/` が存在しない状態で以下が全件合格することを実証する：
  - `uv run python -m py_compile`（バックエンド全ファイル）
  - `uv run python backend/test_e2e_pipeline.py`（全 7 工程 E2E テスト）
  - 既存ワークスペース（`japanese_music_score`）読み取りスモーク検証
  - `cd frontend && npm run build`（TypeScript 型チェック + 本番ビルド）

### Step 3: Git Worktree 解除と独立リポジトリ初期化
1. `/Users/shint/Desktop/JPS_Refine_Studio_v2/.git`（worktree ポインタファイルのみ）を削除する（※ `git worktree remove` はディレクトリ中身を削除するため使用しない）。
2. V1 リポジトリ側で `git -C /Users/shint/Desktop/JPS_Refine_Studio worktree prune` を実行し、V1 の worktree 登録を安全に解除する。
3. `/Users/shint/Desktop/JPS_Refine_Studio_v2` にて `git init -b main` を実行し、クリーンな V2 初期コミットを作成する。
4. 除外設定（`.venv/`, `node_modules/`, `data/workspaces/`, `data/backups/`, `*.duckdb`, `*.jsonl`, `*.bak` 等）が正しく効いており、秘匿情報や大容量データがコミットに含まれていないことを `git status` / `git ls-files` で確認する。

### Step 4: 新規 GitHub リモートへのプッシュ（ユーザー操作）
- 新規 GitHub リポジトリ（例: `https://github.com/sseki27skt/JPS_Refine_Studio_v2.git`）を作成後、`git remote add origin <URL> && git push -u origin main` で移管完了。
- V1 側リポジトリでは必要に応じ `git tag v1.0-legacy` 等で凍結記録を残す。
