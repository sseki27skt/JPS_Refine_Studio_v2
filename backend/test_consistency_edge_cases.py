# -*- coding: utf-8 -*-
"""
JPS Refine Studio v2.0 - グループ 1・2 境界条件・整合性・異常系・セキュリティ網羅テスト
"""
import io
import json
import os
import shutil
import sys
import tempfile
import uuid
import zipfile

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.modules.duckdb_manager import DuckDBManager
from backend.app.services.job_manager import JobManager
from backend.app.services.workspace_service import workspace_service
from backend.app.schemas.job import JobStatus

client = TestClient(app)


def test_about_preview_matches_apply_rules_exactly():
    """Test 1: About 影響プレビューと実ルール適用 (apply_rules_fast) の 100% 厳密一致"""
    print("=== [Test 1] About 影響プレビュー vs 実適用 厳密一致検証 ===")
    with tempfile.TemporaryDirectory() as tmpdir:
        raw_path = os.path.join(tmpdir, "raw.jsonl")
        db_path = os.path.join(tmpdir, "test.duckdb")
        items = [
            {"@id": "id:1", "rdfs:label": "雅楽譜一", "schema:about": ["768.2", "雅楽"]},
            {"@id": "id:2", "rdfs:label": "音楽総論", "schema:about": ["ndc9:760", "雅楽--歴史"]},
            {"@id": "id:3", "rdfs:label": "北欧文学", "schema:about": ["976", "雅楽譜"]},
            {"@id": "id:4", "rdfs:label": "古典書誌", "schema:about": ["日本古典楽譜"]},
            {"@id": "id:5", "rdfs:label": "諸芸一般", "schema:about": ["ndc#790"]},
            {"@id": "id:6", "rdfs:label": "囲碁入門", "schema:about": ["795"]},
            {"@id": "id:7", "rdfs:label": "芸術総記", "schema:about": ["ndc#700"]},
        ]
        with open(raw_path, "w", encoding="utf-8") as f:
            for it in items:
                f.write(json.dumps(it, ensure_ascii=False) + "\n")

        with DuckDBManager(db_path) as db:
            db.import_jsonl(raw_path)

            # 1) NDC '76': 768.2 と ndc9:760 に一致し、976 や 790 には一致しないこと
            prev_cnt, _, prev_recs = db.query_impact_records("about", "76", "NG")
            apply_res = db.apply_rules_fast({"76": "NG"}, {})
            assert prev_cnt == 2, f"NDC '76' プレビュー件数不一致: {prev_cnt}"
            assert {r["id"] for r in prev_recs} == {"id:1", "id:2"}
            assert apply_res["ng"] == prev_cnt, f"NDC '76' 実適用不一致: {apply_res}"

            # 1-b) NDC 'ndc#790': 790 のみに一致し、795(囲碁) を巻き込まないこと
            prev_790, _, recs_790 = db.query_impact_records("about", "ndc#790", "NG")
            apply_790 = db.apply_rules_fast({"ndc#790": "NG"}, {})
            assert prev_790 == 1 and {r["id"] for r in recs_790} == {"id:5"}, f"NDC '790' 誤爆検出: {recs_790}"
            assert apply_790["ng"] == 1

            # 1-c) NDC 'ndc#700' および '70': 700 のみに一致し、768.2(雅楽) や 795 を巻き込まないこと
            prev_700, _, recs_700 = db.query_impact_records("about", "ndc#700", "NG")
            assert prev_700 == 1 and {r["id"] for r in recs_700} == {"id:7"}, f"NDC '700' 誤爆検出: {recs_700}"
            prev_70, _, recs_70 = db.query_impact_records("about", "70", "NG")
            assert prev_70 == 1 and {r["id"] for r in recs_70} == {"id:7"}, f"NDC '70' 誤爆検出: {recs_70}"

            # 1-d) NDC '79': 790 と 795 の両方に一致すること
            prev_79, _, recs_79 = db.query_impact_records("about", "79", "NG")
            assert prev_79 == 2 and {r["id"] for r in recs_79} == {"id:5", "id:6"}

            # 2) 2文字語彙 '雅楽': 完全一致('雅楽')と階層区切り('雅楽--歴史')のみ一致し、'雅楽譜'に誤爆しないこと
            prev_cnt2, _, prev_recs2 = db.query_impact_records("about", "雅楽", "NG")
            apply_res2 = db.apply_rules_fast({"雅楽": "NG"}, {})
            assert prev_cnt2 == 2, f"2文字語彙 '雅楽' プレビュー件数不一致: {prev_cnt2}"
            assert {r["id"] for r in prev_recs2} == {"id:1", "id:2"}
            assert apply_res2["ng"] == prev_cnt2

            # 3) 3文字以上語彙 '古典楽': '日本古典楽譜' に部分一致し、プレビューと実適用が一致
            prev_cnt3, _, prev_recs3 = db.query_impact_records("about", "古典楽", "NG")
            apply_res3 = db.apply_rules_fast({"古典楽": "NG"}, {})
            assert prev_cnt3 == 1 and prev_recs3[0]["id"] == "id:4"
            assert apply_res3["ng"] == prev_cnt3

    print("  ✓ NDC前方一致(976非誤爆)・2文字厳密一致・3文字部分一致の完全一致を確認")


