# -*- coding: utf-8 -*-
"""
SPARQL取得・LLM推論バックグラウンドジョブ連携サービス
"""
import os
import json
import time
import datetime
import uuid
import re
from typing import Dict, Any, Optional, List

from ..config import PRESETS_DIR
from .workspace_service import workspace_service
from .job_manager import job_manager
from ..modules.llm_query_expander import (
    DATA_ENTITY_URI_PREFIX,
    expand_query_with_llm,
    generate_sparql_queries,
    optimize_keywords_for_regex
)
from ..modules.sparql_collector import (
    build_metadata_for_uris,
    fetch_uris_with_query_func,
    fetch_jps_type_catalog,
    fetch_jps_type_samples,
    save_acquisition_manifest,
    ENDPOINT as SPARQL_ENDPOINT
)
from ..modules.llm_classifier import run_llm_semantic_classification, run_stage2_llm_classification
from ..modules.duckdb_manager import DuckDBManager
from ..schemas.fetch import QueryExpandResponse, FetchParams, FetchPreset


def _resolve_api_base(provider: str, api_base: Optional[str]) -> str:
    """プロバイダに応じた適切なAPIベースURLを解決"""
    if api_base and api_base.strip():
        return api_base.strip()
    prov = (provider or "").lower()
    if prov == "openrouter":
        return "https://openrouter.ai/api/v1"
    if prov == "openai":
        return "https://api.openai.com/v1"
    return os.environ.get("LLM_API_BASE", "http://localhost:1234/v1")


def _resolve_api_key(provider: str, api_key: Optional[str]) -> str:
    """APIキー未指定時にプロバイダ別環境変数から補完"""
    if api_key and api_key.strip():
        return api_key.strip()
    prov = (provider or "").lower()
    if prov == "gemini":
        return os.environ.get("GEMINI_API_KEY", "") or os.environ.get("GOOGLE_API_KEY", "")
    if prov == "openrouter":
        return os.environ.get("OPENROUTER_API_KEY", "")
    if prov == "openai":
        return os.environ.get("OPENAI_API_KEY", "")
    return ""


