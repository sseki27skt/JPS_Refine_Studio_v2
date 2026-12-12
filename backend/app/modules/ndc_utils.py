# -*- coding: utf-8 -*-
"""
JS-Refine Studio - NDC ＆ Web NDL Authorities (NDLNA) API 連携 ＆ 超高速ローカルキャッシュ解決ユーティリティ
- NDC 公式 API: https://api-4pccg7v5ma-an.a.run.app/ndc9/{notation}
- NDLNA 公式 API: https://id.ndl.go.jp/auth/ndlna/{auth_id}
"""

import json
import os
import re
import urllib.parse
import requests
from concurrent.futures import ThreadPoolExecutor

# ローカル永続キャッシュファイルのパス（プロジェクトルートの data ディレクトリから安全に解決）
try:
    from ..config import CACHE_DIR as _CONF_CACHE_DIR, NDC_CACHE_FILE as _CONF_NDC, NDLNA_CACHE_FILE as _CONF_NDLNA, NDLC_CACHE_FILE as _CONF_NDLC
    CACHE_DIR = str(_CONF_CACHE_DIR)
    NDC_CACHE_FILE = str(_CONF_NDC)
    NDLNA_CACHE_FILE = str(_CONF_NDLNA)
    NDLC_CACHE_FILE = str(_CONF_NDLC)
except (ImportError, ValueError):
    # フォールバック: プロジェクトルートの data を確実に特定
    _CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
    _PROJ_ROOT = os.path.abspath(os.path.join(_CURRENT_DIR, "..", "..", ".."))
    CACHE_DIR = os.path.join(_PROJ_ROOT, "data")
    NDC_CACHE_FILE = os.path.join(CACHE_DIR, "ndc_api_cache.json")
    NDLNA_CACHE_FILE = os.path.join(CACHE_DIR, "ndlna_api_cache.json")
    NDLC_CACHE_FILE = os.path.join(CACHE_DIR, "ndlc_api_cache.json")

_mem_ndc_cache = {}
_mem_ndlna_cache = {}
_mem_ndlc_cache = {}
_ndc_cache_dirty = False
_ndlna_cache_dirty = False
_ndlc_cache_dirty = False

# 正規表現パターン
_NDC_REGEX = re.compile(r'^(?:ndc(?:[0-9]|10)?[\s:#/_]*)?([0-9]{1,3}(?:\.[0-9]+)?)$', re.IGNORECASE)
_NDL_AUTH_REGEX = re.compile(
    r'^(?:https?://id\.ndl\.go\.jp/auth/(ndlsh|ndlna)/|(ndlsh|ndlna|ndla)[:#/_]*\s*)?(0[0-9]{6,8})$',
    re.IGNORECASE
)
_NDLNA_REGEX = _NDL_AUTH_REGEX  # 後方互換性のためエイリアス維持
_NDLC_PREFIXED_REGEX = re.compile(
    r'^(?:https?://id\.ndl\.go\.jp/class/ndlc/|ndlc[\s:#/_]+)([A-Z]{1,3}(?:-[0-9A-Z]+|[0-9]{1,4}(?:-[0-9A-Z]+)?)?)$',
    re.IGNORECASE
)
_NDLC_BARE_REGEX = re.compile(
    r'^([A-Z]{1,3})(?:([0-9]{1,4}(?:-[0-9A-Z]+)?)|(-[0-9]{1,4}(?:-[0-9A-Z]+)?))?$'
)

# 解決ラベルのローカルメモ化
_resolved_ndc_memo = {}
_resolved_ndlna_memo = {}
_resolved_ndlc_memo = {}


# =============================================================================
# NDC キャッシュ ＆ 解決
# =============================================================================

def _load_ndc_cache():
    global _mem_ndc_cache
    if not _mem_ndc_cache and os.path.exists(NDC_CACHE_FILE):
        try:
            with open(NDC_CACHE_FILE, "r", encoding="utf-8") as f:
                _mem_ndc_cache = json.load(f)
        except Exception:
            _mem_ndc_cache = {}


def save_ndc_cache(force: bool = False):
    global _mem_ndc_cache, _ndc_cache_dirty
    if not force and not _ndc_cache_dirty:
        return
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        tmp = NDC_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_mem_ndc_cache, f, ensure_ascii=False, indent=2)
        os.replace(tmp, NDC_CACHE_FILE)
        _ndc_cache_dirty = False
    except Exception:
        pass


# =============================================================================
# NDC キャッシュ ＆ Web NDL Authorities SPARQL 一括解決
# =============================================================================

# オフライン時・高速初期判定用の NDC 基本マスター辞書 (00〜99)
_NDC_BASE_MASTER = {
    "00": "総記", "01": "図書館・図書館学", "02": "図書・書誌学", "03": "百科事典", "04": "一般論文集・一般講演集",
    "05": "逐次刊行物", "06": "団体", "07": "ジャーナリズム・新聞", "08": "叢書・全集・選集", "09": "貴重書・郷土資料・その他の特別コレクション",
    "10": "哲学", "11": "哲学各論", "12": "東洋思想", "13": "西洋哲学", "14": "心理学",
    "15": "倫理学・道徳", "16": "宗教", "17": "神道", "18": "仏教", "19": "キリスト教",
    "20": "歴史", "21": "日本史", "22": "アジア史・東洋史", "23": "ヨーロッパ史・西洋史", "24": "アフリカ史",
    "25": "北アメリカ史", "26": "南アメリカ史", "27": "オセアニア史・両極地方史", "28": "伝記", "29": "地理・地誌・紀行",
    "30": "社会科学", "31": "政治", "32": "法律", "33": "経済", "34": "財政",
    "35": "統計", "36": "社会", "37": "教育", "38": "風俗習慣・民俗学・民族学", "39": "国防・軍事",
    "40": "自然科学", "41": "数学", "42": "物理学", "43": "化学", "44": "天文学・宇宙科学",
    "45": "地球科学・地学", "46": "生物科学・一般生物学", "47": "植物学", "48": "動物学", "49": "医学・薬学",
    "50": "技術・工学", "51": "建設工学・土木工事", "52": "建築学", "53": "機械工学・原子力工学", "54": "電気工学・電子工学",
    "55": "海洋工学・船舶工学・兵器", "56": "金属工学・鉱山工学", "57": "化学工業", "58": "製造工業", "59": "家政学・生活科学",
    "60": "産業", "61": "農業", "62": "園芸", "63": "蚕糸業", "64": "畜産業・獣医学",
    "65": "林業", "66": "水産業", "67": "商業", "68": "運輸・交通", "69": "通信事業",
    "70": "芸術・美術", "71": "彫刻", "72": "絵画・書道", "73": "版画", "74": "写真・印刷",
    "75": "工芸", "76": "音楽・舞踊", "77": "演劇・映画", "78": "スポーツ・体育", "79": "諸芸・娯楽",
    "80": "言語", "81": "日本語", "82": "中国語・その他の東洋の諸言語", "83": "英語", "84": "ドイツ語",
    "85": "フランス語", "86": "スペイン語", "87": "イタリア語", "88": "ロシア語", "89": "その他の諸言語",
    "90": "文学", "91": "日本文学", "92": "中国文学・その他の東洋文学", "93": "英米文学", "94": "ドイツ文学",
    "95": "フランス文学", "96": "スペイン文学", "97": "イタリア文学", "98": "ロシア・ソヴィエト文学", "99": "その他の諸文学"
}


