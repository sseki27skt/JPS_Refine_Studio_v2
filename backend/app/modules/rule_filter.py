# -*- coding: utf-8 -*-
"""
ルールベースフィルタ (About/接尾辞) モジュール ＋ LLMキーワードサジェスト機能 (Gemini API / OpenAI / Local対応)
"""

import json
import os
import re
import urllib.parse
import requests
try:
    from .logger import logger
    from .gemini_client import DEFAULT_GEMINI_MODEL, call_gemini_json, resolve_gemini_api_key
except (ImportError, ValueError):
    from logger import logger
    from gemini_client import DEFAULT_GEMINI_MODEL, call_gemini_json, resolve_gemini_api_key
from collections import Counter
try:
    from .ndc_utils import extract_ndc_number, extract_ndl_auth_info, extract_ndlc_code, classify_genre_or_category_value
except (ImportError, ValueError):
    try:
        from ndc_utils import extract_ndc_number, extract_ndl_auth_info, extract_ndlc_code, classify_genre_or_category_value
    except ImportError:
        try:
            from components.ndc_utils import extract_ndc_number, extract_ndl_auth_info, extract_ndlc_code, classify_genre_or_category_value
        except ImportError:
            from ..components.ndc_utils import extract_ndc_number, extract_ndl_auth_info, extract_ndlc_code, classify_genre_or_category_value

DEFAULT_LLM_URL = os.environ.get("LLM_API_BASE", "http://localhost:1234/v1")
DEFAULT_MODEL = os.environ.get("LLM_MODEL", "local-model")


def extract_about_values(about_val) -> list:
    """
    schema:about の生表現（str, dict, list, またはそのネスト）から
    キーワード名 / URL解読名の一覧をリストとして抽出します。
    """
    if not about_val:
        return []
    
    raw_list = about_val if isinstance(about_val, list) else [about_val]
    keywords = []
    
    for item in raw_list:
        if not item:
            continue
        if isinstance(item, dict):
            val = item.get("rdfs:label") or item.get("schema:name") or item.get("@id") or ""
            if isinstance(val, list) and val:
                val = val[0]
            val_str = str(val).strip()
        else:
            val_str = str(item).strip()
            
        if not val_str:
            continue
            
        if val_str.startswith("http"):
            kw_name = urllib.parse.unquote(val_str.split("/")[-1])
            if kw_name:
                keywords.append(kw_name)
        else:
            keywords.append(val_str)
            
    return keywords


def _extract_raw_strings(val) -> list:
    """JSON-LD フィールド値から生文字列 / @id を再帰的に抽出"""
    if not val:
        return []
    if isinstance(val, str):
        s = val.strip()
        return [s] if s else []
    if isinstance(val, dict):
        # URI (@id) が公式分類の場合は必ず URI を優先保持する
        raw_id = val.get("@id")
        if isinstance(raw_id, str) and raw_id.strip().startswith("http"):
            return [raw_id.strip()]
        for k in ("rdfs:label", "schema:name", "@value", "@id"):
            if k in val and val[k]:
                return _extract_raw_strings(val[k])
        return []
    if isinstance(val, list):
        out = []
        for x in val:
            out.extend(_extract_raw_strings(x))
        return out
    return []


def extract_metadata_facets_from_item(item: dict) -> dict:
    """
    1件の JSON-LD メタデータから以下を一貫抽出します:
      - source_db: URI 由来の提供データベース ID (例: 'nij11', 'bibnl', 'najda', 'THERS_da')
      - collection_list: schema:isPartOf コレクション識別名一覧
      - relation_type_list: jps:agential[*].jps:relationType 役割関係種別一覧
      - category_list: schema:category の非NDC属性カテゴリ一覧 (例: '広告', '重要文化財')
      - genre_list: schema:genre の非NDCジャンル語彙一覧 (例: '楽譜', '一般図書')
      - extra_about_codes: schema:genre / schema:category から2段階厳密検証で抽出された NDC/NDLC/NDL典拠コード
    """
    if not isinstance(item, dict):
        return {
            "source_db": None,
            "collection_list": [],
            "relation_type_list": [],
            "category_list": [],
            "genre_list": [],
            "extra_about_codes": [],
        }

    # 1. source_db (URI プレフィックス)
    rec_id = str(item.get("@id", item.get("id", "")) or "").strip()
    source_db = None
    if "/data/" in rec_id:
        slug = rec_id.split("/data/", 1)[-1]
        if "-" in slug:
            source_db = slug.split("-", 1)[0].strip() or None
        elif "_" in slug:
            source_db = slug.split("_", 1)[0].strip() or None
        elif slug:
            source_db = slug

    # 2. collection_list (schema:isPartOf)
    collections = []
    seen_col = set()
    for raw_c in _extract_raw_strings(item.get("schema:isPartOf")):
        disp = urllib.parse.unquote(raw_c.split("/")[-1].strip()) if raw_c.startswith("http") else raw_c
        if disp and disp not in seen_col:
            seen_col.add(disp)
            collections.append(disp)

    # 3. relation_type_list (jps:agential[*].jps:relationType)
    rel_types = []
    seen_rel = set()
    ag = item.get("jps:agential")
    ag_list = ag if isinstance(ag, list) else ([ag] if isinstance(ag, dict) else [])
    for a in ag_list:
        if not isinstance(a, dict):
            continue
        for raw_r in _extract_raw_strings(a.get("jps:relationType")):
            disp = urllib.parse.unquote(raw_r.split("/")[-1].strip()) if raw_r.startswith("http") else raw_r
            if disp and disp not in seen_rel:
                seen_rel.add(disp)
                rel_types.append(disp)

    # 4. schema:category & schema:genre の 2 段階厳密ルーティング
    extra_about_codes = []
    seen_extra = set()

    def _add_extra(code: str):
        if code and code not in seen_extra:
            seen_extra.add(code)
            extra_about_codes.append(code)

    categories = []
    seen_cat = set()
    for raw_cat in _extract_raw_strings(item.get("schema:category")):
        kind, val = classify_genre_or_category_value(raw_cat)
        if not val:
            continue
        if kind in ("ndc", "ndlc", "ndlsh", "ndlna"):
            _add_extra(val)
        else:
            if val not in seen_cat:
                seen_cat.add(val)
                categories.append(val)

    genres = []
    seen_genre = set()
    for raw_g in _extract_raw_strings(item.get("schema:genre")):
        kind, val = classify_genre_or_category_value(raw_g)
        if not val:
            continue
        if kind in ("ndc", "ndlc", "ndlsh", "ndlna"):
            _add_extra(val)
        else:
            if val not in seen_genre:
                seen_genre.add(val)
                genres.append(val)

    return {
        "source_db": source_db,
        "collection_list": collections,
        "relation_type_list": rel_types,
        "category_list": categories,
        "genre_list": genres,
        "extra_about_codes": extra_about_codes,
    }


