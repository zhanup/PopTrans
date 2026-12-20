import io
import json
import logging
from contextlib import asynccontextmanager
from typing import List, Optional

from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from pydantic import BaseModel
from fastapi.responses import StreamingResponse
from PIL import Image, UnidentifiedImageError

from backend.ocr_service import OCRService
from backend.runtime_paths import log_path, settings_path
from backend.server_config import server_port
from backend.translator import (
    DEFAULT_MODEL_RELATIVE_PATH,
    MODEL_FILENAME,
    MODEL_SIZE_BYTES,
    Translator,
    _model_display_name,
    _read_local_model_setting,
    _read_translation_provider,
    active_model_relative_path,
    normalize_target_language,
    resolve_local_model_path,
    scan_installed_models,
    supported_languages,
)
from backend.translator_engine import TranslatorEngine
from backend.model_download_manager import model_download_manager


def configure_logging():
    try:
        settings = json.loads(settings_path().read_text(encoding="utf-8"))
        enabled = bool(settings.get("logging_enabled", False))
    except (OSError, ValueError, TypeError):
        enabled = False

    if not enabled:
        logging.basicConfig(
            level=logging.CRITICAL + 1,
            handlers=[logging.NullHandler()],
            force=True,
        )
        return

    handler = logging.FileHandler(
        log_path("translate.log"),
        mode="a",
        encoding="utf-8",
    )
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [ai-engine] %(levelname)s %(name)s: %(message)s",
        handlers=[handler],
        force=True,
    )


configure_logging()
logger = logging.getLogger(__name__)

# 全局单例服务（按 settings.json 的 translation_provider 选择本地或 API 引擎）
translator_engine = TranslatorEngine()
ocr_engine = OCRService()

@asynccontextmanager
async def lifespan(app: FastAPI):
    # 启动时初始化
    logger.info("正在初始化 AI 模型...")
    # translator.setup 在后台线程中加载
    translator_engine.setup()
    # OCR 是懒加载的，但可以预热
    # ocr_engine._ensure_engine()
    yield
    # 关闭时清理
    logger.info("正在关闭 AI 模型...")
    translator_engine.close()
    ocr_engine.release()

app = FastAPI(title="Translate API", lifespan=lifespan)

@app.get("/health")
def health_check():
    """检查模型是否准备就绪"""
    provider = _current_provider()
    return {
        "status": "ok",
        "translator_ready": translator_engine.ready,
        "translator_status": translator_engine.status,
        "device_info": translator_engine.device_info,
        "ocr_loaded": ocr_engine.is_loaded(),
        "provider": provider,
        "model_missing": _current_model_missing(provider),
        "supported_languages": supported_languages(),
    }


def _current_provider() -> str:
    provider = getattr(translator_engine, "provider", None)
    if provider in ("local", "api"):
        return provider
    return _read_translation_provider()


def _current_model_missing(provider: str) -> bool:
    value = getattr(translator_engine, "model_missing", None)
    if isinstance(value, bool):
        return value
    if provider == "api":
        # API mode never requires a local GGUF file.
        return False
    return resolve_local_model_path(_read_local_model_setting()) is None


def _recommended_model_info(installed_models: list) -> dict:
    installed = next(
        (
            item
            for item in installed_models
            if item["relative_path"].casefold() == DEFAULT_MODEL_RELATIVE_PATH.casefold()
        ),
        None,
    )
    size = installed["size"] if installed else MODEL_SIZE_BYTES
    is_active = (
        active_model_relative_path() or ""
    ).casefold() == DEFAULT_MODEL_RELATIVE_PATH.casefold()
    return {
        "relative_path": DEFAULT_MODEL_RELATIVE_PATH,
        "path": DEFAULT_MODEL_RELATIVE_PATH,
        "name": MODEL_FILENAME,
        "filename": MODEL_FILENAME,
        "display_name": _model_display_name(DEFAULT_MODEL_RELATIVE_PATH),
        "size": size,
        "size_bytes": size,
        "active": is_active,
        "installed": installed is not None,
    }


@app.get("/api/v1/models")
def list_models():
    """列出已安装的本地模型、当前选择与显式下载状态。"""
    installed_models = scan_installed_models()
    local_model = _read_local_model_setting()
    selected_path = resolve_local_model_path(local_model)
    return {
        "provider": _current_provider(),
        "models": installed_models,
        "active_model": active_model_relative_path(),
        "active_model_exists": selected_path is not None,
        "local_model": local_model,
        "local_model_missing": selected_path is None,
        "recommended_model": _recommended_model_info(installed_models),
        "download": model_download_manager.snapshot(),
    }