def _expand_ndc_with_ancestors(code: str) -> list:
    """NDCコードと親コード候補（小数点祖先・3桁整数部）を展開します。"""
    out = [code]
    parts = code.split(".")
    if len(parts) == 2:
        base, dec = parts[0], parts[1]
        for l in range(len(dec) - 1, 0, -1):
            out.append(f"{base}.{dec[:l]}")
        if base:
            out.append(base)
    return out


def fetch_ndc_sparql_batch(ndc_numbers: list, timeout: float = 5.0) -> dict:
    """
    複数の NDC 分類記号（およびその親コード）の公式分類名を以下2段のSPARQLで一括高速取得・キャッシュします:
      1. Japan Search SPARQL (http://jla.or.jp/data/ndc9#{code} 等 -> JLA公式NDC9分類表見出し)
      2. Web NDL Authorities SPARQL (skos:relatedMatch による代表普通件名補完)
    未ヒットの細目（例: 049.1）は2桁へ雑上書きせず 404 として記録し、
    resolve_ndc_label() が最も近い親（049: 雑著 -> 04: 一般論文集・一般講演集）へ正確にフォールバックします。
    """
    global _mem_ndc_cache, _ndc_cache_dirty
    if not ndc_numbers:
        return {}

    _load_ndc_cache()

    to_fetch = set()
    for raw_code in ndc_numbers:
        if not raw_code:
            continue
        c0 = extract_ndc_number(str(raw_code))
        if not c0:
            continue
        for c in _expand_ndc_with_ancestors(c0):
            cached = _mem_ndc_cache.get(c)
            if not cached or cached.get("source") not in ("jps_ndc", "jps_and_ndla"):
                to_fetch.add(c)

    if not to_fetch:
        return _mem_ndc_cache

    # --- 第1段: Japan Search SPARQL から JLA 公式 NDC9 分類表見出しを一括取得 ---
    jps_uri_to_code = {}
    for c in sorted(to_fetch):
        jps_uri_to_code[f"http://jla.or.jp/data/ndc9#{c}"] = c
        if len(c) == 1:
            jps_uri_to_code[f"http://jla.or.jp/data/ndc9#{c}00"] = c
        elif len(c) == 2:
            jps_uri_to_code[f"http://jla.or.jp/data/ndc9#{c}0"] = c

    jps_resolved = set()
    jps_uris = list(jps_uri_to_code.keys())
    for i in range(0, len(jps_uris), 120):
        chunk = jps_uris[i:i + 120]
        values_clause = " ".join([f"<{u}>" for u in chunk])
        jps_query = f"""PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?ndc ?label WHERE {{
  VALUES ?ndc {{ {values_clause} }}
  ?ndc rdfs:label ?label .
}}
"""
        try:
            res = requests.post(
                "https://jpsearch.go.jp/rdf/sparql/",
                data={"query": jps_query, "format": "json"},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=timeout
            )
            if res.status_code == 200:
                bindings = res.json().get("results", {}).get("bindings", [])
                for b in bindings:
                    u_val = b.get("ndc", {}).get("value", "")
                    lbl = b.get("label", {}).get("value", "").strip()
                    if not u_val or not lbl:
                        continue
                    code = jps_uri_to_code.get(u_val)
                    if code and code not in jps_resolved:
                        _mem_ndc_cache[code] = {
                            "status": 200,
                            "label": lbl,
                            "prefLabel": lbl,
                            "uri": u_val,
                            "source": "jps_ndc"
                        }
                        _resolved_ndc_memo.pop(code, None)
                        jps_resolved.add(code)
                        _ndc_cache_dirty = True
        except Exception:
            pass

    # --- 第2段: JPS未ヒット分のみ Web NDL Authorities SPARQL で補完 ---
    remaining = sorted(to_fetch - jps_resolved)
    uri_to_code = {}
    for c in remaining:
        for ver in ["ndc9", "ndc10", "ndc8"]:
            uri_to_code[f"http://id.ndl.go.jp/class/{ver}/{c}"] = c
            if len(c) == 1:
                uri_to_code[f"http://id.ndl.go.jp/class/{ver}/{c}00"] = c
            elif len(c) == 2:
                uri_to_code[f"http://id.ndl.go.jp/class/{ver}/{c}0"] = c

    ndla_resolved = set()
    uri_list = list(uri_to_code.keys())
    endpoint = "https://id.ndl.go.jp/auth/ndla/sparql"
    for i in range(0, len(uri_list), 100):
        chunk = uri_list[i:i + 100]
        values_clause = " ".join([f"<{u}>" for u in chunk])
        sparql_query = f"""PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?ndc ?label WHERE {{
  VALUES ?ndc {{ {values_clause} }}
  ?subj skos:relatedMatch ?ndc ;
        rdfs:label ?label .
}}
"""
        try:
            res = requests.get(
                endpoint,
                params={"query": sparql_query, "format": "json"},
                headers={"Accept": "application/json"},
                timeout=timeout
            )
            if res.status_code == 200:
                bindings = res.json().get("results", {}).get("bindings", [])
                for b in bindings:
                    u_val = b.get("ndc", {}).get("value", "")
                    lbl = b.get("label", {}).get("value", "").strip()
                    if not u_val or not lbl:
                        continue
                    code = uri_to_code.get(u_val)
                    if code and code not in ndla_resolved:
                        _mem_ndc_cache[code] = {
                            "status": 200,
                            "label": lbl,
                            "prefLabel": lbl,
                            "uri": u_val,
                            "source": "jps_and_ndla"
                        }
                        _resolved_ndc_memo.pop(code, None)
                        ndla_resolved.add(code)
                        _ndc_cache_dirty = True
        except Exception:
            pass

    for c in remaining:
        if c not in ndla_resolved:
            if len(c) <= 2:
                base2 = c[:2] if len(c) == 2 else (c + "0")
                lbl = _NDC_BASE_MASTER.get(base2, "")
                _mem_ndc_cache[c] = {
                    "status": 200 if lbl else 404,
                    "label": lbl,
                    "prefLabel": lbl,
                    "uri": f"http://jla.or.jp/data/ndc9#{c}",
                    "source": "jps_and_ndla"
                }
            else:
                _mem_ndc_cache[c] = {
                    "status": 404,
                    "label": "",
                    "prefLabel": "",
                    "uri": f"http://jla.or.jp/data/ndc9#{c}",
                    "source": "jps_and_ndla"
                }
            _resolved_ndc_memo.pop(c, None)
            _ndc_cache_dirty = True

    save_ndc_cache()
    return _mem_ndc_cache