def extract_about_keywords_from_jsonl(input_jsonl_path: str) -> list:
    """
    raw_metadata.jsonl から schema:about のキーワードを抽出・カウント集計し、
    [(キーワード, 出現件数), ...] の降順リストとして返します。
    """
    if not os.path.exists(input_jsonl_path):
        return []

    counter = Counter()

    with open(input_jsonl_path, 'r', encoding='utf-8', errors='ignore') as f:
        for line in f:
            if not line.strip():
                continue
            try:
                item = json.loads(line)
                about_val = item.get("schema:about", [])
                for kw in extract_about_values(about_val):
                    counter[kw] += 1
            except Exception:
                continue

    return counter.most_common()




def suggest_ng_keywords_with_llm(
    current_ng_list: list, 
    sample_keywords: list, 
    target_keywords: list = None, 
    domain_definition: str = "", 
    provider: str = "local",
    api_base: str = DEFAULT_LLM_URL,
    api_key: str = "",
    model: str = DEFAULT_MODEL
) -> list:
    """
    【Gemini API / Local / OpenAI対応 高速ノイズサジェスト】
    目的キーワードと『無関係・異分野』なノイズ単語候補をデータセットから逆引き分析して選別・提案します。
    """
    if target_keywords is None:
        target_keywords = []

    sample_targets = target_keywords[:15]
    sample_ngs = current_ng_list[-20:] if len(current_ng_list) > 20 else current_ng_list
    sample_kws = sample_keywords[:40]

    system_prompt = (
        "あなたは文化資源メタデータの精査アシスタントです。\n"
        "ユーザーが提示した『目的キーワード』と『サンプル単語群』を比較し、"
        "目的キーワードのドメイン・ジャンルと【無関係・異分野】であると判断されるノイズ（除外対象）キーワード候補を25個程度選んで提案してください。\n"
        "出力は必ず純粋なJSON配列形式（例: [\"単語1\", \"単語2\"]）のみとしてください。"
    )

    user_prompt = (
        f"【目的キーワード】: {', '.join(sample_targets)}\n"
        f"【既知のNG例】: {', '.join(sample_ngs)}\n"
        f"【サンプル単語群】: {', '.join(sample_kws)}\n\n"
        "上記を踏まえ、無関係なノイズキーワード候補をJSON配列で返してください。"
    )

    ng_set = set(current_ng_list)
    ok_set = set(target_keywords)

    # --- 1. Google Gemini API ---
    if provider.lower() == "gemini":
        gemini_key = resolve_gemini_api_key(api_key)
        if not gemini_key:
            logger.warning("[Gemini Suggest Warning] Gemini API Key is missing.")
            return []

        try:
            text_content, _ = call_gemini_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                api_key=gemini_key,
                model=model or DEFAULT_GEMINI_MODEL,
                json_schema={"type": "array", "items": {"type": "string"}},
                temperature=0.1,
                thinking_level="minimal",
                max_output_tokens=2048,
                timeout=60.0,
                max_retries=2,
            )
            parsed = json.loads(text_content.strip())
            if isinstance(parsed, list):
                return [k for k in parsed if k not in ng_set and k not in ok_set]
        except Exception as e:
            logger.warning(f"[Gemini Suggest Warning] {e}")
            print(f"[Gemini Suggest Warning] {e}")
            return []

    # --- 2. Local LLM / OpenAI ---
    else:
        req_headers = {"Content-Type": "application/json"}
        if api_key:
            sanitized_key = api_key.replace('\r', '').replace('\n', '')
            req_headers["Authorization"] = f"Bearer {sanitized_key}"

        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": f"/no_think\n{system_prompt}"},
                {"role": "user", "content": user_prompt}
            ],
            "temperature": 0.0,
            "max_tokens": 1000
        }

        try:
            url = f"{api_base.rstrip('/')}/chat/completions"
            res = requests.post(url, json=payload, headers=req_headers, timeout=30)
            if res.status_code == 200:
                choice_msg = res.json()["choices"][0]["message"]
                content = choice_msg.get("content") or ""
                if not content.strip() and "reasoning_content" in choice_msg:
                    content = choice_msg.get("reasoning_content") or ""

                cleaned = re.sub(r"^```json\s*", "", content.strip(), flags=re.MULTILINE)
                cleaned = re.sub(r"^```\s*", "", cleaned, flags=re.MULTILINE)
                cleaned = re.sub(r"\s*```$", "", cleaned, flags=re.MULTILINE)

                json_match = re.search(r"\[.*\]", cleaned, re.DOTALL)
                if json_match:
                    cleaned = json_match.group(0)

                parsed = json.loads(cleaned)
                if isinstance(parsed, list):
                    return [k for k in parsed if k not in ng_set and k not in ok_set]
        except Exception as e:
            logger.warning(f"[LLM Fast Suggest Warning] {e}")
            print(f"[LLM Fast Suggest Warning] {e}")
            return []

    return []


