# -*- coding: utf-8 -*-
"""
SPARQL取得・クエリ拡張・取得パラメータ/プリセット管理 API
"""
from typing import Optional, List
from fastapi import APIRouter, HTTPException

from ..schemas.fetch import (
    QueryExpandRequest, QueryExpandResponse, StartFetchRequest,
    FetchParams, FetchPreset, SavePresetRequest,
    RdfTypeCatalogItem, RdfTypeSampleItem
)
from ..services.fetch_service import fetch_service

router = APIRouter(tags=["fetch"])


@router.get("/api/workspaces/{ws_id}/fetch/params", response_model=Optional[FetchParams])
def get_fetch_params(ws_id: str):
    """ワークスペースの保存済み取得パラメータを取得"""
    return fetch_service.get_fetch_params(ws_id)


@router.post("/api/workspaces/{ws_id}/fetch/params", response_model=FetchParams)
def save_fetch_params(ws_id: str, params: FetchParams):
    """ワークスペースの取得パラメータを保存"""
    return fetch_service.save_fetch_params(ws_id, params)


@router.post("/api/workspaces/{ws_id}/fetch/expand-query", response_model=QueryExpandResponse)
def expand_query(ws_id: str, req: QueryExpandRequest):
    """LLMを用いた検索クエリ拡張（キーワード・NDC・正規表現の自動生成）"""
    try:
        return fetch_service.expand_query(
            theme=req.theme,
            existing_keywords=req.existing_keywords,
            provider=req.provider,
            api_base=req.api_base,
            api_key=req.api_key,
            model=req.model
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"クエリ拡張エラー: {e}")


@router.post("/api/workspaces/{ws_id}/fetch/start")
def start_fetch(ws_id: str, req: StartFetchRequest):
    """SPARQL一括取得ジョブを非同期バックグラウンドで開始（設定も自動永続化）"""
    try:
        job_id = fetch_service.start_fetch_job(
            ws_id=ws_id,
            keywords=req.keywords,
            theme=req.theme,
            ndc_codes=req.ndc_codes,
            exclude_ndc_codes=req.exclude_ndc_codes,
            blacklist_rdf_types=req.blacklist_rdf_types,
            data_entities_only=req.data_entities_only,
            title_regex=req.title_regex,
            desc_regex=req.desc_regex,
            domain_definition=req.domain_definition,
            batch_size=req.batch_size,
            resume=req.resume
        )
        return {"job_id": job_id, "message": "SPARQLメタデータ一括取得ジョブを開始しました。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"取得ジョブ起動エラー: {e}")


@router.get("/api/fetch/types/catalog", response_model=List[RdfTypeCatalogItem])
def get_type_catalog(force_refresh: bool = False):
    """ジャパンサーチの全 rdf:type とその件数を取得"""
    return fetch_service.get_type_catalog(force_refresh=force_refresh)


@router.get("/api/fetch/types/samples", response_model=List[RdfTypeSampleItem])
def get_type_samples(type_uri: str, limit: int = 20):
    """特定の rdf:type を持つ資料の代表実例を取得"""
    return fetch_service.get_type_samples(type_uri=type_uri, limit=limit)


# =============================================================================
# プリセット管理 API
# =============================================================================

@router.get("/api/fetch/presets", response_model=List[FetchPreset])
def list_presets():
    """利用可能な取得設定プリセット一覧を取得"""
    return fetch_service.list_presets()


@router.post("/api/fetch/presets", response_model=FetchPreset)
def save_preset(req: SavePresetRequest):
    """取得パラメータを新規プリセットとして保存"""
    try:
        return fetch_service.save_preset(
            name=req.name,
            description=req.description or "",
            params=req.params
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"プリセット保存エラー: {e}")


@router.delete("/api/fetch/presets/{preset_id}")
def delete_preset(preset_id: str):
    """プリセットを削除"""
    ok = fetch_service.delete_preset(preset_id)
    if not ok:
        raise HTTPException(status_code=404, detail="指定されたプリセットが見つかりません。")
    return {"message": "プリセットを削除しました。"}

