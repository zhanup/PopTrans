"""OpenAI-compatible remote translation engine.

The engine reads ``api_base_url`` / ``api_key`` / ``api_model`` from
settings.json and calls ``{api_base_url}/chat/completions`` with the same
translation prompt and target-language resolution used by the local engine.
It never falls back to the local GGUF model, and never logs or echoes the
API key.
"""

import json
import logging
import threading
from typing import Optional, Tuple
from urllib.parse import urlsplit

import requests

from backend.translator import (
    GENERATION_CONFIG,
    _read_api_config,
    _split_long_text,
    build_translation_prompt,
    estimate_tokens,
    resolve_target_code,
)

logger = logging.getLogger(__name__)

API_CONNECT_TIMEOUT = 10
API_READ_TIMEOUT = 120
API_TIMEOUT = (API_CONNECT_TIMEOUT, API_READ_TIMEOUT)
API_STREAM_TIMEOUT = (API_CONNECT_TIMEOUT, API_READ_TIMEOUT)

_MAX_ERROR_DETAIL = 400


class ApiTranslationError(Exception):
    """A user-facing API translation error with secrets already removed."""


def _chat_completions_url(base_url: str) -> str:
    cleaned = (base_url or "").strip().rstrip("/")
    if cleaned.lower().endswith("/chat/completions"):
        return cleaned
    return cleaned + "/chat/completions"


def validate_api_config(config) -> Tuple[Optional[dict], Optional[str]]:
    """Validate API settings. Returns (normalized_config, error_message)."""
    if not isinstance(config, dict):
        config = {}
    base_url = str(config.get("base_url") or "").strip().rstrip("/")
    api_key = str(config.get("api_key") or "").strip()
    model = str(config.get("model") or "").strip()

    if not base_url:
        return None, "API 配置不完整：请填写 API Base URL"
    try:
        parsed = urlsplit(base_url)
    except ValueError:
        return None, "API Base URL 无效：请填写以 http:// 或 https:// 开头的地址"
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return None, "API Base URL 无效：请填写以 http:// 或 https:// 开头的地址"
    if not model:
        return None, "API 配置不完整：请填写 API 模型名称"
    return {"base_url": base_url, "api_key": api_key, "model": model}, None


def _sanitize(text, secret: str = "", limit: int = _MAX_ERROR_DETAIL) -> str:
    """Redact a secret and flatten/truncate text for safe error messages/logs."""
    value = "" if text is None else str(text)
    if secret:
        value = value.replace(secret, "***")
    value = " ".join(value.split())
    if len(value) > limit:
        value = value[:limit] + "..."
    return value


def _response_text(response) -> str:
    try:
        text = getattr(response, "text", "")
    except Exception:
        return ""
    return text if isinstance(text, str) else ""