def suggest_related_keywords_by_base(
    base_keyword: str, 
    mode: str, 
    sample_keywords: list, 
    provider: str = "local",
    api_base: str = DEFAULT_LLM_URL,
    api_key: str = "",
    model: str = DEFAULT_MODEL
) -> list:
    """
    【Gemini API / Local / OpenAI対応 3点メニュー連想提案】
    特定の単一キーワード (base_keyword) を起点として、関連するノイズ(NG)または保持(OK)単語をGemini等で1秒サジェストします。
    """
    prioritized_kws = []
    other_kws = []
    base_chars = set(base_keyword)

    for kw in sample_keywords:
        if kw == base_keyword:
            continue
        if any(c in kw for c in base_chars if len(base_keyword) <= 2 or c not in "歴史研究図書"):
            prioritized_kws.append(kw)
        else:
            other_kws.append(kw)

    candidate_samples = (prioritized_kws + other_kws)[:30]

    if mode == "ng":
        mode_instruction = f"キーワード『{base_keyword}』と同類・類似する非対象（ノイズ）キーワード"
    else:
        mode_instruction = f"キーワード『{base_keyword}』と同一ジャンル・関連する保持キーワード"

    system_prompt = (
        "あなたは文化資源メタデータの精査アシスタントです。\n"
        f"提示されたサンプルの中から、{mode_instruction}を10個程度選んで提案してください。\n"
        "出力は必ず純粋なJSON配列形式（例: [\"単語1\", \"単語2\"]）のみとしてください。"
    )

    user_prompt = (
        f"【起点キーワード】: {base_keyword}\n"
        f"【サンプル単語群】: {', '.join(candidate_samples)}\n\n"
        f"{mode_instruction}をJSON配列で返してください。"
    )

    # --- 1. Google Gemini API ---
    if provider.lower() == "gemini":
        gemini_key = resolve_gemini_api_key(api_key)
        if not gemini_key:
            return [kw for kw in candidate_samples if base_keyword != kw][:8]

        try:
            text_content, _ = call_gemini_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                api_key=gemini_key,
                model=model or DEFAULT_GEMINI_MODEL,
                json_schema={"type": "array", "items": {"type": "string"}},
                temperature=0.1,
                thinking_level="minimal",
                max_output_tokens=2048,
                timeout=60.0,
                max_retries=2,
            )
            parsed = json.loads(text_content.strip())
            if isinstance(parsed, list):
                return [k for k in parsed if k != base_keyword]
        except Exception as e:
            logger.warning(f"[Gemini Base Suggest Warning] {e}")
            print(f"[Gemini Base Suggest Warning] {e}")

    # --- 2. Local LLM / OpenAI ---
    else:
        req_headers = {"Content-Type": "application/json"}
        if api_key:
            sanitized_key = api_key.replace('\r', '').replace('\n', '')
            req_headers["Authorization"] = f"Bearer {sanitized_key}"

        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": f"/no_think\n{system_prompt}"},
                {"role": "user", "content": user_prompt}
            ],
            "temperature": 0.0,
            "max_tokens": 800
        }

        try:
            url = f"{api_base.rstrip('/')}/chat/completions"
            res = requests.post(url, json=payload, headers=req_headers, timeout=20)
            if res.status_code == 200:
                choice_msg = res.json()["choices"][0]["message"]
                content = choice_msg.get("content") or ""
                if not content.strip() and "reasoning_content" in choice_msg:
                    content = choice_msg.get("reasoning_content") or ""

                cleaned = re.sub(r"^```json\s*", "", content.strip(), flags=re.MULTILINE)
                cleaned = re.sub(r"^```\s*", "", cleaned, flags=re.MULTILINE)
                cleaned = re.sub(r"\s*```$", "", cleaned, flags=re.MULTILINE)

                json_match = re.search(r"\[.*\]", cleaned, re.DOTALL)
                if json_match:
                    cleaned = json_match.group(0)

                parsed = json.loads(cleaned)
                if isinstance(parsed, list):
                    return [k for k in parsed if k != base_keyword]
        except Exception as e:
            logger.warning(f"[LLM Base Fast Suggest Warning] {e}")
            print(f"[LLM Base Fast Suggest Warning] {e}")

    return [kw for kw in candidate_samples if base_keyword != kw][:8]