def test_ngram_extract_preview_apply_exact_consistency():
    """Test 2: N-gram トークン分割抽出・影響プレビュー・実適用・特殊記号耐性の完全一致"""
    print("=== [Test 2] N-gram 抽出・プレビュー・実適用・特殊文字耐性検証 ===")
    with tempfile.TemporaryDirectory() as tmpdir:
        raw_path = os.path.join(tmpdir, "raw.jsonl")
        db_path = os.path.join(tmpdir, "test.duckdb")
        items = [
            {"@id": "n:1", "rdfs:label": "雅楽 (1820) 笛譜"},
            {"@id": "n:2", "rdfs:label": "100%_test [A]"},
            {"@id": "n:3", "rdfs:label": "1000Xtest"},
            {"@id": "n:4", "rdfs:label": "alpha BETA"},
        ]
        with open(raw_path, "w", encoding="utf-8") as f:
            for it in items:
                f.write(json.dumps(it, ensure_ascii=False) + "\n")

        with DuckDBManager(db_path) as db:
            db.import_jsonl(raw_path)
            ngrams = db.extract_ngrams(min_n=2, max_n=3, top_k=100, exclude_ng=False)
            all_words = {w for lst in ngrams.values() for w, _ in lst}

            # 括弧・数字をまたいだ架空結合語 '楽笛' は生成されないこと
            assert "楽笛" not in all_words, f"架空結合N-gramが生成されました: {all_words}"
            assert "雅楽" in all_words and "笛譜" in all_words

            # 抽出された全 N-gram がプレビュー件数 > 0 かつ実適用件数と完全一致すること
            for w in all_words:
                prev_cnt, _, _ = db.query_impact_records("ngram", w, "NG")
                apply_res = db.apply_rules_fast({}, {w: "NG"})
                assert prev_cnt > 0, f"抽出N-gram '{w}' がプレビューで 0 件"
                assert prev_cnt == apply_res["ng"], f"N-gram '{w}' プレビュー({prev_cnt}) != 実適用({apply_res['ng']})"

            # SQL ワイルドカード記号 '%', '_' の誤爆防止検証
            prev_wild, _, wild_recs = db.query_impact_records("ngram", "100%_", "NG")
            apply_wild = db.apply_rules_fast({}, {"100%_": "NG"})
            assert prev_wild == 1 and wild_recs[0]["id"] == "n:2"
            assert apply_wild["ng"] == 1

            # 大文字小文字区別の厳密一致
            prev_upper, _, _ = db.query_impact_records("ngram", "BETA", "NG")
            prev_lower, _, _ = db.query_impact_records("ngram", "beta", "NG")
            apply_lower = db.apply_rules_fast({}, {"beta": "NG"})
            assert prev_upper == 1
            assert prev_lower == 0 and apply_lower["ng"] == 0

    print("  ✓ トークン分割抽出・全N-gram一致・ワイルドカード耐性・大小文字厳密一致を確認")