def fetch_ndc_from_api(ndc_num: str, save_immediate: bool = False, allow_network: bool = False) -> dict:
    """単一NDCコードの解決（キャッシュ優先、必要ならSPARQL一括APIを委譲呼び出し）"""
    global _mem_ndc_cache
    if not ndc_num:
        return None
    _load_ndc_cache()
    if ndc_num in _mem_ndc_cache:
        return _mem_ndc_cache[ndc_num]

    # ローカル基本辞書(00〜99)に該当するものがあれば即座に解決
    base2 = ndc_num[:2] if len(ndc_num) >= 2 else (ndc_num + "0")
    if len(ndc_num) <= 2 and base2 in _NDC_BASE_MASTER:
        lbl = _NDC_BASE_MASTER[base2]
        info = {"status": 200, "label": lbl, "prefLabel": lbl, "uri": f"http://id.ndl.go.jp/class/ndc9/{ndc_num}"}
        _mem_ndc_cache[ndc_num] = info
        return info

    if not allow_network:
        return None

    # SPARQL一括APIを単一コードで呼び出し
    fetch_ndc_sparql_batch([ndc_num])
    return _mem_ndc_cache.get(ndc_num)


def extract_ndc_number(text: str) -> str:
    if not text or not isinstance(text, str):
        return None
    s = text.strip()
    m = _NDC_REGEX.match(s)
    if m:
        return m.group(1)
    if re.match(r'^[0-9]{1,3}(?:\.[0-9]+)?$', s):
        return s
    return None


def resolve_ndc_label(ndc_num: str) -> tuple:
    """
    NDC番号から (ラベル, 完全一致フラグ, 解決元コード) を返します。
    完全一致しない細目（例: 049.1, 002.021）は、小数点祖先 -> 3桁目 -> 2桁綱 -> 1桁類
    の順に段階的フォールバックし、必ず上位分類名を返します。
    """
    if not ndc_num:
        return ("", False, "")

    if ndc_num in _resolved_ndc_memo:
        return _resolved_ndc_memo[ndc_num]

    # 1. 完全一致
    info = fetch_ndc_from_api(ndc_num, allow_network=False)
    if info and info.get("status") == 200:
        lbl = info.get("prefLabel") or info.get("label", "")
        if lbl:
            res = (lbl, True, ndc_num)
            _resolved_ndc_memo[ndc_num] = res
            return res

    parts = ndc_num.split(".")
    base = parts[0]

    # 2. 小数点以下を1桁ずつ削って親探索 -> 3桁整数部探索
    if len(parts) == 2:
        decimals = parts[1]
        for l in range(len(decimals) - 1, 0, -1):
            sub_ndc = f"{base}.{decimals[:l]}"
            p_info = fetch_ndc_from_api(sub_ndc, allow_network=False)
            if p_info and p_info.get("status") == 200:
                p_lbl = p_info.get("prefLabel") or p_info.get("label", "")
                if p_lbl:
                    res = (p_lbl, False, sub_ndc)
                    _resolved_ndc_memo[ndc_num] = res
                    return res

        base_info = fetch_ndc_from_api(base, allow_network=False)
        if base_info and base_info.get("status") == 200:
            b_lbl = base_info.get("prefLabel") or base_info.get("label", "")
            if b_lbl:
                res = (b_lbl, False, base)
                _resolved_ndc_memo[ndc_num] = res
                return res

    # 3. 2桁綱（base[:2] / base[:2]+'0'）へフォールバック（3桁・小数点付き両対応）
    if len(base) >= 2:
        code2 = base[:2]
        base2_3d = code2 + "0"
        b2_info = fetch_ndc_from_api(base2_3d, allow_network=False)
        if b2_info and b2_info.get("status") == 200:
            b2_lbl = b2_info.get("prefLabel") or b2_info.get("label", "")
            if b2_lbl:
                res = (b2_lbl, False, code2)
                _resolved_ndc_memo[ndc_num] = res
                return res
        if code2 in _NDC_BASE_MASTER:
            res = (_NDC_BASE_MASTER[code2], False, code2)
            _resolved_ndc_memo[ndc_num] = res
            return res

    # 4. 1桁類（base[:1]）へ最終フォールバック
    if len(base) >= 1:
        code1 = base[0]
        base1_2d = code1 + "0"
        if base1_2d in _NDC_BASE_MASTER:
            res = (_NDC_BASE_MASTER[base1_2d], False, code1)
            _resolved_ndc_memo[ndc_num] = res
            return res

    res = ("", False, "")
    _resolved_ndc_memo[ndc_num] = res
    return res


# =============================================================================
# Web NDL Authorities (NDLNA) キャッシュ ＆ 解決
# =============================================================================

def _load_ndlna_cache():
    global _mem_ndlna_cache
    if not _mem_ndlna_cache and os.path.exists(NDLNA_CACHE_FILE):
        try:
            with open(NDLNA_CACHE_FILE, "r", encoding="utf-8") as f:
                _mem_ndlna_cache = json.load(f)
        except Exception:
            _mem_ndlna_cache = {}


def save_ndlna_cache(force: bool = False):
    global _mem_ndlna_cache, _ndlna_cache_dirty
    if not force and not _ndlna_cache_dirty:
        return
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        tmp = NDLNA_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_mem_ndlna_cache, f, ensure_ascii=False, indent=2)
        os.replace(tmp, NDLNA_CACHE_FILE)
        _ndlna_cache_dirty = False
    except Exception:
        pass


def extract_ndl_auth_info(text: str) -> tuple:
    """
    文字列から NDL 典拠情報（auth_id, auth_type）を抽出。
    例:
      - 'http://id.ndl.go.jp/auth/ndlsh/00573385' -> ('00573385', 'ndlsh')
      - 'ndlna:00054222' -> ('00054222', 'ndlna')
      - '00450717' -> ('00450717', 'unknown')
    """
    if not text or not isinstance(text, str):
        return None
    s = text.strip()
    m = _NDL_AUTH_REGEX.match(s)
    if m:
        t1, t2, auth_id = m.groups()
        auth_type = (t1 or t2 or "unknown").lower()
        if auth_type == "ndla":
            auth_type = "unknown"
        return (auth_id, auth_type)
    return None


def extract_ndlna_id(text: str) -> str:
    """文字列から NDL 典拠ID（例: '00450717'）を抽出（後方互換用）"""
    info = extract_ndl_auth_info(text)
    return info[0] if info else None