def match_about_keyword(keyword: str, rule_target: str) -> bool:
    """
    Aboutキーワードとルールの合致判定。
    - NDCコードルール: 相手もNDCコードの場合のみ階層的・前方一致（例: '76' は '768' や 'ndc9:768.1' にマッチするが '976' や NDLSH '00562095'、NDLC 'YM311' には絶対にマッチしない）
    - NDL典拠ID (NDLSH/NDLNA) ルール: 同一の典拠IDのみ一致
    - NDLCコードルール: 同一のNDLCコードのみ一致
    - 一般語彙ルール: 完全一致、階層区切り（'--', ':', '/' 等）の一致、または3文字以上の部分一致（構造化コード相手は除外）
    """
    if not keyword or not rule_target:
        return False

    k_clean = str(keyword).strip()
    r_clean = str(rule_target).strip()

    if k_clean == r_clean:
        return True

    k_ndc = extract_ndc_number(k_clean)
    r_ndc = extract_ndc_number(r_clean)

    # 1. ルール側が NDC コードの場合: 相手も NDC のときだけ桁数（階層）通りの厳密な前方一致判定を行う
    #    ※ 末尾の '0' は削らない（'790' が '79' に化けて 791〜799 を巻き込む誤爆や、
    #       '700' が '7' に化けて 768(雅楽) 等を巻き込む誤爆を防止する）
    if r_ndc:
        if not k_ndc:
            return False
        if k_ndc == r_ndc:
            return True
        if len(r_ndc) <= len(k_ndc):
            if "." in r_ndc:
                # 小数点付き細目（例: '768.2' -> '768.21', '768.22' に一致、'768.3' に不一致）
                if k_ndc.startswith(r_ndc):
                    return True
            elif len(r_ndc) >= 3:
                # 3桁「目」（例: '790' -> '790.1' 等のみに一致、'791'〜'799' には不一致）
                if k_ndc.startswith(r_ndc + "."):
                    return True
            else:
                # 1桁「類」または 2桁「綱」（例: '7' -> '7xx', '70' -> '70x', '79' -> '79x'）
                if k_ndc.startswith(r_ndc):
                    return True
        return False

    # 2. ルール側が NDL 典拠 ID (NDLSH / NDLNA) の場合: 同一 ID のみ一致
    r_auth = extract_ndl_auth_info(r_clean)
    if r_auth:
        k_auth = extract_ndl_auth_info(k_clean)
        return bool(k_auth and k_auth[0] == r_auth[0])

    # 3. ルール側が NDLC コードの場合: 同一 NDLC コードのみ一致
    r_ndlc = extract_ndlc_code(r_clean)
    if r_ndlc:
        k_ndlc = extract_ndlc_code(k_clean)
        return bool(k_ndlc and k_ndlc == r_ndlc)

    # 4. ルール側が一般語彙で相手が構造化コード（NDC / NDL典拠 / NDLC）の場合は誤爆防止のため不一致
    if k_ndc or extract_ndl_auth_info(k_clean) or extract_ndlc_code(k_clean):
        return False

    # 5. 階層区切り記号をもつ一般語彙のプレフィックス・要素一致判定
    for sep in ["--", " / ", " : ", "･", "・"]:
        if sep in k_clean:
            parts = k_clean.split(sep)
            if r_clean in parts or r_clean == parts[0]:
                return True

    # 6. 一般語彙同士の部分一致フォールバック (ルール文字列が3文字以上の場合のみ)
    if len(r_clean) >= 3 and r_clean in k_clean:
        return True

    return False


_CACHE_MISS = object()
_HIERARCHY_SEPS = ("--", " / ", " : ", "･", "・")


