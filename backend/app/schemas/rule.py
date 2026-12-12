# -*- coding: utf-8 -*-
"""
フィルタ・クレンジングルールおよび影響レコード完全一覧関連の Pydantic スキーマ
"""
from typing import Optional, List, Dict, Any
from pydantic import BaseModel
from .record import RecordItem


class TypeRuleUpdate(BaseModel):
    NG: List[str] = []
    OK: List[str] = []


class KeyValueRulesUpdate(BaseModel):
    rules: Dict[str, str]  # {"キーワード": "OK" | "NG"}


class NgramRankingsRequest(BaseModel):
    ng_terms: List[str] = []
    min_n: int = 2
    max_n: int = 9
    filter_noise: bool = True
    dedupe_subphrases: bool = True


class AboutClustersRequest(BaseModel):
    ng_terms: List[str] = []
    exclude_ngram_ng: bool = False


class FacetStatsRequest(BaseModel):
    ng_rules: List[str] = []
    exclude_about_ng: bool = True
    exclude_ngram_ng: bool = True


class RuleImpactRequest(BaseModel):
    rule_type: str  # "type" | "about" | "ngram" | "facet"
    rule_value: str  # 例: "768", "画譜", "記事・論文", "category:広告"
    rule_action: str = "NG"  # "NG" | "OK"
    page: int = 1
    page_size: int = 50
    search_query: Optional[str] = ""
    warning_only: bool = False  # すでに確定合格している巻き添えレコードのみ抽出


class RuleImpactResponse(BaseModel):
    total_impact_count: int
    warning_conflict_count: int  # 巻き添えになる確定OK/手動合格の件数
    page: int
    page_size: int
    total_pages: int
    records: List[RecordItem]


class RuleApplyResponse(BaseModel):
    job_id: str
    message: str


# クラスタリング関連
class ClusterItem(BaseModel):
    cluster_id: str
    name: str
    category: str = "general"  # "ndc_tree" | "ndlna_person" | "ndlsh_topic" | "ngram_suffix" | "general"
    keywords: List[str]
    total_count: int
    remaining_count: Optional[int] = None
    resolved_label: Optional[str] = None
    sub_clusters: Optional[List[Dict[str, Any]]] = None
    keyword_labels: Dict[str, str] = {}
    keyword_counts: Dict[str, int] = {}
    keyword_remaining_counts: Dict[str, int] = {}
    keyword_covered_by: Dict[str, str] = {}
    keyword_aliases: Dict[str, List[str]] = {}


class AboutClustersSummary(BaseModel):
    active_records: int = 0
    remaining_records: int = 0
    excluded_by_about: int = 0


class AboutClustersRecalcResponse(BaseModel):
    clusters: List[ClusterItem]
    summary: AboutClustersSummary