def fetch_ndl_authorities_sparql_batch(auth_items: list, timeout: float = 3.0) -> dict:
    """
    SPARQL 1.1 エンドポイント (Virtuoso) を使用し、複数の典拠ID (NDLSH / NDLNA) の
    ラベル（標目名）および読みを1クエリで一括高速取得（Bulk Fetch）してキャッシュします。
    """
    global _mem_ndlna_cache, _ndlna_cache_dirty
    if not auth_items:
        return {}

    _load_ndlna_cache()

    # 未キャッシュのIDとURIリストを構築
    uris_to_fetch = set()
    id_map = {}  # uri -> auth_id
    aids_to_fetch = set()

    for item in auth_items:
        if isinstance(item, tuple):
            aid, atype = item
        else:
            aid = str(item).strip()
            atype = "unknown"

        if not aid:
            continue
        if aid in _mem_ndlna_cache:
            continue

        aids_to_fetch.add(aid)
        if atype == "ndlsh":
            u = f"http://id.ndl.go.jp/auth/ndlsh/{aid}"
            uris_to_fetch.add(u)
            id_map[u] = aid
        elif atype == "ndlna":
            u = f"http://id.ndl.go.jp/auth/ndlna/{aid}"
            uris_to_fetch.add(u)
            id_map[u] = aid
        else:
            # タイプ不明の場合は件名・名称の両方を問い合わせ対象にする
            u_sh = f"http://id.ndl.go.jp/auth/ndlsh/{aid}"
            u_na = f"http://id.ndl.go.jp/auth/ndlna/{aid}"
            uris_to_fetch.add(u_sh)
            uris_to_fetch.add(u_na)
            id_map[u_sh] = aid
            id_map[u_na] = aid

    if not uris_to_fetch:
        return _mem_ndlna_cache

    # 1クエリあたり最大100件ずつ分割して実行
    uri_list = list(uris_to_fetch)
    chunk_size = 100

    for i in range(0, len(uri_list), chunk_size):
        chunk = uri_list[i:i + chunk_size]
        values_clause = " ".join([f"<{u}>" for u in chunk])
        
        sparql_query = f"""PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX xl: <http://www.w3.org/2008/05/skos-xl#>
PREFIX ndl: <http://ndl.go.jp/dcndl/terms/>

SELECT ?uri ?label ?yomi WHERE {{
  VALUES ?uri {{ {values_clause} }}
  OPTIONAL {{ ?uri rdfs:label ?label }}
  OPTIONAL {{
    ?uri xl:prefLabel [ ndl:transcription ?yomi ] .
    FILTER (lang(?yomi) = 'ja-kana' || lang(?yomi) = 'ja-Kana' || lang(?yomi) = 'ja-latn')
  }}
}}
"""
        endpoint = "https://id.ndl.go.jp/auth/ndla/sparql"
        try:
            res = requests.get(
                endpoint,
                params={"query": sparql_query, "format": "json"},
                headers={"Accept": "application/json"},
                timeout=timeout
            )
            if res.status_code == 200:
                data = res.json()
                bindings = data.get("results", {}).get("bindings", [])

                for b in bindings:
                    u_val = b.get("uri", {}).get("value", "")
                    lbl = b.get("label", {}).get("value", "")
                    # labelのないバインディング（別グラフでの不一致など）はスキップ
                    if not u_val or not lbl:
                        continue
                    
                    aid = id_map.get(u_val) or u_val.split("/")[-1]
                    yomi = b.get("yomi", {}).get("value", "")
                    atype = "ndlsh" if "/ndlsh/" in u_val else "ndlna"

                    existing = _mem_ndlna_cache.get(aid, {})
                    cur_lbl = existing.get("label") or lbl
                    cur_yomi = existing.get("yomi") or yomi
                    
                    _mem_ndlna_cache[aid] = {
                        "status": 200,
                        "label": cur_lbl,
                        "prefLabel": cur_lbl,
                        "yomi": cur_yomi,
                        "type": atype,
                        "uri": u_val
                    }
                    _ndlna_cache_dirty = True
        except Exception:
            pass

    # 全クエリ終了後、どのURIでもマッチしなかったIDのみ404として記録
    for aid in aids_to_fetch:
        if aid not in _mem_ndlna_cache:
            _mem_ndlna_cache[aid] = {
                "status": 404,
                "label": "",
                "prefLabel": "",
                "yomi": "",
                "type": "unknown"
            }
            _ndlna_cache_dirty = True

    save_ndlna_cache()
    return _mem_ndlna_cache


def fetch_ndlna_from_api(auth_id: str, save_immediate: bool = False, allow_network: bool = False) -> dict:
    """単一IDの解決（キャッシュ優先、必要ならSPARQL一括取得関数を委譲呼び出し）"""
    global _mem_ndlna_cache
    if not auth_id:
        return None
    _load_ndlna_cache()
    if auth_id in _mem_ndlna_cache:
        return _mem_ndlna_cache[auth_id]

    if not allow_network:
        return None

    # SPARQL一括APIを単一IDで呼び出す
    fetch_ndl_authorities_sparql_batch([auth_id])
    return _mem_ndlna_cache.get(auth_id)


def resolve_ndl_auth_type(auth_id: str) -> str:
    """キャッシュ済みの NDL 典拠種別 ('ndlsh' | 'ndlna' | 'unknown') を返します。"""
    if not auth_id:
        return "unknown"
    _load_ndlna_cache()
    info = _mem_ndlna_cache.get(auth_id)
    if info and info.get("status") == 200:
        t = (info.get("type") or "").lower()
        if t in ("ndlsh", "ndlna"):
            return t
        uri = info.get("uri") or ""
        if "/ndlsh/" in uri:
            return "ndlsh"
        if "/ndlna/" in uri:
            return "ndlna"
    return "unknown"


def resolve_ndlna_label(auth_id: str, allow_network: bool = False) -> str:
    """NDL 典拠ID（NDLNA / NDLSH）から日本語・代表ラベルを取得"""
    if not auth_id:
        return ""
    if auth_id in _resolved_ndlna_memo:
        return _resolved_ndlna_memo[auth_id]

    _load_ndlna_cache()
    info = _mem_ndlna_cache.get(auth_id)
    if not info and allow_network:
        # キャッシュにない場合、即座にSPARQLで単一フェッチを試みる
        fetch_ndl_authorities_sparql_batch([auth_id], timeout=2.0)
        info = _mem_ndlna_cache.get(auth_id)

    if info and info.get("status") == 200:
        lbl = info.get("prefLabel") or info.get("label", "")
        if lbl:
            _resolved_ndlna_memo[auth_id] = lbl
            return lbl

    _resolved_ndlna_memo[auth_id] = ""
    return ""


# =============================================================================
# NDLC (国立国会図書館分類表) キャッシュ ＆ 解決
# =============================================================================

