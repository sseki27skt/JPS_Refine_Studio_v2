# -*- coding: utf-8 -*-
"""
SPARQL取得・LLM推論関連の Pydantic スキーマ
"""
from typing import Optional, List, Dict, Any
from pydantic import BaseModel


class QueryExpandRequest(BaseModel):
    theme: str
    existing_keywords: List[str] = []
    provider: str = "gemini"
    api_base: Optional[str] = None
    api_key: Optional[str] = None
    model: str = "gemini-4-hydrogen"


class QueryExpandResponse(BaseModel):
    keywords: List[str]
    ndc_codes: List[str]
    exclude_ndc_codes: List[str]
    domain_definition: str
    title_regex: str
    desc_regex: str
    is_fallback: bool = False
    fallback_reason: Optional[str] = None
    used_model: Optional[str] = None


class RdfTypeCatalogItem(BaseModel):
    short_label: str
    full_uri: str
    count: int = 0


class RdfTypeSampleItem(BaseModel):
    id: str
    uri: str
    title: str
    url: str


class FetchParams(BaseModel):
    theme: Optional[str] = ""
    keywords: List[str] = []
    ndc_codes: List[str] = []
    exclude_ndc_codes: List[str] = []
    blacklist_rdf_types: List[str] = []
    data_entities_only: bool = True
    title_regex: Optional[str] = None
    desc_regex: Optional[str] = None
    domain_definition: Optional[str] = None
    updated_at: Optional[str] = None


class FetchPreset(BaseModel):
    id: str
    name: str
    description: Optional[str] = ""
    params: FetchParams
    created_at: Optional[str] = None


class SavePresetRequest(BaseModel):
    name: str
    description: Optional[str] = ""
    params: FetchParams


class StartFetchRequest(BaseModel):
    theme: Optional[str] = ""
    keywords: List[str]
    ndc_codes: List[str] = []
    exclude_ndc_codes: List[str] = []
    blacklist_rdf_types: List[str] = []
    data_entities_only: bool = True
    title_regex: Optional[str] = None
    desc_regex: Optional[str] = None
    domain_definition: Optional[str] = None
    batch_size: int = 10
    resume: bool = True


class StartLlmRequest(BaseModel):
    domain_definition: str = "日本の古典籍における楽譜・音楽資料"
    provider: str = "gemini"
    api_base: Optional[str] = None
    api_key: Optional[str] = ""
    model: str = "gemini-4-hydrogen"
    max_workers: int = 2
    limit: Optional[int] = None
    stage2: bool = False  # Stage 2 (判定不能nullに対する再推論) かどうか

