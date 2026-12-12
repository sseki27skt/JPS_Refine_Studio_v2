# -*- coding: utf-8 -*-
"""
フィルタ・クレンジングルール管理および高度クラスタリングサービス
- NDC 3段階階層ツリークラスタリング
- NDL典拠 セマンティック種別分離
- タイトルN-gram 接尾辞（Suffix）クラスタリング
- ルール影響レコード完全一覧（ページネーション・衝突警告付き）
- ルール一括適用バックグラウンドジョブ
"""
import os
import re
import json
import math
from collections import defaultdict
from typing import Dict, Any, List, Optional, Tuple

from .workspace_service import workspace_service
from .job_manager import job_manager
from ..modules.duckdb_manager import DuckDBManager
from ..modules.rule_filter import load_type_rules, save_type_rules
from ..modules.ndc_utils import (
    extract_ndc_number,
    resolve_ndc_label,
    extract_ndlc_code,
    resolve_ndlc_label,
    extract_ndl_auth_info,
    resolve_ndlna_label,
    resolve_ndl_auth_type,
    prefetch_about_keywords_batch,
    fetch_ndc_sparql_batch,
    resolve_about_labels_map
)
from ..modules.file_utils import safe_save_json
from ..schemas.rule import RuleImpactResponse, ClusterItem, RuleApplyResponse
from ..schemas.record import RecordItem


