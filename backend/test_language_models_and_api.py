import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import requests
from fastapi.testclient import TestClient

from backend import api_server
from backend import translator as translator_module
from backend.api_translator import (
    ApiTranslator,
    validate_api_config,
)
from backend.model_download_manager import ModelDownloadManager
from backend.translator import (
    DEFAULT_MODEL_RELATIVE_PATH,
    Translator,
    _read_api_config,
    _read_local_model_setting,
    _read_target_language,
    _read_translation_provider,
    active_model_relative_path,
    normalize_model_relative_path,
    resolve_local_model_path,
    resolve_target_code,
    resolve_target_language,
    scan_installed_models,
    supported_languages,
)
from backend.translator_engine import TranslatorEngine

MISSING_STATUS = "未配置本地模型，请在设置中选择或下载模型"


class FakeModel:
    def __init__(self):
        self.prompts = []
        self.calls = 0

    def create_chat_completion(self, messages, stream=False, **kwargs):
        prompt = messages[0]["content"]
        self.prompts.append(prompt)
        self.calls += 1
        call_id = self.calls
        if stream:
            def _gen():
                yield {"choices": [{"delta": {"content": f"part{call_id}-a"}}]}
                yield {"choices": [{"delta": {"content": f"part{call_id}-b"}}]}

            return _gen()
        return {"choices": [{"message": {"content": f"result-{call_id}"}}]}