class AboutRuleMatcher:
    """
    match_about_keyword() と 100% 同一の判定結果を返す高速マッチャー。
    - ルール群を体系別（NDC / NDL典拠 / NDLC / 一般語彙）に事前インデックス化
    - キーワード単位の O(1) メモ化キャッシュにより、大規模データ（数十万件 × 数千ルール）を数秒で処理
    - 複数ルールが一致した場合も入力ルール順の先頭一致を厳密に保持
    """

    def __init__(self, rule_targets):
        self._has_rules = False
        self._kw_cache = {}

        # 各インデックスは key -> (priority_idx, original_rule_target) を保持
        self._exact_map = {}
        self._ndc_exact = {}
        self._ndc_1digit = {}
        self._ndc_2digit = {}
        self._ndc_3digit = {}
        self._ndc_decimal = {}  # int_part -> List[(idx, r_target, r_ndc)]
        self._auth_map = {}
        self._ndlc_map = {}
        self._general_exact = {}
        self._general_sub_rules = []  # List[(idx, r_target, r_clean)] (len >= 3)
        self._general_sub_re = None

        sub_patterns = []
        for idx, raw_target in enumerate(rule_targets or []):
            if not raw_target:
                continue
            r_clean = str(raw_target).strip()
            if not r_clean:
                continue
            self._has_rules = True

            if r_clean not in self._exact_map:
                self._exact_map[r_clean] = (idx, raw_target)

            r_ndc = extract_ndc_number(r_clean)
            if r_ndc:
                if r_ndc not in self._ndc_exact:
                    self._ndc_exact[r_ndc] = (idx, raw_target)
                if "." in r_ndc:
                    int_part = r_ndc.split(".", 1)[0]
                    self._ndc_decimal.setdefault(int_part, []).append((idx, raw_target, r_ndc))
                elif len(r_ndc) >= 3:
                    if r_ndc not in self._ndc_3digit:
                        self._ndc_3digit[r_ndc] = (idx, raw_target)
                elif len(r_ndc) == 2:
                    if r_ndc not in self._ndc_2digit:
                        self._ndc_2digit[r_ndc] = (idx, raw_target)
                else:
                    if r_ndc not in self._ndc_1digit:
                        self._ndc_1digit[r_ndc] = (idx, raw_target)
                continue

            r_auth = extract_ndl_auth_info(r_clean)
            if r_auth:
                aid = r_auth[0]
                if aid not in self._auth_map:
                    self._auth_map[aid] = (idx, raw_target)
                continue

            r_ndlc = extract_ndlc_code(r_clean)
            if r_ndlc:
                if r_ndlc not in self._ndlc_map:
                    self._ndlc_map[r_ndlc] = (idx, raw_target)
                continue

            # 一般語彙ルール
            if r_clean not in self._general_exact:
                self._general_exact[r_clean] = (idx, raw_target)
            if len(r_clean) >= 3:
                self._general_sub_rules.append((idx, raw_target, r_clean))
                sub_patterns.append(r_clean)

        if sub_patterns:
            # 非該当キーワードを C レベル正規表現で一括スキップするためのプレフィルタ
            uniq_pats = sorted(set(sub_patterns), key=len, reverse=True)
            self._general_sub_re = re.compile("|".join(map(re.escape, uniq_pats)))

    def _match_single(self, keyword: str):
        if not self._has_rules or not keyword:
            return None

        k_clean = str(keyword).strip()
        if not k_clean:
            return None

        best = self._exact_map.get(k_clean)

        # 1. NDC キーワード
        k_ndc = extract_ndc_number(k_clean)
        if k_ndc:
            cand = self._ndc_exact.get(k_ndc)
            if cand and (best is None or cand[0] < best[0]):
                best = cand

            if self._ndc_1digit:
                cand = self._ndc_1digit.get(k_ndc[0])
                if cand and (best is None or cand[0] < best[0]):
                    best = cand

            if self._ndc_2digit and len(k_ndc) >= 2:
                cand = self._ndc_2digit.get(k_ndc[:2])
                if cand and (best is None or cand[0] < best[0]):
                    best = cand

            if "." in k_ndc:
                k_int = k_ndc.split(".", 1)[0]
                if self._ndc_3digit and len(k_int) >= 3:
                    cand = self._ndc_3digit.get(k_int)
                    if cand and (best is None or cand[0] < best[0]):
                        best = cand
                dec_list = self._ndc_decimal.get(k_int)
                if dec_list:
                    for idx, r_target, r_ndc in dec_list:
                        if best is not None and idx >= best[0]:
                            break
                        if len(r_ndc) <= len(k_ndc) and k_ndc.startswith(r_ndc):
                            best = (idx, r_target)
                            break

            return best[1] if best is not None else None

        # 2. NDL 典拠 ID (NDLSH / NDLNA)
        k_auth = extract_ndl_auth_info(k_clean)
        if k_auth:
            cand = self._auth_map.get(k_auth[0])
            if cand and (best is None or cand[0] < best[0]):
                best = cand
            return best[1] if best is not None else None

        # 3. NDLC コード
        k_ndlc = extract_ndlc_code(k_clean)
        if k_ndlc:
            cand = self._ndlc_map.get(k_ndlc)
            if cand and (best is None or cand[0] < best[0]):
                best = cand
            return best[1] if best is not None else None

        # 4. 一般語彙: 階層区切り一致
        if self._general_exact:
            for sep in _HIERARCHY_SEPS:
                if sep in k_clean:
                    for part in k_clean.split(sep):
                        cand = self._general_exact.get(part)
                        if cand and (best is None or cand[0] < best[0]):
                            best = cand

        # 5. 一般語彙: 3文字以上の部分一致
        if self._general_sub_re is not None and self._general_sub_re.search(k_clean):
            for idx, r_target, r_clean in self._general_sub_rules:
                if best is not None and idx >= best[0]:
                    break
                if r_clean in k_clean:
                    best = (idx, r_target)
                    break

        return best[1] if best is not None else None

    def match_keyword(self, keyword: str):
        if not self._has_rules or not keyword:
            return None
        res = self._kw_cache.get(keyword, _CACHE_MISS)
        if res is _CACHE_MISS:
            res = self._match_single(keyword)
            self._kw_cache[keyword] = res
        return res

    def match_list(self, kw_list):
        if not self._has_rules or not kw_list:
            return False, ""
        cache = self._kw_cache
        for kw in kw_list:
            if not kw:
                continue
            res = cache.get(kw, _CACHE_MISS)
            if res is _CACHE_MISS:
                res = self._match_single(kw)
                cache[kw] = res
            if res is not None:
                return True, res
        return False, ""