# =============================================================================
# NDLC (国立国会図書館分類表) 主綱・大綱マスター辞書（上位階層フォールバック用）
# =============================================================================
NDLC_CLASS_MASTER = {
    # A: 政治・法律・行政
    "A": "政治・法律・行政",
    "AF": "フランス法",
    "AG": "各国法",
    "AU": "米国法",
    "AZ": "日本法",
    # B: 議会資料
    "B": "議会資料",
    "BG": "各国議会資料",
    "BU": "米国議会資料",
    "BZ": "日本議会資料",
    # C: 法令資料
    "C": "法令資料",
    "CG": "各国法令資料",
    "CU": "米国法令資料",
    "CZ": "日本法令資料",
    # D: 経済・産業
    "D": "経済・産業",
    "DA": "経済学・経済思想",
    "DC": "経済史・事情",
    "DD": "経済政策",
    "DE": "国際経済",
    "DF": "貨幣・金融・保険",
    "DG": "財政",
    "DH": "企業・経営",
    "DK": "運輸・通信・観光",
    "DL": "鉱業・エネルギー・工業",
    "DM": "農業・林業・水産業",
    "DT": "統計",
    # E: 社会・労働
    "E": "社会・労働",
    "EA": "社会科学一般",
    "EB": "社会思想",
    "EC": "社会学",
    "ED": "社会病理",
    "EF": "社会問題",
    "EG": "社会保障・社会福祉",
    "EL": "労働",
    # F: 教育
    "F": "教育",
    "FA": "教育・教育学",
    "FB": "教育史・事情",
    "FC": "学校教育",
    "FD": "高等教育",
    "FG": "特別支援教育",
    "FH": "社会教育",
    "FS": "体育・スポーツ",
    # G: 歴史・地理
    "G": "歴史・地理",
    "GA": "歴史学・考古学・世界史",
    "GB": "日本史",
    "GC": "地方史・誌（日本）",
    "GD": "民俗学（日本）",
    "GE": "アジア史",
    "GF": "アフリカ史",
    "GG": "ヨーロッパ史",
    "GH": "アメリカ史",
    "GJ": "オセアニア史・両極地方史",
    "GK": "伝記",
    # H: 哲学・宗教
    "H": "哲学・宗教",
    "HA": "哲学史・思想史",
    "HB": "東洋思想",
    "HC": "西洋哲学",
    "HD": "現代哲学",
    "HK": "宗教一般",
    "HL": "神道",
    "HM": "仏教",
    "HP": "キリスト教",
    "HR": "その他の宗教",
    # K: 芸術・言語・文学
    "K": "芸術一般",
    "KA": "建築",
    "KB": "彫刻・工芸",
    "KC": "絵画・書道・写真",
    "KD": "音楽・舞踊・演劇・娯楽",
    "KE": "言語・文学一般",
    "KF": "日本語",
    "KG": "日本文学",
    "KH": "日本文学（作品集・現代）",
    "KJ": "アルタイ諸語・朝鮮語等",
    "KK": "中国語・中国文学",
    "KL": "東南アジア・オセアニア諸語・文学",
    "KM": "セム・ハム諸語・アフリカ諸語",
    "KN": "インド・イラン諸語・文学",
    "KP": "ギリシア・ラテン・スラブ諸語・文学",
    "KR": "ロマンス諸語・文学",
    "KS": "ゲルマン諸語・英語・英文学",
    "KT": "アメリカ先住民諸語・人工語等",
    # M: 科学技術一般
    "M": "科学技術一般",
    "MA": "数学",
    "MB": "宇宙科学",
    "MC": "物理学",
    "ME": "地球科学",
    # N: 工学・工業
    "N": "工学・工業",
    "NA": "建設工学",
    "NB": "機械工学",
    "NC": "運輸工学",
    "ND": "電気工学",
    "NG": "原子力工学",
    # P: 化学・繊維・食品・金属
    "P": "化学・化学工業・その他工学",
    "PA": "化学・化学工業",
    "PB": "繊維工学",
    "PC": "食品工学",
    "PD": "金属工学・鉱山工学",
    "PE": "印写工学",
    "PS": "その他の工学・生活科学",
    # R: 生物学・農林水産学
    "R": "生物学・農林水産学",
    "RA": "生物学",
    "RB": "農林水産学",
    # S: 人類学・心理学・医学・薬学
    "S": "人類学・心理学・医学・薬学",
    "SA": "人類学",
    "SB": "心理学",
    "SC": "医学",
    "SD": "薬学",
    # U: 学術一般・ジャーナリズム・図書館・書誌
    "U": "学術一般・図書館・書誌",
    "UA": "学術一般・博物館",
    "UC": "ジャーナリズム",
    "UE": "出版・読書",
    "UG": "情報処理・ドキュメンテーション",
    "UL": "図書館・情報学",
    "UM": "図書・書誌学",
    "UP": "各種の書誌・目録",
    "UR": "百科事典・年鑑",
    "US": "叢書・全集・雑著",
    "UT": "学位論文",
    # V: 特別コレクション
    "V": "特別コレクション",
    "VA": "特別コレクション",
    "VE": "特別コレクション",
    "VG": "特別コレクション",
    # W: 古書・貴重書・準貴重書
    "W": "古書・貴重書・準貴重書",
    "WA": "貴重書",
    "WB": "準貴重書",
    # Y: 簡易整理資料・特殊資料
    "Y": "簡易整理資料・特殊資料",
    "YA": "マイクロ資料",
    "YB": "地図・一枚物・写真等",
    "YC": "マイクロフィルム等",
    "YD": "マイクロフィッシュ等",
    "YE": "機械可読資料・電子資料",
    "YG": "地図",
    "YH": "機械可読資料",
    "YK": "視覚障害者用資料",
    "YL": "録音資料",
    "YM": "楽譜・録音・映像資料",
    "YMZ": "楽譜",
    "YP": "大型図書・画集等",
    "YQ": "大型図書・一枚物",
    "YR": "折り本・巻子本等",
    "YS": "規格・特許等",
    "YT": "録音・映像資料",
    "YU": "組み合わせ資料",
    "YZ": "その他の特殊資料",
    # Z: 逐次刊行物
    "Z": "逐次刊行物（雑誌・新聞）",
}


def resolve_ndlc_broad_label(code: str) -> tuple:
    """
    NDLC 分類記号から上位階層（3文字特殊主綱 → 2文字主綱 → 1文字大綱）の (prefix, label) を返します。
    例: 'HM121' -> ('HM', '仏教'), 'YMZ11' -> ('YMZ', '楽譜'), 'AZ-612' -> ('AZ', '日本法'), 'Y88' -> ('Y', '簡易整理資料・特殊資料')
    """
    c = extract_ndlc_code(code) or (str(code).strip().upper() if code else "")
    m = re.match(r'^([A-Z]{1,3})', c)
    if not m:
        return "", ""
    prefix = m.group(1)
    if len(prefix) == 3 and prefix in NDLC_CLASS_MASTER:
        return prefix, NDLC_CLASS_MASTER[prefix]
    if len(prefix) >= 2 and prefix[:2] in NDLC_CLASS_MASTER:
        return prefix[:2], NDLC_CLASS_MASTER[prefix[:2]]
    if prefix[0] in NDLC_CLASS_MASTER:
        return prefix[0], NDLC_CLASS_MASTER[prefix[0]]
    return prefix, ""


def _load_ndlc_cache():
    global _mem_ndlc_cache
    if not _mem_ndlc_cache and os.path.exists(NDLC_CACHE_FILE):
        try:
            with open(NDLC_CACHE_FILE, "r", encoding="utf-8") as f:
                _mem_ndlc_cache = json.load(f)
        except Exception:
            _mem_ndlc_cache = {}


def save_ndlc_cache(force: bool = False):
    global _mem_ndlc_cache, _ndlc_cache_dirty
    if not force and not _ndlc_cache_dirty:
        return
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        tmp = NDLC_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_mem_ndlc_cache, f, ensure_ascii=False, indent=2)
        os.replace(tmp, NDLC_CACHE_FILE)
        _ndlc_cache_dirty = False
    except Exception:
        pass


