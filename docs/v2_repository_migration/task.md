# V2 独立リポジトリ移管 タスクリスト

- [x] 移管計画書・タスクリスト作成
- [x] V2 側 `01_cleansing_studio/` および `.streamlit/` の削除（V1 側保全確認済）
- [x] `backend/app/config.py` / `workspace_manager.py` の `01_cleansing_studio` 参照完全撤去
- [x] `requirements.txt` から `streamlit` 削除
- [x] `.gitignore` の V2 最適化（`*.bak`, `data/backups/`, `backend/app/logs/` 等除外）
- [x] `README.md` / `GEMINI.md` の V2 独立リポジトリ前提への更新
- [x] V2 単独での総合検証（構文チェック・E2Eテスト・フロントエンドビルド・V1参照ゼロ確認）
- [x] Worktree ポインタ解除・V1 側 `worktree prune`・独立リポジトリ `git init -b main` ＆ 初期コミット作成
- [x] `git ls-files` によるコミット対象安全性確認（秘匿情報・大容量データ混入なし）
- [x] `walkthrough.md` 作成と GitHub リモート接続手順の案内