@app.post("/api/v1/models/download")
def download_recommended_model():
    """显式开始下载推荐模型；立即返回，进度通过 GET /api/v1/models 轮询。"""
    started, snapshot = model_download_manager.start()
    return {"started": bool(started), "download": snapshot}

MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024


def _open_uploaded_image(file: UploadFile) -> Image.Image:
    """Validate an image upload, enforce size bounds, and normalize PIL mode."""
    chunks = []
    total = 0
    while True:
        chunk = file.file.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_UPLOAD_IMAGE_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Image file exceeds {MAX_UPLOAD_IMAGE_BYTES // (1024 * 1024)}MB limit",
            )
        chunks.append(chunk)

    content = b"".join(chunks)
    if not content:
        raise HTTPException(status_code=400, detail="Empty image file")

    try:
        image = Image.open(io.BytesIO(content))
        image.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid or corrupted image file") from exc

    if image.mode not in ("L", "RGB", "RGBA"):
        image = image.convert("RGB")
    return image


def _require_image_content_type(file: UploadFile) -> None:
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(status_code=400, detail="Must be an image file")


@app.post("/api/v1/ocr")
def recognize_ocr(file: UploadFile = File(...)):
    """接收图片并进行 OCR 识别"""
    _require_image_content_type(file)

    try:
        image = _open_uploaded_image(file)
        result = ocr_engine.recognize_image(image)
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("OCR 处理异常")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/v1/ocr_translate")
def recognize_and_translate_ocr(
    file: UploadFile = File(...),
    target_lang: Optional[str] = Form(None),
):
    """接收图片，OCR 识别后直接翻译并返回。"""
    _require_image_content_type(file)
    try:
        normalize_target_language(target_lang)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    if not translator_engine.ready:
        raise HTTPException(status_code=503, detail="Translator model is loading or not ready.")

    try:
        image = _open_uploaded_image(file)

        ocr_result = ocr_engine.recognize_image(image)
        source_text = (ocr_result.get("text") or "").strip()
        if not source_text:
            return {
                "source_text": "",
                "translation": "",
                "lines": ocr_result.get("lines", []),
                "scale": ocr_result.get("scale"),
            }

        translation, error = translator_engine.translate(source_text, target_lang)
        if error:
            raise HTTPException(status_code=500, detail=error)

        return {
            "source_text": source_text,
            "translation": translation,
            "lines": ocr_result.get("lines", []),
            "scale": ocr_result.get("scale"),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("OCR 翻译处理异常")
        raise HTTPException(status_code=500, detail=str(e))

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatCompletionRequest(BaseModel):
    messages: List[ChatMessage]
    stream: Optional[bool] = False
    target_lang: Optional[str] = None

@app.post("/v1/chat/completions")
def chat_completions(req: ChatCompletionRequest):
    """OpenAI 兼容的对话/翻译接口"""
    if not translator_engine.ready:
        raise HTTPException(status_code=503, detail="Translator model is loading or not ready.")

    if not req.messages:
        raise HTTPException(status_code=400, detail="Messages cannot be empty")

    # 提取最后一条用户消息
    user_msg = next((m.content for m in reversed(req.messages) if m.role == "user"), None)
    if not user_msg:
        raise HTTPException(status_code=400, detail="No user message found")

    try:
        normalize_target_language(req.target_lang)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    if req.stream:
        # 如果需要流式输出，调用 translator_engine 新增的流式方法
        if hasattr(translator_engine, "chat_completion_stream"):
            generator = translator_engine.chat_completion_stream(
                user_msg,
                req.target_lang,
            )
            
            def stream_openai_format():
                for chunk in generator:
                    data = {
                        "choices": [{"delta": {"content": chunk}}]
                    }
                    yield f"data: {json.dumps(data)}\n\n"
                yield "data: [DONE]\n\n"
                
            return StreamingResponse(stream_openai_format(), media_type="text/event-stream")
        else:
            raise HTTPException(status_code=501, detail="Streaming not implemented in translator")
    else:
        # 普通翻译
        result, error = translator_engine.translate(user_msg, req.target_lang)
        if error:
            raise HTTPException(status_code=500, detail=error)
            
        return {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": result
                    }
                }
            ]
        }

def main():
    import uvicorn

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=server_port(),
        access_log=False,
        log_config=None,
    )


if __name__ == "__main__":
    main()