def extract_ndlc_code(text: str) -> str:
    """
    文字列から NDLC（国立国会図書館分類表）コードを抽出。
    例:
      - 'http://id.ndl.go.jp/class/ndlc/KD461' -> 'KD461'
      - 'ndlc:KD461' -> 'KD461'
      - 'KB162' -> 'KB162'
      - 'YMZ11' -> 'YMZ11'
      - 'AZ-612' -> 'AZ-612'
      - 'YD' -> 'YD'
    一般語彙（'AKB48', 'KAT-TUN', 'US', 'CD' 等）の誤検出を防ぐため、
    接頭辞なしの裸コードは NDLC_CLASS_MASTER に登録された有効分類体系のみ許可します。
    """
    if not text or not isinstance(text, str):
        return None
    s = text.strip()
    m_pref = _NDLC_PREFIXED_REGEX.match(s)
    if m_pref:
        return m_pref.group(1).upper()

    m_bare = _NDLC_BARE_REGEX.match(s)
    if not m_bare:
        return None

    alpha, num_part, hyphen_num_part = m_bare.group(1), m_bare.group(2), m_bare.group(3)

    # ケース1: 英字1〜2文字 + 数字（例: KB162, HM121, Y88, AF2-841）
    if num_part and len(alpha) <= 2:
        if alpha in NDLC_CLASS_MASTER or alpha[0] in NDLC_CLASS_MASTER:
            return s.upper()
        return None

    # ケース2: 英字3文字 + 数字（例: YMZ11, YMZ311, YMZ511）
    # AKB48 等の誤爆を防ぐため、3文字主綱または Y系2文字主綱に一致するもののみ許可
    if num_part and len(alpha) == 3:
        if alpha in NDLC_CLASS_MASTER or (alpha.startswith("Y") and alpha[:2] in NDLC_CLASS_MASTER):
            return s.upper()
        return None

    # ケース3: 英字2文字 + ハイフン + 数字（例: AZ-612, AU-464, AG-121）
    if hyphen_num_part and len(alpha) == 2:
        if alpha in NDLC_CLASS_MASTER:
            return s.upper()
        return None

    # ケース4: 数字なしの2文字 Y系特殊資料記号（例: YD, YM, YQ, YR, YP）
    if not num_part and not hyphen_num_part and len(alpha) == 2 and alpha.startswith("Y"):
        if alpha in NDLC_CLASS_MASTER:
            return s.upper()
        return None

    return None


def fetch_ndlc_sparql_batch(ndlc_codes: list, timeout: float = 5.0) -> dict:
    """
    複数の NDLC 分類記号の公式ラベルを以下の2段SPARQLで一括高速取得してキャッシュします:
      1. Japan Search SPARQL (http://id.ndl.go.jp/class/ndlc/{code} rdfs:label ?label)
         -> 国立国会図書館分類表の公式階層ラベル（例: '仏教--各宗--南都六宗', '楽譜--声楽'）
      2. Web NDL Authorities SPARQL (skos:relatedMatch による代表普通件名ラベル補完)
    さらに旧ロジックで 404 キャッシュされた未解決コードも自動で再解決します。
    """
    global _mem_ndlc_cache, _ndlc_cache_dirty
    if not ndlc_codes:
        return {}

    _load_ndlc_cache()

    codes_to_fetch = set()
    for item in ndlc_codes:
        if not item:
            continue
        c = extract_ndlc_code(item) if isinstance(item, str) else None
        if not c:
            continue
        cached = _mem_ndlc_cache.get(c)
        # 未キャッシュ、または旧ロジック(source未記録)の404キャッシュは再解決対象にする
        if not cached or (cached.get("status") != 200 and cached.get("source") != "jps_and_ndla"):
            codes_to_fetch.add(c)

    if not codes_to_fetch:
        return _mem_ndlc_cache

    code_list = sorted(codes_to_fetch)
    chunk_size = 100
    jps_resolved = set()

    # --- 第1段: Japan Search SPARQL から NDLC 公式分類見出しを直接一括取得 ---
    for i in range(0, len(code_list), chunk_size):
        chunk = code_list[i:i + chunk_size]
        values_clause = " ".join([f"<http://id.ndl.go.jp/class/ndlc/{c}>" for c in chunk])
        jps_query = f"""PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?ndlc ?label WHERE {{
  VALUES ?ndlc {{ {values_clause} }}
  ?ndlc rdfs:label ?label .
}}
"""
        try:
            res = requests.post(
                "https://jpsearch.go.jp/rdf/sparql/",
                data={"query": jps_query, "format": "json"},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=timeout
            )
            if res.status_code == 200:
                bindings = res.json().get("results", {}).get("bindings", [])
                jps_labels = {}
                for b in bindings:
                    ndlc_uri = b.get("ndlc", {}).get("value", "")
                    lbl = b.get("label", {}).get("value", "").strip()
                    if not ndlc_uri or not lbl:
                        continue
                    c = ndlc_uri.split("/")[-1].upper()
                    if c not in jps_labels:
                        jps_labels[c] = []
                    if lbl not in jps_labels[c]:
                        jps_labels[c].append(lbl)

                for c, lbls in jps_labels.items():
                    _mem_ndlc_cache[c] = {
                        "status": 200,
                        "code": c,
                        "uri": f"http://id.ndl.go.jp/class/ndlc/{c}",
                        "labels": lbls,
                        "display_label": lbls[0],
                        "source": "jps_ndlc"
                    }
                    _resolved_ndlc_memo.pop(c, None)
                    jps_resolved.add(c)
                    _ndlc_cache_dirty = True
        except Exception:
            pass

    # --- 第2段: JPS未ヒット分のみ Web NDL Authorities SPARQL で普通件名ラベル補完 ---
    remaining_codes = [c for c in code_list if c not in jps_resolved]
    for i in range(0, len(remaining_codes), chunk_size):
        chunk = remaining_codes[i:i + chunk_size]
        values_clause = " ".join([f"<http://id.ndl.go.jp/class/ndlc/{c}>" for c in chunk])

        sparql_query = f"""PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?ndlc ?label WHERE {{
  VALUES ?ndlc {{ {values_clause} }}
  ?subj skos:relatedMatch ?ndlc ;
        skos:inScheme <http://id.ndl.go.jp/auth#topicalTerms> ;
        rdfs:label ?label .
}}
"""
        endpoint = "https://id.ndl.go.jp/auth/ndla/sparql"
        try:
            res = requests.get(
                endpoint,
                params={"query": sparql_query, "format": "json"},
                headers={"Accept": "application/json"},
                timeout=timeout
            )
            if res.status_code == 200:
                data = res.json()
                bindings = data.get("results", {}).get("bindings", [])

                fetched_labels = {}
                for b in bindings:
                    ndlc_uri = b.get("ndlc", {}).get("value", "")
                    lbl = b.get("label", {}).get("value", "")
                    if not ndlc_uri or not lbl:
                        continue
                    c = ndlc_uri.split("/")[-1].upper()
                    if c not in fetched_labels:
                        fetched_labels[c] = []
                    if lbl not in fetched_labels[c]:
                        fetched_labels[c].append(lbl)

                for c in chunk:
                    lbls = fetched_labels.get(c, [])
                    disp = ", ".join(lbls[:3])
                    _mem_ndlc_cache[c] = {
                        "status": 200 if lbls else 404,
                        "code": c,
                        "uri": f"http://id.ndl.go.jp/class/ndlc/{c}",
                        "labels": lbls,
                        "display_label": disp,
                        "source": "jps_and_ndla"
                    }
                    _resolved_ndlc_memo.pop(c, None)
                    _ndlc_cache_dirty = True
        except Exception:
            pass

    for c in remaining_codes:
        cur = _mem_ndlc_cache.get(c)
        if not cur or (cur.get("status") != 200 and cur.get("source") != "jps_and_ndla"):
            _mem_ndlc_cache[c] = {
                "status": 404,
                "code": c,
                "uri": f"http://id.ndl.go.jp/class/ndlc/{c}",
                "labels": [],
                "display_label": "",
                "source": "jps_and_ndla"
            }
            _resolved_ndlc_memo.pop(c, None)
            _ndlc_cache_dirty = True

    save_ndlc_cache()
    return _mem_ndlc_cache


