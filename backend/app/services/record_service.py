# -*- coding: utf-8 -*-
"""
レコード管理・査読ポータルサービス
"""
import os
import re
import json
import math
import datetime
from typing import Dict, Any, Optional, List

from .workspace_service import workspace_service
from ..modules.duckdb_manager import DuckDBManager
from ..modules.ndc_utils import resolve_about_labels_map
from ..modules.sparql_collector import get_acquisition_manifest
from ..schemas.record import PaginatedRecordsResponse, RecordItem, ReviewMetrics, FacetsResponse


def build_prisma_markdown_report(stats: Dict[str, Any], manifest: Optional[Dict[str, Any]] = None) -> str:
    """PRISMA 2020 準拠の系統的絞り込みフローレポート（Markdown + Mermaid）を生成"""
    total = stats.get("total_records", 0)
    type_disc = stats.get("type_discarded", 0)
    type_pass = stats.get("type_passed", 0)
    rule_ok = stats.get("rule_ok", 0)
    rule_ng = stats.get("rule_ng", 0)
    llm_total = stats.get("llm_evaluated_total", 0)
    llm_pass = stats.get("llm_passed", 0)
    llm_disc = stats.get("llm_discarded", 0)
    human_ov = stats.get("human_override_count", 0)
    final_ad = stats.get("final_adopted", 0)
    final_disc = stats.get("final_discarded", 0)
    top_reasons = stats.get("top_drop_reasons", [])

    created_at = manifest.get("created_at", "不明") if manifest else "不明"
    endpoint = manifest.get("endpoint", "https://jpsearch.go.jp/rdf/sparql/") if manifest else "https://jpsearch.go.jp/rdf/sparql/"

    md = f"""# メタデータ精緻化・絞り込みプロセス PRISMAフローレポート

## 1. 概要 (Overview)
- **データ取得日時**: {created_at}
- **SPARQLエンドポイント**: `{endpoint}`
- **初期同定件数 (Identification)**: {total:,} 件
- **最終採択件数 (Included)**: {final_ad:,} 件 (採択率: {final_ad/max(1, total):.1%})
- **総除外件数 (Excluded)**: {final_disc:,} 件 (除外率: {final_disc/max(1, total):.1%})

---

## 2. 系統的絞り込みフロー (PRISMA 2020 Flow Diagram)

```mermaid
flowchart TD
    A["初期同定: Japan Search SPARQL取得 (N = {total:,})"] --> B["Stage 1: データ種別除外 (除外: {type_disc:,} 件)"]
    B --> C["Stage 1 通過母集団 (N = {type_pass:,})"]
    C --> D["Stage 2: ルールベース判定 (合格: {rule_ok:,} 件 / 除外: {rule_ng:,} 件)"]
    D --> E["Stage 3: LLM推論 (投入: {llm_total:,} 件 -> 合格: {llm_pass:,} 件 / 除外: {llm_disc:,} 件)"]
    D -. 合格バイパス .-> F["Stage 4: 専門家査読 (手動修正: {human_ov:,} 件)"]
    E --> F
    F --> G["最終採択データセット (N = {final_ad:,} 件)"]
```

---

## 3. 段階別集計テーブル

| 段階 (Stage) | 投入件数 | 通過・採択件数 | 除外件数 |
| :--- | :---: | :---: | :---: |
| **初期同定 (SPARQL)** | - | **{total:,}** | 0 |
| **Stage 1: データ種別 (Type)** | {total:,} | **{type_pass:,}** | {type_disc:,} |
| **Stage 2: ルール判定 (About/N-gram)** | {type_pass:,} | **{rule_ok:,}** (OK) | {rule_ng:,} |
| **Stage 3: LLM推論 (Grey)** | {llm_total:,} | **{llm_pass:,}** | {llm_disc:,} |
| **Stage 4: 専門家査読** | - | **{final_ad:,}** | - |

---

## 4. 主な除外理由ランキング (Top 10)

"""
    for idx, (r, c) in enumerate(top_reasons, 1):
        md += f"{idx}. **{r}**: {c:,} 件 ({c/max(1, final_disc):.1%})\n"

    return md


