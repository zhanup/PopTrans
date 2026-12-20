"""Explicit, single-flight model download state management.

Downloads are only started from the /api/v1/models/download endpoint (never
during backend startup).  The manager is thread-safe and reports a snapshot
suitable for polling through GET /api/v1/models.
"""

import logging
import re
import threading
import time

from backend import translator as translator_module

logger = logging.getLogger(__name__)

STATE_IDLE = "idle"
STATE_DOWNLOADING = "downloading"
STATE_COMPLETED = "completed"
STATE_ERROR = "error"

_PROGRESS_RE = re.compile(r"\((\d+)%\)")
_MB_RE = re.compile(r"([\d.]+)\s*/\s*([\d.]+)\s*MB", re.IGNORECASE)


def _default_downloader(update_status, on_progress=None):
    """Run the existing Translator downloader against the recommended path."""
    engine = translator_module.Translator()
    return engine._download_model(update_status, on_progress=on_progress)


def _clean_error(exc) -> str:
    text = str(exc).strip() or exc.__class__.__name__
    text = text.replace("\r", " ").replace("\n", " ")
    if len(text) > 600:
        text = text[:600] + "..."
    return text


class ModelDownloadManager:
    """Own the single background download thread and its observable state."""

    def __init__(self, downloader=None, total_bytes=None):
        self._lock = threading.Lock()
        self._downloader = downloader or _default_downloader
        self._thread = None
        self._running = False
        self._state = STATE_IDLE
        self._progress = 0.0
        self._error = None
        self._bytes = 0
        self._total_bytes = (
            int(total_bytes)
            if total_bytes is not None
            else int(translator_module.MODEL_SIZE_BYTES)
        )
        self._message = ""
        self._started_at = None
        self._finished_at = None

    # ── observable properties ──────────────────────────────

    @property
    def state(self) -> str:
        with self._lock:
            return self._state

    @property
    def progress(self) -> float:
        with self._lock:
            return self._progress

    @property
    def error(self):
        with self._lock:
            return self._error

    @property
    def bytes(self) -> int:
        with self._lock:
            return self._bytes

    def snapshot(self) -> dict:
        with self._lock:
            return self._snapshot_locked()

    def _snapshot_locked(self) -> dict:
        return {
            "state": self._state,
            # Integer percent (0-100): matches the Go ModelDownloadStatus struct.
            "progress": int(round(float(self._progress))),
            "error": self._error,
            "bytes": int(self._bytes),
            "total_bytes": int(self._total_bytes),
            "model_path": translator_module.DEFAULT_MODEL_RELATIVE_PATH,
            "message": self._message,
            "started_at": self._started_at,
            "finished_at": self._finished_at,
        }

    # ── lifecycle ───────────────────────────────────────────

    def is_running(self) -> bool:
        with self._lock:
            return bool(self._running)

    def start(self):
        """Start a download if none is running.

        Returns (started, snapshot).  When a download is already in flight the
        call is a no-op and returns (False, current snapshot).
        """
        with self._lock:
            if self._running:
                return False, self._snapshot_locked()

            self._running = True
            self._state = STATE_DOWNLOADING
            self._progress = 0.0
            self._error = None
            self._bytes = 0
            self._total_bytes = int(translator_module.MODEL_SIZE_BYTES)
            self._message = "正在准备下载模型..."
            self._started_at = time.time()
            self._finished_at = None
            thread = threading.Thread(
                target=self._run,
                name="poptrans-model-download",
                daemon=True,
            )
            self._thread = thread
            snapshot = self._snapshot_locked()

        try:
            thread.start()
        except Exception as exc:
            with self._lock:
                self._running = False
                self._state = STATE_ERROR
                self._error = _clean_error(exc)
                self._message = f"模型下载失败: {self._error}"
                self._finished_at = time.time()
            raise
        return True, snapshot

    def wait(self, timeout=None) -> dict:
        """Join the active download thread (for tests/tools) and return state."""
        with self._lock:
            thread = self._thread
        if thread is not None:
            thread.join(timeout)
        return self.snapshot()

    def _run(self):
        downloader = self._downloader
        try:
            downloader(self._on_status, self._on_progress)
        except Exception as exc:
            message = _clean_error(exc)
            logger.warning("模型下载失败: %s", message)
            with self._lock:
                self._state = STATE_ERROR
                self._error = message
                self._message = f"模型下载失败: {message}"
                self._finished_at = time.time()
                self._running = False
            return

        with self._lock:
            self._state = STATE_COMPLETED
            self._progress = 100.0
            self._error = None
            self._message = "模型下载完成"
            self._finished_at = time.time()
            self._running = False

    # ── callbacks from Translator._download_model ──────────

    def _on_status(self, message):
        text = str(message or "")
        with self._lock:
            self._message = text
            match = _PROGRESS_RE.search(text)
            if match:
                try:
                    self._progress = max(0.0, min(100.0, float(match.group(1))))
                except ValueError:
                    pass
            mb_match = _MB_RE.search(text)
            if mb_match:
                try:
                    self._bytes = int(float(mb_match.group(1)) * 1024 * 1024)
                    total = int(float(mb_match.group(2)) * 1024 * 1024)
                    if total > 0:
                        self._total_bytes = total
                        self._progress = max(
                            0.0,
                            min(100.0, self._bytes * 100.0 / self._total_bytes),
                        )
                except (TypeError, ValueError):
                    pass
            if "模型下载完成" in text:
                self._progress = 100.0

    def _on_progress(self, downloaded, total):
        with self._lock:
            try:
                downloaded = int(downloaded)
                total = int(total)
            except (TypeError, ValueError):
                return
            self._bytes = max(0, downloaded)
            if total > 0:
                self._total_bytes = total
                self._progress = max(0.0, min(100.0, self._bytes * 100.0 / total))


# Shared singleton used by api_server (kept in its own module so tests can
# replace it easily).
model_download_manager = ModelDownloadManager()
