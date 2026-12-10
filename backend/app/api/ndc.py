# -*- coding: utf-8 -*-
"""
Web NDL Authorities SPARQL 解決 & NDC マスター API
"""
from typing import List, Dict
from pydantic import BaseModel
from fastapi import APIRouter

from ..services.ndc_service import ndc_service
from ..modules.llm_query_expander import NDC_MASTER

router = APIRouter(prefix="/api/ndc", tags=["ndc"])


class ResolveNdcRequest(BaseModel):
    ndc_numbers: List[str]


class ResolveAuthRequest(BaseModel):
    auth_ids: List[str]


@router.get("/master", response_model=Dict[str, str])
def get_ndc_master():
    """NDC (日本十進分類法) 二次区分マスター (00-99) を取得"""
    return NDC_MASTER


@router.post("/resolve-batch")
def resolve_ndc_batch(req: ResolveNdcRequest):
    """Web NDL Authorities SPARQL による NDC 一括解決"""
    return ndc_service.resolve_ndc_batch(req.ndc_numbers)


@router.post("/resolve-auth-batch")
def resolve_auth_batch(req: ResolveAuthRequest):
    """Web NDL Authorities SPARQL による NDL 典拠 (NDLNA/NDLSH) 一括解決"""
    return ndc_service.resolve_ndlna_batch(req.auth_ids)


