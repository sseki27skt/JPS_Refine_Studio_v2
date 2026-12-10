# -*- coding: utf-8 -*-
"""
JPS Refine Studio v2.0 - 自己完結型 End-to-End 統合検証スクリプト
特定のローカルワークスペースに依存せず、一時ワークスペースで全パイプラインの契約と整合性を検証します。
"""
import json
import os
import sys
import time
import uuid

# プロジェクトルートと backend をパスに追加
PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BACKEND_DIR = os.path.abspath(os.path.dirname(__file__))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.services.workspace_service import workspace_service
from backend.app.modules.duckdb_manager import DuckDBManager
from backend.app.modules.llm_query_expander import generate_sparql_queries

client = TestClient(app)


def _wait_job_done(job_id: str, timeout_sec: float = 15.0) -> dict:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        res = client.get(f"/api/jobs/{job_id}")
        assert res.status_code == 200, res.text
        data = res.json()
        if data["status"] in ("COMPLETED", "FAILED", "STOPPED"):
            return data
        time.sleep(0.1)
    raise TimeoutError(f"ジョブ {job_id} がタイムアウトしました")


def _seed_sample_records(ws_id: str):
    paths = workspace_service.get_paths(ws_id)
    sample_items = [
        {
            "@id": "https://jpsearch.go.jp/data/test-001",
            "rdfs:label": "雅楽笛譜 巻一",
            "schema:description": "江戸時代の横笛の雅楽譜写本",
            "schema:about": ["768.2", "雅楽", "https://id.ndl.go.jp/auth/ndlsh/00562097"],
            "rdf:type": ["https://jpsearch.go.jp/term/type/和古書"],
            "jps:accessInfo": {"schema:provider": "国立国会図書館"},
            "schema:datePublished": "1820",
            "schema:image": "https://example.org/img1.jpg"
        },
        {
            "@id": "https://jpsearch.go.jp/data/test-002",
            "rdfs:label": "現代医学論文集",
            "schema:description": "内科診療に関する学会記事",
            "schema:about": ["490", "医学"],
            "rdf:type": ["https://jpsearch.go.jp/term/type/記事・論文"],
            "jps:accessInfo": {"schema:provider": "CiNii"},
            "schema:datePublished": "2010"
        },
        {
            "@id": "https://jpsearch.go.jp/data/test-003",
            "rdfs:label": "源氏家譜目録",
            "schema:description": "武家の系図と目録",
            "schema:about": ["288.2", "系譜"],
            "rdf:type": ["https://jpsearch.go.jp/term/type/図書"],
            "jps:accessInfo": {"schema:provider": "東京大学"},
            "schema:datePublished": "1905"
        },
        {
            "@id": "https://jpsearch.go.jp/data/test-004",
            "rdfs:label": "古今音楽考",
            "schema:description": "音楽史に関する記述",
            "schema:about": ["一般主題テスト"],
            "rdf:type": [],
            "jps:accessInfo": {"schema:provider": "京都大学"},
            "schema:datePublished": "1890"
        }
    ]
    raw_path = paths["PATH_RAW_METADATA"]
    os.makedirs(os.path.dirname(raw_path), exist_ok=True)
    with open(raw_path, "w", encoding="utf-8") as f:
        for item in sample_items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")

    with DuckDBManager(paths["PATH_DUCKDB"]) as db:
        inserted = db.import_jsonl(raw_path)
        assert inserted == len(sample_items)