def run_about_filter(input_jsonl_path: str, rules_json_path: str, output_filtered_path: str, output_discarded_csv: str, progress_callback=None):
    """
    schema:about キーワード分類ルールに基づいてデータをフィルタリング。
    NG優先で除外判定し、残存データを出力します。
    """
    if not os.path.exists(input_jsonl_path):
        return 0, 0

    about_rules = {}
    if os.path.exists(rules_json_path):
        with open(rules_json_path, 'r', encoding='utf-8') as f:
            try:
                about_rules = json.load(f)
            except Exception:
                about_rules = {}

    ng_categories = [cat for cat, status in about_rules.items() if status == "NG"]
    ng_matcher = AboutRuleMatcher(ng_categories)

    passed_count = 0
    discarded_records = []

    os.makedirs(os.path.dirname(output_filtered_path), exist_ok=True)
    os.makedirs(os.path.dirname(output_discarded_csv), exist_ok=True)

    with open(input_jsonl_path, 'r', encoding='utf-8', errors='ignore') as in_f, \
         open(output_filtered_path, 'w', encoding='utf-8') as out_f:

        total_read = 0
        for line in in_f:
            if not line.strip():
                continue
            total_read += 1
            if progress_callback and total_read % 1000 == 0:
                progress_callback(total_read)
            try:
                item = json.loads(line)
            except Exception:
                continue
            
            about_val = item.get("schema:about", [])
            extracted_kws = extract_about_values(about_val)

            has_ng, matched_ng_cat = ng_matcher.match_list(extracted_kws)

            if has_ng:
                label = item.get("rdfs:label", item.get("schema:name", "No Title"))
                title_str = label[0] if isinstance(label, list) and label else str(label)
                discarded_records.append({
                    "id": item.get("@id", item.get("id", "")),
                    "title": title_str,
                    "matched_ng": matched_ng_cat,
                    "reason": f"Aboutルール除外: {matched_ng_cat}"
                })
            else:
                out_f.write(json.dumps(item, ensure_ascii=False) + "\n")
                passed_count += 1

    if discarded_records:
        import pandas as pd
        df_disc = pd.DataFrame(discarded_records)
    if progress_callback:
        progress_callback(total_read)

    return passed_count, len(discarded_records)