def test_job_manager_restart_recovery():
    """Test 3: JobManager の起動時復元および RUNNING ジョブの安全回復検証"""
    print("=== [Test 3] JobManager 再起動復元＆RUNNING自動回復検証 ===")
    with tempfile.TemporaryDirectory() as tmpdir:
        ws_data = os.path.join(tmpdir, "ws_recover", "data")
        os.makedirs(ws_data, exist_ok=True)

        running_file = os.path.join(ws_data, "job_status_sparql_fetch.json")
        with open(running_file, "w", encoding="utf-8") as f:
            json.dump({
                "job_id": "job_running_001",
                "status": "RUNNING",
                "stage": "メタデータ取得中",
                "total_target": 100,
                "processed_count": 40,
                "percentage": 40.0,
                "type": "sparql_fetch"
            }, f, ensure_ascii=False)

        completed_file = os.path.join(ws_data, "job_status_apply_rules.json")
        with open(completed_file, "w", encoding="utf-8") as f:
            json.dump({
                "job_id": "job_done_002",
                "status": "COMPLETED",
                "stage": "完了",
                "total_target": 100,
                "processed_count": 100,
                "percentage": 100.0,
                "type": "apply_rules"
            }, f, ensure_ascii=False)

        jm = JobManager()
        jm._jobs.clear()
        loaded_cnt = jm.load_persisted_jobs(workspaces_root=tmpdir)
        assert loaded_cnt == 2

        j1 = jm.get_job("job_running_001")
        assert j1 is not None
        assert j1.status == JobStatus.STOPPED
        assert "再起動" in (j1.error_message or "")

        # 永続化JSON自体も tmpdir 内で STOPPED へ更新され、本番 WORKSPACES_DIR を汚染していないこと
        with open(running_file, "r", encoding="utf-8") as f:
            persisted_after = json.load(f)
        assert persisted_after["status"] == "STOPPED"
        assert not os.path.exists(os.path.join(workspace_service.wm.workspaces_root, "ws_recover"))

        j2 = jm.get_job("job_done_002")
        assert j2 is not None
        assert j2.status == JobStatus.COMPLETED

    print("  ✓ RUNNINGジョブのSTOPPED安全回復・COMPLETED保持を確認")


def test_zip_import_export_and_security():
    """Test 4: ZIP Export -> Import 往復復元および異常系・Zip Slip 防御検証"""
    print("=== [Test 4] ZIP Export/Import 往復＆異常系・Zip Slip 防御検証 ===")
    src_ws = f"zip_src_{uuid.uuid4().hex[:8]}"
    dst_ws = f"zip_dst_{uuid.uuid4().hex[:8]}"
    evil_ws = f"zip_evil_{uuid.uuid4().hex[:8]}"

    try:
        # 1) ソースワークスペース作成＋ルール＆パラメータ設定
        assert client.post("/api/workspaces", json={"id": src_ws, "name": "元プロジェクト"}).status_code == 200
        assert client.put(f"/api/workspaces/{src_ws}/rules/about", json={"rules": {"768": "OK", "490": "NG"}}).status_code == 200
        assert client.put(f"/api/workspaces/{src_ws}/rules/ngram", json={"rules": {"目録": "NG"}}).status_code == 200
        assert client.post(f"/api/workspaces/{src_ws}/fetch/params", json={
            "theme": "ZIPテスト",
            "keywords": ["雅楽譜"],
            "ndc_codes": ["768"],
            "exclude_ndc_codes": ["49"],
            "blacklist_rdf_types": ["動物標本"]
        }).status_code == 200

        # 2) レシピ ZIP エクスポート
        dl = client.get(f"/api/workspaces/{src_ws}/records/export-download/package_recipe_zip")
        assert dl.status_code == 200 and len(dl.content) > 0

        # 3) ZIP インポート API で別 ID へ復元
        imp = client.post(
            "/api/workspaces/import",
            files={"file": ("recipe.zip", dl.content, "application/zip")},
            data={"ws_id": dst_ws, "name": "復元プロジェクト"}
        )
        assert imp.status_code == 200, imp.text
        assert imp.json()["id"] == dst_ws
        assert imp.json()["name"] == "復元プロジェクト"

        # ルールとパラメータが完全一致で復元されていること
        assert client.get(f"/api/workspaces/{dst_ws}/rules/about").json() == {"768": "OK", "490": "NG"}
        assert client.get(f"/api/workspaces/{dst_ws}/rules/ngram").json() == {"目録": "NG"}
        restored_params = client.get(f"/api/workspaces/{dst_ws}/fetch/params").json()
        assert restored_params["keywords"] == ["雅楽譜"]
        assert restored_params["blacklist_rdf_types"] == ["動物標本"]

        # 4) 異常系: 非ZIP拡張子 -> 400
        bad_ext = client.post("/api/workspaces/import", files={"file": ("not_zip.txt", b"hello", "text/plain")})
        assert bad_ext.status_code == 400

        # 5) 異常系: 破損ZIPバイナリ -> 400
        corrupt_zip = client.post("/api/workspaces/import", files={"file": ("broken.zip", b"not-a-zip-bytes", "application/zip")})
        assert corrupt_zip.status_code == 400

        # 6) 異常系: package_manifest.json 欠損ZIP -> 400
        buf_no_manifest = io.BytesIO()
        with zipfile.ZipFile(buf_no_manifest, "w") as zf:
            zf.writestr("dummy.txt", "abc")
        no_manifest = client.post(
            "/api/workspaces/import",
            files={"file": ("empty.zip", buf_no_manifest.getvalue(), "application/zip")}
        )
        assert no_manifest.status_code == 400

        # 7) セキュリティ: Zip Slip (../../escape.txt) 防御検証
        buf_evil = io.BytesIO()
        with zipfile.ZipFile(buf_evil, "w") as zf:
            zf.writestr("package_manifest.json", json.dumps({
                "version": "1.0",
                "export_type": "recipe",
                "workspace_meta": {"id": evil_ws, "name": "Evil Test"}
            }))
            zf.writestr("../../jps_zipslip_escape_test.txt", "SHOULD_NOT_EXIST")
            zf.writestr("rules/about_rules.json", json.dumps({"768": "OK"}))

        evil_res = client.post(
            "/api/workspaces/import",
            files={"file": ("evil.zip", buf_evil.getvalue(), "application/zip")},
            data={"ws_id": evil_ws}
        )
        assert evil_res.status_code == 200, evil_res.text
        escaped_path = os.path.join(workspace_service.wm.data_root, "jps_zipslip_escape_test.txt")
        escaped_path2 = os.path.join(workspace_service.wm.workspaces_root, "jps_zipslip_escape_test.txt")
        assert not os.path.exists(escaped_path), "Zip Slip がデータルートへ脱出しました！"
        assert not os.path.exists(escaped_path2), "Zip Slip がワークスペースルートへ脱出しました！"
    finally:
        for wid in (src_ws, dst_ws, evil_ws):
            client.delete(f"/api/workspaces/{wid}")

    print("  ✓ ZIP往復復元・非ZIP/破損/マニフェスト欠損400応答・Zip Slip完全防御を確認")