class _SettingsMixin:
    def _setup_settings(self, data=None):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.settings_file = Path(self._tmp.name) / "settings.json"
        self.settings_file.write_text(json.dumps(data or {}), encoding="utf-8")
        patcher = patch(
            "backend.translator.settings_path", return_value=self.settings_file
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _write_settings(self, data):
        self.settings_file.write_text(json.dumps(data), encoding="utf-8")


class TargetLanguageConfigTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings()

    def _translator(self):
        translator = Translator()
        translator.ready = True
        translator._model = FakeModel()
        return translator

    def test_settings_target_language_used_when_argument_missing_or_empty(self):
        self._write_settings({"target_language": "vi"})
        translator = self._translator()

        result, error = translator.translate("你好")
        self.assertIsNone(error)
        self.assertEqual(result, "result-1")
        self.assertIn("into Vietnamese", translator._model.prompts[0])

        result, error = translator.translate("你好世界", "")
        self.assertIsNone(error)
        self.assertIn("into Vietnamese", translator._model.prompts[1])

        result, error = translator.translate("你好朋友", None)
        self.assertIsNone(error)
        self.assertIn("into Vietnamese", translator._model.prompts[2])

    def test_explicit_target_language_wins_over_settings(self):
        self._write_settings({"target_language": "vi"})
        translator = self._translator()

        result, error = translator.translate("你好", "ja")
        self.assertIsNone(error)
        self.assertEqual(result, "result-1")
        self.assertIn("into Japanese", translator._model.prompts[0])

        result, error = translator.translate("你好", "en")
        self.assertIsNone(error)
        self.assertIn("into English", translator._model.prompts[1])

    def test_empty_auto_and_unsupported_settings_degrade_to_automatic(self):
        for raw in ("auto", "", "klingon", None, "AUTO"):
            with self.subTest(raw=raw):
                self._write_settings({"target_language": raw})
                self.assertIsNone(_read_target_language())
                translator = self._translator()
                result, error = translator.translate("你好")
                self.assertIsNone(error)
                self.assertIn("into English", translator._model.prompts[0])

    def test_streaming_uses_configured_target_language(self):
        self._write_settings({"target_language": "vi"})
        translator = self._translator()

        chunks = list(translator.chat_completion_stream("你好"))
        self.assertEqual("".join(chunks), "part1-apart1-b")
        self.assertIn("into Vietnamese", translator._model.prompts[0])

    def test_streaming_explicit_target_wins_over_settings(self):
        self._write_settings({"target_language": "vi"})
        translator = self._translator()

        list(translator.chat_completion_stream("你好", "ko"))
        self.assertIn("into Korean", translator._model.prompts[0])

    def test_resolve_target_language_and_code_helpers(self):
        self._write_settings({"target_language": "fr"})
        self.assertEqual(resolve_target_language(None), "fr")
        self.assertEqual(resolve_target_language(""), "fr")
        self.assertEqual(resolve_target_language("ja"), "ja")
        self.assertEqual(resolve_target_code("hello"), "fr")
        self._write_settings({"target_language": "auto"})
        self.assertEqual(resolve_target_code("你好"), "en")
        self.assertEqual(resolve_target_code("hello"), "zh")

    def test_settings_readers_normalize_provider_model_and_api_fields(self):
        self._write_settings({})
        self.assertEqual(_read_translation_provider(), "local")
        self.assertEqual(_read_local_model_setting(), "")
        self.assertEqual(_read_api_config(), {"base_url": "", "api_key": "", "model": ""})

        self._write_settings(
            {
                "translation_provider": " API ",
                "local_model": " custom/model.gguf ",
                "api_base_url": " https://api.example.com/v1/ ",
                "api_key": " secret-key ",
                "api_model": " demo-model ",
            }
        )
        self.assertEqual(_read_translation_provider(), "api")
        self.assertEqual(_read_local_model_setting(), "custom/model.gguf")
        self.assertEqual(
            _read_api_config(),
            {
                "base_url": "https://api.example.com/v1",
                "api_key": "secret-key",
                "model": "demo-model",
            },
        )

        self._write_settings({"translation_provider": "something-else"})
        self.assertEqual(_read_translation_provider(), "local")


class MissingLocalModelTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings()

    def test_missing_selected_model_does_not_download_or_load(self):
        self._write_settings({"local_model": "does-not-exist.gguf"})
        translator = Translator()
        with patch.object(Translator, "_download_model") as download, patch.object(
            Translator, "_load_model"
        ) as load:
            translator._setup_worker(None, None)

        download.assert_not_called()
        load.assert_not_called()
        self.assertFalse(translator.ready)
        self.assertTrue(translator.model_missing)
        self.assertEqual(translator.status, MISSING_STATUS)

    def test_missing_default_model_does_not_download(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            missing_default = os.path.join(tmpdir, "models", "default.gguf")
            with patch.object(translator_module, "MODEL_PATH", missing_default), patch.object(
                translator_module, "MODELS_DIR", os.path.join(tmpdir, "models")
            ), patch.object(Translator, "_download_model") as download, patch.object(
                Translator, "_load_model"
            ) as load:
                translator = Translator()
                translator._setup_worker(None, None)

        download.assert_not_called()
        load.assert_not_called()
        self.assertFalse(translator.ready)
        self.assertTrue(translator.model_missing)
        self.assertEqual(translator.status, MISSING_STATUS)

    def test_setup_loads_selected_model_instead_of_default_path(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            models_root = os.path.join(tmpdir, "models")
            selected_default = os.path.join(models_root, "default.gguf")
            selected_custom = os.path.join(models_root, "custom", "chosen.gguf")
            os.makedirs(os.path.dirname(selected_default), exist_ok=True)
            os.makedirs(os.path.dirname(selected_custom), exist_ok=True)
            for path in (selected_default, selected_custom):
                with open(path, "wb") as handle:
                    handle.write(b"fake")
            self._write_settings({"local_model": "custom/chosen.gguf"})

            loaded_kwargs = []

            class FakeLlama:
                def __init__(self, **kwargs):
                    loaded_kwargs.append(kwargs)

                def set_cache(self, cache):
                    pass

                def create_chat_completion(self, **kwargs):
                    return {"choices": [{"message": {"content": "ok"}}]}

                def close(self):
                    pass

            fake_llama_cpp = types.ModuleType("llama_cpp")
            fake_llama_cpp.Llama = FakeLlama
            fake_llama_cpp.LlamaRAMCache = lambda **kwargs: object()
            fake_llama_cpp.llama_supports_gpu_offload = lambda: False

            with patch.dict(sys.modules, {"llama_cpp": fake_llama_cpp}), patch.object(
                translator_module, "MODELS_DIR", models_root
            ), patch.object(
                translator_module, "MODEL_PATH", selected_default
            ), patch.object(
                translator_module, "_read_acceleration_preference", return_value="cpu"
            ), patch.object(
                translator_module, "_read_cpu_threads", return_value=1
            ):
                translator = Translator()
                translator._setup_worker(None, None)

            self.assertTrue(translator.ready)
            self.assertFalse(translator.model_missing)
            self.assertEqual(
                os.path.normcase(loaded_kwargs[0]["model_path"]),
                os.path.normcase(os.path.realpath(selected_custom)),
            )


class ModelPathAndScanTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings()
        self._tmp_models = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp_models.cleanup)
        self.models_root = os.path.join(self._tmp_models.name, "models")
        os.makedirs(os.path.join(self.models_root, "nested"), exist_ok=True)
        self.nested_gguf = os.path.join(self.models_root, "nested", "model-b.GGUF")
        self.root_gguf = os.path.join(self.models_root, "model-a.gguf")
        self.text_file = os.path.join(self.models_root, "nested", "notes.txt")
        self.outside_gguf = os.path.join(self._tmp_models.name, "outside.gguf")
        for path, data in (
            (self.nested_gguf, b"1234567890"),
            (self.root_gguf, b"12345"),
            (self.text_file, b"not a model"),
            (self.outside_gguf, b"secret"),
        ):
            with open(path, "wb") as handle:
                handle.write(data)

    def test_normalize_rejects_absolute_traversal_and_non_gguf(self):
        self.assertEqual(normalize_model_relative_path("nested\\model-b.GGUF"), "nested/model-b.GGUF")
        self.assertEqual(normalize_model_relative_path("./nested//model-b.gguf"), "nested/model-b.gguf")
        for raw in (
            "../outside.gguf",
            "nested/../../outside.gguf",
            "..\\outside.gguf",
            "/etc/model.gguf",
            "C:\\models\\model.gguf",
            "C:model.gguf",
            "notes.txt",
            "nested/notes.txt",
            "..",
            "",
            None,
        ):
            with self.subTest(raw=raw):
                self.assertIsNone(normalize_model_relative_path(raw))

    def test_resolve_local_model_path_is_confined_and_checks_existence(self):
        resolved = resolve_local_model_path("nested/model-b.GGUF", models_root=self.models_root)
        self.assertEqual(
            os.path.normcase(resolved), os.path.normcase(os.path.realpath(self.nested_gguf))
        )
        self.assertIsNotNone(resolve_local_model_path("model-a.gguf", models_root=self.models_root))
        for raw in (
            "../outside.gguf",
            "nested/../../outside.gguf",
            "/etc/model.gguf",
            os.path.join(self.models_root, "nested", "notes.txt"),
            "nested/missing.gguf",
        ):
            with self.subTest(raw=raw):
                self.assertIsNone(resolve_local_model_path(raw, models_root=self.models_root))
        self.assertEqual(
            os.path.normcase(resolve_local_model_path("", models_root=self.models_root, default_path=self.root_gguf)),
            os.path.normcase(os.path.realpath(self.root_gguf)),
        )
        self.assertIsNone(
            resolve_local_model_path("", models_root=self.models_root, default_path=os.path.join(self.models_root, "nope.gguf"))
        )

    def test_scan_lists_only_installed_gguf_and_marks_active(self):
        self._write_settings({"local_model": "nested/model-b.GGUF"})
        with patch.object(translator_module, "MODELS_DIR", self.models_root):
            models = scan_installed_models()

        self.assertEqual(
            [item["relative_path"] for item in models],
            ["model-a.gguf", "nested/model-b.GGUF"],
        )
        by_path = {item["relative_path"]: item for item in models}
        nested = by_path["nested/model-b.GGUF"]
        self.assertTrue(nested["is_active"])
        self.assertFalse(by_path["model-a.gguf"]["is_active"])
        self.assertEqual(nested["size"], 10)
        self.assertEqual(nested["size_bytes"], 10)
        self.assertEqual(nested["path"], "nested/model-b.GGUF")
        self.assertEqual(nested["name"], "model-b.GGUF")
        self.assertTrue(nested["display_name"])
        self.assertFalse(nested["is_recommended"])
        self.assertEqual(active_model_relative_path(), "nested/model-b.GGUF")
        self.assertNotIn("notes.txt", [item["relative_path"] for item in models])
        self.assertNotIn("outside.gguf", [item["relative_path"] for item in models])

    def test_scan_empty_selection_marks_recommended_model_active_when_present(self):
        default_relative = DEFAULT_MODEL_RELATIVE_PATH
        default_file = os.path.join(self.models_root, *default_relative.split("/"))
        os.makedirs(os.path.dirname(default_file), exist_ok=True)
        with open(default_file, "wb") as handle:
            handle.write(b"model")
        self._write_settings({"local_model": ""})
        with patch.object(translator_module, "MODELS_DIR", self.models_root):
            self.assertEqual(active_model_relative_path(), default_relative)
            models = scan_installed_models()

        recommended = next(item for item in models if item["relative_path"] == default_relative)
        self.assertTrue(recommended["is_active"])
        self.assertTrue(recommended["is_recommended"])


class FakeResponse:
    def __init__(self, status_code=200, json_data=None, text="", lines=None):
        self.status_code = status_code
        self._json_data = json_data
        self.text = text
        self._lines = list(lines or [])
        self.closed = False

    def json(self):
        if self._json_data is None:
            raise ValueError("no json")
        return self._json_data

    def iter_lines(self, decode_unicode=False):
        for line in self._lines:
            yield line

    def close(self):
        self.closed = True


API_SETTINGS = {
    "translation_provider": "api",
    "api_base_url": "https://api.example.com/v1/",
    "api_key": "sk-test-secret-123",
    "api_model": "demo-model",
    "target_language": "vi",
}


class ApiTranslatorTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings(API_SETTINGS)

    def test_non_stream_request_uses_bearer_config_prompt_and_language(self):
        response = FakeResponse(
            200, {"choices": [{"message": {"content": " Xin chào "}}]}
        )
        with patch("backend.api_translator.requests.post", return_value=response) as post:
            engine = ApiTranslator()
            engine.setup()
            self.assertTrue(engine.ready)
            self.assertEqual(engine.device_info["actual"], "api")
            self.assertFalse(engine.model_missing)

            result, error = engine.translate("你好")
            self.assertIsNone(error)
            self.assertEqual(result, "Xin chào")

            self.assertEqual(post.call_count, 1)
            args, kwargs = post.call_args
            self.assertEqual(args[0], "https://api.example.com/v1/chat/completions")
            self.assertEqual(
                kwargs["headers"]["Authorization"], "Bearer sk-test-secret-123"
            )
            self.assertEqual(kwargs["headers"]["Content-Type"], "application/json")
            payload = kwargs["json"]
            self.assertEqual(payload["model"], "demo-model")
            self.assertIs(payload["stream"], False)
            prompt = payload["messages"][0]["content"]
            self.assertIn("into Vietnamese", prompt)
            self.assertTrue(prompt.endswith("\n\n你好"))
            self.assertIs(kwargs["stream"], False)
            self.assertTrue(response.closed)

            # Explicit target_lang wins over settings.target_language.
            post.return_value = FakeResponse(
                200, {"choices": [{"message": {"content": "こんにちは"}}]}
            )
            result, error = engine.translate("你好", "ja")
            self.assertIsNone(error)
            self.assertEqual(result, "こんにちは")
            self.assertIn("into Japanese", post.call_args.kwargs["json"]["messages"][0]["content"])

    def test_ready_requires_complete_valid_config(self):
        cases = [
            ({"api_base_url": ""}, "API Base URL"),
            ({"api_base_url": "ftp://example.com/v1"}, "API Base URL"),
            ({"api_model": ""}, "API 模型名称"),
        ]
        for override, expected in cases:
            with self.subTest(override=override):
                self._write_settings({**API_SETTINGS, **override})
                engine = ApiTranslator()
                engine.setup()
                self.assertFalse(engine.ready)
                self.assertIn(expected, engine.status)
                self.assertNotIn("sk-test-secret-123", engine.status)

        self._write_settings(API_SETTINGS)
        self.assertEqual(validate_api_config(_read_api_config())[1], None)

    def test_keyless_openai_compatible_endpoint_is_valid(self):
        self._write_settings({**API_SETTINGS, "api_key": ""})
        response = FakeResponse(
            200, {"choices": [{"message": {"content": "ok"}}]}
        )
        with patch("backend.api_translator.requests.post", return_value=response) as post:
            engine = ApiTranslator()
            engine.setup()
            self.assertTrue(engine.ready)
            result, error = engine.translate("你好")
            self.assertIsNone(error)
            self.assertEqual(result, "ok")
            headers = post.call_args.kwargs["headers"]
            self.assertNotIn("Authorization", headers)

    def test_http_errors_are_clear_and_never_echo_the_key(self):
        secret = "sk-super-secret-999"
        self._write_settings({**API_SETTINGS, "api_key": secret})
        engine = ApiTranslator()
        engine.setup()

        auth_error = FakeResponse(
            401,
            {"error": {"message": f"Incorrect API key provided: {secret}"}},
            text=json.dumps({"error": {"message": f"Incorrect API key provided: {secret}"}}),
        )
        with patch("backend.api_translator.requests.post", return_value=auth_error), self.assertLogs(
            "backend.api_translator", level="WARNING"
        ) as captured:
            result, error = engine.translate("你好")

        self.assertIsNone(result)
        self.assertIn("401", error)
        self.assertIn("认证失败", error)
        self.assertNotIn(secret, error)
        self.assertNotIn(secret, "\n".join(captured.output))

        not_found = FakeResponse(
            404,
            {"error": {"message": "The model `demo-model` does not exist"}},
            text=json.dumps({"error": {"message": "The model `demo-model` does not exist"}}),
        )
        with patch("backend.api_translator.requests.post", return_value=not_found):
            result, error = engine.translate("你好")
        self.assertIsNone(result)
        self.assertIn("404", error)
        self.assertIn("模型不存在", error)
        self.assertNotIn(secret, error)

        with patch(
            "backend.api_translator.requests.post",
            side_effect=requests.exceptions.Timeout("timed out"),
        ):
            result, error = engine.translate("你好")
        self.assertIsNone(result)
        self.assertIn("超时", error)

        with patch(
            "backend.api_translator.requests.post",
            side_effect=requests.exceptions.ConnectionError("connection refused"),
        ):
            result, error = engine.translate("你好")
        self.assertIsNone(result)
        self.assertIn("无法连接", error)

    def test_stream_parses_sse_delta_content_and_sends_stream_flag(self):
        lines = [
            'data: {"choices":[{"delta":{"content":"Xin "}}]}',
            "",
            ": keep-alive",
            'data: {"choices":[{"delta":{"content":"chào"}}]}',
            "data: [DONE]",
        ]
        response = FakeResponse(200, lines=lines)
        with patch("backend.api_translator.requests.post", return_value=response) as post:
            engine = ApiTranslator()
            engine.setup()
            output = "".join(engine.chat_completion_stream("你好"))

            args, kwargs = post.call_args
            self.assertEqual(output, "Xin chào")
            self.assertEqual(args[0], "https://api.example.com/v1/chat/completions")
            self.assertEqual(
                kwargs["headers"]["Authorization"], "Bearer sk-test-secret-123"
            )
            self.assertEqual(kwargs["json"]["stream"], True)
            self.assertIs(kwargs["stream"], True)
            prompt = kwargs["json"]["messages"][0]["content"]
            self.assertIn("into Vietnamese", prompt)
            self.assertTrue(response.closed)

    def test_stream_http_error_is_reported_without_key(self):
        secret = "sk-stream-secret-777"
        self._write_settings({**API_SETTINGS, "api_key": secret})
        engine = ApiTranslator()
        engine.setup()
        response = FakeResponse(
            401,
            {"error": {"message": f"bad key {secret}"}},
            text=json.dumps({"error": {"message": f"bad key {secret}"}}),
        )
        with patch("backend.api_translator.requests.post", return_value=response), self.assertLogs(
            "backend.api_translator", level="WARNING"
        ) as captured:
            output = "".join(engine.chat_completion_stream("你好"))

        self.assertIn("认证失败", output)
        self.assertNotIn(secret, output)
        self.assertNotIn(secret, "\n".join(captured.output))


class TranslatorEngineFacadeTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings()

    def test_api_provider_uses_api_engine_without_instantiating_local_engine(self):
        self._write_settings(API_SETTINGS)
        response = FakeResponse(
            200, {"choices": [{"message": {"content": "api result"}}]}
        )
        with patch(
            "backend.translator_engine.Translator",
            side_effect=AssertionError("local engine must not be created in API mode"),
        ), patch("backend.api_translator.requests.post", return_value=response):
            engine = TranslatorEngine()
            engine.setup()
            self.assertTrue(engine.ready)
            self.assertEqual(engine.provider, "api")
            self.assertEqual(engine.device_info["actual"], "api")
            self.assertFalse(engine.model_missing)
            result, error = engine.translate("你好")
            self.assertIsNone(error)
            self.assertEqual(result, "api result")

    def test_local_missing_model_facade_reports_missing_without_download(self):
        self._write_settings(
            {"translation_provider": "local", "local_model": "missing.gguf"}
        )
        with patch.object(Translator, "_download_model") as download, patch.object(
            Translator, "_load_model"
        ) as load:
            engine = TranslatorEngine()
            engine.setup()
            deadline = time.time() + 3
            while time.time() < deadline and not engine.model_missing:
                time.sleep(0.01)
            self.assertFalse(engine.ready)
            self.assertTrue(engine.model_missing)
            self.assertEqual(engine.status, MISSING_STATUS)
            download.assert_not_called()
            load.assert_not_called()

    def test_facade_close_delegates_and_resets_ready(self):
        self._write_settings(API_SETTINGS)
        engine = TranslatorEngine()
        engine.setup()
        self.assertTrue(engine.ready)
        engine.close()
        self.assertFalse(engine.ready)
        result, error = engine.translate("你好")
        self.assertIsNone(result)
        self.assertIn("未初始化", error)


class ApiServerNewFieldsTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings()

    def test_health_includes_provider_model_missing_and_supported_languages(self):
        fake = SimpleNamespace(
            ready=False,
            status=MISSING_STATUS,
            device_info={"configured": "auto", "actual": "cpu", "gpu_layers": 0, "configured_threads": 0, "threads": 1},
            provider="local",
            model_missing=True,
        )
        client = TestClient(api_server.app)
        with patch.object(api_server, "translator_engine", fake):
            data = client.get("/health").json()

        self.assertEqual(data["status"], "ok")
        self.assertFalse(data["translator_ready"])
        self.assertEqual(data["translator_status"], MISSING_STATUS)
        self.assertEqual(data["provider"], "local")
        self.assertTrue(data["model_missing"])
        languages = {item["code"]: item for item in data["supported_languages"]}
        self.assertIn("zh", languages)
        self.assertEqual(languages["zh"]["name"], "中文")
        self.assertEqual(languages["zh"]["english_name"], "Chinese")
        self.assertIn("vi", languages)
        self.assertNotIn("auto", languages)
        for item in data["supported_languages"]:
            self.assertEqual(set(item), {"code", "name", "english_name"})

        fake.provider = "api"
        fake.model_missing = False
        fake.device_info = {"actual": "api"}
        with patch.object(api_server, "translator_engine", fake):
            data = client.get("/health").json()
        self.assertEqual(data["provider"], "api")
        self.assertFalse(data["model_missing"])

    def test_supported_languages_matches_language_maps(self):
        codes = [item["code"] for item in supported_languages()]
        self.assertEqual(len(codes), len(translator_module.LANG_NAMES))
        self.assertEqual(codes[0], "zh")

    def test_health_with_real_api_facade_reports_provider_and_no_missing_model(self):
        self._write_settings(API_SETTINGS)
        engine = TranslatorEngine()
        engine.setup()
        client = TestClient(api_server.app)
        with patch.object(api_server, "translator_engine", engine):
            data = client.get("/health").json()

        self.assertTrue(data["translator_ready"])
        self.assertEqual(data["provider"], "api")
        self.assertFalse(data["model_missing"])
        self.assertEqual(data["device_info"]["actual"], "api")
        self.assertTrue(data["supported_languages"])

    def test_models_endpoint_returns_installed_models_active_and_download_state(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            models_root = os.path.join(tmpdir, "models")
            os.makedirs(os.path.join(models_root, "custom"), exist_ok=True)
            chosen = os.path.join(models_root, "custom", "chosen.gguf")
            other = os.path.join(models_root, "other.gguf")
            for path, data in ((chosen, b"0123456789"), (other, b"01234")):
                with open(path, "wb") as handle:
                    handle.write(data)
            self._write_settings({"local_model": "custom/chosen.gguf"})
            manager = ModelDownloadManager(downloader=lambda *args, **kwargs: None)
            with patch.object(translator_module, "MODELS_DIR", models_root), patch.object(
                translator_module, "MODEL_PATH", os.path.join(models_root, "default.gguf")
            ), patch.object(api_server, "model_download_manager", manager):
                client = TestClient(api_server.app)
                response = client.get("/api/v1/models")
                data = response.json()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(data["provider"], "local")
        self.assertEqual(
            [item["relative_path"] for item in data["models"]],
            ["custom/chosen.gguf", "other.gguf"],
        )
        self.assertEqual(data["active_model"], "custom/chosen.gguf")
        self.assertTrue(data["active_model_exists"])
        self.assertFalse(data["local_model_missing"])
        self.assertEqual(data["local_model"], "custom/chosen.gguf")
        active = [item for item in data["models"] if item["is_active"]]
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0]["relative_path"], "custom/chosen.gguf")
        self.assertEqual(active[0]["size"], 10)
        self.assertTrue(active[0]["display_name"])
        self.assertTrue(active[0]["active"])
        self.assertTrue(active[0]["installed"])
        self.assertFalse(
            next(item for item in data["models"] if item["path"] == "other.gguf")["active"]
        )
        self.assertEqual(data["recommended_model"]["relative_path"], DEFAULT_MODEL_RELATIVE_PATH)
        self.assertEqual(data["recommended_model"]["path"], DEFAULT_MODEL_RELATIVE_PATH)
        self.assertEqual(
            data["recommended_model"]["name"], os.path.basename(DEFAULT_MODEL_RELATIVE_PATH)
        )
        self.assertFalse(data["recommended_model"]["installed"])
        self.assertFalse(data["recommended_model"]["active"])
        self.assertEqual(data["recommended_model"]["filename"], os.path.basename(DEFAULT_MODEL_RELATIVE_PATH))
        for key in ("state", "progress", "error", "bytes", "total_bytes"):
            self.assertIn(key, data["download"])
        self.assertIn("message", data["download"])
        self.assertIsInstance(data["download"]["progress"], int)
        self.assertEqual(data["download"]["state"], "idle")
        self.assertIsNone(data["download"]["error"])

    def test_download_endpoint_is_single_flight_and_reports_progress(self):
        started_event = threading.Event()
        release_event = threading.Event()
        calls = []

        def downloader(update_status, on_progress=None):
            calls.append(1)
            update_status("正在从 测试源 下载模型...")
            on_progress(1024, 4096)
            update_status("正在下载模型... (25%)")
            started_event.set()
            release_event.wait(3)
            on_progress(4096, 4096)
            update_status("模型下载完成")

        manager = ModelDownloadManager(downloader=downloader)
        client = TestClient(api_server.app)
        with patch.object(api_server, "model_download_manager", manager):
            first = client.post("/api/v1/models/download").json()
            self.assertTrue(first["started"])
            self.assertEqual(first["download"]["state"], "downloading")
            self.assertTrue(started_event.wait(3))

            second = client.post("/api/v1/models/download").json()
            self.assertFalse(second["started"])
            self.assertEqual(second["download"]["state"], "downloading")

            polling = client.get("/api/v1/models").json()["download"]
            self.assertEqual(polling["state"], "downloading")
            self.assertEqual(polling["bytes"], 1024)
            self.assertEqual(polling["total_bytes"], 4096)
            self.assertGreater(polling["progress"], 0)
            self.assertIsInstance(polling["progress"], int)
            self.assertIsNone(polling["error"])

            release_event.set()
            manager.wait(3)
            final = client.get("/api/v1/models").json()["download"]

        self.assertEqual(len(calls), 1)
        self.assertEqual(final["state"], "completed")
        self.assertEqual(final["progress"], 100.0)
        self.assertEqual(final["bytes"], 4096)
        self.assertIsNone(final["error"])

    def test_download_manager_records_error_state(self):
        def failing_downloader(update_status, on_progress=None):
            raise RuntimeError("下载服务器连接失败")

        manager = ModelDownloadManager(downloader=failing_downloader)
        started, snapshot = manager.start()
        self.assertTrue(started)
        self.assertEqual(snapshot["state"], "downloading")
        final = manager.wait(3)
        self.assertEqual(final["state"], "error")
        self.assertIn("下载服务器连接失败", final["error"])
        self.assertEqual(final["progress"], 0.0)


class ChatEndpointTargetLanguageTests(_SettingsMixin, unittest.TestCase):
    def setUp(self):
        self._setup_settings(API_SETTINGS)

    def test_chat_completions_uses_configured_target_and_explicit_override(self):
        with patch("backend.api_translator.requests.post") as post:
            post.return_value = FakeResponse(
                200, {"choices": [{"message": {"content": "Xin chào"}}]}
            )
            engine = TranslatorEngine()
            engine.setup()
            client = TestClient(api_server.app)
            with patch.object(api_server, "translator_engine", engine):
                default_response = client.post(
                    "/v1/chat/completions",
                    json={"messages": [{"role": "user", "content": "你好"}]},
                )
                self.assertEqual(default_response.status_code, 200)
                self.assertEqual(
                    default_response.json()["choices"][0]["message"]["content"],
                    "Xin chào",
                )
                default_prompt = post.call_args.kwargs["json"]["messages"][0]["content"]
                self.assertIn("into Vietnamese", default_prompt)

                post.return_value = FakeResponse(
                    200, {"choices": [{"message": {"content": "こんにちは"}}]}
                )
                explicit_response = client.post(
                    "/v1/chat/completions",
                    json={
                        "messages": [{"role": "user", "content": "你好"}],
                        "target_lang": "ja",
                    },
                )
                self.assertEqual(explicit_response.status_code, 200)
                explicit_prompt = post.call_args.kwargs["json"]["messages"][0]["content"]
                self.assertIn("into Japanese", explicit_prompt)

    def test_chat_completions_stream_forwards_upstream_deltas(self):
        lines = [
            'data: {"choices":[{"delta":{"content":"Xin "}}]}',
            'data: {"choices":[{"delta":{"content":"chào"}}]}',
            "data: [DONE]",
        ]
        with patch(
            "backend.api_translator.requests.post",
            return_value=FakeResponse(200, lines=lines),
        ) as post:
            engine = TranslatorEngine()
            engine.setup()
            client = TestClient(api_server.app)
            with patch.object(api_server, "translator_engine", engine):
                response = client.post(
                    "/v1/chat/completions",
                    json={
                        "messages": [{"role": "user", "content": "你好"}],
                        "stream": True,
                    },
                )

        self.assertEqual(response.status_code, 200)
        self.assertIn("text/event-stream", response.headers["content-type"])
        self.assertIn('"content": "Xin "', response.text)
        # api_server serializes chunks with json.dumps (ensure_ascii default).
        self.assertIn('"content": "ch\\u00e0o"', response.text)
        self.assertTrue(response.text.rstrip().endswith("data: [DONE]"))
        self.assertEqual(post.call_args.kwargs["json"]["stream"], True)
        self.assertIn(
            "into Vietnamese", post.call_args.kwargs["json"]["messages"][0]["content"]
        )


if __name__ == "__main__":
    unittest.main()