class RecordService:
    def _get_db(self, ws_id: str) -> DuckDBManager:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        return DuckDBManager(duckdb_path)

    def query_records(
        self,
        ws_id: str,
        filter_status: str = "すべて",
        search_query: str = "",
        stage: Optional[str] = None,
        target_type: Optional[str] = None,
        provider: Optional[str] = None,
        year_from: Optional[int] = None,
        year_to: Optional[int] = None,
        has_image: Optional[bool] = None,
        creator: Optional[str] = None,
        page: int = 1,
        page_size: int = 50,
        filter_source: Optional[str] = None
    ) -> PaginatedRecordsResponse:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path) or os.path.getsize(duckdb_path) == 0:
            return PaginatedRecordsResponse(total=0, page=page, page_size=page_size, total_pages=0, records=[])

        with self._get_db(ws_id) as db:
            total, raw_records = db.query_records(
                filter_status=filter_status,
                search_query=search_query,
                stage=stage,
                target_type=target_type,
                provider=provider,
                year_from=year_from,
                year_to=year_to,
                has_image=has_image,
                creator=creator,
                page=page,
                page_size=page_size,
                filter_source=filter_source
            )

        total_pages = math.ceil(total / page_size) if total > 0 else 0
        page_abouts = [
            a for r in raw_records for a in (r.get("about_list") or []) if a
        ]
        labels_map = resolve_about_labels_map(page_abouts, prefetch=True, timeout=5.0)
        items = []
        for r in raw_records:
            rec_abouts = r.get("about_list") or []
            rec_labels = {a: labels_map[a] for a in rec_abouts if a in labels_map}
            items.append(RecordItem(**r, about_labels=rec_labels))
        return PaginatedRecordsResponse(
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
            records=items
        )

    def get_review_metrics(self, ws_id: str) -> ReviewMetrics:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return ReviewMetrics()

        with self._get_db(ws_id) as db:
            m = db.get_review_metrics()
            return ReviewMetrics(
                total=m.get("total", 0),
                passed_cnt=m.get("pass_cnt", m.get("passed_cnt", 0)),
                reject_cnt=m.get("reject_cnt", 0),
                override_cnt=m.get("override_cnt", 0),
                null_cnt=m.get("null_cnt", 0)
            )

    def get_facets(self, ws_id: str) -> FacetsResponse:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return FacetsResponse()

        with self._get_db(ws_id) as db:
            stats = db.get_facets_stats()
            return FacetsResponse(
                top_providers=stats.get("top_providers", []),
                era_distribution=stats.get("era_distribution", []),
                has_image_count=stats.get("has_image_count", 0),
                no_image_count=stats.get("no_image_count", 0)
            )

    def update_decision(self, ws_id: str, record_id: str, decision: Optional[str]) -> bool:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path):
            return False

        with self._get_db(ws_id) as db:
            db.set_human_decision(record_id, decision)

        return True

    def export_verified(self, ws_id: str) -> int:
        paths = workspace_service.get_paths(ws_id)
        verified_path = paths["PATH_VERIFIED_JSONL"]
        with self._get_db(ws_id) as db:
            return db.export_human_verified_data(verified_path)

    def get_prisma_report(self, ws_id: str) -> Dict[str, Any]:
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        manifest = get_acquisition_manifest(paths["PATH_ACQUISITION_MANIFEST"])
        stats: Dict[str, Any] = {}
        if os.path.exists(duckdb_path) and os.path.getsize(duckdb_path) > 0:
            with self._get_db(ws_id) as db:
                stats = db.get_prisma_flow_stats() or {}
        markdown = build_prisma_markdown_report(stats, manifest)
        return {
            "stats": stats,
            "manifest": manifest,
            "markdown": markdown
        }

    def export_full_bundle(self, ws_id: str, sync_to_viewer: bool = False) -> Dict[str, Any]:
        """確定JSONL・完全監査証跡CSV・PRISMAレポート・ビューア用JSONを一括生成"""
        paths = workspace_service.get_paths(ws_id)
        duckdb_path = paths["PATH_DUCKDB"]
        if not os.path.exists(duckdb_path) or os.path.getsize(duckdb_path) == 0:
            raise ValueError("エクスポート対象のDuckDBデータが存在しません。先にStep 1を実行してください。")

        verified_path = paths["PATH_VERIFIED_JSONL"]
        audit_csv_path = paths["PATH_AUDIT_TRAIL"]
        prisma_json_path = paths["PATH_PRISMA_SUMMARY"]
        prisma_md_path = os.path.join(paths["DIR_DATA"], "prisma_flow_report.md")
        local_scores_json = paths["PATH_LOCAL_EXPORT_JSON"]

        manifest = get_acquisition_manifest(paths["PATH_ACQUISITION_MANIFEST"])

        with self._get_db(ws_id) as db:
            verified_count = db.export_human_verified_data(verified_path)
            audit_count = db.export_complete_audit_trail_csv(audit_csv_path)
            prisma_stats = db.get_prisma_flow_stats() or {}

            # ビューア用構造化JSON生成
            rows = db.conn.execute("""
                SELECT
                    id, title, description, provider, published_year, creator,
                    coalesce(review_reasons, primary_reason, matched_reason, 'ルール合致') AS p_reason,
                    coalesce(adopted_stage, 'RULE') AS p_stage,
                    raw_json
                FROM metadata_records
                WHERE coalesce(human_decision, CASE WHEN final_decision = 'OK' THEN '合格' ELSE '除外' END) = '合格'
                ORDER BY id;
            """).fetchall()

        viewer_records = []
        for r in rows:
            item_id, title, desc, provider, pub_year, creator, p_reason, p_stage, raw_j = r
            image_url = ""
            if raw_j:
                try:
                    raw_obj = json.loads(raw_j)
                    img_v = raw_obj.get("schema:image", "")
                    if isinstance(img_v, list) and img_v:
                        image_url = str(img_v[0])
                    elif isinstance(img_v, str):
                        image_url = img_v
                except Exception:
                    pass
            viewer_records.append({
                "id": item_id,
                "title": title or "無題資料",
                "description": (desc or "")[:250] or "詳細記述なし",
                "provider": provider or "Japan Search",
                "published_year": pub_year,
                "creator": creator or "",
                "image": image_url,
                "url": item_id if str(item_id).startswith("http") else f"https://jpsearch.go.jp/item/{item_id}",
                "provenance": {
                    "stage": p_stage,
                    "reason": p_reason
                }
            })

        # JSON / Markdown 書き出し
        os.makedirs(os.path.dirname(prisma_json_path), exist_ok=True)
        with open(prisma_json_path, "w", encoding="utf-8") as f:
            json.dump({
                "workspace_id": ws_id,
                "generated_at": datetime.datetime.now().isoformat(),
                "stats": prisma_stats,
                "manifest": manifest
            }, f, ensure_ascii=False, indent=2)

        prisma_md = build_prisma_markdown_report(prisma_stats, manifest)
        with open(prisma_md_path, "w", encoding="utf-8") as f:
            f.write(prisma_md)

        os.makedirs(os.path.dirname(local_scores_json), exist_ok=True)
        with open(local_scores_json, "w", encoding="utf-8") as f:
            json.dump(viewer_records, f, ensure_ascii=False, indent=2)

        synced_viewer_path = None
        if sync_to_viewer:
            import shutil
            viewer_export_path = paths["PATH_EXPORT_JSON"]
            viewer_dir = os.path.dirname(viewer_export_path)
            viewer_data_dir = os.path.join(viewer_dir, "data")
            os.makedirs(viewer_data_dir, exist_ok=True)
            with open(viewer_export_path, "w", encoding="utf-8") as f:
                json.dump(viewer_records, f, ensure_ascii=False, indent=2)
            for src_p, dst_name in [
                (audit_csv_path, "complete_audit_trail.csv"),
                (paths["PATH_ACQUISITION_MANIFEST"], "acquisition_manifest.json"),
                (prisma_json_path, "prisma_flow_summary.json"),
                (prisma_md_path, "prisma_flow_report.md"),
            ]:
                if os.path.exists(src_p):
                    shutil.copy2(src_p, os.path.join(viewer_data_dir, dst_name))
            synced_viewer_path = viewer_export_path

        return {
            "message": f"確定データ {verified_count:,} 件および監査証跡 {audit_count:,} 件を一括出力しました。",
            "verified_count": verified_count,
            "audit_count": audit_count,
            "viewer_count": len(viewer_records),
            "files": {
                "verified_jsonl": verified_path,
                "audit_csv": audit_csv_path,
                "prisma_json": prisma_json_path,
                "prisma_md": prisma_md_path,
                "scores_json": local_scores_json,
                "viewer_scores_json": synced_viewer_path
            },
            "prisma_stats": prisma_stats
        }

    def resolve_download_artifact(self, ws_id: str, artifact: str) -> tuple[str, str, str]:
        """ダウンロード対象成果物の (実パス, ダウンロードファイル名, media_type) を解決"""
        paths = workspace_service.get_paths(ws_id)
        safe_ws = paths["WORKSPACE_ID"]
        mapping = {
            "verified_jsonl": (paths["PATH_VERIFIED_JSONL"], f"{safe_ws}_human_verified_cleaned.jsonl", "application/x-ndjson"),
            "audit_csv": (paths["PATH_AUDIT_TRAIL"], f"{safe_ws}_complete_audit_trail.csv", "text/csv; charset=utf-8"),
            "prisma_json": (paths["PATH_PRISMA_SUMMARY"], f"{safe_ws}_prisma_flow_summary.json", "application/json"),
            "prisma_md": (os.path.join(paths["DIR_DATA"], "prisma_flow_report.md"), f"{safe_ws}_prisma_flow_report.md", "text/markdown; charset=utf-8"),
            "scores_json": (paths["PATH_LOCAL_EXPORT_JSON"], f"{safe_ws}_scores_data.json", "application/json"),
        }
        if artifact in mapping:
            return mapping[artifact]
        if artifact in ("package_recipe_zip", "package_full_zip"):
            export_type = "recipe" if artifact == "package_recipe_zip" else "full"
            zip_path = os.path.join(paths["DIR_EXPORTS"], f"{safe_ws}_{export_type}_package.zip")
            workspace_service.wm.export_package(ws_id, zip_path, export_type=export_type)
            return zip_path, f"{safe_ws}_{export_type}_package.zip", "application/zip"
        raise ValueError(f"未対応の成果物種別です: {artifact}")


record_service = RecordService()