def test_dashboard_resilience_on_corrupted_duckdb():
    """Test 5: 破損DuckDB時のダッシュボード安全フォールバック検証"""
    print("=== [Test 5] 破損DuckDB時のダッシュボード安全応答検証 ===")
    ws_id = f"corrupt_db_{uuid.uuid4().hex[:8]}"
    try:
        assert client.post("/api/workspaces", json={"id": ws_id, "name": "破損DB検証"}).status_code == 200
        paths = workspace_service.get_paths(ws_id)
        with open(paths["PATH_DUCKDB"], "wb") as f:
            f.write(b"CORRUPTED_DUCKDB_BYTES_1234567890")
        res = client.get(f"/api/workspaces/{ws_id}/dashboard")
        assert res.status_code == 200
        assert res.json()["total_records"] == 0
    finally:
        client.delete(f"/api/workspaces/{ws_id}")
    print("  ✓ 破損DB時でも500クラッシュせず警告ログ＋安全フォールバック応答を確認")


def test_plan_a_strict_genre_routing_and_facet_rules():
    """Test 6: schema:genre/category 2段階厳密ルーティング ＆ Step 2-D属性ルール整合性検証"""
    print("=== [Test 6] schema:genre 2段階厳密抽出・属性ファセット除外整合性検証 ===")
    from app.modules.ndc_utils import classify_genre_or_category_value

    # 1) 2段階検証の単体テスト（公式名前空間＋書式検証）
    assert classify_genre_or_category_value("http://jla.or.jp/data/ndc9#768.2") == ("ndc", "768.2")
    assert classify_genre_or_category_value("http://id.ndl.go.jp/class/ndc10/768") == ("ndc", "768")
    assert classify_genre_or_category_value("http://id.ndl.go.jp/class/ndlc/KD24") == ("ndlc", "KD24")
    assert classify_genre_or_category_value("http://id.ndl.go.jp/auth/ndlsh/00560933") == ("ndlsh", "00560933")
    # 半角カナ旧記号や裸の数字・語彙は標準分類へ混入させず 'other' として分離
    assert classify_genre_or_category_value("http://id.ndl.go.jp/class/ndc9/ｳｱ1") == ("other", "http://id.ndl.go.jp/class/ndc9/ｳｱ1")
    assert classify_genre_or_category_value("https://jpsearch.go.jp/term/keyword/広告") == ("other", "広告")
    assert classify_genre_or_category_value("768") == ("other", "768")
    assert classify_genre_or_category_value("KD24") == ("other", "KD24")

    # 2) JSONLインポート -> 自動統合/分離 -> 軸横断残存集計 -> 実適用 -> 影響プレビュー
    tmp_dir = tempfile.mkdtemp(prefix="jps_plan_a_")
    try:
        jsonl_path = os.path.join(tmp_dir, "raw.jsonl")
        db_path = os.path.join(tmp_dir, "store.duckdb")
        records = [
            {
                "@id": "https://jpsearch.go.jp/data/nij11-AD001",
                "rdfs:label": "明治期新聞広告",
                "schema:category": ["https://jpsearch.go.jp/term/keyword/広告"],
                "jps:agential": [{"jps:relationType": "https://jpsearch.go.jp/term/role/制作.広告出稿"}],
                "jps:sourceInfo": {"schema:provider": "国文学研究資料館"},
            },
            {
                "@id": "https://jpsearch.go.jp/data/bibnl-SCORE001",
                "rdfs:label": "雅楽笛譜",
                "schema:genre": [
                    "http://jla.or.jp/data/ndc9#768.2",
                    "http://id.ndl.go.jp/class/ndc9/ｳｱ1",
                    "https://jpsearch.go.jp/term/keyword/楽譜",
                ],
                "schema:isPartOf": ["https://jpsearch.go.jp/collection/gagaku_col"],
                "jps:sourceInfo": {"schema:provider": "国立国会図書館"},
            },
        ]
        with open(jsonl_path, "w", encoding="utf-8") as f:
            for r in records:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

        with DuckDBManager(db_path) as db:
            db.import_jsonl(jsonl_path)

            # schema:genre の正規 NDC (768.2) のみ about_list へ統合され、ｳｱ1・楽譜は genre_list へ分離
            row = db.conn.execute(
                "SELECT about_list, genre_list FROM metadata_records WHERE id = 'https://jpsearch.go.jp/data/bibnl-SCORE001';"
            ).fetchone()
            assert "768.2" in (row[0] or []), f"768.2 が about_list に統合されていません: {row[0]}"
            assert "http://id.ndl.go.jp/class/ndc9/ｳｱ1" not in (row[0] or [])
            assert "http://id.ndl.go.jp/class/ndc9/ｳｱ1" in (row[1] or [])
            assert "楽譜" in (row[1] or [])

            # 軸横断の残存集計: category:広告 をNGにすると source_db:nij11 と relation_type:制作.広告出稿 が自動0件化
            st = db.get_facet_stats_with_residual(ng_rules=["category:広告"], exclude_about_ng=False, exclude_ngram_ng=False)
            assert st["summary"] == {"active_records": 2, "remaining_records": 1, "excluded_by_facets": 1}
            nij = [x for x in st["facets"]["source_db"] if x["value"] == "nij11"][0]
            assert nij["remaining_count"] == 0 and nij["covered_by"] == "category:広告"

            # 実ルール適用 (facet_rules) と影響プレビューの一致
            apply_res = db.apply_rules_fast(
                about_rules={},
                ngram_rules={},
                facet_rules={"category:広告": "NG", "collection:gagaku_col": "OK"},
            )
            assert apply_res["ng"] == 1 and apply_res["ok"] == 1
            tot_imp, _, imp_recs = db.query_impact_records("facet", "category:広告")
            assert tot_imp == 1 and imp_recs[0]["id"] == "https://jpsearch.go.jp/data/nij11-AD001"
            prisma = db.get_prisma_flow_stats()
            assert prisma["rule_ng"] == 1 and prisma["rule_ok"] == 1
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    print("  ✓ 2段階厳密ルーティング・軸横断自動除外・Facet実適用・PRISMA整合性を確認")


if __name__ == "__main__":
    test_about_preview_matches_apply_rules_exactly()
    test_ngram_extract_preview_apply_exact_consistency()
    test_job_manager_restart_recovery()
    test_zip_import_export_and_security()
    test_dashboard_resilience_on_corrupted_duckdb()
    test_plan_a_strict_genre_routing_and_facet_rules()
    print("\n==========================================")
    print("全 境界条件・整合性・異常系・セキュリティテスト完全合格！")
    print("==========================================")
