# -*- coding: utf-8 -*-
"""
ワークスペース・スナップショット・ダッシュボード API
"""
import os
import tempfile
import zipfile
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, HTTPException, UploadFile, File, Form

from ..schemas.workspace import (
    WorkspaceMeta, WorkspaceCreateRequest, DashboardStats,
    SnapshotCreateRequest, SnapshotMeta
)
from ..services.workspace_service import workspace_service

router = APIRouter(prefix="/api/workspaces", tags=["workspaces"])


@router.get("", response_model=List[WorkspaceMeta])
def list_workspaces():
    """全ワークスペース一覧を取得"""
    return workspace_service.list_workspaces()


@router.post("", response_model=WorkspaceMeta)
def create_workspace(req: WorkspaceCreateRequest):
    """新規ワークスペースを作成（クローン対応）"""
    try:
        return workspace_service.create_workspace(
            ws_id=req.id,
            name=req.name,
            description=req.description or "",
            research_theme=req.research_theme or "",
            clone_from=req.clone_from
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ワークスペース作成エラー: {e}")


@router.post("/import", response_model=WorkspaceMeta)
async def import_workspace_package(
    file: UploadFile = File(...),
    ws_id: Optional[str] = Form(None),
    name: Optional[str] = Form(None)
):
    """ZIPパッケージ（軽量レシピまたは完全アーカイブ）からワークスペースを新規インポート"""
    filename = file.filename or ""
    if not filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="ZIP形式（.zip）のパッケージファイルを指定してください。")

    tmp_path = None
    max_bytes = 500 * 1024 * 1024  # 500MB 上限
    total_written = 0
    try:
        fd, tmp_path = tempfile.mkstemp(suffix=".zip", prefix="jps_import_")
        with os.fdopen(fd, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > max_bytes:
                    raise HTTPException(status_code=413, detail="ZIPファイルサイズが上限（500MB）を超えています。")
                out_f.write(chunk)

        return workspace_service.import_workspace_package(
            zip_path=tmp_path,
            ws_id=ws_id,
            name=name
        )
    except HTTPException:
        raise
    except (ValueError, zipfile.BadZipFile) as e:
        raise HTTPException(status_code=400, detail=f"無効なパッケージファイルです: {e}")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"パッケージインポートエラー: {e}")
    finally:
        await file.close()
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass


@router.get("/{ws_id}", response_model=WorkspaceMeta)
def get_workspace(ws_id: str):
    """特定ワークスペースの詳細情報を取得"""
    w = workspace_service.get_workspace(ws_id)
    if not w:
        raise HTTPException(status_code=404, detail="指定されたワークスペースが見つかりません。")
    return w


@router.delete("/{ws_id}")
def delete_workspace(ws_id: str):
    """ワークスペースを削除"""
    success = workspace_service.delete_workspace(ws_id)
    if not success:
        raise HTTPException(status_code=404, detail="指定されたワークスペースが見つかりません。")
    return {"message": f"ワークスペース '{ws_id}' を削除しました。"}


@router.get("/{ws_id}/dashboard", response_model=DashboardStats)
def get_dashboard_stats(ws_id: str):
    """ダッシュボード用集計メトリクス（PRISMAフロー件数）を取得"""
    return workspace_service.get_dashboard_stats(ws_id)


# スナップショット関連
@router.get("/{ws_id}/snapshots", response_model=List[SnapshotMeta])
def list_snapshots(ws_id: str):
    """スナップショット一覧を取得"""
    return workspace_service.list_snapshots(ws_id)


@router.post("/{ws_id}/snapshots", response_model=SnapshotMeta)
def create_snapshot(ws_id: str, req: SnapshotCreateRequest):
    """現在のルールおよび判定ステータスをスナップショット保存"""
    return workspace_service.create_snapshot(ws_id, req.name, req.description or "")


@router.post("/{ws_id}/snapshots/{snap_id}/restore")
def restore_snapshot(ws_id: str, snap_id: str):
    """スナップショットから状態を復元"""
    try:
        res = workspace_service.restore_snapshot(ws_id, snap_id)
        return {"message": "スナップショットを正常に復元しました。", "details": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"スナップショット復元エラー: {e}")

