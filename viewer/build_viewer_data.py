# -*- coding: utf-8 -*-
"""
JPS Refine Studio v2.0 - ワークスペースの DuckDB から viewer/scores_data.json および監査データを生成する CLI スクリプト
"""
import argparse
import os
import sys

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

from backend.app.services.workspace_service import workspace_service
from backend.app.services.record_service import record_service


def main():
    parser = argparse.ArgumentParser(description="JPS Refine Studio v2 ビューア用データ生成ツール")
    parser.add_argument(
        "--workspace-id",
        dest="workspace_id",
        default=None,
        help="対象ワークスペースID（省略時はデータを持つ最新ワークスペースを自動選択）"
    )
    args = parser.parse_args()

    ws_id = args.workspace_id
    if not ws_id:
        workspaces = workspace_service.list_workspaces()
        candidates = [w for w in workspaces if w.has_duckdb] or workspaces
        if not candidates:
            print("[Error] 利用可能なワークスペースが見つかりません。")
            sys.exit(1)
        ws_id = candidates[0].id
        print(f"[Info] ワークスペース未指定のため '{ws_id}' を自動選択しました。")

    result = record_service.export_full_bundle(ws_id, sync_to_viewer=True)
    print(f"[OK] {result['message']}")
    print(f"  - viewer/scores_data.json: {result['viewer_count']:,} 件")
    print(f"  - 出力先: {result['files'].get('viewer_scores_json')}")


if __name__ == "__main__":
    main()