def resolve_ndlc_label(code: str, allow_network: bool = False) -> str:
    """
    NDLC 分類記号からラベルを取得します。
    1. キャッシュ/SPARQL で解決済みの詳細分類名（例: '仏教--各宗--南都六宗'）
    2. 詳細名が解決できない場合は、NDLC 主綱・大綱マスター辞書から上位分類名へフォールバック
       （例: 'HM121' -> '仏教 (上位分類: HM)'）
    """
    c = extract_ndlc_code(code)
    if not c:
        return ""
    if c in _resolved_ndlc_memo:
        return _resolved_ndlc_memo[c]

    _load_ndlc_cache()
    info = _mem_ndlc_cache.get(c)
    if (not info or (info.get("status") != 200 and info.get("source") != "jps_and_ndla")) and allow_network:
        fetch_ndlc_sparql_batch([c], timeout=3.0)
        info = _mem_ndlc_cache.get(c)

    if info and info.get("status") == 200:
        lbl = info.get("display_label") or (", ".join(info.get("labels", [])[:3]))
        if lbl:
            _resolved_ndlc_memo[c] = lbl
            return lbl

    # 上位階層（2文字主綱 / 1文字大綱）フォールバック
    broad_prefix, broad_lbl = resolve_ndlc_broad_label(c)
    if broad_lbl:
        fallback_lbl = f"{broad_lbl} (上位分類: {broad_prefix})"
        _resolved_ndlc_memo[c] = fallback_lbl
        return fallback_lbl

    _resolved_ndlc_memo[c] = ""
    return ""


def make_ndlc_url(code: str) -> str:
    """NDLC 分類記号の公式検索URLを生成"""
    c = extract_ndlc_code(code)
    if not c:
        return ""
    return f"https://id.ndl.go.jp/class/ndlc/{c}"


# =============================================================================
# 一括バッチ事前解決 ＆ キャッシュ永続化
# =============================================================================

def prefetch_about_keywords_batch(keywords: list, max_workers: int = 8, max_items: int = 150, timeout: float = 5.0):
    """
    キーワードリストから未解決の NDC / NDLNA / NDLSH / NDLC を抽出し、
    SPARQL 一括クエリで高速取得・キャッシュ化。
    画面描画時のフリーズをゼロにします。
    """
    if not keywords:
        return

    _load_ndc_cache()
    _load_ndlna_cache()
    _load_ndlc_cache()

    ndc_to_fetch = set()
    ndl_to_fetch = set()
    ndlc_to_fetch = set()

    for idx, kw in enumerate(keywords):
        if not kw:
            continue

        # NDLC はSPARQL一括取得が高速なため全件から漏れなく抽出
        ndlc_code = extract_ndlc_code(kw)
        if ndlc_code:
            cached_ndlc = _mem_ndlc_cache.get(ndlc_code)
            if not cached_ndlc or (cached_ndlc.get("status") != 200 and cached_ndlc.get("source") != "jps_and_ndla"):
                ndlc_to_fetch.add(ndlc_code)
            continue

        # NDC もSPARQL一括取得が高速なため全件から漏れなく抽出
        ndc_num = extract_ndc_number(kw)
        if ndc_num:
            for c in _expand_ndc_with_ancestors(ndc_num):
                cached_ndc = _mem_ndc_cache.get(c)
                if not cached_ndc or cached_ndc.get("source") not in ("jps_ndc", "jps_and_ndla"):
                    ndc_to_fetch.add(c)
            continue

        # NDL 典拠 (NDLSH / NDLNA) もSPARQL一括取得が高速なため全件から抽出
        auth_info = extract_ndl_auth_info(kw)
        if auth_info:
            aid, atype = auth_info
            if aid not in _mem_ndlna_cache:
                ndl_to_fetch.add((aid, atype))
            continue

        if idx >= max_items:
            continue

    # NDL 典拠の一括取得 (SPARQL 1クエリ)
    if ndl_to_fetch:
        fetch_ndl_authorities_sparql_batch(list(ndl_to_fetch), timeout=timeout)

    # NDLC の一括取得 (SPARQL)
    if ndlc_to_fetch:
        fetch_ndlc_sparql_batch(list(ndlc_to_fetch), timeout=timeout)

    # NDC の一括取得 (SPARQL)
    if ndc_to_fetch:
        fetch_ndc_sparql_batch(list(ndc_to_fetch), timeout=timeout)

    save_all_caches()


def resolve_about_labels_map(keywords: list, prefetch: bool = True, timeout: float = 5.0) -> dict:
    """
    About キーワード群（NDC / NDLSH / NDLNA / NDLC を含む）に対し、
    生文字列 -> 日本語解決ラベル のマッピング辞書を返します。
    既に自然言語ラベルである語（一般キーワード等）はキーに含めません。
    """
    if not keywords:
        return {}

    unique_kws = list(dict.fromkeys(str(k).strip() for k in keywords if k and str(k).strip()))
    if not unique_kws:
        return {}

    if prefetch:
        prefetch_about_keywords_batch(unique_kws, max_items=len(unique_kws), timeout=timeout)

    labels_map = {}
    for kw in unique_kws:
        ndc_num = extract_ndc_number(kw)
        if ndc_num:
            lbl, is_exact, parent_code = resolve_ndc_label(ndc_num)
            if lbl:
                labels_map[kw] = lbl if is_exact else f"{lbl} (上位:{parent_code})"
            continue

        auth_info = extract_ndl_auth_info(kw)
        if auth_info:
            aid, _ = auth_info
            lbl = resolve_ndlna_label(aid)
            if lbl:
                labels_map[kw] = lbl
            continue

        ndlc_code = extract_ndlc_code(kw)
        if ndlc_code:
            lbl = resolve_ndlc_label(ndlc_code)
            if lbl:
                labels_map[kw] = lbl
            continue

    return labels_map


def save_all_caches():
    """NDC, NDLNA, NDLC のメモリキャッシュをディスクに保存"""
    save_ndc_cache()
    save_ndlna_cache()
    save_ndlc_cache()


# =============================================================================
# 統合フォーマッタ ＆ リンク生成
# =============================================================================

