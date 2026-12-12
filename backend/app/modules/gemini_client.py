# -*- coding: utf-8 -*-
"""
Google Gemini API (google-genai SDK / Interactions API) 共通クライアントモジュール
- Gemini 4 シリーズ (gemini-4-hydrogen / gemini-4-neon / gemini-4-carbon) および
  Gemini 3.5 Flash-Lite (gemini-3.5-flash-lite) に最適化
- 非推奨モデルID (gemini-2.5-flash 等) の自動移行ガード
- JSON Schema 構造化出力・Thinking レベル制御・十分なタイムアウト・429リトライ対応
"""

import os
import time
from typing import Any, Dict, Optional, Tuple

from google import genai

try:
    from .logger import logger
except (ImportError, ValueError):
    from logger import logger


DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen"

# 非推奨化済みモデルが古い設定やUIキャッシュから渡された場合の自動移行マップ
DEPRECATED_GEMINI_MODEL_MAP: Dict[str, str] = {
    "gemini-2.5-flash": "gemini-3.5-flash-lite",
    "gemini-2.5-flash-lite": "gemini-3.5-flash-lite",
    "gemini-2.5-pro": "gemini-4-hydrogen",
    "gemini-2.0-flash": "gemini-3.5-flash-lite",
    "gemini-2.0-flash-exp": "gemini-3.5-flash-lite",
    "gemini-4-argon": "gemini-4-carbon",
}


def resolve_gemini_api_key(api_key: str = "") -> str:
    """APIキーを引数または環境変数 (GEMINI_API_KEY / GOOGLE_API_KEY) から解決します。"""
    key = (
        (api_key or "").strip()
        or os.environ.get("GEMINI_API_KEY", "").strip()
        or os.environ.get("GOOGLE_API_KEY", "").strip()
    )
    return key.replace("\r", "").replace("\n", "")


def resolve_gemini_model(model: Optional[str] = None) -> str:
    """モデル名を正規化し、未指定・local-model・非推奨モデルを最新の安定版へ解決します。"""
    raw = (model or "").strip()
    if raw.startswith("models/"):
        raw = raw[len("models/"):]
    if not raw or raw == "local-model":
        return DEFAULT_GEMINI_MODEL
    mapped = DEPRECATED_GEMINI_MODEL_MAP.get(raw)
    if mapped:
        logger.info(f"[Gemini Client] 非推奨モデル '{raw}' を '{mapped}' へ自動移行して実行します。")
        return mapped
    return raw


def _extract_interaction_text(interaction: Any) -> str:
    """Interaction レスポンスからテキスト出力を安全に抽出します。"""
    output_text = getattr(interaction, "output_text", None)
    if isinstance(output_text, str) and output_text.strip():
        return output_text.strip()

    # output_text が空の場合は steps / outputs からフォールバック抽出
    collected = []
    for attr_name in ("steps", "outputs"):
        items = getattr(interaction, attr_name, None) or []
        for item in items:
            if isinstance(item, dict):
                txt = item.get("text")
                if isinstance(txt, str) and txt.strip():
                    collected.append(txt.strip())
                for part in item.get("parts") or item.get("outputs") or []:
                    if isinstance(part, dict) and isinstance(part.get("text"), str) and part["text"].strip():
                        collected.append(part["text"].strip())
            else:
                txt = getattr(item, "text", None)
                if isinstance(txt, str) and txt.strip():
                    collected.append(txt.strip())
                for sub_attr in ("parts", "outputs", "content"):
                    sub = getattr(item, sub_attr, None)
                    if isinstance(sub, list):
                        for part in sub:
                            ptxt = getattr(part, "text", None) if not isinstance(part, dict) else part.get("text")
                            if isinstance(ptxt, str) and ptxt.strip():
                                collected.append(ptxt.strip())
                    elif isinstance(sub, str) and sub.strip():
                        collected.append(sub.strip())

    return "\n".join(collected).strip()


def _is_retryable_error(exc: Exception) -> bool:
    """レート制限 (429) や一時的なサーバーエラー (500/503/504) か判定します。"""
    status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if status in (429, 500, 502, 503, 504):
        return True
    msg = str(exc).lower()
    return any(tok in msg for tok in ("429", "rate limit", "resource_exhausted", "503", "504", "overloaded"))


def call_gemini_json(
    *,
    system_prompt: str,
    user_prompt: str,
    api_key: str = "",
    model: Optional[str] = None,
    json_schema: Optional[Dict[str, Any]] = None,
    temperature: float = 0.2,
    thinking_level: Optional[str] = "low",
    max_output_tokens: int = 8192,
    timeout: float = 120.0,
    max_retries: int = 3,
) -> Tuple[str, str]:
    """
    Gemini Interactions API を呼び出し、(出力JSONテキスト, 実際に使用したモデルID) を返します。
    APIキー未設定やAPIエラー時は例外を送出します。
    """
    resolved_key = resolve_gemini_api_key(api_key)
    if not resolved_key:
        raise ValueError("Gemini APIキーが設定されていません（GEMINI_API_KEY または入力欄を確認してください）。")

    target_model = resolve_gemini_model(model)
    client = genai.Client(api_key=resolved_key)

    generation_config: Dict[str, Any] = {
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
    }
    if thinking_level:
        generation_config["thinking_level"] = thinking_level

    response_format: Dict[str, Any] = {
        "type": "text",
        "mime_type": "application/json",
    }
    if json_schema is not None:
        response_format["schema"] = json_schema

    last_error: Optional[Exception] = None
    for attempt in range(max_retries):
        try:
            interaction = client.interactions.create(
                model=target_model,
                system_instruction=system_prompt,
                input=user_prompt,
                store=False,
                generation_config=generation_config,
                response_format=response_format,
                timeout=timeout,
            )

            status = getattr(interaction, "status", None)
            errors = getattr(interaction, "errors", None)
            if status == "failed" or errors:
                raise RuntimeError(f"Gemini Interaction 失敗 (model={target_model}, status={status}): {errors}")

            text = _extract_interaction_text(interaction)
            if not text:
                raise RuntimeError(f"Gemini API から空の応答が返されました (model={target_model}, status={status})")

            return text, target_model
        except Exception as e:
            last_error = e
            if attempt < max_retries - 1 and _is_retryable_error(e):
                wait_sec = 2 ** (attempt + 1)
                logger.warning(
                    f"[Gemini Client] 一時エラーのため {wait_sec} 秒後にリトライします "
                    f"(attempt {attempt + 1}/{max_retries}, model={target_model}): {e}"
                )
                time.sleep(wait_sec)
                continue
            raise

    assert last_error is not None
    raise last_error