class FetchService:
    def _ensure_default_preset(self):
        """バックアップ等から標準プリセット（雅楽譜）を自動初期化"""
        preset_file = PRESETS_DIR / "gagaku_score_default.json"
        if not preset_file.exists():
            backup_params = os.path.join(workspace_service.wm.data_root, "backups", "gagaku_score", "data", "current_fetch_params.json")
            if os.path.exists(backup_params):
                try:
                    with open(backup_params, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    preset_data = {
                        "id": "gagaku_score_default",
                        "name": "雅楽譜（過去実績・標準設定）",
                        "description": "初期雅楽譜プロジェクトで使用された実証済みのキーワード・正規表現・NDC除外構成",
                        "params": {
                            "theme": data.get("theme", "雅楽譜"),
                            "keywords": data.get("keywords", []),
                            "ndc_codes": data.get("ndc_codes", []),
                            "exclude_ndc_codes": data.get("exclude_ndc_codes", []),
                            "blacklist_rdf_types": data.get("blacklist_rdf_types", []),
                            "title_regex": data.get("title_regex", ""),
                            "desc_regex": data.get("desc_regex", ""),
                            "domain_definition": data.get("domain_definition", ""),
                            "updated_at": datetime.datetime.now().isoformat()
                        },
                        "created_at": datetime.datetime.now().isoformat()
                    }
                    with open(preset_file, "w", encoding="utf-8") as pf:
                        json.dump(preset_data, pf, ensure_ascii=False, indent=2)
                except Exception:
                    pass

    def get_fetch_params(self, ws_id: str) -> Optional[FetchParams]:
        """ワークスペースの直近保存パラメータを取得"""
        paths = workspace_service.get_paths(ws_id)
        params_file = paths["PATH_CURRENT_PARAMS"]
        if not os.path.exists(params_file):
            return None
        try:
            with open(params_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            return FetchParams(
                theme=data.get("theme", ""),
                keywords=data.get("keywords", []),
                ndc_codes=data.get("ndc_codes", []),
                exclude_ndc_codes=data.get("exclude_ndc_codes", []),
                blacklist_rdf_types=data.get("blacklist_rdf_types", []),
                data_entities_only=data.get("data_entities_only", True),
                title_regex=data.get("title_regex"),
                desc_regex=data.get("desc_regex"),
                domain_definition=data.get("domain_definition"),
                updated_at=data.get("updated_at")
            )
        except Exception:
            return None

    def save_fetch_params(self, ws_id: str, params: FetchParams) -> FetchParams:
        """ワークスペースにパラメータを保存"""
        paths = workspace_service.get_paths(ws_id)
        params_file = paths["PATH_CURRENT_PARAMS"]
        os.makedirs(os.path.dirname(params_file), exist_ok=True)
        now_str = datetime.datetime.now().isoformat()
        params.updated_at = now_str
        with open(params_file, "w", encoding="utf-8") as f:
            json.dump(params.model_dump(), f, ensure_ascii=False, indent=2)
        return params

    def list_presets(self) -> List[FetchPreset]:
        """利用可能な全プリセットを取得"""
        self._ensure_default_preset()
        presets = []
        if PRESETS_DIR.exists():
            for p in sorted(PRESETS_DIR.glob("*.json")):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    presets.append(FetchPreset(**data))
                except Exception:
                    pass
        return presets

    def save_preset(self, name: str, description: str, params: FetchParams) -> FetchPreset:
        """新規プリセットを保存"""
        PRESETS_DIR.mkdir(parents=True, exist_ok=True)
        clean_name = re.sub(r'[^a-zA-Z0-9_\-]', '', name.strip().lower())
        if not clean_name:
            safe_id = f"preset_{uuid.uuid4().hex[:8]}"
        else:
            safe_id = f"{clean_name}_{uuid.uuid4().hex[:6]}"
        preset_file = PRESETS_DIR / f"{safe_id}.json"

        now_str = datetime.datetime.now().isoformat()
        preset = FetchPreset(
            id=safe_id,
            name=name.strip(),
            description=description.strip(),
            params=params,
            created_at=now_str
        )
        with open(preset_file, "w", encoding="utf-8") as f:
            json.dump(preset.model_dump(), f, ensure_ascii=False, indent=2)
        return preset

    def delete_preset(self, preset_id: str) -> bool:
        """プリセットを削除（パストラバーサル防止付き）"""
        safe_id = re.sub(r'[^a-zA-Z0-9_\-]', '', preset_id.strip())
        if not safe_id:
            return False
        preset_file = PRESETS_DIR / f"{safe_id}.json"
        if preset_file.exists():
            preset_file.unlink()
            return True
        return False

    def expand_query(
        self,
        theme: str,
        existing_keywords: Optional[List[str]] = None,
        provider: str = "gemini",
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        model: str = "gemini-4-hydrogen"
    ) -> QueryExpandResponse:
        """LLMによるクエリ拡張"""
        existing = [k.strip() for k in (existing_keywords or []) if k and k.strip()]
        prompt_text = theme.strip()
        if existing:
            prompt_text = f"{prompt_text}\n（既存の参考キーワード: {', '.join(existing[:30])}）"

        resolved_base = _resolve_api_base(provider, api_base)
        resolved_key = _resolve_api_key(provider, api_key)

        exp = expand_query_with_llm(
            theme_prompt=prompt_text,
            provider=provider,
            api_base=resolved_base,
            api_key=resolved_key,
            model=model
        )

        merged_keywords: List[str] = []
        seen = set()
        for kw in list(exp.get("keywords", [])) + existing:
            k_str = str(kw).strip()
            if k_str and k_str not in seen:
                seen.add(k_str)
                merged_keywords.append(k_str)

        if merged_keywords:
            title_regex = "|".join(optimize_keywords_for_regex(merged_keywords))
            multi_char_merged = [k for k in merged_keywords if len(k) >= 2]
            desc_regex = (
                "|".join(optimize_keywords_for_regex(multi_char_merged))
                if multi_char_merged
                else title_regex
            )
        else:
            title_regex = exp.get("title_regex") or ""
            desc_regex = exp.get("desc_regex") or title_regex

        return QueryExpandResponse(
            keywords=merged_keywords,
            ndc_codes=exp.get("ndc_codes", []),
            exclude_ndc_codes=exp.get("exclude_ndc_codes", []),
            domain_definition=exp.get("domain_definition", ""),
            title_regex=title_regex,
            desc_regex=desc_regex,
            is_fallback=bool(exp.get("is_fallback", False)),
            fallback_reason=exp.get("fallback_reason"),
            used_model=exp.get("used_model"),
        )

    def get_type_catalog(self, force_refresh: bool = False) -> List[Dict[str, Any]]:
        """JPSの全 rdf:type とその件数を取得"""
        return fetch_jps_type_catalog(force_refresh=force_refresh)

    def get_type_samples(self, type_uri: str, limit: int = 20) -> List[Dict[str, Any]]:
        """特定の rdf:type を持つ資料の代表実例を取得"""
        return fetch_jps_type_samples(type_uri=type_uri, limit=limit)

    def start_fetch_job(
        self,
        ws_id: str,
        keywords: List[str],
        theme: Optional[str] = "",
        ndc_codes: Optional[List[str]] = None,
        exclude_ndc_codes: Optional[List[str]] = None,
        blacklist_rdf_types: Optional[List[str]] = None,
        data_entities_only: bool = True,
        title_regex: Optional[str] = None,
        desc_regex: Optional[str] = None,
        domain_definition: Optional[str] = None,
        batch_size: int = 10,
        resume: bool = True
    ) -> str:
        """SPARQL一括取得バックグラウンドジョブを起動"""
        ndc_codes = list(ndc_codes or [])
        exclude_ndc_codes = list(exclude_ndc_codes or [])
        blacklist_rdf_types = list(blacklist_rdf_types or [])

        paths = workspace_service.get_paths(ws_id)
        job = job_manager.create_job(ws_id, job_type="sparql_fetch", stage="クエリ生成・URI収集準備中")

        target_uris_csv = paths["PATH_TARGET_URIS"]
        raw_metadata_jsonl = paths["PATH_RAW_METADATA"]
        duckdb_path = paths["PATH_DUCKDB"]
        manifest_path = paths["PATH_ACQUISITION_MANIFEST"]
        job_status_path = paths["PATH_JOB_STATUS"]

        # パラメータの永続化
        effective_title_regex = title_regex if (title_regex and title_regex.strip() and title_regex.strip() != ".*") else "|".join(optimize_keywords_for_regex(keywords))
        effective_desc_regex = desc_regex if (desc_regex and desc_regex.strip() and desc_regex.strip() != ".*") else effective_title_regex

        self.save_fetch_params(
            ws_id=ws_id,
            params=FetchParams(
                theme=theme or "",
                keywords=keywords,
                ndc_codes=ndc_codes,
                exclude_ndc_codes=exclude_ndc_codes,
                blacklist_rdf_types=blacklist_rdf_types,
                data_entities_only=data_entities_only,
                title_regex=effective_title_regex,
                desc_regex=effective_desc_regex,
                domain_definition=domain_definition
            )
        )

        def _fetch_worker(progress_callback=None, should_stop=None):
            if progress_callback:
                progress_callback(0, 0, "SPARQL検索クエリを生成中...")

            expansion_result = {
                "theme": theme or "",
                "keywords": keywords,
                "ndc_codes": ndc_codes,
                "exclude_ndc_codes": exclude_ndc_codes,
                "blacklist_rdf_types": blacklist_rdf_types,
                "data_entities_only": data_entities_only,
                "title_regex": effective_title_regex,
                "desc_regex": effective_desc_regex,
                "domain_definition": domain_definition or ""
            }

            queries = generate_sparql_queries(expansion_result)

            # 取得条件マニフェストを保存（学術的再現性・PRISMA用）
            manifest_queries = []
            for p_name, q_func in queries:
                try:
                    sample_q = q_func(500, 0)
                except Exception:
                    sample_q = ""
                manifest_queries.append({"pattern_name": p_name, "sparql": sample_q})

            manifest_data = {
                "workspace_id": ws_id,
                "created_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "endpoint": SPARQL_ENDPOINT,
                "parameters": expansion_result,
                "queries": manifest_queries,
                "metrics": {
                    "query_count": len(queries),
                    "target_uri_count": 0,
                    "success_count": 0
                }
            }
            save_acquisition_manifest(manifest_data, manifest_path)

            # 2. URI収集 (既存CSVがある＆レジューム指定時はスキップ可能)
            uris: List[str] = []
            if resume and os.path.exists(target_uris_csv) and os.path.getsize(target_uris_csv) > 0:
                with open(target_uris_csv, 'r', encoding='utf-8') as f:
                    uris = [line.strip() for line in f if line.strip() and not line.startswith("uri")]
                if data_entities_only:
                    uris = [u for u in uris if u.startswith(DATA_ENTITY_URI_PREFIX)]
                if progress_callback:
                    progress_callback(len(uris), len(uris), f"既存の対象URIリストをロードしました ({len(uris):,} 件)")
            else:
                if progress_callback:
                    progress_callback(0, len(queries), f"SPARQLエンドポイントへ問い合わせ中 ({len(queries)} クエリ)...")

                uris_set = set()
                for q_idx, (pattern_name, q_func) in enumerate(queries):
                    if should_stop and should_stop():
                        return
                    res_uris, _ = fetch_uris_with_query_func(q_func, pattern_name=pattern_name)
                    if data_entities_only:
                        res_uris = [u for u in res_uris if u.startswith(DATA_ENTITY_URI_PREFIX)]
                    uris_set.update(res_uris)
                    if progress_callback:
                        progress_callback(
                            q_idx + 1,
                            len(queries),
                            f"SPARQLクエリ {q_idx + 1}/{len(queries)} 完了 [{pattern_name}] (発見URI: {len(uris_set):,} 件)"
                        )

                uris = sorted(list(uris_set))
                os.makedirs(os.path.dirname(target_uris_csv), exist_ok=True)
                with open(target_uris_csv, 'w', encoding='utf-8') as f:
                    f.write("uri\n" + "\n".join(uris))

            if not uris:
                raise ValueError("対象となる資料URIが0件でした。検索条件を見直してください。")

            manifest_data["metrics"]["target_uri_count"] = len(uris)
            save_acquisition_manifest(manifest_data, manifest_path)

            if should_stop and should_stop():
                return

            # 3. CONSTRUCT句による3階層メタデータ再帰取得
            total_uris = len(uris)
            if progress_callback:
                progress_callback(0, total_uris, f"3階層トリプルの再帰取得を開始 ({total_uris:,} 件)...")

            start_ts = time.time()

            def _collector_cb(cur, tot=None, *args, **kwargs):
                eff_tot = tot or total_uris
                elapsed = max(0.1, time.time() - start_ts)
                eta = int((eff_tot - cur) / (cur / elapsed)) if cur > 0 and eff_tot > cur else 0
                if progress_callback:
                    progress_callback(cur, eff_tot, f"メタデータ取得進行中 ({cur:,} / {eff_tot:,} 件)", eta=eta)

            build_metadata_for_uris(
                uri_list=uris,
                output_jsonl_path=raw_metadata_jsonl,
                batch_size=batch_size,
                progress_callback=_collector_cb,
                resume=resume,
                status_file=job_status_path,
                manifest_file=manifest_path
            )

            if should_stop and should_stop():
                return

            # 4. DuckDBへの高速バルクインポート
            if progress_callback:
                progress_callback(total_uris, total_uris, "DuckDB高速エンジンにインポート中...")

            with DuckDBManager(duckdb_path) as db:
                imported_cnt = db.import_jsonl(raw_metadata_jsonl)

            if progress_callback:
                progress_callback(total_uris, total_uris, f"全工程完了！初期データセット {imported_cnt:,} 件をインポートしました。")

        job_manager.run_in_background(job.job_id, _fetch_worker)
        return job.job_id

    def start_llm_job(
        self,
        ws_id: str,
        domain_definition: str = "日本の古典籍における楽譜・音楽資料",
        provider: str = "gemini",
        api_base: Optional[str] = None,
        api_key: Optional[str] = "",
        model: str = "gemini-4-hydrogen",
        max_workers: int = 2,
        limit: Optional[int] = None,
        stage2: bool = False
    ) -> str:
        """LLMセマンティック推論ジョブを起動"""
        paths = workspace_service.get_paths(ws_id)
        target_jsonl = paths["PATH_TARGET_FOR_LLM"]
        llm_judgments = paths["PATH_LLM_JUDGMENTS"]
        duckdb_path = paths["PATH_DUCKDB"]

        resolved_base = _resolve_api_base(provider, api_base)
        resolved_key = _resolve_api_key(provider, api_key)

        job_type = "llm_stage2" if stage2 else "llm_classification"
        job = job_manager.create_job(ws_id, job_type=job_type, stage="LLMセマンティック推論準備中")

        def _llm_worker(progress_callback=None, should_stop=None):
            start_ts = time.time()

            def _cb(cur, tot=None, *args, **kwargs):
                eff_tot = tot or 0
                title_hint = str(args[0])[:30] if args else ""
                elapsed = max(0.1, time.time() - start_ts)
                eta = int((eff_tot - cur) / (cur / elapsed)) if cur > 0 and eff_tot > cur else None
                stage_msg = f"LLM判定進行中 ({cur:,} / {eff_tot:,} 件)"
                if title_hint:
                    stage_msg += f" - {title_hint}"
                if progress_callback:
                    progress_callback(cur, eff_tot, stage_msg, eta=eta)

            if stage2:
                if not os.path.exists(llm_judgments):
                    raise FileNotFoundError("Stage 2 再推論の対象となる Stage 1 判定結果 (llm_judgments.jsonl) がまだ存在しません。先に Stage 1 を実行してください。")
                run_stage2_llm_classification(
                    judgments_jsonl_path=llm_judgments,
                    domain_definition=domain_definition,
                    provider=provider,
                    api_base=resolved_base,
                    api_key=resolved_key,
                    model=model,
                    max_workers=max_workers,
                    progress_callback=_cb,
                    should_stop=should_stop
                )
            else:
                if not os.path.exists(target_jsonl):
                    # ルール未適用でも現在のGREY群をDuckDBから書き出して実行可能にする
                    if os.path.exists(duckdb_path):
                        with DuckDBManager(duckdb_path) as db:
                            db.export_split_datasets(
                                output_target_for_llm_jsonl=paths["PATH_TARGET_FOR_LLM"],
                                output_confirmed_ok_jsonl=paths["PATH_CONFIRMED_OK"],
                                output_discarded_csv=paths["PATH_DISCARDED_RULES"]
                            )
                if not os.path.exists(target_jsonl) or os.path.getsize(target_jsonl) == 0:
                    raise ValueError("LLM推論対象（判定保留 GREY 群）が0件です。先にStep 1〜2を実行してください。")

                run_llm_semantic_classification(
                    input_jsonl_path=target_jsonl,
                    output_judgments_path=llm_judgments,
                    domain_definition=domain_definition,
                    provider=provider,
                    api_base=resolved_base,
                    api_key=resolved_key,
                    model=model,
                    limit=limit,
                    max_workers=max_workers,
                    progress_callback=_cb,
                    should_stop=should_stop
                )

            if should_stop and should_stop():
                return

            # DuckDB に判定結果を同期
            if progress_callback:
                progress_callback(100, 100, "DuckDBに推論結果を同期中...")

            with DuckDBManager(duckdb_path) as db:
                synced_cnt = db.sync_llm_judgments(llm_judgments)

            if progress_callback:
                progress_callback(100, 100, f"LLMセマンティック推論が完了しました ({synced_cnt:,} 件同期)。")

        job_manager.run_in_background(job.job_id, _llm_worker)
        return job.job_id


fetch_service = FetchService()