def _close_response(response) -> None:
    if response is None:
        return
    close = getattr(response, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass


def _extract_error_detail(body: str, secret: str = "") -> str:
    text = (body or "").strip()
    if not text:
        return ""
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            error = data.get("error")
            if isinstance(error, dict):
                detail = error.get("message") or error.get("detail") or error.get("code")
            elif isinstance(error, str):
                detail = error
            else:
                detail = data.get("detail") or data.get("message") or text
            if detail:
                text = str(detail)
    except (TypeError, ValueError):
        pass
    return _sanitize(text, secret)


def _model_not_found_hint(detail: str) -> bool:
    lowered = (detail or "").lower()
    if not any(token in lowered for token in ("model", "模型")):
        return False
    return any(
        token in lowered
        for token in (
            "not found",
            "not exist",
            "does not exist",
            "not supported",
            "not available",
            "unknown",
            "invalid",
            "不存在",
            "未找到",
            "不支持",
            "无效",
        )
    )


def _http_error_message(status: int, body: str, secret: str = "") -> str:
    detail = _extract_error_detail(body, secret)
    try:
        status = int(status)
    except (TypeError, ValueError):
        status = 0

    if status == 401:
        # Do not echo upstream auth errors: some providers include (masked)
        # credential fragments in their error bodies.
        return "API 认证失败（HTTP 401）：请检查 API Key 是否正确"
    if status == 403:
        return "API 无权访问（HTTP 403）：请检查 API Key 权限或该模型是否可访问"
    if status == 404:
        message = "API 接口或模型不存在（HTTP 404）：请检查 API Base URL 与 API 模型名称"
    elif status == 429:
        message = "API 请求过于频繁或额度不足（HTTP 429）"
    elif _model_not_found_hint(detail):
        message = f"模型不存在或不可用（HTTP {status}）：请检查 API 模型名称"
    elif status >= 500:
        message = f"模型 API 服务暂时不可用（HTTP {status}）"
    elif status:
        message = f"模型 API 请求失败（HTTP {status}）"
    else:
        message = "模型 API 请求失败：上游未返回有效状态码"

    if detail:
        message += f"。上游信息：{detail}"
    return message


def _content_to_text(content) -> Optional[str]:
    if isinstance(content, str):
        return content if content else None
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text")
                if text is None:
                    text = item.get("content")
                if isinstance(text, str):
                    parts.append(text)
        joined = "".join(parts)
        return joined if joined else None
    return None


def _request_exception_message(exc, secret: str = "") -> str:
    if isinstance(exc, requests.exceptions.Timeout):
        return "模型 API 请求超时：请检查网络连接或 API Base URL 是否可访问"
    if isinstance(exc, requests.exceptions.ConnectionError):
        return "无法连接到模型 API 服务：请检查 API Base URL 与网络连接"
    detail = _sanitize(str(exc), secret)
    if detail:
        return f"模型 API 请求失败：{detail}"
    return "模型 API 请求失败"


class ApiTranslator:
    """OpenAI-compatible translation engine (no local GGUF / GPU usage)."""

    def __init__(self):
        self.ready = False
        self._status_message = "翻译引擎未初始化"
        self._config = None
        self._lock = threading.RLock()

    @property
    def status(self) -> str:
        return self._status_message

    @property
    def device_info(self) -> dict:
        return {
            "configured": "api",
            "actual": "api",
            "gpu_layers": 0,
            "configured_threads": 0,
            "threads": 0,
            "provider": "api",
        }

    @property
    def provider(self) -> str:
        return "api"

    @property
    def model_missing(self) -> bool:
        # API mode does not depend on any local GGUF file.
        return False

    # ── initialization ──────────────────────────────────────

    def setup(self, on_ready=None, on_status=None):
        """Validate API settings synchronously and mark the engine ready."""
        config, error = validate_api_config(_read_api_config())
        if error:
            with self._lock:
                self.ready = False
                self._config = None
                self._status_message = error
            logger.warning("API 翻译引擎配置无效: %s", error)
        else:
            with self._lock:
                self.ready = True
                self._config = config
                self._status_message = "翻译引擎就绪 (API)"
            logger.info("API 翻译引擎就绪: model=%s", config["model"])

        if on_status:
            on_status(self._status_message)
        if on_ready:
            on_ready(bool(self.ready))

    def close(self):
        with self._lock:
            self.ready = False
            self._config = None
            self._status_message = "翻译引擎已关闭"

    def _current_config(self) -> dict:
        with self._lock:
            config = self._config
        if config is not None:
            return config
        config, error = validate_api_config(_read_api_config())
        if error:
            raise ApiTranslationError(error)
        return config

    # ── request construction ───────────────────────────────

    def _build_request(self, prompt: str, stream: bool, config: dict):
        url = _chat_completions_url(config["base_url"])
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
        }
        if config.get("api_key"):
            headers["Authorization"] = f"Bearer {config['api_key']}"
        payload = {
            "model": config["model"],
            "messages": [{"role": "user", "content": prompt}],
            "temperature": GENERATION_CONFIG["temperature"],
            "top_p": GENERATION_CONFIG["top_p"],
            "stream": bool(stream),
        }
        return url, headers, payload

    # ── non-streaming ──────────────────────────────────────

    def _complete(self, source_text: str, target_code: str, config: dict) -> Optional[str]:
        prompt = build_translation_prompt(target_code, source_text)
        url, headers, payload = self._build_request(prompt, False, config)
        response = None
        try:
            try:
                response = requests.post(
                    url,
                    headers=headers,
                    json=payload,
                    timeout=API_TIMEOUT,
                    stream=False,
                )
            except requests.exceptions.RequestException as exc:
                raise ApiTranslationError(
                    _request_exception_message(exc, config.get("api_key", ""))
                ) from exc

            try:
                status = int(getattr(response, "status_code", 0) or 0)
            except (TypeError, ValueError):
                status = 0
            if status != 200:
                raise ApiTranslationError(
                    _http_error_message(
                        status, _response_text(response), config.get("api_key", "")
                    )
                )
            try:
                data = response.json()
            except Exception as exc:
                raise ApiTranslationError("模型 API 返回了无法解析的响应内容") from exc
        finally:
            _close_response(response)

        if not isinstance(data, dict):
            raise ApiTranslationError("模型 API 返回了无法解析的响应内容")
        if data.get("error"):
            error = data["error"]
            if isinstance(error, dict):
                detail = error.get("message") or error.get("code") or ""
            else:
                detail = str(error)
            detail = _sanitize(detail, config.get("api_key", ""))
            raise ApiTranslationError(
                "模型 API 返回错误" + (f"：{detail}" if detail else "")
            )

        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            return None
        choice = choices[0] if isinstance(choices[0], dict) else {}
        message = choice.get("message") or {}
        if not isinstance(message, dict):
            return None
        content = _content_to_text(message.get("content"))
        if content and content.strip():
            return content.strip()
        return None

    def translate(
        self,
        text: str,
        target_lang: Optional[str] = None,
    ) -> Tuple[Optional[str], Optional[str]]:
        if not self.ready:
            return None, self._status_message

        text = text.strip()
        if not text:
            return None, "文本为空"

        try:
            target_code = resolve_target_code(text, target_lang)
        except ValueError as error:
            return None, str(error)

        config = None
        try:
            config = self._current_config()
            chunks, split = _split_long_text(text, token_counter=estimate_tokens)
            results = []
            for chunk in chunks:
                part = self._complete(chunk, target_code, config)
                if part is None:
                    if split:
                        return None, "翻译分块失败（模型返回空结果）"
                    return None, "翻译返回空结果"
                results.append(part)
            result = "\n".join(results) if split else results[0]
            if result:
                logger.info("API 翻译成功 [目标语言=%s]: %s...", target_code, text[:30])
                return result, None
            return None, "翻译返回空结果"
        except ApiTranslationError as error:
            logger.warning("API 翻译失败: %s", error)
            return None, str(error)
        except Exception as error:  # defensive: never leak the API key
            secret = config.get("api_key", "") if isinstance(config, dict) else ""
            message = "翻译出错: " + _sanitize(str(error), secret)
            logger.warning("API 翻译失败: %s", message)
            return None, message

    def chat_completion(
        self,
        text: str,
        target_lang: Optional[str] = None,
    ) -> Tuple[Optional[str], Optional[str]]:
        """Non-streaming chat completion helper; returns (content, error)."""
        return self.translate(text, target_lang)

    # ── streaming ──────────────────────────────────────────

    def _iter_sse_data(self, response):
        """Yield JSON payload strings from an OpenAI-compatible SSE stream."""
        iter_lines = getattr(response, "iter_lines", None)
        if callable(iter_lines):
            try:
                raw_iter = iter_lines(decode_unicode=True)
            except TypeError:
                raw_iter = iter_lines()
        else:
            raw_iter = iter(_response_text(response).splitlines())

        for raw_line in raw_iter:
            if raw_line is None:
                continue
            if isinstance(raw_line, (bytes, bytearray)):
                line = bytes(raw_line).decode("utf-8", "replace")
            else:
                line = str(raw_line)
            line = line.strip()
            if not line or line.startswith(":"):
                continue
            if line.startswith("data:"):
                data = line[5:].strip()
                if not data:
                    continue
                if data == "[DONE]":
                    return
                yield data
            elif line.startswith("{"):
                yield line

    def _stream_completion(self, prompt: str, config: dict):
        url, headers, payload = self._build_request(prompt, True, config)
        response = None
        try:
            try:
                response = requests.post(
                    url,
                    headers=headers,
                    json=payload,
                    timeout=API_STREAM_TIMEOUT,
                    stream=True,
                )
            except requests.exceptions.RequestException as exc:
                raise ApiTranslationError(
                    _request_exception_message(exc, config.get("api_key", ""))
                ) from exc

            try:
                status = int(getattr(response, "status_code", 0) or 0)
            except (TypeError, ValueError):
                status = 0
            if status != 200:
                raise ApiTranslationError(
                    _http_error_message(
                        status, _response_text(response), config.get("api_key", "")
                    )
                )

            for data in self._iter_sse_data(response):
                try:
                    event = json.loads(data)
                except ValueError:
                    continue
                if not isinstance(event, dict):
                    continue
                if event.get("error"):
                    error = event["error"]
                    if isinstance(error, dict):
                        detail = error.get("message") or error.get("code") or ""
                    else:
                        detail = str(error)
                    detail = _sanitize(detail, config.get("api_key", ""))
                    raise ApiTranslationError(
                        "模型 API 返回错误" + (f"：{detail}" if detail else "")
                    )
                choices = event.get("choices")
                if not isinstance(choices, list) or not choices:
                    continue
                choice = choices[0] if isinstance(choices[0], dict) else {}
                delta = choice.get("delta") or {}
                content = None
                if isinstance(delta, dict):
                    content = _content_to_text(delta.get("content"))
                if content is None:
                    message = choice.get("message") or {}
                    if isinstance(message, dict):
                        content = _content_to_text(message.get("content"))
                if content:
                    yield content
        except requests.exceptions.RequestException as exc:
            raise ApiTranslationError(
                _request_exception_message(exc, config.get("api_key", ""))
            ) from exc
        finally:
            _close_response(response)

    def chat_completion_stream(
        self,
        text: str,
        target_lang: Optional[str] = None,
    ):
        """Yield translated text deltas from the upstream SSE stream."""
        if not self.ready:
            yield "翻译引擎未就绪"
            return

        text = text.strip()
        if not text:
            return

        config = None
        try:
            target_code = resolve_target_code(text, target_lang)
            config = self._current_config()
            chunks, split = _split_long_text(text, token_counter=estimate_tokens)
            for index, chunk in enumerate(chunks):
                if split and index > 0:
                    yield "\n"
                prompt = build_translation_prompt(target_code, chunk)
                yield from self._stream_completion(prompt, config)
        except ApiTranslationError as error:
            secret = config.get("api_key", "") if isinstance(config, dict) else ""
            message = _sanitize(str(error), secret)
            logger.warning("API 流式翻译失败: %s", message)
            yield f"\n[翻译出错: {message}]"
        except Exception as error:
            secret = config.get("api_key", "") if isinstance(config, dict) else ""
            message = _sanitize(str(error), secret)
            logger.warning("API 流式翻译失败: %s", message)
            yield f"\n[翻译出错: {message}]"

    def translate_async(self, text: str, callback):
        def worker():
            result, error = self.translate(text)
            callback(text, result, error)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()


# Common alternate capitalization for imports/tests.
APITranslator = ApiTranslator