def format_about_keyword_display(kw: str, max_label_len: int = 30, allow_network: bool = False) -> str:
    """
    Aboutキーワードの表示用フォーマット。
    NDC / NDLSH / NDLNA を自動判別し、人間がパッと理解できる日本語ラベルを主役に整形します。
    例:
      - '00573385' -> '図書館 [00573385]'
      - 'ndlsh:00573385' -> '図書館 [ndlsh:00573385]'
      - 'ndlna:00054222' -> '夏目, 漱石, 1867-1916 [ndlna:00054222]'
    """
    if not kw:
        return ""
    
    # 1. NDC の判定
    ndc_num = extract_ndc_number(kw)
    if ndc_num:
        m_pref = re.match(r'^(ndc(?:[0-9]|10)?[\s:#/_]+)', kw.strip(), re.I)
        prefix_tag = f" ({m_pref.group(1).rstrip(' ')}表記)" if m_pref else ""

        label, is_exact, parent_code = resolve_ndc_label(ndc_num)
        if label:
            disp_lbl = label if len(label) <= max_label_len else label[:max_label_len] + "..."
            if is_exact:
                return f"{ndc_num} [{disp_lbl}]{prefix_tag}"
            else:
                return f"{ndc_num} [上位: {parent_code} {disp_lbl}]{prefix_tag}"
        return f"{ndc_num} [NDC分類]{prefix_tag}"

    # 2. NDL 典拠 (NDLSH / NDLNA) の判定
    auth_info = extract_ndl_auth_info(kw)
    if auth_info:
        auth_id, auth_type = auth_info
        auth_lbl = resolve_ndlna_label(auth_id, allow_network=allow_network)
        
        orig_s = kw.strip()
        # 元がプレフィックス付きならそれを維持したタグにする
        if "ndlsh" in orig_s.lower():
            tag = f"ndlsh:{auth_id}"
        elif "ndlna" in orig_s.lower():
            tag = f"ndlna:{auth_id}"
        else:
            tag = auth_id

        if auth_lbl:
            disp_auth = auth_lbl if len(auth_lbl) <= max_label_len else auth_lbl[:max_label_len] + "..."
            # 日本語ラベルを主役に表示！
            return f"{disp_auth} [{tag}]"
        return tag

    # 3. NDLC の判定
    ndlc_code = extract_ndlc_code(kw)
    if ndlc_code:
        ndlc_lbl = resolve_ndlc_label(ndlc_code, allow_network=allow_network)
        orig_s = kw.strip()
        tag = f"ndlc:{ndlc_code}" if "ndlc" in orig_s.lower() else ndlc_code

        if ndlc_lbl:
            disp_lbl = ndlc_lbl if len(ndlc_lbl) <= max_label_len else ndlc_lbl[:max_label_len] + "..."
            return f"{disp_lbl} [{tag}]"
        return f"{tag} [NDLC分類]"

    return kw


def make_ndc_navi_url(ndc_num: str, edition: int = 9) -> str:
    if not ndc_num:
        return ""
    q = urllib.parse.quote(ndc_num)
    if edition == 10:
        return f"https://ndcnavi.i.omu.ac.jp/#/?class={q}"
    return f"https://ndcnavi.i.omu.ac.jp/ndcnavi9/?class={q}"


def make_ndl_auth_url(auth_id: str, auth_type: str = None) -> str:
    """Web NDL Authorities の公式典拠URLを生成（件名・名称を適切に振り分け）"""
    if not auth_id:
        return ""
    if not auth_type or auth_type == "unknown":
        _load_ndlna_cache()
        cached = _mem_ndlna_cache.get(auth_id, {})
        auth_type = cached.get("type", "ndlna")
    
    endpoint_type = "ndlsh" if auth_type == "ndlsh" else "ndlna"
    return f"https://id.ndl.go.jp/auth/{endpoint_type}/{auth_id}"


def make_ndlna_url(auth_id: str) -> str:
    """後方互換用エイリアス"""
    return make_ndl_auth_url(auth_id)


# =============================================================================
# schema:genre / schema:category 向け 2段階厳密ルーティング（公式名前空間＋書式検証）
# =============================================================================

_STRICT_NDC_NS_RE = re.compile(
    r'^(?:https?://jla\.or\.jp/data/ndc[0-9]*#|https?://id\.ndl\.go\.jp/class/ndc[0-9]+/|ndc(?:[0-9]|10)?[:#/_]+)(.+)$',
    re.IGNORECASE
)
_STRICT_NDC_CODE_RE = re.compile(r'^[0-9]{1,3}(?:\.[0-9]+)?$')

_STRICT_NDLC_NS_RE = re.compile(
    r'^(?:https?://id\.ndl\.go\.jp/class/ndlc/|ndlc[:#/_]+)(.+)$',
    re.IGNORECASE
)

_STRICT_NDL_AUTH_NS_RE = re.compile(
    r'^(?:https?://id\.ndl\.go\.jp/auth/(ndlsh|ndlna)/|(ndlsh|ndlna|ndla)[:#/_]+)(0[0-9]{6,8})$',
    re.IGNORECASE
)


def classify_genre_or_category_value(raw_val: str) -> tuple:
    """
    schema:genre / schema:category の生値（URI または文字列）を 2 段階検証で厳密分類します。
    1. 公式名前空間 URI（または明示プレフィックス）で出自を確認
    2. 標準コード書式に一致する場合のみ標準分類コードとして抽出
    それ以外（JPS 独自語彙・半角カナ旧記号・裸の文字列等）は ('other', 表示値) として返却。

    Returns:
        (kind, value):
          - ('ndc', '768.2')
          - ('ndlc', 'KD461')
          - ('ndlsh', '00560933') / ('ndlna', '00054222')
          - ('other', '広告') / ('other', '楽譜') / ('other', 'http://id.ndl.go.jp/class/ndc9/ｳｱ1')
    """
    if not raw_val or not isinstance(raw_val, str):
        return ("other", "")
    s = raw_val.strip()
    if not s:
        return ("other", "")

    # 1. NDC（公式 URI または明示プレフィックス + 厳密数字書式）
    m_ndc = _STRICT_NDC_NS_RE.match(s)
    if m_ndc:
        tail = urllib.parse.unquote(m_ndc.group(1).strip())
        if _STRICT_NDC_CODE_RE.match(tail):
            return ("ndc", tail)
        # 公式 URI 配下でも半角カナ旧記号（ｳｱ1 等）は非標準として 'other' に逃がす
        return ("other", s)

    # 2. NDLC（公式 URI または明示プレフィックス + NDLC_CLASS_MASTER 検証）
    m_ndlc = _STRICT_NDLC_NS_RE.match(s)
    if m_ndlc:
        tail = urllib.parse.unquote(m_ndlc.group(1).strip())
        code = extract_ndlc_code(tail)
        if code:
            return ("ndlc", code)
        return ("other", s)

    # 3. NDL 典拠（公式 URI または明示プレフィックス + 7〜9桁 0 始まり ID）
    m_auth = _STRICT_NDL_AUTH_NS_RE.match(s)
    if m_auth:
        kind = (m_auth.group(1) or m_auth.group(2) or "ndlna").lower()
        if kind == "ndla":
            kind = "ndlna"
        return (kind, m_auth.group(3))

    # 4. 非分類語彙: JPS term/keyword は読みやすい末尾語を抽出し、その他 URI はそのまま保持
    if "jpsearch.go.jp/term/" in s:
        tail = urllib.parse.unquote(s.split("/")[-1].strip())
        return ("other", tail or s)

    return ("other", s)