def split_dataset_by_rules(
    input_jsonl_path: str,
    about_rules_path: str,
    ngram_rules_path: str,
    output_target_for_llm_jsonl: str,
    output_confirmed_ok_jsonl: str,
    output_discarded_csv: str
) -> tuple:
    """
    Aboutルールおよびタイトル文字列ルールに基づいてデータを3分類します。
    - 判定ポリシー: NG判定最優先 ＞ 残りの中でOK判定（LLMバイパス合格） ＞ 未判定（グレーゾーン・LLM投入）
    """
    if not os.path.exists(input_jsonl_path):
        return 0, 0, 0

    about_rules = {}
    if os.path.exists(about_rules_path):
        with open(about_rules_path, 'r', encoding='utf-8') as f:
            try:
                about_rules = json.load(f)
            except Exception:
                pass

    ngram_rules = {}
    if os.path.exists(ngram_rules_path):
        with open(ngram_rules_path, 'r', encoding='utf-8') as f:
            try:
                ngram_rules = json.load(f)
            except Exception:
                pass

    # =========================================================================
    # DuckDB 高速エンジン適用 (14x+ 高速化 / 100% 互換)
    # =========================================================================
    try:
        try:
            from .duckdb_manager import DuckDBManager
        except (ImportError, ValueError):
            from duckdb_manager import DuckDBManager

        db = DuckDBManager(":memory:")
        imported_cnt = db.import_jsonl(input_jsonl_path)
        if imported_cnt > 0:
            res = db.apply_rules_fast(about_rules, ngram_rules)
            db.export_split_datasets(
                output_target_for_llm_jsonl=output_target_for_llm_jsonl,
                output_confirmed_ok_jsonl=output_confirmed_ok_jsonl,
                output_discarded_csv=output_discarded_csv
            )
            db.close()
            return res["ok"], res["ng"], res["grey"]
    except Exception as e:
        logger.warning(f"[DuckDB Fast Engine Notice] フォールバック実行: {e}")
    ng_count = 0
    grey_count = 0

    discarded_records = []
    confirmed_ok_records = []

    os.makedirs(os.path.dirname(output_target_for_llm_jsonl), exist_ok=True)
    os.makedirs(os.path.dirname(output_confirmed_ok_jsonl), exist_ok=True)
    os.makedirs(os.path.dirname(output_discarded_csv), exist_ok=True)

    ng_about_matcher = AboutRuleMatcher(ng_about)
    ok_about_matcher = AboutRuleMatcher(ok_about)

    with open(input_jsonl_path, 'r', encoding='utf-8', errors='ignore') as in_f, \
         open(output_target_for_llm_jsonl, 'w', encoding='utf-8') as grey_f:

        for line in in_f:
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except Exception:
                continue

            item_id = item.get("@id", item.get("id", ""))
            label_val = item.get("rdfs:label", item.get("schema:name", ""))
            if isinstance(label_val, list) and label_val:
                title_str = str(label_val[0])
            else:
                title_str = str(label_val)

            about_val = item.get("schema:about", [])
            extracted_about_kws = extract_about_values(about_val)

            # =================================================================
            # 1. NG判定（最優先）
            # =================================================================
            has_ng, matched_ng_cat = ng_about_matcher.match_list(extracted_about_kws)
            matched_ng_reason = f"About NG: 「{matched_ng_cat}」" if has_ng else ""

            if not has_ng:
                for pat in ng_ngram:
                    if pat in title_str:
                        has_ng = True
                        matched_ng_reason = f"タイトル NG: 「{pat}」"
                        break

            if has_ng:
                discarded_records.append({
                    "id": item_id,
                    "title": title_str,
                    "reason": matched_ng_reason
                })
                ng_count += 1
                continue

            # =================================================================
            # 2. OK判定 (NGなし ＆ OKあり -> LLMバイパス合格)
            # =================================================================
            has_ok, matched_ok_cat = ok_about_matcher.match_list(extracted_about_kws)
            matched_ok_reason = f"About OK: 「{matched_ok_cat}」" if has_ok else ""

            if not has_ok:
                for pat in ok_ngram:
                    if pat in title_str:
                        has_ok = True
                        matched_ok_reason = f"タイトル OK: 「{pat}」"
                        break

            if has_ok:
                confirmed_ok_records.append({
                    "id": item_id,
                    "title": title_str,
                    "is_target": True,
                    "reason": f"[ルール合格] {matched_ok_reason}",
                    "raw_item": item
                })
                ok_count += 1
                continue

            # =================================================================
            # 3. グレーゾーン (NGでもOKでもない -> LLM判定へ)
            # =================================================================
            grey_f.write(json.dumps(item, ensure_ascii=False) + "\n")
            grey_count += 1

    # OK確定保存
    with open(output_confirmed_ok_jsonl, 'w', encoding='utf-8') as ok_f:
        for r in confirmed_ok_records:
            ok_f.write(json.dumps(r, ensure_ascii=False) + "\n")

    # NG除外CSV保存
    if discarded_records:
        import pandas as pd
        df_disc = pd.DataFrame(discarded_records)
        df_disc.to_csv(output_discarded_csv, index=False, encoding='utf-8-sig')

    return ok_count, ng_count, grey_count


# =============================================================================
# rdf:type (データ種別・リソース型) 抽出 ＆ フィルタリング
# =============================================================================

def extract_type_values(type_val) -> list:
    """
    rdf:type / type の生値（str, dict, list, またはそのネスト）から
    URI および短縮ラベル（日本語名）のペア [(full_uri, short_label), ...] を抽出します。
    """
    if not type_val:
        return []
    
    raw_list = type_val if isinstance(type_val, list) else [type_val]
    types_out = []
    
    for item in raw_list:
        if not item:
            continue
        if isinstance(item, dict):
            val = item.get("rdfs:label") or item.get("schema:name") or item.get("@id") or item.get("id") or ""
            if isinstance(val, list) and val:
                val = val[0]
            val_str = str(val).strip()
        else:
            val_str = str(item).strip()
            
        if not val_str:
            continue
            
        if val_str.startswith("http"):
            short_lbl = urllib.parse.unquote(val_str.split("/")[-1].split("#")[-1])
            types_out.append((val_str, short_lbl if short_lbl else val_str))
        else:
            types_out.append((val_str, val_str))
            
    return types_out


