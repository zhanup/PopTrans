"""Provider facade selecting the local GGUF engine or the API engine.

The provider is read from settings.json when ``setup()`` runs (the Go host
restarts the backend after settings are saved, so a restart is sufficient).
The facade keeps the public surface previously exposed by the bare
``Translator`` instance: setup/close/ready/status/device_info/translate/
chat_completion_stream/chat_completion.
"""

import logging
import os
import threading

from backend.translator import (
    Translator,
    _read_translation_provider,
    is_local_model_missing,
)
from backend.api_translator import ApiTranslator

logger = logging.getLogger(__name__)


class TranslatorEngine:
    def __init__(self, local_factory=None, api_factory=None):
        self._lock = threading.RLock()
        self._engine = None
        self._provider = None
        self._ready_override = False
        self._local_factory = local_factory
        self._api_factory = api_factory

    # ── basic state ────────────────────────────────────────

    @property
    def provider(self) -> str:
        with self._lock:
            if self._provider in ("local", "api"):
                return self._provider
        return _read_translation_provider()

    @property
    def ready(self) -> bool:
        with self._lock:
            engine = self._engine
            override = self._ready_override
        if engine is None:
            return bool(override)
        return bool(getattr(engine, "ready", False))

    @ready.setter
    def ready(self, value):
        with self._lock:
            self._ready_override = bool(value)
            if self._engine is not None:
                self._engine.ready = bool(value)

    @property
    def status(self) -> str:
        with self._lock:
            engine = self._engine
        if engine is None:
            return "翻译引擎未初始化"
        return getattr(engine, "status", "翻译引擎未初始化")

    @property
    def device_info(self) -> dict:
        with self._lock:
            engine = self._engine
            provider = self._provider
        if engine is not None:
            return engine.device_info
        if (provider or _read_translation_provider()) == "api":
            return {
                "configured": "api",
                "actual": "api",
                "gpu_layers": 0,
                "configured_threads": 0,
                "threads": 0,
                "provider": "api",
            }
        return {
            "configured": "auto",
            "actual": "cpu",
            "gpu_layers": 0,
            "configured_threads": 0,
            "threads": max(1, os.cpu_count() or 4),
        }

    @property
    def model_missing(self) -> bool:
        with self._lock:
            engine = self._engine
            provider = self._provider
        if engine is not None:
            return bool(getattr(engine, "model_missing", False))
        if (provider or _read_translation_provider()) == "api":
            return False
        return is_local_model_missing()

    # ── lifecycle ──────────────────────────────────────────

    def _create_engine(self, provider):
        if provider == "api":
            factory = self._api_factory or ApiTranslator
            return factory()
        factory = self._local_factory or Translator
        return factory()

    def setup(self, on_ready=None, on_status=None):
        old_engine = None
        with self._lock:
            provider = _read_translation_provider()
            if self._engine is None or self._provider != provider:
                old_engine = self._engine
                engine = self._create_engine(provider)
                self._engine = engine
                self._provider = provider
                self._ready_override = False
            else:
                engine = self._engine
        if old_engine is not None:
            try:
                old_engine.close()
            except Exception as exc:  # pragma: no cover - best effort cleanup
                logger.debug("关闭旧翻译引擎失败: %s", exc)
        engine.setup(on_ready, on_status)

    def close(self):
        with self._lock:
            engine = self._engine
            self._engine = None
            self._ready_override = False
        if engine is not None:
            engine.close()

    # ── translation ────────────────────────────────────────

    def translate(self, text, target_lang=None):
        with self._lock:
            engine = self._engine
        if engine is None:
            return None, "翻译引擎未初始化"
        return engine.translate(text, target_lang)

    def chat_completion(self, text, target_lang=None):
        with self._lock:
            engine = self._engine
        if engine is None:
            return None, "翻译引擎未初始化"
        method = getattr(engine, "chat_completion", None)
        if callable(method):
            return method(text, target_lang)
        return engine.translate(text, target_lang)

    def chat_completion_stream(self, text, target_lang=None):
        with self._lock:
            engine = self._engine
        if engine is None:
            yield "翻译引擎未就绪"
            return
        generator = engine.chat_completion_stream(text, target_lang)
        yield from generator

    def translate_async(self, text, callback):
        def worker():
            result, error = self.translate(text)
            callback(text, result, error)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()


# Shared singleton used by api_server.
translator_engine = TranslatorEngine()