def test_full_pipeline():
    ws_id = f"e2e_test_{uuid.uuid4().hex[:8]}"
    created_preset_id = None

    try:
        print(f"=== [1] 一時ワークスペース作成 ({ws_id}) ＆ 一覧・単体整合性 ===")
        res = client.post("/api/workspaces", json={
            "id": ws_id,
            "name": "E2E自動検証プロジェクト",
            "description": "整合性検証用",
            "research_theme": "日本伝統音楽の楽譜"
        })
        assert res.status_code == 200, res.text

        _seed_sample_records(ws_id)

        ws_single = client.get(f"/api/workspaces/{ws_id}")
        assert ws_single.status_code == 200, ws_single.text
        assert ws_single.json()["has_duckdb"] is True
        assert ws_single.json()["has_raw_metadata"] is True
        print("  ✓ 単体取得の has_duckdb / has_raw_metadata 整合性OK")

        print("\n=== [2] Step 1: Fetchパラメータ保存・復元 ＆ SPARQL生成契約 ===")
        params_payload = {
            "theme": "雅楽譜テスト",
            "keywords": ["雅楽譜", "笛譜"],
            "ndc_codes": ["768"],
            "exclude_ndc_codes": ["49"],
            "blacklist_rdf_types": ["記事・論文", "動物標本"],
            "title_regex": "雅楽譜|笛譜",
            "desc_regex": "雅楽譜|笛譜",
            "domain_definition": "雅楽に関する古典籍楽譜"
        }
        res = client.post(f"/api/workspaces/{ws_id}/fetch/params", json=params_payload)
        assert res.status_code == 200, res.text
        loaded = client.get(f"/api/workspaces/{ws_id}/fetch/params").json()
        assert loaded["blacklist_rdf_types"] == ["記事・論文", "動物標本"]

        # プリセット保存・削除検証
        p_res = client.post("/api/fetch/presets", json={
            "name": f"e2e_preset_{ws_id}",
            "description": "テスト用プリセット",
            "params": params_payload
        })
        assert p_res.status_code == 200, p_res.text
        created_preset_id = p_res.json()["id"]

        # SPARQL生成関数シグネチャ＆タプル戻り値検証（外部通信なし）
        queries = generate_sparql_queries(params_payload)
        assert len(queries) > 0
        for p_name, q_func in queries:
            assert isinstance(p_name, str) and callable(q_func)
            assert "SELECT" in q_func(10, 0).upper()
        print("  ✓ Fetchパラメータ永続化・プリセット・SPARQL生成契約OK")

        print("\n=== [3] Step 2-A: Type統計スキーマ・ルール適用＆空リスト解除 ===")
        res = client.get(f"/api/workspaces/{ws_id}/rules/type")
        assert res.status_code == 200, res.text
        type_stats = res.json()["stats"]
        assert len(type_stats) >= 3
        for item in type_stats:
            assert "type_uri" in item and "short_label" in item and "pct" in item

        # Type除外設定 -> 適用
        assert client.put(f"/api/workspaces/{ws_id}/rules/type", json={"NG": ["記事・論文"], "OK": []}).status_code == 200
        # About & N-gram ルール設定（'除外' 互換正規化と 'OK' 採択含む）
        assert client.put(f"/api/workspaces/{ws_id}/rules/about", json={"rules": {"768.2": "OK", "288.2": "除外"}}).status_code == 200
        assert client.get(f"/api/workspaces/{ws_id}/rules/about").json() == {"768.2": "OK", "288.2": "NG"}
        assert client.put(f"/api/workspaces/{ws_id}/rules/ngram", json={"rules": {"目録": "NG"}}).status_code == 200

        apply_res = client.post(f"/api/workspaces/{ws_id}/rules/apply")
        assert apply_res.status_code == 200, apply_res.text
        job_done = _wait_job_done(apply_res.json()["job_id"])
        assert job_done["status"] == "COMPLETED", job_done

        dash = client.get(f"/api/workspaces/{ws_id}/dashboard").json()
        assert dash["step1_raw"] == 4
        assert dash["step2a_type_survivors"] == 3  # 記事・論文 1件除外

        # Type除外を空リストで解除して再適用 -> 4件生存に戻ること
        assert client.put(f"/api/workspaces/{ws_id}/rules/type", json={"NG": [], "OK": []}).status_code == 200
        apply_res2 = client.post(f"/api/workspaces/{ws_id}/rules/apply")
        job_done2 = _wait_job_done(apply_res2.json()["job_id"])
        assert job_done2["status"] == "COMPLETED", job_done2
        dash2 = client.get(f"/api/workspaces/{ws_id}/dashboard").json()
        assert dash2["step2a_type_survivors"] == 4, f"Type解除失敗: {dash2}"
        print("  ✓ Type統計契約・About/N-gram正規化・Type空リスト解除OK")

        print("\n=== [4] Step 2-B/C: Aboutクラスタ（unassigned含む）＆ 影響レコード検証 ===")
        clusters = client.get(f"/api/workspaces/{ws_id}/rules/about/clusters").json()
        cats = {c["category"] for c in clusters}
        assert "ndc_tree" in cats
        assert "general" in cats
        all_cluster_kws = {kw for c in clusters for kw in c["keywords"]}
        assert "一般主題テスト" in all_cluster_kws, "unassigned キーワードがクラスタから欠落しています"

        # NG影響確認では確定OKとの衝突を検知、OK影響確認では衝突警告0
        imp_ng = client.post(f"/api/workspaces/{ws_id}/rules/impact-records", json={
            "rule_type": "about", "rule_value": "768.2", "rule_action": "NG", "page": 1, "page_size": 20
        }).json()
        assert imp_ng["total_impact_count"] == 1
        assert imp_ng["warning_conflict_count"] == 1

        imp_ok = client.post(f"/api/workspaces/{ws_id}/rules/impact-records", json={
            "rule_type": "about", "rule_value": "768.2", "rule_action": "OK", "page": 1, "page_size": 20
        }).json()
        assert imp_ok["warning_conflict_count"] == 0
        print("  ✓ Aboutクラスタ分類・一般語彙保持・影響レコード衝突判定OK")

        print("\n=== [5] Step 4: 査読ポータル・メトリクス・未処理フィルタ・手動判定リセット ===")
        metrics = client.get(f"/api/workspaces/{ws_id}/records/metrics").json()
        assert metrics["total"] == 4
        assert metrics["passed_cnt"] == 1, f"passed_cnt 不整合: {metrics}"

        # '未処理' フィルタが GREY 群を正しく絞れること
        grey_res = client.get(f"/api/workspaces/{ws_id}/records?filter_status=未処理").json()
        assert grey_res["total"] >= 1

        # 手動判定 (合格) -> cur_status 反映 -> None でクリーンリセット
        target_id = "https://jpsearch.go.jp/data/test-004"
        assert client.post(f"/api/workspaces/{ws_id}/records/decision", json={"record_id": target_id, "human_decision": "合格"}).status_code == 200
        rec_after = client.get(f"/api/workspaces/{ws_id}/records?search_query=test-004").json()["records"][0]
        assert rec_after["cur_status"] == "合格"
        assert rec_after["is_override"] is True

        assert client.post(f"/api/workspaces/{ws_id}/records/decision", json={"record_id": target_id, "human_decision": None}).status_code == 200
        rec_reset = client.get(f"/api/workspaces/{ws_id}/records?search_query=test-004").json()["records"][0]
        assert rec_reset["human_decision"] is None
        assert "手動除外" not in (rec_reset.get("primary_reason") or "")
        print("  ✓ passed_cnt・未処理フィルタ・手動判定＆クリーンリセットOK")

        print("\n=== [6] スナップショット集計＆復元検証 ===")
        snap = client.post(f"/api/workspaces/{ws_id}/snapshots", json={"name": "テスト時点", "description": "検証"}).json()
        assert snap["metrics"]["adopted"] == 1
        assert client.post(f"/api/workspaces/{ws_id}/snapshots/{snap['id']}/restore").status_code == 200
        print("  ✓ スナップショット保存集計・復元OK")

        print("\n=== [7] Step 5: PRISMAレポート・一括監査パッケージ・ダウンロード検証 ===")
        prisma = client.get(f"/api/workspaces/{ws_id}/records/prisma").json()
        assert prisma["stats"]["total_records"] == 4
        assert "flowchart TD" in prisma["markdown"]

        bundle = client.post(f"/api/workspaces/{ws_id}/records/export-bundle", json={"sync_to_viewer": False}).json()
        assert bundle["verified_count"] == 1
        assert bundle["audit_count"] == 4
        assert bundle["viewer_count"] == 1

        for artifact in ("verified_jsonl", "audit_csv", "prisma_json", "prisma_md", "scores_json", "package_recipe_zip"):
            dl = client.get(f"/api/workspaces/{ws_id}/records/export-download/{artifact}")
            assert dl.status_code == 200 and len(dl.content) > 0, f"ダウンロード失敗: {artifact}"
        print("  ✓ PRISMA・監査パッケージ一括出力・全成果物ダウンロードOK")

        print("\n==========================================")
        print("全 End-to-End パイプライン統合テスト完全合格！")
        print("==========================================")
    finally:
        if created_preset_id:
            client.delete(f"/api/fetch/presets/{created_preset_id}")
        client.delete(f"/api/workspaces/{ws_id}")


if __name__ == "__main__":
    test_full_pipeline()