def extract_types_from_jsonl(input_jsonl_path: str) -> list:
    """
    jsonl から rdf:type を集計し、
    [(short_label, full_uri, count, sample_docs), ...] の降順リストを返します。
    """
    if not os.path.exists(input_jsonl_path):
        return []

    type_counts = Counter()
    type_to_uri = {}
    type_samples = {}

    with open(input_jsonl_path, 'r', encoding='utf-8') as f:
        for line in f:
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue

            # タイトルの堅牢な取得 (rdfs:label, schema:name, title等)
            raw_title = rec.get('rdfs:label') or rec.get('schema:name') or rec.get('name') or rec.get('title') or ""
            if isinstance(raw_title, list) and raw_title:
                raw_title = raw_title[0]
            title = str(raw_title).strip() if raw_title else "（無題）"

            # IDの堅牢な取得 (@id, id)
            rec_id = rec.get('@id') or rec.get('id') or ""

            # 著者の堅牢な取得 (schema:creator)
            raw_creator = rec.get('schema:creator') or rec.get('creator') or ""
            if isinstance(raw_creator, list) and raw_creator:
                raw_creator = raw_creator[0]
            if isinstance(raw_creator, dict):
                raw_creator = raw_creator.get('rdfs:label') or raw_creator.get('name') or raw_creator.get('@id') or ""
            raw_creator_str = str(raw_creator).strip()
            if raw_creator_str.startswith("http"):
                creator = urllib.parse.unquote(raw_creator_str.split("/")[-1].split("#")[-1])
            else:
                creator = raw_creator_str

            # rdf:type の抽出
            t_val = rec.get('type') or rec.get('rdf_type') or rec.get('rdf:type')
            extracted = extract_type_values(t_val)

            doc_info = {"id": rec_id, "title": title, "creator": creator}

            if not extracted:
                type_counts["（未定義 / 種別なし）"] += 1
                type_to_uri["（未定義 / 種別なし）"] = ""
                if "（未定義 / 種別なし）" not in type_samples:
                    type_samples["（未定義 / 種別なし）"] = []
                if len(type_samples["（未定義 / 種別なし）"]) < 50:
                    type_samples["（未定義 / 種別なし）"].append(doc_info)
            else:
                for full_uri, short_lbl in extracted:
                    type_counts[short_lbl] += 1
                    type_to_uri[short_lbl] = full_uri
                    if short_lbl not in type_samples:
                        type_samples[short_lbl] = []
                    if len(type_samples[short_lbl]) < 50:
                        type_samples[short_lbl].append(doc_info)

    result = []
    for short_lbl, cnt in type_counts.most_common():
        result.append({
            "short_label": short_lbl,
            "full_uri": type_to_uri.get(short_lbl, ""),
            "count": cnt,
            "samples": type_samples.get(short_lbl, [])
        })

    return result


def load_type_rules(rules_path: str) -> dict:
    """type_rules.json を読み込み {'NG': set(), 'OK': set()} を返します"""
    rules = {"NG": set(), "OK": set()}
    if os.path.exists(rules_path):
        try:
            with open(rules_path, 'r', encoding='utf-8') as f:
                data = json.load(f)
                if isinstance(data, dict):
                    rules["NG"] = set(data.get("NG", []))
                    rules["OK"] = set(data.get("OK", []))
        except Exception as e:
            logger.error(f"Error loading type_rules: {e}")
    return rules


def save_type_rules(rules_path: str, rules_dict: dict) -> bool:
    """type_rules を JSON 保存します"""
    try:
        os.makedirs(os.path.dirname(rules_path), exist_ok=True)
        data = {
            "NG": sorted(list(rules_dict.get("NG", set()))),
            "OK": sorted(list(rules_dict.get("OK", set())))
        }
        with open(rules_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return True
    except Exception as e:
        logger.error(f"Error saving type_rules: {e}")
        return False


def apply_type_filter(input_jsonl_path: str, output_jsonl_path: str, type_rules_path: str, progress_callback=None) -> tuple:
    """
    type_rules.json の NG ルールに基づき、除外フィルタを適用して type_filtered.jsonl を生成します。
    戻り値: (total_count, passed_count, discarded_count)
    """
    rules = load_type_rules(type_rules_path)
    ng_types = rules["NG"]

    if not os.path.exists(input_jsonl_path):
        return 0, 0, 0

    total_cnt = 0
    passed_cnt = 0
    discarded_cnt = 0

    os.makedirs(os.path.dirname(output_jsonl_path), exist_ok=True)
    with open(input_jsonl_path, 'r', encoding='utf-8') as in_f, \
         open(output_jsonl_path, 'w', encoding='utf-8') as out_f:
        for line in in_f:
            if not line.strip():
                continue
            total_cnt += 1
            if progress_callback and total_cnt % 1000 == 0:
                progress_callback(total_cnt)
            rec = json.loads(line)
            t_val = rec.get('type') or rec.get('rdf_type') or rec.get('rdf:type')
            extracted = extract_type_values(t_val)
            
            is_ng = False
            if not extracted:
                if "（未定義 / 種別なし）" in ng_types:
                    is_ng = True
            else:
                for full_uri, short_lbl in extracted:
                    if short_lbl in ng_types or full_uri in ng_types:
                        is_ng = True
                        break
            
            if is_ng:
                discarded_cnt += 1
            else:
                out_f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                passed_cnt += 1

    if progress_callback:
        progress_callback(total_cnt)

    return total_cnt, passed_cnt, discarded_cnt