class RuleService:
    def _get_paths(self, ws_id: str) -> Dict[str, str]:
        return workspace_service.get_paths(ws_id)

    def _get_db(self, ws_id: str) -> DuckDBManager:
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        return DuckDBManager(duckdb_path)

    # =========================================================================
    # 1. Type ルール
    # =========================================================================
    def get_type_rules_and_stats(self, ws_id: str) -> Dict[str, Any]:
        paths = self._get_paths(ws_id)
        type_rules_path = paths["PATH_TYPE_RULES"]
        duckdb_path = paths["PATH_DUCKDB"]

        rules = load_type_rules(type_rules_path) if os.path.exists(type_rules_path) else {"NG": [], "OK": []}
        stats = []
        summary = {"total_records": 0, "excluded_records": 0, "remaining_records": 0}
        if os.path.exists(duckdb_path):
            with self._get_db(ws_id) as db:
                stats = db.get_type_stats()
                summary = db.get_type_unique_summary(rules.get("NG", []))

        return {
            "rules": rules,
            "stats": stats,
            "summary": summary
        }

    def get_type_unique_summary(self, ws_id: str, ng_list: List[str]) -> Dict[str, int]:
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return {"total_records": 0, "excluded_records": 0, "remaining_records": 0}
        with self._get_db(ws_id) as db:
            return db.get_type_unique_summary(ng_list)

    def save_type_rules(self, ws_id: str, ng_list: List[str], ok_list: List[str] = []) -> bool:
        paths = self._get_paths(ws_id)
        type_rules_path = paths["PATH_TYPE_RULES"]
        rules = {"NG": sorted(list(set(ng_list))), "OK": sorted(list(set(ok_list)))}
        save_type_rules(type_rules_path, rules)
        return True

    # =========================================================================
    # 2. About ルール & 高度クラスタリング
    # =========================================================================
    def _normalize_rules(self, rules: Dict[str, str]) -> Dict[str, str]:
        """ルール値を 'OK' / 'NG' へ正規化（旧UIの '除外' / '合格' も互換吸収）"""
        normalized: Dict[str, str] = {}
        for k, v in (rules or {}).items():
            key = str(k).strip()
            if not key or not v:
                continue
            val = str(v).strip()
            if val in ("NG", "除外"):
                normalized[key] = "NG"
            elif val in ("OK", "合格"):
                normalized[key] = "OK"
        return normalized

    def get_about_rules(self, ws_id: str) -> Dict[str, str]:
        paths = self._get_paths(ws_id)
        about_rules_path = paths["PATH_ABOUT_RULES"]
        if os.path.exists(about_rules_path):
            try:
                with open(about_rules_path, 'r', encoding='utf-8') as f:
                    return self._normalize_rules(json.load(f))
            except Exception:
                pass
        return {}

    def save_about_rules(self, ws_id: str, rules: Dict[str, str]) -> bool:
        paths = self._get_paths(ws_id)
        about_rules_path = paths["PATH_ABOUT_RULES"]
        safe_save_json(self._normalize_rules(rules), about_rules_path)
        return True

    def get_about_clusters(self, ws_id: str) -> List[ClusterItem]:
        """
        後方互換ラッパー: 保存済みAboutルールを反映したクラスタ一覧のみを返却
        """
        return self.get_about_clusters_with_summary(ws_id)["clusters"]

    def get_about_clusters_with_summary(
        self,
        ws_id: str,
        ng_terms: Optional[List[str]] = None,
        exclude_ngram_ng: bool = False
    ) -> Dict[str, Any]:
        """
        DuckDBから正規化・残存件数付きAboutキーワードを取得し、
        ① NDC 3段階階層ツリー、② NDL典拠の種別分離、③ NDLC、④ 階層区切りで構造化。
        """
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        empty_summary = {"active_records": 0, "remaining_records": 0, "excluded_by_about": 0}
        if not os.path.exists(duckdb_path):
            return {"clusters": [], "summary": empty_summary}

        if ng_terms is None:
            saved_rules = self.get_about_rules(ws_id)
            effective_ng_terms = [k for k, v in saved_rules.items() if v in ("NG", "除外")]
        else:
            effective_ng_terms = [str(t) for t in ng_terms if t]

        with self._get_db(ws_id) as db:
            extracted = db.get_about_keyword_counts_with_residual(
                limit=3000,
                exclude_ng_types=True,
                exclude_ng_ngrams=exclude_ngram_ng,
                ng_terms=effective_ng_terms
            )

        raw_items = extracted.get("items", [])
        summary = extracted.get("summary", empty_summary)
        if not raw_items:
            return {"clusters": [], "summary": summary}

        # 事前一括解決 (NDC & NDL典拠 & NDLC：キャッシュ済みを除外し未解決分のみ一括解決)
        all_kws = [it["word"] for it in raw_items]
        prefetch_about_keywords_batch(all_kws, max_items=1000)

        ndc_items = []      # (ndc_num, it)
        ndlc_items = []     # (ndlc_code, it)
        ndlsh_items = []    # (aid, it)
        ndlna_items = []    # (aid, it)
        prefix_items = defaultdict(list)  # parent -> [it]
        unassigned = []     # [it]

        for it in raw_items:
            kw = it["word"]
            # A. NDCコード
            ndc_num = extract_ndc_number(kw)
            if ndc_num:
                ndc_items.append((ndc_num, it))
                continue

            # B. NDL 典拠（8〜9桁数字はキャッシュ解決済みの種別で NDLSH / NDLNA を正確に振り分け）
            auth_info = extract_ndl_auth_info(kw)
            if auth_info:
                aid, atype = auth_info
                if atype == "unknown":
                    atype = resolve_ndl_auth_type(aid)
                if atype == "ndlsh":
                    ndlsh_items.append((aid, it))
                else:
                    ndlna_items.append((aid, it))
                continue

            # C. NDLC コード
            ndlc_code = extract_ndlc_code(kw)
            if ndlc_code:
                ndlc_items.append((ndlc_code, it))
                continue

            # D. 階層区切り記号
            if "--" in kw:
                parts = kw.split("--")
                parent = parts[0].strip()
                prefix_items[parent].append(it)
            else:
                m = re.match(r'^(.*?)(?:[/:\s_･]+)(.+)$', kw)
                if m and len(m.group(1).strip()) >= 2:
                    parent = m.group(1).strip()
                    prefix_items[parent].append(it)
                else:
                    unassigned.append(it)

        def _collect_meta(item_list: List[Dict[str, Any]]):
            counts = {}
            rem_counts = {}
            covered = {}
            aliases = {}
            for it in item_list:
                w = it["word"]
                counts[w] = it["count"]
                rem_counts[w] = it["remaining_count"]
                if it.get("covered_by"):
                    covered[w] = it["covered_by"]
                if it.get("aliases"):
                    aliases[w] = it["aliases"]
            return counts, rem_counts, covered, aliases

        clusters: List[ClusterItem] = []
        c_idx = 0

        # -------------------------------------------------------------
        # ① NDC 3段階階層ツリークラスタリング (類 1桁 ＞ 綱 2桁 ＞ 目 3桁 ＞ 細目)
        # -------------------------------------------------------------
        ndc_classes = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
        c3_codes_seen = set()
        for ndc_num, it in ndc_items:
            int_part = ndc_num.split(".")[0]
            cls1 = int_part[0]
            cls2 = int_part[:2] if len(int_part) >= 2 else (int_part + "0")
            cls3 = int_part[:3] if len(int_part) >= 3 else (int_part + "0" * (3 - len(int_part)))
            ndc_classes[cls1][cls2][cls3].append((ndc_num, it))
            c3_codes_seen.add(cls3)

        if c3_codes_seen:
            fetch_ndc_sparql_batch(list(c3_codes_seen))

        cls1_labels = {
            "0": "総記", "1": "哲学・宗教", "2": "歴史・地理", "3": "社会科学", "4": "自然科学",
            "5": "技術・工学", "6": "産業", "7": "芸術・美術・音楽", "8": "言語", "9": "文学"
        }

        for c1, c2_map in sorted(ndc_classes.items()):
            c1_label = cls1_labels.get(c1, f"{c1}類")
            c1_total = 0
            c1_rem = 0
            c1_kws: List[str] = []
            c1_items_all: List[Dict[str, Any]] = []
            sub_clusters = []
            kw_labels: Dict[str, str] = {}

            for c2, c3_map in sorted(c2_map.items()):
                c2_total = 0
                c2_rem = 0
                c2_kws: List[str] = []
                lbl2, _, _ = resolve_ndc_label(c2)
                div_clusters = []

                for c3, items in sorted(c3_map.items()):
                    items_sorted = sorted(items, key=lambda x: (x[0], x[1]["word"]))
                    c3_total = sum(it["count"] for _, it in items_sorted)
                    c3_rem = sum(it["remaining_count"] for _, it in items_sorted)
                    c3_kws = [it["word"] for _, it in items_sorted]
                    lbl3, is_exact3, parent3 = resolve_ndc_label(c3)
                    disp_lbl3 = lbl3 if (lbl3 and is_exact3) else (f"{lbl3} (上位:{parent3})" if lbl3 else "")

                    for ndc_num, it in items_sorted:
                        c1_items_all.append(it)
                        k_lbl, is_exact, parent_code = resolve_ndc_label(ndc_num)
                        if k_lbl:
                            kw_labels[it["word"]] = k_lbl if is_exact else f"{k_lbl} (上位:{parent_code})"

                    div_clusters.append({
                        "id": f"ndc_div_{c3}",
                        "code": c3,
                        "name": f"【目 {c3}】{disp_lbl3}",
                        "label": disp_lbl3,
                        "count": c3_total,
                        "remaining_count": c3_rem,
                        "keywords": c3_kws
                    })
                    c2_total += c3_total
                    c2_rem += c3_rem
                    c2_kws.extend(c3_kws)

                sub_clusters.append({
                    "id": f"ndc_sub_{c2}",
                    "code": c2,
                    "name": f"【綱 {c2}】{lbl2 or ''}",
                    "label": lbl2 or "",
                    "count": c2_total,
                    "remaining_count": c2_rem,
                    "keywords": c2_kws,
                    "sub_clusters": div_clusters
                })
                c1_total += c2_total
                c1_rem += c2_rem
                c1_kws.extend(c2_kws)

            kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(c1_items_all)
            clusters.append(ClusterItem(
                cluster_id=f"cl_ndc_tree_{c_idx}",
                name=f"NDC分類 {c1}類 [{c1_label}]",
                category="ndc_tree",
                keywords=c1_kws,
                total_count=c1_total,
                remaining_count=c1_rem,
                resolved_label=c1_label,
                sub_clusters=sub_clusters,
                keyword_labels=kw_labels,
                keyword_counts=kw_counts,
                keyword_remaining_counts=kw_rem_counts,
                keyword_covered_by=kw_covered,
                keyword_aliases=kw_aliases
            ))
            c_idx += 1

        # -------------------------------------------------------------
        # ② NDL 典拠の種別分離 (普通件名 NDLSH vs 人名・団体名 NDLNA)
        # -------------------------------------------------------------
        if ndlsh_items:
            it_list = [it for _, it in ndlsh_items]
            tot = sum(it["count"] for it in it_list)
            rem_tot = sum(it["remaining_count"] for it in it_list)
            ndlsh_labels = {}
            for aid, it in ndlsh_items:
                lbl = resolve_ndlna_label(aid)
                if lbl:
                    ndlsh_labels[it["word"]] = lbl
            kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(it_list)
            clusters.append(ClusterItem(
                cluster_id=f"cl_ndlsh_{c_idx}",
                name="NDLSH 普通件名 (ジャンル・概念・形態)",
                category="ndlsh_topic",
                keywords=[it["word"] for it in it_list],
                total_count=tot,
                remaining_count=rem_tot,
                keyword_labels=ndlsh_labels,
                keyword_counts=kw_counts,
                keyword_remaining_counts=kw_rem_counts,
                keyword_covered_by=kw_covered,
                keyword_aliases=kw_aliases
            ))
            c_idx += 1

        if ndlna_items:
            it_list = [it for _, it in ndlna_items]
            tot = sum(it["count"] for it in it_list)
            rem_tot = sum(it["remaining_count"] for it in it_list)
            ndlna_labels = {}
            for aid, it in ndlna_items:
                lbl = resolve_ndlna_label(aid)
                if lbl:
                    ndlna_labels[it["word"]] = lbl
            kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(it_list)
            clusters.append(ClusterItem(
                cluster_id=f"cl_ndlna_{c_idx}",
                name="NDLNA 人名・著者・団体名典拠",
                category="ndlna_person",
                keywords=[it["word"] for it in it_list],
                total_count=tot,
                remaining_count=rem_tot,
                keyword_labels=ndlna_labels,
                keyword_counts=kw_counts,
                keyword_remaining_counts=kw_rem_counts,
                keyword_covered_by=kw_covered,
                keyword_aliases=kw_aliases
            ))
            c_idx += 1

        # -------------------------------------------------------------
        # ③ NDLC 分類
        # -------------------------------------------------------------
        if ndlc_items:
            ndlc_grouped = defaultdict(list)
            for code, it in ndlc_items:
                ndlc_grouped[code].append(it)

            for code, it_list in sorted(ndlc_grouped.items()):
                tot = sum(it["count"] for it in it_list)
                rem_tot = sum(it["remaining_count"] for it in it_list)
                lbl = resolve_ndlc_label(code)
                tag = f" [{lbl}]" if lbl else ""
                kw_labels = {it["word"]: lbl for it in it_list} if lbl else {}
                kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(it_list)
                clusters.append(ClusterItem(
                    cluster_id=f"cl_ndlc_{c_idx}",
                    name=f"NDLC分類: {code}{tag}",
                    category="general",
                    keywords=[it["word"] for it in it_list],
                    total_count=tot,
                    remaining_count=rem_tot,
                    resolved_label=lbl,
                    keyword_labels=kw_labels,
                    keyword_counts=kw_counts,
                    keyword_remaining_counts=kw_rem_counts,
                    keyword_covered_by=kw_covered,
                    keyword_aliases=kw_aliases
                ))
                c_idx += 1

        # -------------------------------------------------------------
        # ④ 階層プレフィックス
        # -------------------------------------------------------------
        for pkey, it_list in sorted(prefix_items.items(), key=lambda x: (sum(it["remaining_count"] for it in x[1]), sum(it["count"] for it in x[1])), reverse=True):
            if len(it_list) >= 2:
                tot = sum(it["count"] for it in it_list)
                rem_tot = sum(it["remaining_count"] for it in it_list)
                kws = [it["word"] for it in it_list]
                kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(it_list)
                clusters.append(ClusterItem(
                    cluster_id=f"cl_prefix_{c_idx}",
                    name=f"階層: {pkey}",
                    category="general",
                    keywords=kws,
                    total_count=tot,
                    remaining_count=rem_tot,
                    keyword_labels=resolve_about_labels_map(kws, prefetch=False),
                    keyword_counts=kw_counts,
                    keyword_remaining_counts=kw_rem_counts,
                    keyword_covered_by=kw_covered,
                    keyword_aliases=kw_aliases
                ))
                c_idx += 1
            else:
                unassigned.extend(it_list)

        # -------------------------------------------------------------
        # ⑤ 一般主題キーワード（未分類語彙を捨てずに保持）
        # -------------------------------------------------------------
        if unassigned:
            unassigned_sorted = sorted(unassigned, key=lambda x: (x["remaining_count"], x["count"]), reverse=True)
            tot = sum(it["count"] for it in unassigned_sorted)
            rem_tot = sum(it["remaining_count"] for it in unassigned_sorted)
            kws = [it["word"] for it in unassigned_sorted]
            kw_counts, kw_rem_counts, kw_covered, kw_aliases = _collect_meta(unassigned_sorted)
            clusters.append(ClusterItem(
                cluster_id=f"cl_unassigned_{c_idx}",
                name="一般主題・フリーキーワード",
                category="general",
                keywords=kws,
                total_count=tot,
                remaining_count=rem_tot,
                keyword_labels=resolve_about_labels_map(kws, prefetch=False),
                keyword_counts=kw_counts,
                keyword_remaining_counts=kw_rem_counts,
                keyword_covered_by=kw_covered,
                keyword_aliases=kw_aliases
            ))
            c_idx += 1

        return {"clusters": clusters, "summary": summary}

    # =========================================================================
    # 3. N-gram ルール & 接尾辞クラスタリング
    # =========================================================================
    def get_ngram_rules(self, ws_id: str) -> Dict[str, str]:
        paths = self._get_paths(ws_id)
        ngram_rules_path = paths["PATH_NGRAM_RULES"]
        if os.path.exists(ngram_rules_path):
            try:
                with open(ngram_rules_path, 'r', encoding='utf-8') as f:
                    return self._normalize_rules(json.load(f))
            except Exception:
                pass
        return {}

    def save_ngram_rules(self, ws_id: str, rules: Dict[str, str]) -> bool:
        paths = self._get_paths(ws_id)
        ngram_rules_path = paths["PATH_NGRAM_RULES"]
        safe_save_json(self._normalize_rules(rules), ngram_rules_path)
        return True

    def get_ngram_rankings_and_clusters(
        self,
        ws_id: str,
        min_n: int = 2,
        max_n: int = 9,
        ng_terms: Optional[List[str]] = None,
        filter_noise: bool = True,
        dedupe_subphrases: bool = True
    ) -> Dict[str, Any]:
        """
        N-gram出現頻度ランキング（資料件数・残存ヒット件数・ノイズ断片除去・最長代表フレーズ集約付き）と、
        接尾辞（Suffix: 〜譜、〜集、〜図、〜録、〜論、〜日記等）で束ねたクラスタを返却
        """
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return {
                "rankings": {},
                "maximal_phrases": [],
                "suffix_clusters": [],
                "summary": {"active_titles": 0, "remaining_titles": 0, "excluded_by_ngrams": 0, "collapsed_fragments": 0}
            }

        # 未指定時は保存済み N-gram NG ルールを自動反映
        if ng_terms is None:
            saved_rules = self.get_ngram_rules(ws_id)
            effective_ng_terms = [k for k, v in saved_rules.items() if v in ("NG", "除外")]
        else:
            effective_ng_terms = [str(t) for t in ng_terms if t]

        with self._get_db(ws_id) as db:
            extracted = db.extract_ngrams_with_residual(
                min_n=min_n,
                max_n=max_n,
                top_k=200,
                ng_terms=effective_ng_terms,
                filter_noise=filter_noise,
                dedupe_subphrases=dedupe_subphrases
            )

        raw_rankings = extracted.get("rankings", {})
        maximal_phrases = extracted.get("maximal_phrases", [])
        summary = extracted.get("summary", {"active_titles": 0, "remaining_titles": 0, "excluded_by_ngrams": 0, "collapsed_fragments": 0})

        # 接尾辞クラスタリング
        target_suffixes = ["譜", "集", "録", "図", "絵", "論", "記", "書", "抄", "選", "誌", "目録", "手引", "入門"]
        suffix_map = defaultdict(list)

        formatted_rankings = {}
        for n_val, items in raw_rankings.items():
            formatted_rankings[str(n_val)] = items
            for it in items:
                w = it["word"]
                for sfx in target_suffixes:
                    if w.endswith(sfx) and len(w) >= 2:
                        suffix_map[sfx].append(it)
                        break

        suffix_clusters = []
        c_idx = 0
        for sfx in target_suffixes:
            items = suffix_map.get(sfx, [])
            if items:
                items_sorted = sorted(items, key=lambda x: (x.get("remaining_count", x["count"]), x["count"]), reverse=True)
                tot = sum(it["count"] for it in items_sorted)
                rem_tot = sum(it.get("remaining_count", it["count"]) for it in items_sorted)
                suffix_clusters.append({
                    "cluster_id": f"cl_sfx_{c_idx}",
                    "name": f"定型末尾: 『〜{sfx}』",
                    "suffix": sfx,
                    "total_count": tot,
                    "remaining_count": rem_tot,
                    "items": items_sorted
                })
                c_idx += 1

        return {
            "rankings": formatted_rankings,
            "maximal_phrases": maximal_phrases,
            "suffix_clusters": suffix_clusters,
            "summary": summary
        }

    # =========================================================================
    # 3.5 属性・コレクション（Facet）ルール & 残存件数集計（案A）
    # =========================================================================
    def get_facet_rules(self, ws_id: str) -> Dict[str, str]:
        paths = self._get_paths(ws_id)
        facet_rules_path = paths["PATH_FACET_RULES"]
        if os.path.exists(facet_rules_path):
            try:
                with open(facet_rules_path, 'r', encoding='utf-8') as f:
                    return self._normalize_rules(json.load(f))
            except Exception:
                pass
        return {}

    def save_facet_rules(self, ws_id: str, rules: Dict[str, str]) -> bool:
        paths = self._get_paths(ws_id)
        facet_rules_path = paths["PATH_FACET_RULES"]
        safe_save_json(self._normalize_rules(rules), facet_rules_path)
        return True

    def get_facet_stats_with_residual(
        self,
        ws_id: str,
        ng_rules: Optional[List[str]] = None,
        exclude_about_ng: bool = True,
        exclude_ngram_ng: bool = True
    ) -> Dict[str, Any]:
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        empty_resp = {
            "facets": {
                "category": [], "genre": [], "source_db": [],
                "provider": [], "collection": [], "relation_type": []
            },
            "summary": {"active_records": 0, "remaining_records": 0, "excluded_by_facets": 0}
        }
        if not os.path.exists(duckdb_path):
            return empty_resp

        if ng_rules is None:
            saved_rules = self.get_facet_rules(ws_id)
            effective_ng = [k for k, v in saved_rules.items() if v in ("NG", "除外")]
        else:
            effective_ng = [str(k) for k in ng_rules if k]

        with self._get_db(ws_id) as db:
            return db.get_facet_stats_with_residual(
                ng_rules=effective_ng,
                exclude_ng_types=True,
                exclude_about_ng=exclude_about_ng,
                exclude_ngram_ng=exclude_ngram_ng,
                top_k=300
            )

    # =========================================================================
    # 4. ルール影響レコード完全一覧 (ページネーション & 衝突警告)
    # =========================================================================
    def query_impact_records(
        self,
        ws_id: str,
        rule_type: str,
        rule_value: str,
        rule_action: str = "NG",
        page: int = 1,
        page_size: int = 50,
        search_query: str = "",
        warning_only: bool = False
    ) -> RuleImpactResponse:
        paths = self._get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return RuleImpactResponse(total_impact_count=0, warning_conflict_count=0, page=page, page_size=page_size, total_pages=0, records=[])

        with self._get_db(ws_id) as db:
            total_cnt, conflict_cnt, raw_records = db.query_impact_records(
                rule_type=rule_type,
                rule_value=rule_value,
                rule_action=rule_action,
                page=page,
                page_size=page_size,
                search_query=search_query,
                warning_only=warning_only
            )

        total_pages = math.ceil(total_cnt / page_size) if total_cnt > 0 else 0
        page_abouts = [
            a for r in raw_records for a in (r.get("about_list") or []) if a
        ]
        labels_map = resolve_about_labels_map(page_abouts, prefetch=True, timeout=5.0)
        items = []
        for r in raw_records:
            rec_abouts = r.get("about_list") or []
            rec_labels = {a: labels_map[a] for a in rec_abouts if a in labels_map}
            items.append(RecordItem(**r, about_labels=rec_labels))
        return RuleImpactResponse(
            total_impact_count=total_cnt,
            warning_conflict_count=conflict_cnt,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
            records=items
        )

    # =========================================================================
    # 5. ルール一括適用ジョブの起動
    # =========================================================================
    def start_apply_rules_job(self, ws_id: str) -> RuleApplyResponse:
        # 同一ワークスペースでジョブが実行中の場合は多重起動によるDuckDB競合を防止
        active_job = job_manager.get_active_job_for_workspace(ws_id)
        if active_job:
            if active_job.type == "apply_rules":
                return RuleApplyResponse(
                    job_id=active_job.job_id,
                    message="ルール一括適用ジョブはすでに実行中です。"
                )
            raise RuntimeError(
                f"現在別のジョブ（{active_job.type}: {active_job.stage}）が実行中です。完了または中断後に再実行してください。"
            )

        paths = self._get_paths(ws_id)
        about_rules = self.get_about_rules(ws_id)
        ngram_rules = self.get_ngram_rules(ws_id)
        facet_rules = self.get_facet_rules(ws_id)
        type_rules_data = self.get_type_rules_and_stats(ws_id).get("rules", {})
        ng_types = type_rules_data.get("NG", [])

        job = job_manager.create_job(ws_id, job_type="apply_rules", stage="ルール一括適用開始")

        def _worker_task(progress_callback=None, should_stop=None):
            if progress_callback:
                progress_callback(5, 100, "DuckDB接続を確立中...")
            with DuckDBManager(paths["PATH_DUCKDB"]) as db:
                if should_stop and should_stop():
                    return
                # 1. Typeフィルタ適用（空リスト時も過去のType除外を正しく解除するため常時実行）
                if progress_callback:
                    progress_callback(15, 100, f"Step 1/3: Type除外ルール適用中 ({len(ng_types)}種別)...")
                type_res = db.apply_type_filter_fast(ng_types)

                if should_stop and should_stop():
                    return

                # 2. Facet & About & Ngram 高速一括適用
                if progress_callback:
                    progress_callback(
                        45,
                        100,
                        f"Step 2/3: Type除外完了 (除外 {type_res.get('discarded', 0):,}件) — 属性・About・N-gramルールを適用中..."
                    )
                res = db.apply_rules_fast(about_rules, ngram_rules, facet_rules=facet_rules)

                if should_stop and should_stop():
                    return

                # 3. 中間データセットのエクスポート
                if progress_callback:
                    progress_callback(
                        75,
                        100,
                        f"Step 3/3: 判定完了 (OK {res.get('ok', 0):,}件 / NG {res.get('ng', 0):,}件 / 保留 {res.get('grey', 0):,}件) — 中間ファイルを出力中..."
                    )
                db.export_split_datasets(
                    output_target_for_llm_jsonl=paths["PATH_TARGET_FOR_LLM"],
                    output_confirmed_ok_jsonl=paths["PATH_CONFIRMED_OK"],
                    output_discarded_csv=paths["PATH_DISCARDED_RULES"]
                )
                if progress_callback:
                    progress_callback(100, 100, f"ルール適用完了: OK {res.get('ok', 0):,}件 / NG {res.get('ng', 0):,}件 / 保留 {res.get('grey', 0):,}件")

        job_manager.run_in_background(job.job_id, _worker_task)
        return RuleApplyResponse(job_id=job.job_id, message="ルール一括適用ジョブを開始しました。")


rule_service = RuleService()

