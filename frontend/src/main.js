import "./styles.css"
import "./redesign.css"
import { resolveTextareaEnterAction } from "./textareaKeys.js"
import { resolveGlobalEscapeAction } from "./windowKeys.js"
import {
  createIcons,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCheck,
  Clipboard,
  Clock,
  Cloud,
  Cpu,
  Download,
  FileText,
  Globe,
  History,
  ImageUp,
  Keyboard,
  Languages,
  Link,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  MonitorUp,
  Moon,
  Network,
  Power,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  X,
  Zap,
} from "lucide"
import {
  HideWindow,
  OCRImage,
  SaveConfig,
  SetHotkeyRecording,
  ShowTranslate,
  State,
  Translate,
} from "../wailsjs/go/wailsui/App"
import {
  EventsOn,
  WindowCenter,
  WindowGetSize,
  WindowIsMaximised,
  WindowMinimise,
  WindowSetDarkTheme,
  WindowSetLightTheme,
  WindowSetMinSize,
  WindowSetSize,
  WindowSetSystemDefaultTheme,
  WindowShow,
  WindowToggleMaximise,
} from "../wailsjs/runtime/runtime"

const app = document.querySelector("#app")

const icons = {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCheck,
  Clipboard,
  Clock,
  Cloud,
  Cpu,
  Download,
  FileText,
  Globe,
  History,
  ImageUp,
  Keyboard,
  Languages,
  Link,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  MonitorUp,
  Moon,
  Network,
  Power,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  X,
  Zap,
}
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)")
let healthTimer
let resultSignature = ""
let lastResultHeight = 0
let windowShown = false
let unbindStateEvent = null
let activeTheme = "system"
try {
  const cachedTheme = localStorage.getItem("poptrans_theme")
  if (cachedTheme && ["light", "dark", "system"].includes(cachedTheme)) {
    activeTheme = cachedTheme
  }
} catch {
  // ignore
}
applyTheme(activeTheme)

let startupWindowSized = false
let mainWindowSized = false
let startupDismissed = false
let resultShowTimestamp = 0
let filePickerPending = false
let filePickerPendingTimer = null
let saveStateHideTimer = null
let historyEntries = []
let historyQuery = ""
let mainWindowSizeGuardRunning = false

const MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024
const SETTINGS_TABS = ["appearance", "shortcuts", "language", "models", "startup", "server"]
const FALLBACK_LANGUAGES = [
  ["zh", "中文"],
  ["en", "英语"],
  ["vi", "越南语"],
  ["ja", "日语"],
  ["tr", "土耳其语"],
  ["ko", "韩语"],
  ["th", "泰语"],
  ["it", "意大利语"],
  ["id", "印度尼西亚语"],
  ["ms", "马来语"],
  ["tl", "菲律宾语"],
  ["hi", "印地语"],
  ["zh-hant", "繁体中文"],
  ["fr", "法语"],
  ["es", "西班牙语"],
  ["de", "德语"],
  ["pt", "葡萄牙语"],
  ["ru", "俄语"],
  ["ar", "阿拉伯语"],
  ["pl", "波兰语"],
  ["cs", "捷克语"],
  ["nl", "荷兰语"],
  ["km", "高棉语"],
  ["my", "缅甸语"],
  ["fa", "波斯语"],
  ["gu", "古吉拉特语"],
  ["ur", "乌尔都语"],
  ["te", "泰卢固语"],
  ["mr", "马拉地语"],
  ["he", "希伯来语"],
  ["bn", "孟加拉语"],
  ["ta", "泰米尔语"],
  ["uk", "乌克兰语"],
  ["bo", "藏语"],
  ["kk", "哈萨克语"],
  ["mn", "蒙古语"],
  ["ug", "维吾尔语"],
  ["yue", "粤语"],
]
const previewTabParam = new URLSearchParams(window.location.search).get("tab")
let activeSettingsTab = SETTINGS_TABS.includes(previewTabParam)
  ? previewTabParam
  : "appearance"

function emptyManualTranslateState() {
  return {
    sourceText: "",
    translatedText: "",
    isLoading: false,
    ocrLoading: false,
    error: "",
    elapsedText: "",
    notice: "",
    inputMode: "text",
  }
}

let state = {
  mode: "translate", // "translate" | "settings" | "result"
  active_tab: "translate", // "translate" | "settings"
  settings_open: false,
  settingsDialogOpen: false,
  settings_window: false,
  startup_loading: false,
  startup_status: "正在启动本地服务...",
  startup_error: "",
  result: {},
  config: {
    hotkey: "<ctrl>+<alt>+q",
    hotkey_display: "Ctrl+Alt+Q",
    main_window_hotkey: "<ctrl>+<alt>+s",
    main_window_hotkey_display: "Ctrl+Alt+S",
    ocr_enabled: false,
    ocr_hotkey: "<ctrl>+<alt>+e",
    ocr_hotkey_display: "Ctrl+Alt+E",
    logging_enabled: false,
    server_port: 8989,
    theme: "system",
    acceleration_device: "auto",
    cpu_threads: 0,
    ui_idle_minutes: 5,
    ai_idle_minutes: 15,
    launch_at_login: false,
    model_download_source: "modelscope",
    model_download_base_url: "",
    target_language: "auto",
    selection_target_language: "",
    translation_provider: "local",
    local_model: "",
    api_base_url: "",
    api_key: "",
    api_model: "",
  },
  health: {},
  manualTranslate: emptyManualTranslateState(),
}

function bindStateEvents() {
  if (unbindStateEvent || !window.runtime?.EventsOn) return
  unbindStateEvent = EventsOn("ui:state", (next) => {
    if (!next || typeof next !== "object") return
    const prevMode = state.mode
    const prevSignature = resultSignature
    const prevStartupLoading = Boolean(state.startup_loading)
    const nextMode = next.mode || state.mode

    if (!next.startup_loading || next.settings_open) {
      startupDismissed = false
    }

    state = {
      ...state,
      ...next,
      config: next.config || state.config,
      health: next.health || state.health,
      result: next.result || {},
      mode: nextMode,
      settings_open: Boolean(next.settings_open),
      startup_loading: Boolean(next.startup_loading),
      startup_status: next.startup_status ?? "",
      startup_error: next.startup_error || "",
    }

    // Production uses the independent settings window; the in-page dialog
    // exists only for Vite/browser previews without the Wails bridge.
    if (nextMode === "settings" && !window.go?.wailsui?.App) {
      state.settingsDialogOpen = true
    }
    if (nextMode === "result") state.settingsDialogOpen = false

    const nextTheme = state.config?.theme
    if (nextTheme !== activeTheme) {
      applyTheme(nextTheme)
    }

    if (startupDismissed && state.startup_loading) {
      return
    }

    // The workbench stays mounted while the settings dialog opens/closes.
    // Opening settings must not rebuild the page or wipe the current text.
    if (
      (nextMode === "settings" || nextMode === "translate") &&
      windowShown &&
      document.querySelector(".pt-app")
    ) {
      if (nextMode === "settings") {
        if (
          !window.go?.wailsui?.App &&
          !document.querySelector("#settingsDialog")?.open
        ) {
          openSettingsDialog()
        }
      } else if (prevMode === "settings" && state.settingsDialogOpen) {
        closeSettingsDialog({ restoreTheme: false, notifyHost: false })
      }
      updateEngineIndicators()
      ensureMainWindowUsable()
      return
    }

    if (!windowShown || prevMode !== state.mode) {
      if (!windowShown) {
        state.manualTranslate = emptyManualTranslateState()
      }
      windowShown = false
      lastResultHeight = 0
      startupWindowSized = false
      mainWindowSized = false
      if (state.mode === "result") {
        app.innerHTML = ""
      }
      render({ forceShow: true })
      return
    }

    if (prevStartupLoading !== state.startup_loading) {
      render({ forceShow: false })
      return
    }

    if (state.mode === "result") {
      const nextSig = JSON.stringify(state.result || {})
      if (nextSig === prevSignature) return
      windowShown = false
      render({ forceShow: false })
      return
    }

    // Main window (translate/settings) updates status badge & banner in place without wiping inputs
    if (!document.querySelector(".pt-app")) {
      render({ forceShow: false })
      return
    }
    updateEngineIndicators()
  })
}

async function loadState() {
  if (!window.go?.wailsui?.App) {
    state = previewState()
    applyTheme(state.config?.theme)
    render()
    return
  }

  try {
    const loaded = await State()
    state = {
      ...state,
      ...loaded,
      config: loaded.config || state.config,
      health: loaded.health || state.health,
      result: loaded.result || {},
      mode: loaded.mode || state.mode,
      active_tab: "translate",
      settingsDialogOpen: false,
    }
  } catch (error) {
    state = {
      ...state,
      result: { error: readableError(error) },
      mode: "result",
    }
  }

  applyTheme(state.config?.theme)
  render()
}

function previewState() {
  const modeParam = new URLSearchParams(window.location.search).get("mode")
  if (modeParam === "result") {
    return {
      ...state,
      mode: "result",
      result: {
        source:
          "A good interface gets out of the way and helps people focus on their work.",
        result: "好的界面不会喧宾夺主，而是帮助人们专注于手头的工作。",
      },
    }
  }
  if (modeParam === "settings" || modeParam === "settings-window") {
    const standalone = modeParam === "settings-window"
    return {
      ...state,
      mode: standalone ? "settings" : "translate",
      active_tab: "translate",
      settingsDialogOpen: !standalone,
      settings_window: standalone,
      health: {
        translator_ready: true,
        device_info: {
          configured: "auto",
          actual: "gpu",
          gpu_layers: -1,
          configured_threads: 0,
          threads: 12,
        },
      },
    }
  }
  return {
    ...state,
    mode: "translate",
    active_tab: "translate",
    settingsDialogOpen: false,
    health: {
      translator_ready: true,
      device_info: {
        configured: "auto",
        actual: "gpu",
        gpu_layers: -1,
        configured_threads: 0,
        threads: 12,
      },
    },
    manualTranslate: {
      sourceText: "PopTrans provides fast and offline translation.",
      translatedText: "PopTrans 提供快速且完全离线的翻译服务。",
      isLoading: false,
      ocrLoading: false,
      error: "",
      elapsedText: "",
      notice: "",
      inputMode: "text",
    },
  }
}

// The settings window calls ShowResult for transient errors, which temporarily
// turns the workbench window into a 425px result popup. If the renderer switches
// back to the workbench without an accompanying host resize, restore a usable
// main-window size before the narrow responsive layout can squeeze the page.
async function ensureMainWindowUsable() {
  if (mainWindowSizeGuardRunning) return
  if (
    state.settings_window ||
    state.mode === "result" ||
    state.startup_loading ||
    !window.runtime?.WindowGetSize ||
    !window.runtime?.WindowSetSize
  ) {
    return
  }
  if (!document.querySelector(".pt-app") || document.querySelector(".result-shell")) {
    return
  }
  mainWindowSizeGuardRunning = true
  try {
    const size = await WindowGetSize()
    if (
      state.settings_window ||
      state.mode === "result" ||
      state.startup_loading ||
      !document.querySelector(".pt-app") ||
      document.querySelector(".result-shell")
    ) {
      return
    }
    if (Number(size?.w) < 720 || Number(size?.h) < 500) {
      WindowSetMinSize(720, 500)
      WindowSetSize(900, 660)
      if (window.runtime?.WindowCenter) WindowCenter()
    }
  } catch {
    // A transient runtime error retries on the next main render/focus.
  } finally {
    mainWindowSizeGuardRunning = false
  }
}

function render(options = {}) {
  if (startupDismissed && state.startup_loading) {
    return
  }
  const shouldShow =
    options.forceShow === true ||
    (options.forceShow !== false && !windowShown)

  clearInterval(healthTimer)
  document.documentElement.classList.toggle(
    "result-mode",
    state.mode === "result",
  )
  if (state.startup_loading) {
    renderStartup()
  } else if (state.mode === "result") {
    renderResult()
  } else if (state.settings_window) {
    renderSettingsWindow()
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  } else {
    renderMainWindow()
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    requestAnimationFrame(ensureMainWindowUsable)
  }
  if (shouldShow) {
    showWindowAfterRender()
  }
}

function showWindowAfterRender() {
  if (startupDismissed && state.startup_loading) return
  if (!window.runtime?.WindowShow) return

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (startupDismissed && state.startup_loading) return
      WindowShow()
      windowShown = true
      if (state.mode === "result") {
        resultShowTimestamp = Date.now()
        try {
          window.focus()
        } catch {
          // ignore
        }
      }
    })
  })
}

function renderResult() {
  const result = state.result || {}
  const isLoading = Boolean(result.loading)
  const hasSource = Boolean((result.source || "").trim())
  const isRecognizing = isLoading && !hasSource
  const hasError = !isLoading && Boolean(result.error)
  const copyText = hasError ? result.error : result.result
  const elapsedLabel =
    !isLoading && !hasError && Number(result.elapsed_ms) > 0
      ? formatDuration(Number(result.elapsed_ms))
      : ""
  resultSignature = JSON.stringify(result)

  if (!document.querySelector(".result-shell")) {
    app.innerHTML = `
    <main class="result-shell">
      <header class="app-header result-header">
        <div class="brand-mark" aria-hidden="true"><i data-lucide="languages"></i></div>
        <div class="header-copy">
          <h1 id="resultTitle">选中翻译</h1>
        </div>
        <div class="result-header-actions">
          <span id="resultElapsed" class="elapsed-badge hidden" aria-live="polite"></span>
          <span id="copyStatus" class="result-copy-status" aria-live="polite"></span>
          <button class="icon-button result-copy-button" id="copyBtn" type="button" title="复制译文" aria-label="复制译文">
            <i data-lucide="clipboard"></i>
          </button>
          <button class="icon-button close-button" id="closeBtn" type="button" title="关闭窗口" aria-label="关闭窗口">
            <i data-lucide="x"></i>
          </button>
        </div>
      </header>
      <div class="result-language-bar">
        <span class="result-language-label"><i data-lucide="languages"></i>目标语言</span>
        <select id="resultTargetLanguage" class="result-language-select" title="翻译目标语言" aria-label="翻译目标语言"></select>
      </div>
      <div class="result-content" id="resultContent"></div>
    </main>
  `
    document.querySelector("#closeBtn").addEventListener("click", closeResultWindow)
    document.querySelector("#copyBtn").addEventListener("click", () => {
      const textToCopy =
        document.querySelector("#copyBtn")?.dataset?.copyText || ""
      copyResult(textToCopy, "#copyStatus", "#copyBtn")
    })
    document
      .querySelector("#resultTargetLanguage")
      ?.addEventListener("change", (event) => {
        retranslateResultLanguage(event.currentTarget.value)
      })
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  }

  const shell = document.querySelector(".result-shell")
  const title = document.querySelector("#resultTitle")
  const content = document.querySelector("#resultContent")
  const copyBtn = document.querySelector("#copyBtn")
  const resultElapsed = document.querySelector("#resultElapsed")
  if (!shell || !title || !content || !copyBtn) return

  if (resultElapsed) {
    resultElapsed.textContent = elapsedLabel ? `耗时 ${elapsedLabel}` : ""
    resultElapsed.classList.toggle("hidden", !elapsedLabel)
  }

  shell.classList.toggle("is-error", hasError)
  title.textContent = isRecognizing
    ? "正在识别"
    : isLoading
      ? "翻译中"
      : hasError
        ? "翻译失败"
        : "选中翻译"

  copyBtn.dataset.copyText = copyText || ""
  copyBtn.disabled = !copyText
  copyBtn.title = hasError ? "复制错误详情" : "复制译文"
  copyBtn.setAttribute("aria-label", copyBtn.title)
  if (!copyBtn.classList.contains("is-success")) {
    // Keep existing node
  } else {
    copyBtn.classList.remove("is-success")
    copyBtn.innerHTML = '<i data-lucide="clipboard"></i>'
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  }
  const copyStatus = document.querySelector("#copyStatus")
  if (copyStatus) {
    copyStatus.textContent = ""
    copyStatus.className = "result-copy-status"
  }
  const targetLanguageSelect = document.querySelector("#resultTargetLanguage")
  if (targetLanguageSelect) {
    const effectiveLanguage =
      state.config?.selection_target_language ||
      state.config?.target_language ||
      "auto"
    const languageKey = supportedLanguageOptions()
      .map((item) => item.code)
      .join(",")
    if (targetLanguageSelect.dataset.languageKey !== languageKey) {
      targetLanguageSelect.dataset.languageKey = languageKey
      targetLanguageSelect.innerHTML = renderLanguageOptions(effectiveLanguage)
    }
    if (document.activeElement !== targetLanguageSelect) {
      targetLanguageSelect.value = effectiveLanguage
    }
    targetLanguageSelect.disabled = isLoading || !hasSource
    targetLanguageSelect.title = `翻译目标语言：${languageLabel(effectiveLanguage)}`
  }

  if (hasError) {
    content.innerHTML = `
      <section class="error-panel" role="alert">
        <span class="section-label">错误详情</span>
        <div class="result-text error-text">${escapeHtml(result.error || "")}</div>
      </section>
    `
  } else {
    content.innerHTML = `
      <section class="text-section translation-section">
        <span class="section-label accent-label">译文</span>
        ${
          isLoading
            ? `
          <div class="translation-loading" role="status" aria-live="polite">
            <span class="loading-spinner" aria-hidden="true"></span>
            <span>${isRecognizing ? "正在识别图片中的文字..." : "正在翻译..."}</span>
          </div>
        `
            : `
          <div class="result-text translated-text">${escapeHtml(result.result || "")}</div>
        `
        }
      </section>
      ${
        hasSource
          ? `
        <div class="section-rule"></div>
        <section class="text-section">
          <span class="section-label">原文</span>
          <div class="result-text source-text">${escapeHtml(result.source || "")}</div>
        </section>
      `
          : ""
      }
    `
  }

  requestAnimationFrame(fitResultWindow)
}

// Change the target language directly in the selected-text popup, save it as
// the shared target language, and immediately retranslate the captured text.
async function retranslateResultLanguage(target) {
  const source = String(state.result?.source || "").trim()
  if (!source || state.result?.loading) return
  const next = ["auto"].includes(target) || supportedLanguageOptions().some((item) => item.code === target)
    ? target
    : "auto"
  const previousConfig = state.config
  state.config = {
    ...state.config,
    target_language: next,
    selection_target_language: "",
  }
  state.result = {
    ...state.result,
    loading: true,
    result: "",
    error: "",
    elapsed_ms: 0,
  }
  renderResult()
  try {
    await SaveConfig(state.config)
    const synced = await State()
    if (synced.config) state.config = synced.config
    if (synced.health) state.health = synced.health
    const response = await Translate(source)
    state.result = {
      ...state.result,
      source,
      result: String(response?.result || "").trim(),
      error: "",
      loading: false,
      elapsed_ms: Number(response?.elapsed_ms) || 0,
    }
  } catch (error) {
    state.config = previousConfig
    state.result = {
      ...state.result,
      loading: false,
      error: readableError(error),
    }
  }
  renderResult()
}

function isFailureStatusText(text) {
  if (!text || text.includes("正在重试") || text.includes("断点续传")) {
    return false
  }
  const lower = text.toLowerCase()
  return (
    text.includes("失败") ||
    text.includes("拒绝") ||
    text.includes("未找到") ||
    text.includes("超时") ||
    lower.includes("error") ||
    lower.includes("failed")
  )
}

function activeTranslationProvider() {
  const fromHealth = String(state.health?.provider || "").toLowerCase()
  if (fromHealth === "api" || fromHealth === "local") return fromHealth
  return state.config?.translation_provider === "api" ? "api" : "local"
}

function isApiMode() {
  return activeTranslationProvider() === "api"
}

function privacyModeCopy() {
  return isApiMode()
    ? {
        mode: "api",
        icon: "cloud",
        chip: "文本会发送至模型 API",
        note: "模型 API · 文本会发送至第三方服务",
      }
    : {
        mode: "local",
        icon: "shield-check",
        chip: "文本仅在本机处理",
        note: "本机离线生成",
      }
}

function engineStatusInfo() {
  const ready = Boolean(state.health?.translator_ready)
  const isApi = isApiMode()
  if (ready) {
    return {
      ready: true,
      isError: false,
      badgeClass: "is-ready",
      badgeText: isApi ? "API 就绪" : "引擎就绪",
      bannerText: "",
    }
  }

  const healthStatus = (state.health?.translator_status || "").trim()
  const errText = (state.startup_error || "").trim()
  const rawStartupStatus = (state.startup_status || "").trim()
  const startupStatus = rawStartupStatus === "引擎就绪" ? "" : rawStartupStatus
  const statusText = (
    healthStatus ||
    startupStatus ||
    (isApi ? "正在连接模型 API..." : "正在加载本地翻译模型...")
  ).trim()

  if (state.health?.model_missing) {
    return {
      ready: false,
      isError: true,
      needsModel: true,
      badgeClass: "is-error",
      badgeText: "未配置模型",
      bannerText: healthStatus || "未配置本地翻译模型，请在设置中选择或手动下载",
    }
  }

  if (isApi) {
    return {
      ready: false,
      isError: true,
      badgeClass: "is-error",
      badgeText: "API 未就绪",
      bannerText:
        healthStatus ||
        errText ||
        "模型 API 尚未配置，请在设置 → 模型与引擎中填写 API 信息",
    }
  }

  if (errText || isFailureStatusText(healthStatus)) {
    return {
      ready: false,
      isError: true,
      badgeClass: "is-error",
      badgeText: "启动异常",
      bannerText: errText || healthStatus,
    }
  }

  return {
    ready: false,
    isError: false,
    badgeClass: "is-loading",
    badgeText: "正在启动",
    bannerText: statusText || "正在加载本地翻译模型...",
  }
}

function deviceStatusInfo() {
  const info = state.health?.device_info
  if (!info) {
    return {
      isGpu: false,
      label: "正在检测运行环境",
      loading: true,
    }
  }
  const actual = String(info.actual || "cpu").toLowerCase()
  if (actual === "api" || state.health?.provider === "api") {
    return {
      isGpu: false,
      isApi: true,
      label: "API 模式运行中",
      loading: false,
    }
  }
  const isGpu = actual.includes("gpu")
  return {
    isGpu,
    label: isGpu ? "GPU 加速运行中" : "CPU 模式运行中",
    loading: false,
  }
}

function engineCardInfo() {
  const info = engineStatusInfo()
  const ready = Boolean(state.health?.translator_ready)
  const device = deviceStatusInfo()
  const threads = Number(state.health?.device_info?.threads) || 0
  const isApi = isApiMode()

  if (ready) {
    return {
      title: isApi ? "模型 API 已就绪" : "翻译引擎就绪",
      chip: isApi ? "API" : device.isGpu ? "GPU" : "CPU",
      meta: isApi
        ? `${state.config?.api_model || "模型 API"} · 通过第三方接口`
        : `${threads ? `${threads} 线程 · ` : ""}仅本机运行`,
      cls: "is-ready",
    }
  }
  if (info.isError) {
    return {
      title: "引擎启动异常",
      chip: "!",
      meta: state.health?.translator_status || info.bannerText || "请检查模型设置",
      cls: "is-error",
    }
  }
  return {
    title: "引擎准备中",
    chip: "…",
    meta:
      state.health?.translator_status ||
      state.startup_status ||
      (isApi ? "正在连接模型 API" : "正在启动本地模型"),
    cls: "is-loading",
  }
}

function updateEngineIndicators() {
  const info = engineStatusInfo()
  const node = document.querySelector("#engineState")
  const textNode = document.querySelector("#engineText")
  if (node && textNode) {
    node.classList.toggle("is-ready", info.ready)
    node.classList.toggle("is-loading", !info.ready && !info.isError)
    node.classList.toggle("is-error", !info.ready && info.isError)
    textNode.textContent = info.badgeText
  }

  const banner = document.querySelector("#engineBanner")
  const bannerText = document.querySelector("#engineBannerText")
  const bannerAction = document.querySelector("#engineBannerActionBtn")
  if (banner && bannerText) {
    banner.classList.toggle("hidden", info.ready)
    banner.classList.toggle("is-loading", !info.ready && !info.isError)
    banner.classList.toggle("is-error", !info.ready && info.isError)
    bannerText.textContent = info.bannerText
    if (bannerAction) {
      bannerAction.textContent = info.needsModel ? "选择模型" : "模型设置"
      bannerAction.classList.remove("hidden")
    }
  }

  const railStatus = document.querySelector("#railEngineStatus")
  if (railStatus) {
    railStatus.classList.toggle("is-ready", info.ready)
    railStatus.classList.toggle("is-loading", !info.ready && !info.isError)
    railStatus.classList.toggle("is-error", !info.ready && info.isError)
    railStatus.title = info.ready
      ? isApiMode()
        ? "模型 API 已就绪"
        : "翻译引擎就绪 · 仅在本机运行"
      : info.bannerText || info.badgeText
  }

  const card = document.querySelector("#settingsEngineCard")
  if (card) {
    const cardInfo = engineCardInfo()
    card.classList.remove("is-ready", "is-loading", "is-error")
    card.classList.add(cardInfo.cls)
    const titleNode = card.querySelector("#settingsEngineTitle")
    const chipNode = card.querySelector("#settingsEngineChip")
    const metaNode = card.querySelector("#settingsEngineMeta")
    if (titleNode) titleNode.textContent = cardInfo.title
    if (chipNode) chipNode.textContent = cardInfo.chip
    if (metaNode) metaNode.textContent = cardInfo.meta
    card.title = cardInfo.meta
  }

  const devicePill = document.querySelector("#deviceStatusPill")
  if (devicePill) {
    const device = deviceStatusInfo()
    devicePill.className = `pt-section-status${device.loading ? " is-loading" : ""}`
    devicePill.textContent = device.label
  }

  const modelStatus = document.querySelector("#modelStatus")
  if (modelStatus) {
    const provider = activeTranslationProvider()
    const ready = Boolean(state.health?.translator_ready)
    const statusText = ready
      ? provider === "api"
        ? "API 模式已启用"
        : "已就绪"
      : state.health?.translator_status || info.bannerText || "准备中"
    modelStatus.classList.toggle("is-loading", !ready)
    modelStatus.title = statusText
    const statusLabel = modelStatus.querySelector("#modelStatusText")
    if (statusLabel) statusLabel.textContent = statusText
  }

  const modelChip = document.querySelector("#manualModelChip")
  if (modelChip) {
    const device = deviceStatusInfo()
    if (device.isApi) {
      const apiModel = state.config?.api_model || "API 模型"
      modelChip.textContent = `API · ${apiModel}`
    } else {
      const localModel = state.config?.local_model || ""
      const modelName = localModel
        ? localModel.split(/[\\/]/).pop()
        : "Hy-MT3"
      modelChip.textContent = `${modelName} · ${device.isGpu ? "GPU" : "CPU"}`
    }
  }

  const privacyCopy = privacyModeCopy()
  const privacyTargets = [["#manualPrivacyNote", privacyCopy.note]]
  let privacyChanged = false
  for (const [selector, label] of privacyTargets) {
    const node = document.querySelector(selector)
    if (!node || node.dataset.mode === privacyCopy.mode) continue
    node.dataset.mode = privacyCopy.mode
    node.innerHTML = `<i data-lucide="${privacyCopy.icon}"></i><span>${label}</span>`
    privacyChanged = true
  }
  if (privacyChanged) {
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  }

  syncTargetLanguageSelect()
}

function renderMainWindowLegacy() {
  const isTranslateTab = state.active_tab === "translate"
  const isSettingsTab = state.active_tab === "settings"
  const info = engineStatusInfo()
  const titleText = isTranslateTab ? "文本翻译" : "设置"

  app.innerHTML = `
    <main class="settings-shell main-window-shell">
      <header class="app-header main-header">
        ${
          isSettingsTab
            ? `
          <button
            class="icon-button header-back-btn"
            id="headerBackBtn"
            type="button"
            title="返回文本翻译"
            aria-label="返回文本翻译"
          >
            <i data-lucide="arrow-left"></i>
          </button>
        `
            : `
          <div class="brand-mark" aria-hidden="true"><i data-lucide="languages"></i></div>
        `
        }
        <div class="header-copy">
          <h1 id="mainTitle">${titleText}</h1>
        </div>
        <div class="engine-state ${info.badgeClass}" id="engineState" title="AI 引擎状态">
          <span class="state-dot"></span>
          <span id="engineText">${info.badgeText}</span>
        </div>
        <div class="main-header-actions">
          ${
            isTranslateTab
              ? `
            <button
              class="icon-button header-tool-button"
              id="openSettingsBtn"
              type="button"
              title="设置"
              aria-label="设置"
            >
              <i data-lucide="sliders"></i>
            </button>
          `
              : ""
          }
          <button
            class="icon-button header-tool-button"
            id="mainMaxBtn"
            type="button"
            title="最大化 / 还原"
            aria-label="最大化 / 还原"
          >
            <i data-lucide="maximize-2"></i>
          </button>
          <button class="icon-button close-button" id="mainCloseBtn" type="button" title="关闭窗口" aria-label="关闭窗口">
            <i data-lucide="x"></i>
          </button>
        </div>
      </header>

      <div class="engine-banner ${info.ready ? "hidden" : info.isError ? "is-error" : "is-loading"}" id="engineBanner" role="status">
        <span class="engine-banner-dot"></span>
        <span class="engine-banner-text" id="engineBannerText">${escapeHtml(info.bannerText)}</span>
        <button class="engine-banner-action ${isTranslateTab ? "" : "hidden"}" id="engineBannerActionBtn" type="button">${info.isError ? "切换下载源" : "下载源"}</button>
      </div>

      <div class="main-body">
        ${isTranslateTab ? renderTranslateViewHTML() : renderSettingsViewHTML()}
      </div>

      ${isSettingsTab ? renderSettingsFooterHTML() : ""}
    </main>
  `

  document.querySelector("#headerBackBtn")?.addEventListener("click", () => {
    state.active_tab = "translate"
    render()
  })
  document.querySelector("#openSettingsBtn")?.addEventListener("click", () => {
    state.active_tab = "settings"
    render()
  })
  document
    .querySelector("#engineBannerActionBtn")
    ?.addEventListener("click", () => {
      state.active_tab = "settings"
      render()
      requestAnimationFrame(() => {
        document
          .querySelector("#modelDownloadSection")
          ?.scrollIntoView({ behavior: "smooth", block: "start" })
      })
    })
  const maxBtn = document.querySelector("#mainMaxBtn")
  const syncMaxIcon = async () => {
    if (!maxBtn || !window.runtime?.WindowIsMaximised) return
    try {
      const maximised = await WindowIsMaximised()
      maxBtn.innerHTML = `<i data-lucide="${maximised ? "minimize-2" : "maximize-2"}"></i>`
      maxBtn.title = maximised ? "还原窗口" : "最大化"
      createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    } catch {
      // ignore
    }
  }
  maxBtn?.addEventListener("click", () => {
    if (!window.runtime?.WindowToggleMaximise) return
    WindowToggleMaximise()
    setTimeout(syncMaxIcon, 80)
  })
  syncMaxIcon()
  document
    .querySelector("#mainCloseBtn")
    ?.addEventListener("click", closeWindow)

  // Bind specific view events
  if (isTranslateTab) {
    bindTranslateViewEvents()
  } else {
    bindSettingsViewEvents()
  }

  if (healthTimer) clearInterval(healthTimer)
  healthTimer = setInterval(refreshHealth, 1200)
}

function renderTranslateViewHTMLLegacy() {
  const source = state.manualTranslate.sourceText || ""
  const hasText = Boolean(source.trim())
  const charCount = source.length
  const isBusy =
    state.manualTranslate.isLoading || state.manualTranslate.ocrLoading
  const elapsedText = state.manualTranslate.elapsedText || ""

  return `
    <div class="translate-workbench">
      <section class="workbench-card source-card" id="sourceCard" aria-labelledby="sourceHeading">
        <div class="card-toolbar">
          <div class="card-title" id="sourceHeading">
            <i data-lucide="sparkles"></i>
            <span>原文 <span class="card-subtitle">(支持中英文本及图片 OCR)</span></span>
          </div>
          <div class="card-actions">
            <button
              class="card-action-btn"
              id="importImageBtn"
              type="button"
              title="导入图片并识别文字（支持粘贴 / 拖拽图片）"
              ${isBusy ? "disabled" : ""}
            >
              <i data-lucide="image-up"></i>
              <span>图片 OCR</span>
            </button>
            <input
              id="imageFileInput"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/bmp,image/gif,image/*"
              class="hidden"
            />
            <button class="card-action-btn" id="clearBtn" type="button" title="清空内容" ${hasText && !isBusy ? "" : "disabled"}>
              <i data-lucide="trash-2"></i>
              <span>清空</span>
            </button>
            <span class="char-count" id="charCount">${charCount} 字符</span>
          </div>
        </div>
        <div class="input-wrapper">
          <textarea
            id="sourceInput"
            class="source-textarea"
            placeholder="输入需要翻译的文本，Enter 翻译，Ctrl+Enter 换行；也可粘贴 (Ctrl+V) / 拖拽图片到此处识别..."
            spellcheck="false"
          >${escapeHtml(source)}</textarea>
          <div class="source-drop-overlay" aria-hidden="true">
            <i data-lucide="image-up"></i>
            <span>松开即可识别图片文字并翻译</span>
          </div>
        </div>
        <div class="source-bottom-bar">
          <div class="shortcut-hint">
            <span class="kbd-badge">Enter</span> 翻译 · <span class="kbd-badge">Ctrl</span> + <span class="kbd-badge">Enter</span> 换行
          </div>
          <button
            id="doTranslateBtn"
            class="primary-button translate-submit-button"
            type="button"
            ${isBusy || !hasText ? "disabled" : ""}
          >
            ${
              state.manualTranslate.isLoading
                ? '<span class="loading-spinner"></span><span>翻译中...</span>'
                : state.manualTranslate.ocrLoading
                  ? '<span class="loading-spinner"></span><span>识别中...</span>'
                  : '<i data-lucide="arrow-right-left"></i><span>立即翻译</span>'
            }
          </button>
        </div>
      </section>

      <div class="workbench-divider">
        <div class="divider-line"></div>
        <div class="divider-badge" title="双向互译">
          <i data-lucide="arrow-right-left"></i>
        </div>
        <div class="divider-line"></div>
      </div>

      <section class="workbench-card target-card" aria-labelledby="targetHeading">
        <div class="card-toolbar">
          <div class="card-title accent-title" id="targetHeading">
            <i data-lucide="languages"></i>
            <span>译文</span>
          </div>
          <div class="card-actions">
            <span id="manualElapsed" class="elapsed-badge ${elapsedText ? "" : "hidden"}" aria-live="polite">
              <i data-lucide="clock"></i>
              <span>${escapeHtml(elapsedText)}</span>
            </span>
            <span id="manualCopyStatus" class="result-copy-status" aria-live="polite"></span>
            <button
              class="icon-button result-copy-button"
              id="manualCopyBtn"
              type="button"
              title="复制译文"
              aria-label="复制译文"
              ${!state.manualTranslate.translatedText ? "disabled" : ""}
            >
              <i data-lucide="clipboard"></i>
            </button>
          </div>
        </div>
        <div class="result-box" id="manualResultBox">${renderResultBoxContent()}</div>
      </section>
    </div>
  `
}

function renderResultBoxContentLegacy() {
  const { isLoading, ocrLoading, error, translatedText, notice } =
    state.manualTranslate

  if (ocrLoading) {
    return `
      <div class="translation-loading manual-loading" role="status" aria-live="polite">
        <span class="loading-spinner" aria-hidden="true"></span>
        <span>正在识别图片中的文字...</span>
      </div>
    `
  }

  if (isLoading) {
    return `
      <div class="translation-loading manual-loading" role="status" aria-live="polite">
        <span class="loading-spinner" aria-hidden="true"></span>
        <span>正在进行离线大模型推理翻译...</span>
      </div>
    `
  }

  if (error) {
    return `
      <div class="error-panel" role="alert">
        <span class="section-label">处理失败</span>
        <div class="result-text error-text">${escapeHtml(error.trim())}</div>
        ${
          state.manualTranslate.sourceText.trim() &&
          state.manualTranslate.inputMode !== "image"
            ? `<button class="retry-button" id="manualRetryBtn" type="button">
                <i data-lucide="rotate-ccw"></i>
                <span>重试</span>
              </button>`
            : ""
        }
      </div>
    `
  }

  if (translatedText && translatedText.trim()) {
    return `<div class="result-text translated-text manual-translated-text" tabindex="0">${escapeHtml(translatedText.trim())}</div>`
  }

  if (notice) {
    return `
      <div class="manual-placeholder manual-notice">
        <div class="placeholder-icon"><i data-lucide="image-up"></i></div>
        <p>${escapeHtml(notice)}</p>
      </div>
    `
  }

  return `
    <div class="manual-placeholder">
      <div class="placeholder-icon"><i data-lucide="languages"></i></div>
      <p>输入文本后按 <span class="kbd-badge">Enter</span> 翻译，<span class="kbd-badge">Ctrl</span> + <span class="kbd-badge">Enter</span> 换行，或粘贴/拖拽/导入图片进行 OCR 翻译</p>
    </div>
  `
}

function bindTranslateViewEvents() {
  const sourceCard = document.querySelector("#sourceCard")
  const textarea = document.querySelector("#sourceInput")
  const charCount = document.querySelector("#charCount")
  const clearBtn = document.querySelector("#clearBtn")
  const ocrPickBtn = document.querySelector("#ocrPickBtn")
  const imageFileInput = document.querySelector("#imageFileInput")
  const translateBtn = document.querySelector("#doTranslateBtn")
  const copyBtn = document.querySelector("#manualCopyBtn")

  const syncInputUI = () => {
    const value = textarea?.value || ""
    state.manualTranslate.sourceText = value
    const hasText = Boolean(value.trim())
    const isBusy =
      state.manualTranslate.isLoading || state.manualTranslate.ocrLoading
    if (charCount) charCount.textContent = `${value.length} 字符`
    if (clearBtn) clearBtn.disabled = !hasText || isBusy
    if (translateBtn) translateBtn.disabled = !hasText || isBusy
    syncTargetLanguageSelect()
    syncSourceModeControls()
  }

  if (textarea) {
    textarea.addEventListener("input", syncInputUI)

    textarea.addEventListener("keydown", (event) => {
      const action = resolveTextareaEnterAction(event)
      if (action === "native") return

      event.preventDefault()
      if (action === "newline") {
        const start = textarea.selectionStart ?? textarea.value.length
        const end = textarea.selectionEnd ?? start
        textarea.setRangeText("\n", start, end, "end")
        syncInputUI()
        return
      }

      syncInputUI()
      handleManualTranslate()
    })
  }

  const handlePaste = (event) => {
    const items = Array.from(event.clipboardData?.items || [])
    const imageItem = items.find(
      (item) => item.kind === "file" && item.type?.startsWith("image/"),
    )
    const file =
      imageItem?.getAsFile() ||
      Array.from(event.clipboardData?.files || []).find(isSupportedImageFile)
    if (!file) return
    event.preventDefault()
    handleImageOCRFile(file)
  }

  sourceCard?.addEventListener("paste", handlePaste)

  if (sourceCard) {
    let dragDepth = 0
    sourceCard.addEventListener("dragenter", (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return
      event.preventDefault()
      dragDepth += 1
      sourceCard.classList.add("is-drag-over")
    })
    sourceCard.addEventListener("dragover", (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
    })
    sourceCard.addEventListener("dragleave", (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0 || !sourceCard.contains(event.relatedTarget)) {
        dragDepth = 0
        sourceCard.classList.remove("is-drag-over")
      }
    })
    sourceCard.addEventListener("drop", (event) => {
      event.preventDefault()
      dragDepth = 0
      sourceCard.classList.remove("is-drag-over")
      const files = Array.from(event.dataTransfer?.files || [])
      if (!files.length) return
      const imageFile = files.find(isSupportedImageFile)
      if (!imageFile) {
        state.manualTranslate.error =
          "请拖入 PNG、JPG、WebP、BMP 或 GIF 格式的图片文件"
        updateManualResultBox()
        return
      }
      handleImageOCRFile(imageFile)
    })
  }

  const pickImage = async () => {
    if (!imageFileInput || state.manualTranslate.ocrLoading || state.manualTranslate.isLoading)
      return
    if (state.manualTranslate.inputMode !== "image") return
    const nativePick = window.go?.wailsui?.App?.PickImage
    if (nativePick) {
      try {
        const picked = await nativePick()
        if (!picked || picked.canceled || !picked.data_url) return
        const response = await fetch(picked.data_url)
        const blob = await response.blob()
        const file = new File([blob], picked.file_name || "image", {
          type: blob.type || "image/png",
        })
        await handleImageOCRFile(file)
      } catch (error) {
        state.manualTranslate.error = `打开图片失败: ${readableError(error)}`
        updateManualResultBox()
      }
      return
    }
    // Vite-only preview fallback. Production uses the native PickImage binding.
    beginFilePicker(imageFileInput)
  }
  ocrPickBtn?.addEventListener("click", pickImage)
  document
    .querySelector("#targetLanguageSelect")
    ?.addEventListener("change", (event) => {
      updateTargetLanguage(event.currentTarget.value)
    })
  document.querySelectorAll("[data-source-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      setSourceInputMode(button.dataset.sourceMode)
    })
  })

  imageFileInput?.addEventListener("change", () => {
    const file = imageFileInput.files?.[0]
    clearFilePickerPending()
    if (file) {
      handleImageOCRFile(file)
    }
    imageFileInput.value = ""
  })

  translateBtn?.addEventListener("click", () => handleManualTranslate())

  clearBtn?.addEventListener("click", () => {
    if (textarea) {
      textarea.value = ""
      textarea.focus()
    }
    state.manualTranslate = emptyManualTranslateState()
    syncInputUI()
    updateManualResultBox()
  })

  copyBtn?.addEventListener("click", () => {
    copyResult(
      state.manualTranslate.translatedText,
      "#manualCopyStatus",
      "#manualCopyBtn",
    )
  })

  document
    .querySelector("#manualRetryBtn")
    ?.addEventListener("click", () => handleManualTranslate())
}

function hasDraggedFiles(dataTransfer) {
  if (!dataTransfer) return false
  if (dataTransfer.files?.length) return true
  return Array.from(dataTransfer.types || []).includes("Files")
}

function isSupportedImageFile(file) {
  if (!file) return false
  if (file.type && file.type.startsWith("image/")) return true
  return /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name || "")
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

function syncManualControlStates() {
  const textarea = document.querySelector("#sourceInput")
  const charCount = document.querySelector("#charCount")
  const clearBtn = document.querySelector("#clearBtn")
  const importImageBtn = document.querySelector("#importImageBtn")
  const translateBtn = document.querySelector("#doTranslateBtn")
  const text = state.manualTranslate.sourceText || ""
  const hasText = Boolean(text.trim())
  const isBusy =
    state.manualTranslate.isLoading || state.manualTranslate.ocrLoading

  if (textarea && textarea.value !== text) {
    textarea.value = text
  }
  if (charCount) charCount.textContent = `${text.length} 字符`
  if (clearBtn) clearBtn.disabled = !hasText || isBusy
  if (translateBtn) {
    translateBtn.disabled = !hasText || isBusy
    translateBtn.innerHTML = renderTranslateButtonContent()
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  }
  syncSourceModeControls()
}

async function handleImageOCRFile(file) {
  if (state.manualTranslate.ocrLoading || state.manualTranslate.isLoading) return
  if (!isSupportedImageFile(file)) {
    state.manualTranslate.error =
      "不支持的文件类型，请选择 PNG、JPG、WebP、BMP 或 GIF 图片"
    updateManualResultBox()
    return
  }
  if (file.size > MAX_OCR_IMAGE_BYTES) {
    state.manualTranslate.error = "图片大小超过 10MB 限制，请压缩后重试"
    updateManualResultBox()
    return
  }

  state.manualTranslate.inputMode = "image"
  state.manualTranslate.ocrLoading = true
  state.manualTranslate.error = ""
  state.manualTranslate.notice = ""
  state.manualTranslate.translatedText = ""
  state.manualTranslate.elapsedText = ""
  syncManualControlStates()
  updateManualResultBox()

  let recognizedText = ""
  let ocrElapsedMs = 0
  try {
    if (window.go?.wailsui?.App?.OCRImage) {
      const base64 = await fileToBase64(file)
      const res = await OCRImage(base64)
      recognizedText = (res?.text || "").trim()
      ocrElapsedMs = Number(res?.elapsed_ms) || 0
    } else {
      await new Promise((resolve) => setTimeout(resolve, 450))
      recognizedText = `Recognized text from ${file.name || "clipboard image"}`
      ocrElapsedMs = 450
    }
  } catch (error) {
    state.manualTranslate.ocrLoading = false
    state.manualTranslate.error = `图片文字识别失败: ${readableError(error)}`
    syncManualControlStates()
    updateManualResultBox()
    return
  }

  state.manualTranslate.ocrLoading = false
  if (!recognizedText) {
    state.manualTranslate.notice = "未从图片中识别到文字，可换张更清晰的截图试试"
    syncManualControlStates()
    updateManualResultBox()
    return
  }

  state.manualTranslate.sourceText = recognizedText
  state.manualTranslate.inputMode = "text"
  const engineReady =
    Boolean(state.health?.translator_ready) || !window.go?.wailsui?.App?.Translate
  if (!engineReady) {
    const ocrLabel = formatDuration(ocrElapsedMs)
    state.manualTranslate.elapsedText = ocrLabel ? `OCR ${ocrLabel}` : ""
    state.manualTranslate.notice =
      "已识别图片文字并填入原文区，AI 引擎仍在加载中，就绪后按 Enter 或点击“翻译”即可"
    syncManualControlStates()
    updateManualResultBox()
    return
  }

  syncManualControlStates()
  await handleManualTranslate({ ocrElapsedMs })
}

async function handleManualTranslate({ ocrElapsedMs = null } = {}) {
  const text = (state.manualTranslate.sourceText || "").trim()
  if (!text || state.manualTranslate.isLoading || state.manualTranslate.ocrLoading)
    return

  state.manualTranslate.isLoading = true
  state.manualTranslate.error = ""
  state.manualTranslate.notice = ""
  state.manualTranslate.elapsedText = ""
  syncManualControlStates()
  updateManualResultBox()

  const startedAt = performance.now()
  try {
    let resultText = ""
    let elapsedMs = 0
    if (window.go?.wailsui?.App?.Translate) {
      const res = await Translate(text)
      resultText = (res?.result || "").trim()
      elapsedMs = Number(res?.elapsed_ms) || Math.round(performance.now() - startedAt)
    } else {
      // Mock for Vite local preview
      await new Promise((resolve) => setTimeout(resolve, 420))
      resultText = `好的设计让工具退居幕后，专注于创造价值。（模拟译文：${text}）`
      elapsedMs = Math.round(performance.now() - startedAt)
    }
    state.manualTranslate.translatedText = resultText.trim()
    const trLabel = formatDuration(elapsedMs)
    const ocrLabel =
      Number.isFinite(ocrElapsedMs) && ocrElapsedMs > 0
        ? formatDuration(ocrElapsedMs)
        : ""
    if (ocrLabel && trLabel) {
      state.manualTranslate.elapsedText = `OCR ${ocrLabel} · 翻译 ${trLabel}`
    } else if (trLabel) {
      state.manualTranslate.elapsedText = `耗时 ${trLabel}`
    }
  } catch (error) {
    state.manualTranslate.error = readableError(error)
  } finally {
    state.manualTranslate.isLoading = false
    syncManualControlStates()
    updateManualResultBox()
  }
}

function updateManualResultBox() {
  const box = document.querySelector("#manualResultBox")
  if (box) {
    box.innerHTML = renderResultBoxContent()
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    document
      .querySelector("#manualRetryBtn")
      ?.addEventListener("click", () => handleManualTranslate())
  }

  const elapsedBadge = document.querySelector("#manualElapsed")
  if (elapsedBadge) {
    const label = state.manualTranslate.elapsedText || ""
    elapsedBadge.classList.toggle("hidden", !label)
    const textSpan = elapsedBadge.querySelector("span")
    if (textSpan) textSpan.textContent = label
  }

  const copyBtn = document.querySelector("#manualCopyBtn")
  if (copyBtn) {
    copyBtn.disabled = !state.manualTranslate.translatedText
    if (copyBtn.classList.contains("is-success")) {
      copyBtn.classList.remove("is-success")
      copyBtn.innerHTML = '<i data-lucide="clipboard"></i>'
      createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    }
  }
}

function renderSettingsViewHTMLLegacy() {
  return `
    <div class="settings-content">
      <section class="settings-section" aria-labelledby="themeHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="sun"></i></div>
          <div>
            <h2 id="themeHeading">外观</h2>
            <p>选择应用界面的显示主题</p>
          </div>
        </div>
        <div class="theme-options" role="radiogroup" aria-labelledby="themeHeading">
          ${themeOption("light", "sun", "浅色")}
          ${themeOption("dark", "moon", "深色")}
          ${themeOption("system", "monitor", "跟随系统")}
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="deviceHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="zap"></i></div>
          <div>
            <h2 id="deviceHeading">推理硬件加速</h2>
            <p>选择翻译模型运行设备（保存后自动重启 AI 服务生效）</p>
          </div>
        </div>
        <div class="theme-options" role="radiogroup" aria-labelledby="deviceHeading">
          ${deviceOption("auto", "sparkles", "自动检测")}
          ${deviceOption("gpu", "zap", "GPU 显卡加速")}
          ${deviceOption("cpu", "cpu", "仅使用 CPU")}
        </div>
        ${renderCurrentDeviceBadge()}
        <div class="port-field source-sub-field">
          <label class="field-label" for="cpuThreads">线程</label>
          <input
            class="number-input"
            id="cpuThreads"
            type="number"
            inputmode="numeric"
            min="0"
            max="256"
            step="1"
            value="${Number.isInteger(Number(state.config.cpu_threads)) ? Math.max(0, Number(state.config.cpu_threads)) : 0}"
            aria-describedby="cpuThreadsHelp"
          />
          <p class="field-help" id="cpuThreadsHelp">CPU 推理线程数（0 表示自动检测核心数）</p>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" id="modelDownloadSection" aria-labelledby="downloadHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="download"></i></div>
          <div>
            <h2 id="downloadHeading">模型下载源</h2>
            <p>首次下载 Hy-MT3 模型时的下载通道</p>
          </div>
        </div>
        <div class="theme-options" role="radiogroup" aria-labelledby="downloadHeading">
          ${modelSourceOption("modelscope", "globe", "魔搭 ModelScope")}
          ${modelSourceOption("huggingface", "cloud", "HuggingFace")}
          ${modelSourceOption("custom", "link", "自定义镜像")}
        </div>
        <div class="source-field ${(state.config.model_download_source || "modelscope") === "custom" ? "" : "hidden"}" id="customSourceField">
          <label class="field-label" for="modelDownloadBaseUrl">镜像根地址或 .gguf 直链</label>
          <input
            class="text-input"
            id="modelDownloadBaseUrl"
            type="url"
            placeholder="https://hf-mirror.com 或完整 .gguf 链接"
            value="${escapeHtml(state.config.model_download_base_url || "")}"
          />
          <p class="field-help">支持 HF 镜像根地址或直接指向 .gguf 文件的 URL</p>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="keyboardHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="keyboard"></i></div>
          <div>
            <h2 id="keyboardHeading">文本翻译</h2>
            <p>选中文字后按下快捷键</p>
          </div>
        </div>
        <label class="field-label" for="hotkeyDisplay">触发快捷键</label>
        <input class="hotkey-input" id="hotkeyDisplay" value="${escapeHtml(state.config.hotkey_display || "")}" readonly aria-describedby="hotkeyHelp" />
        <p class="field-help" id="hotkeyHelp">点击输入框，然后按下新的组合键</p>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="settingsShortcutHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="sliders"></i></div>
          <div>
            <h2 id="settingsShortcutHeading">主界面设置</h2>
            <p>按下快捷键直接打开设置页</p>
          </div>
        </div>
        <label class="field-label" for="settingsHotkeyDisplay">触发快捷键</label>
        <input class="hotkey-input" id="settingsHotkeyDisplay" value="${escapeHtml(state.config.settings_hotkey_display || "")}" readonly aria-describedby="settingsHotkeyHelp" />
        <p class="field-help" id="settingsHotkeyHelp">点击输入框，然后按下新的组合键</p>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="ocrHeading">
        <div class="section-heading with-toggle">
          <div class="section-icon"><i data-lucide="monitor-up"></i></div>
          <div>
            <h2 id="ocrHeading">截图翻译</h2>
            <p>框选屏幕区域并识别文字</p>
          </div>
          <label class="switch" title="启用截图翻译">
            <input id="ocrEnabled" type="checkbox" ${state.config.ocr_enabled ? "checked" : ""} />
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="sr-only">启用截图翻译</span>
          </label>
        </div>
        <div id="ocrHotkeyField" class="ocr-field ${state.config.ocr_enabled ? "" : "is-disabled"}">
          <label class="field-label" for="ocrHotkeyDisplay">触发快捷键</label>
          <input class="hotkey-input" id="ocrHotkeyDisplay" value="${escapeHtml(state.config.ocr_hotkey_display || "")}" readonly ${state.config.ocr_enabled ? "" : "disabled"} />
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="loggingHeading">
        <div class="section-heading with-toggle">
          <div class="section-icon"><i data-lucide="file-text"></i></div>
          <div>
            <h2 id="loggingHeading">运行日志</h2>
            <p>仅在排查问题时记录应用运行信息</p>
          </div>
          <label class="switch" title="启用运行日志">
            <input id="loggingEnabled" type="checkbox" ${state.config.logging_enabled ? "checked" : ""} />
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="sr-only">启用运行日志</span>
          </label>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="launchHeading">
        <div class="section-heading with-toggle">
          <div class="section-icon"><i data-lucide="power"></i></div>
          <div>
            <h2 id="launchHeading">开机启动</h2>
            <p>登录 Windows 后自动在后台启动</p>
          </div>
          <label class="switch" title="开机启动">
            <input id="launchAtLogin" type="checkbox" ${state.config.launch_at_login ? "checked" : ""} />
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="sr-only">开机启动</span>
          </label>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="uiResidentHeading">
        <div class="section-heading with-toggle">
          <div class="section-icon"><i data-lucide="monitor"></i></div>
          <div>
            <h2 id="uiResidentHeading">界面常驻内存</h2>
            <p>关闭窗口后保留托盘与界面进程，再次唤醒零等待</p>
          </div>
          <label class="switch" title="界面常驻内存">
            <input
              id="uiResidentToggle"
              type="checkbox"
              data-last-minutes="${Number(state.config.ui_idle_minutes) > 0 ? Number(state.config.ui_idle_minutes) : 5}"
              ${(Number.isInteger(Number(state.config.ui_idle_minutes)) ? Number(state.config.ui_idle_minutes) : 5) === 0 ? "checked" : ""}
            />
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="sr-only">界面常驻内存</span>
          </label>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="aiIdleHeading">
        <div class="section-heading with-toggle">
          <div class="section-icon"><i data-lucide="cpu"></i></div>
          <div>
            <h2 id="aiIdleHeading">AI 引擎常驻内存</h2>
            <p>开启后模型常驻后台；关闭则按空闲时间自动回收</p>
          </div>
          <label class="switch" title="AI 引擎常驻内存">
            <input
              id="aiResidentToggle"
              type="checkbox"
              data-last-minutes="${Number(state.config.ai_idle_minutes) > 0 ? Number(state.config.ai_idle_minutes) : 15}"
              ${(Number.isInteger(Number(state.config.ai_idle_minutes)) ? Number(state.config.ai_idle_minutes) : 15) === 0 ? "checked" : ""}
            />
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="sr-only">AI 引擎常驻内存</span>
          </label>
        </div>
        <div id="aiIdleField" class="port-field ocr-field ${(Number.isInteger(Number(state.config.ai_idle_minutes)) ? Number(state.config.ai_idle_minutes) : 15) === 0 ? "is-disabled" : ""}">
          <label class="field-label" for="aiIdleMinutes">分钟</label>
          <input
            class="number-input"
            id="aiIdleMinutes"
            type="number"
            inputmode="numeric"
            min="0"
            step="1"
            ${(Number.isInteger(Number(state.config.ai_idle_minutes)) ? Number(state.config.ai_idle_minutes) : 15) === 0 ? "disabled" : ""}
            value="${Number.isInteger(Number(state.config.ai_idle_minutes)) ? Number(state.config.ai_idle_minutes) : 15}"
            aria-describedby="aiIdleHelp"
          />
          <p class="field-help" id="aiIdleHelp">关闭常驻后的自动休眠等待分钟数（0 等同常驻）</p>
        </div>
      </section>

      <div class="section-rule"></div>

      <section class="settings-section" aria-labelledby="serverHeading">
        <div class="section-heading">
          <div class="section-icon"><i data-lucide="network"></i></div>
          <div>
            <h2 id="serverHeading">本地服务端口</h2>
            <p>修改后将自动重启本地 AI 服务</p>
          </div>
        </div>
        <div class="port-field">
          <label class="field-label" for="serverPort">端口</label>
          <input
            class="number-input"
            id="serverPort"
            type="number"
            inputmode="numeric"
            min="1024"
            max="65535"
            step="1"
            value="${Number(state.config.server_port) || 8989}"
            aria-describedby="serverPortHelp"
          />
          <p class="field-help" id="serverPortHelp">可用范围 1024-65535</p>
        </div>
      </section>
    </div>
  `
}

function renderSettingsFooterHTML() {
  return `
    <footer class="settings-footer">
      <span id="saveStatus" class="action-status" aria-live="polite">保存后立即应用设置</span>
      <div class="settings-footer-actions">
        <button id="cancelSettingsBtn" class="secondary-button" type="button">
          <span>返回</span>
        </button>
        <button id="saveBtn" class="primary-button" type="button">
          <span>保存</span>
        </button>
      </div>
    </footer>
  `
}

function bindSettingsViewEvents() {
  bindHotkeyInput(document.querySelector("#hotkeyDisplay"))
  bindHotkeyInput(document.querySelector("#mainWindowHotkeyDisplay"))
  bindHotkeyInput(document.querySelector("#ocrHotkeyDisplay"))
  document
    .querySelectorAll('input[name="theme"]')
    .forEach((input) => input.addEventListener("change", previewTheme))
  document
    .querySelector("#ocrEnabled")
    ?.addEventListener("change", toggleOcrField)
  const aiResidentToggle = document.querySelector("#aiResidentToggle")
  const aiIdleField = document.querySelector("#aiIdleField")
  const aiIdleInput = document.querySelector("#aiIdleMinutes")
  const uiResidentToggle = document.querySelector("#uiResidentToggle")
  const uiIdleHint = document.querySelector("#uiIdleHint")
  const syncUiIdleHint = () => {
    if (!uiResidentToggle || !uiIdleHint) return
    uiIdleHint.textContent = uiResidentToggle.checked
      ? "当前：常驻内存"
      : `当前：${uiResidentToggle.dataset.lastMinutes || 5} 分钟后退出`
  }
  uiResidentToggle?.addEventListener("change", syncUiIdleHint)
  syncUiIdleHint()
  aiResidentToggle?.addEventListener("change", () => {
    const resident = Boolean(aiResidentToggle.checked)
    if (aiIdleField) aiIdleField.classList.toggle("is-disabled", resident)
    if (aiIdleInput) {
      if (resident) {
        const cur = Number(aiIdleInput.value)
        if (Number.isInteger(cur) && cur > 0) {
          aiResidentToggle.dataset.lastMinutes = String(cur)
        }
        aiIdleInput.value = "0"
        aiIdleInput.disabled = true
      } else {
        aiIdleInput.disabled = false
        aiIdleInput.value = aiResidentToggle.dataset.lastMinutes || "15"
      }
    }
  })
  aiIdleInput?.addEventListener("change", () => {
    const val = Number(aiIdleInput.value)
    if (Number.isInteger(val) && val > 0 && aiResidentToggle) {
      aiResidentToggle.dataset.lastMinutes = String(val)
    } else if (val === 0 && aiResidentToggle) {
      aiResidentToggle.checked = true
      aiIdleInput.disabled = true
      aiIdleField?.classList.add("is-disabled")
    }
  })
  document
    .querySelectorAll('input[name="model_download_source"]')
    .forEach((input) =>
      input.addEventListener("change", () => applyDownloadSourceChange(true)),
    )
  document
    .querySelector("#modelDownloadBaseUrl")
    ?.addEventListener("change", () => applyDownloadSourceChange(false))
  document
    .querySelectorAll('input[name="translation_provider"]')
    .forEach((input) => input.addEventListener("change", syncProviderFields))
  document
    .querySelector("#downloadModelBtn")
    ?.addEventListener("click", downloadRecommendedModel)
  document.querySelector("#cancelSettingsBtn")?.addEventListener("click", () => {
    setHotkeyRecording(false)
    if (state.settings_window) requestCloseSettingsWindow()
    else closeSettingsDialog()
  })
  document.querySelector("#settingsCloseBtn")?.addEventListener("click", () => {
    setHotkeyRecording(false)
    if (state.settings_window) requestCloseSettingsWindow()
    else closeSettingsDialog()
  })
  document.querySelector("#saveBtn")?.addEventListener("click", saveSettings)
  document
    .querySelectorAll(".pt-settings-pane input, .pt-settings-pane select")
    .forEach((control) => {
      control.addEventListener("change", markSettingsDirty)
    })
  syncProviderFields()
}

function syncProviderFields() {
  const provider =
    document.querySelector('input[name="translation_provider"]:checked')?.value ||
    "local"
  document
    .querySelector("#localProviderFields")
    ?.classList.toggle("hidden", provider === "api")
  document
    .querySelector("#apiProviderFields")
    ?.classList.toggle("hidden", provider !== "api")
  document
    .querySelector(".pt-settings-pane")
    ?.classList.toggle("is-api-provider", provider === "api")
  updateEngineIndicators()
}

function isHttpUrl(raw) {
  return /^https?:\/\/[^/\s]+/i.test((raw || "").trim())
}

async function applyDownloadSourceChange(fromRadio) {
  const source =
    document.querySelector('input[name="model_download_source"]:checked')
      ?.value || "modelscope"
  const customField = document.querySelector("#customSourceField")
  const urlInput = document.querySelector("#modelDownloadBaseUrl")
  const status = document.querySelector("#saveStatus")
  if (customField) {
    customField.classList.toggle("hidden", source !== "custom")
  }

  const baseUrl = (urlInput?.value || "").trim().replace(/\/+$/, "")
  if (source === "custom" && !baseUrl) {
    if (fromRadio) {
      urlInput?.focus()
      if (status) showStatus(status, "请输入自定义镜像地址或 .gguf 直链", "pending")
    }
    return
  }
  if (source === "custom" && !isHttpUrl(baseUrl)) {
    if (status)
      showStatus(status, "自定义地址需要以 http:// 或 https:// 开头", "error")
    urlInput?.focus()
    return
  }

  const next = {
    ...state.config,
    model_download_source: source,
    model_download_base_url: baseUrl,
  }
  if (!window.go?.wailsui?.App) {
    state.config = next
    return
  }

  try {
    await SaveConfig(next)
    const synced = await State()
    state.config = synced.config || next
    if (synced.health) state.health = synced.health
    if (urlInput) {
      urlInput.value = state.config.model_download_base_url || ""
    }
    updateEngineIndicators()
    markSettingsClean()
    if (status) {
      showStatus(status, "下载源已切换，仅在手动下载时使用", "success")
    }
  } catch (error) {
    if (status) showStatus(status, `切换下载源失败: ${readableError(error)}`, "error")
  }
}

function setHotkeyRecording(recording) {
  try {
    if (window.go?.wailsui?.App?.SetHotkeyRecording) {
      SetHotkeyRecording(recording).catch(() => {})
    }
  } catch {
    // ignore
  }
}

function radioCardOption(name, selectedValue, value, icon, label) {
  const selected = selectedValue === value
  return `
    <label class="theme-option">
      <input type="radio" name="${name}" value="${value}" ${selected ? "checked" : ""} />
      <span class="theme-option-content">
        <i data-lucide="${icon}"></i>
        <span>${label}</span>
      </span>
    </label>
  `
}

function themeOption(value, icon, label) {
  return radioCardOption("theme", state.config.theme || "system", value, icon, label)
}

function deviceOption(value, icon, label) {
  return radioCardOption(
    "acceleration_device",
    state.config.acceleration_device || "auto",
    value,
    icon,
    label,
  )
}

function modelSourceOption(value, icon, label) {
  return radioCardOption(
    "model_download_source",
    state.config.model_download_source || "modelscope",
    value,
    icon,
    label,
  )
}

function renderCurrentDeviceBadge() {
  const info = state.health?.device_info
  if (!info) return ""
  const actual = String(info.actual || "cpu")
  const isGpu = actual.toLowerCase().includes("gpu")
  const threads = Number(info.threads) > 0 ? ` · ${Number(info.threads)} 线程` : ""
  const label = `${isGpu ? "当前已生效：显卡 (GPU) 加速" : "当前运行模式：纯 CPU 推理"}${threads}`
  return `
    <div class="device-status-badge ${isGpu ? "is-gpu" : "is-cpu"}">
      <i data-lucide="${isGpu ? "zap" : "cpu"}"></i>
      <span>${label}</span>
    </div>
  `
}

function previewTheme(event) {
  applyTheme(event.currentTarget.value)
}

function applyTheme(theme = "system") {
  const selected = ["light", "dark", "system"].includes(theme)
    ? theme
    : "system"
  activeTheme = selected
  const resolved =
    selected === "system" ? (systemTheme.matches ? "dark" : "light") : selected

  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved

  try {
    localStorage.setItem("poptrans_theme", selected)
  } catch {
    // ignore
  }

  if (!window.runtime) return
  if (selected === "light") WindowSetLightTheme()
  else if (selected === "dark") WindowSetDarkTheme()
  else WindowSetSystemDefaultTheme()
}

function renderHotkeyKeys(input) {
  const keysNode = input
    ?.closest(".pt-hotkey-picker")
    ?.querySelector(".pt-hotkey-keys")
  if (!keysNode) return

  if (input.classList.contains("is-recording")) {
    keysNode.textContent = "请按下组合键…"
    return
  }

  keysNode.innerHTML = ""
  String(input.value || "")
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((part) => {
      const kbd = document.createElement("kbd")
      kbd.textContent = part
      keysNode.append(kbd)
    })
}

function bindHotkeyInput(input) {
  if (!input) return
  renderHotkeyKeys(input)

  input.addEventListener("focus", () => {
    setHotkeyRecording(true)
    input.dataset.previous = input.value
    input.value = "请按下组合键"
    input.classList.add("is-recording")
    renderHotkeyKeys(input)
  })

  input.addEventListener("blur", () => {
    setHotkeyRecording(false)
    if (input.classList.contains("is-recording"))
      input.value = input.dataset.previous || ""
    input.classList.remove("is-recording")
    renderHotkeyKeys(input)
  })

  input.addEventListener("keydown", (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.key === "Escape") {
      input.value = input.dataset.previous || ""
      input.blur()
      renderHotkeyKeys(input)
      return
    }
    if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return

    const parts = []
    if (event.ctrlKey) parts.push("Ctrl")
    if (event.altKey) parts.push("Alt")
    if (event.shiftKey) parts.push("Shift")
    if (event.metaKey) parts.push("Win")
    const key = normalizeKey(event.key)
    if (!parts.length || !key) return
    parts.push(key)
    input.value = parts.join("+")
    input.dataset.previous = input.value
    input.classList.remove("is-recording")
    renderHotkeyKeys(input)
    markSettingsDirty()
    input.blur()
  })
}

function toggleOcrField(event) {
  const enabled = event.currentTarget.checked
  const field = document.querySelector("#ocrHotkeyField")
  const input = document.querySelector("#ocrHotkeyDisplay")
  field?.classList.toggle("is-disabled", !enabled)
  if (input) input.disabled = !enabled
}

async function saveSettings() {
  const status = document.querySelector("#saveStatus")
  const button = document.querySelector("#saveBtn")
  const hotkeyDisplay =
    document.querySelector("#hotkeyDisplay")?.value.trim() || ""
  const mainWindowHotkeyDisplay =
    document.querySelector("#mainWindowHotkeyDisplay")?.value.trim() || ""
  const ocrHotkeyDisplay =
    document.querySelector("#ocrHotkeyDisplay")?.value.trim() || ""
  const serverPort = Number(document.querySelector("#serverPort")?.value)
  const cpuThreads = Number(document.querySelector("#cpuThreads")?.value)
  const uiResidentToggle = document.querySelector("#uiResidentToggle")
  const aiResident = Boolean(document.querySelector("#aiResidentToggle")?.checked)
  const aiIdleMinutes = aiResident
    ? 0
    : Number(document.querySelector("#aiIdleMinutes")?.value)
  const uiIdleMinutes = uiResidentToggle?.checked
    ? 0
    : Number(uiResidentToggle?.dataset.lastMinutes) > 0
      ? Number(uiResidentToggle.dataset.lastMinutes)
      : 5
  const modelDownloadSource =
    document.querySelector('input[name="model_download_source"]:checked')
      ?.value || "modelscope"
  const modelDownloadBaseUrl = (
    document.querySelector("#modelDownloadBaseUrl")?.value || ""
  )
    .trim()
    .replace(/\/+$/, "")
  const targetLanguage =
    document.querySelector("#targetLanguage")?.value || "auto"
  const selectionTargetLanguage =
    document.querySelector("#selectionTargetLanguage")?.value || ""
  const translationProvider =
    document.querySelector('input[name="translation_provider"]:checked')?.value ||
    "local"
  const localModel = document.querySelector("#localModelSelect")?.value || ""
  const apiBaseUrl = (document.querySelector("#apiBaseUrl")?.value || "")
    .trim()
    .replace(/\/+$/, "")
  const apiKey = (document.querySelector("#apiKey")?.value || "").trim()
  const apiModel = (document.querySelector("#apiModel")?.value || "").trim()

  if (
    !isValidHotkey(hotkeyDisplay) ||
    !isValidHotkey(mainWindowHotkeyDisplay) ||
    !isValidHotkey(ocrHotkeyDisplay)
  ) {
    if (status) showStatus(status, "快捷键需要包含修饰键和普通按键", "error")
    return
  }
  if (modelDownloadSource === "custom" && !isHttpUrl(modelDownloadBaseUrl)) {
    if (status)
      showStatus(status, "自定义下载地址需要以 http:// 或 https:// 开头", "error")
    document.querySelector("#modelDownloadBaseUrl")?.focus()
    return
  }
  if (translationProvider === "api") {
    if (!isHttpUrl(apiBaseUrl)) {
      if (status)
        showStatus(status, "API Base URL 需要以 http:// 或 https:// 开头", "error")
      document.querySelector("#apiBaseUrl")?.focus()
      return
    }
    if (!apiModel) {
      if (status) showStatus(status, "请填写 API 模型名", "error")
      document.querySelector("#apiModel")?.focus()
      return
    }
  }
  if (
    !Number.isInteger(serverPort) ||
    serverPort < 1024 ||
    serverPort > 65535
  ) {
    if (status)
      showStatus(status, "端口必须是 1024 到 65535 之间的整数", "error")
    document.querySelector("#serverPort")?.focus()
    return
  }
  if (
    !Number.isInteger(cpuThreads) ||
    cpuThreads < 0 ||
    cpuThreads > 256
  ) {
    if (status)
      showStatus(status, "CPU 线程数必须是 0 到 256 之间的整数", "error")
    document.querySelector("#cpuThreads")?.focus()
    return
  }
  if (!Number.isInteger(aiIdleMinutes) || aiIdleMinutes < 0) {
    if (status)
      showStatus(status, "AI 空闲时间必须是大于等于 0 的整数", "error")
    document.querySelector("#aiIdleMinutes")?.focus()
    return
  }

  const next = {
    ...state.config,
    hotkey: displayHotkeyToExpr(hotkeyDisplay),
    hotkey_display: normalizeDisplay(hotkeyDisplay),
    main_window_hotkey: displayHotkeyToExpr(mainWindowHotkeyDisplay),
    main_window_hotkey_display: normalizeDisplay(mainWindowHotkeyDisplay),
    target_language: targetLanguage,
    selection_target_language: selectionTargetLanguage,
    translation_provider: translationProvider,
    local_model: localModel,
    api_base_url: apiBaseUrl,
    api_key: apiKey,
    api_model: apiModel,
    ocr_enabled: Boolean(document.querySelector("#ocrEnabled")?.checked),
    ocr_hotkey: displayHotkeyToExpr(ocrHotkeyDisplay),
    ocr_hotkey_display: normalizeDisplay(ocrHotkeyDisplay),
    logging_enabled: Boolean(
      document.querySelector("#loggingEnabled")?.checked,
    ),
    launch_at_login: Boolean(
      document.querySelector("#launchAtLogin")?.checked,
    ),
    server_port: serverPort,
    cpu_threads: cpuThreads,
    ui_idle_minutes: uiIdleMinutes,
    ai_idle_minutes: aiIdleMinutes,
    acceleration_device:
      document.querySelector('input[name="acceleration_device"]:checked')?.value || "auto",
    theme:
      document.querySelector('input[name="theme"]:checked')?.value || "system",
    model_download_source: modelDownloadSource,
    model_download_base_url: modelDownloadBaseUrl,
  }

  if (button) button.disabled = true
  markSettingsSaving()
  if (status) showStatus(status, "正在保存...", "pending")
  try {
    await SaveConfig(next)
    const synced = await State()
    state.config = synced.config || next
    if (synced.health) state.health = synced.health
    updateEngineIndicators()
    loadModelCatalog().catch(() => {})
    markSettingsClean()
    if (status) {
      showStatus(status, "设置已保存", "success")
      setTimeout(() => {
        if (status.textContent === "设置已保存") {
          showStatus(status, "更改会在保存后立即生效", "")
        }
      }, 2500)
    }
  } catch (error) {
    markSettingsDirty()
    if (status) showStatus(status, readableError(error), "error")
  } finally {
    if (button) button.disabled = false
  }
}

function parseProgress(status) {
  if (!status) return null
  const match = status.match(/(\d+(?:\.\d+)?)%/)
  if (match) {
    const val = parseFloat(match[1])
    if (!isNaN(val) && val >= 0 && val <= 100) return val
  }
  return null
}

function isDownloadingModel(status) {
  if (!status || typeof status !== "string") return false
  if (status.includes("下载完成")) return false
  return (
    status.includes("下载") ||
    status.includes("官网") ||
    parseProgress(status) !== null
  )
}

function renderStartup() {
  const isMain =
    (state.mode === "settings" || state.mode === "translate") &&
    state.settings_open
  if (window.runtime?.WindowSetSize) {
    if (isMain) {
      if (!mainWindowSized) {
        WindowSetSize(900, 660)
        if (window.runtime?.WindowCenter) WindowCenter()
        mainWindowSized = true
      }
    } else if (!startupWindowSized) {
      WindowSetSize(360, 220)
      if (window.runtime?.WindowCenter) WindowCenter()
      startupWindowSized = true
    }
  }
  const status =
    state.startup_status ||
    (isApiMode() ? "正在连接模型 API..." : "正在加载翻译模型...")
  const error = state.startup_error
  const progress = parseProgress(status)
  const isDownloading = isDownloadingModel(status)

  app.innerHTML = `
    <main class="startup-shell" role="status" aria-live="polite">
      <header class="startup-header" style="--wails-draggable: drag;">
        <div class="startup-brand">
          <div class="brand-mark" aria-hidden="true"><i data-lucide="languages"></i></div>
          <span class="startup-title">${isDownloading ? "PopTrans · 模型下载" : "PopTrans · 正在启动"}</span>
        </div>
        <button class="startup-close-btn" id="startupDismissBtn" type="button" title="${isDownloading ? "最小化到托盘后台下载" : "最小化到托盘"}" aria-label="${isDownloading ? "最小化到托盘后台下载" : "最小化到托盘"}">
          <i data-lucide="x"></i>
        </button>
      </header>
      <div class="startup-body">
        <p class="startup-status">${escapeHtml(status)}</p>
        ${error ? `<p class="startup-error">${escapeHtml(error)}</p>` : ""}
        <div class="startup-progress" aria-hidden="true">
          <span ${progress !== null ? `style="width: ${progress}%; animation: none;"` : ""}></span>
        </div>
        ${
          isDownloading
            ? `
        <div class="startup-actions">
          <button class="startup-bg-btn" id="startupBgBtn" type="button" title="转入后台静默下载">
            <i data-lucide="sparkles"></i>
            <span>隐藏窗口并继续下载</span>
          </button>
          <p class="startup-hint">模型下载可隐藏窗口继续，完成后会自动加载</p>
        </div>
        `
            : ""
        }
      </div>
    </main>
  `

  document
    .querySelector("#startupDismissBtn")
    ?.addEventListener("click", dismissStartup)
  document
    .querySelector("#startupBgBtn")
    ?.addEventListener("click", dismissStartup)
  createIcons({ icons, attrs: { "stroke-width": 1.8 } })
}

function dismissStartup() {
  startupDismissed = true
  windowShown = false
  try {
    if (window.go?.wailsui?.App?.HideWindow) {
      HideWindow()
      return
    }
  } catch {
    // fall through
  }
  try {
    window.close()
  } catch {
    // ignore
  }
}

let modelCatalogCache = null
let modelDownloadPollTimer = null

function formatModelSize(bytes) {
  const size = Number(bytes) || 0
  if (size <= 0) return ""
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function stopModelDownloadPoll() {
  if (modelDownloadPollTimer) {
    clearTimeout(modelDownloadPollTimer)
    modelDownloadPollTimer = null
  }
}

function applyModelCatalog(catalog) {
  modelCatalogCache = catalog || null
  if (!catalog) return
  const models = Array.isArray(catalog.models) ? catalog.models : []
  const select = document.querySelector("#localModelSelect")
  if (select) {
    const previous = select.value
    const current = previous || state.config?.local_model || ""
    const options = [
      `<option value="">默认推荐模型（Hy-MT3-1.8B）</option>`,
      ...models.map((item) => {
        const path = String(item.path || "")
        const name = String(item.name || path.split(/[\\/]/).pop() || path)
        const size = formatModelSize(item.size_bytes)
        return `<option value="${escapeHtml(path)}"${path === current ? " selected" : ""}>${escapeHtml(name)}${item.active ? "（当前）" : ""}${size ? ` · ${size}` : ""}</option>`
      }),
    ]
    if (current && !models.some((item) => String(item.path || "") === current)) {
      options.push(
        `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)}</option>`,
      )
    }
    select.innerHTML = options.join("")
  }

  const download = catalog.download || {}
  const button = document.querySelector("#downloadModelBtn")
  const progress = document.querySelector("#modelDownloadProgress")
  const downloading = download.state === "downloading"
  if (button) {
    button.disabled = downloading
    button.textContent = downloading
      ? `下载中 ${Math.max(0, Math.min(100, Number(download.progress) || 0))}%`
      : download.state === "completed"
        ? "下载完成"
        : "下载推荐模型"
  }
  if (progress) {
    if (download.error) {
      progress.textContent = String(download.error)
    } else if (download.message) {
      progress.textContent = String(download.message)
    } else if (downloading) {
      progress.textContent = `${Math.max(0, Math.min(100, Number(download.progress) || 0))}%`
    } else if (catalog.recommended_model?.installed) {
      progress.textContent = "推荐模型已安装"
    } else {
      progress.textContent = ""
    }
  }
  if (downloading && !modelDownloadPollTimer) {
    modelDownloadPollTimer = setTimeout(() => {
      modelDownloadPollTimer = null
      loadModelCatalog().catch(() => {})
    }, 1000)
  }
}

async function loadModelCatalog() {
  const api = window.go?.wailsui?.App
  if (!api?.ListTranslationModels) return
  if (!document.querySelector("#localModelSelect")) {
    stopModelDownloadPoll()
    return
  }
  try {
    applyModelCatalog(await api.ListTranslationModels())
  } catch (error) {
    const progress = document.querySelector("#modelDownloadProgress")
    if (progress) progress.textContent = readableError(error)
  }
}

async function downloadRecommendedModel() {
  const api = window.go?.wailsui?.App
  const button = document.querySelector("#downloadModelBtn")
  const progress = document.querySelector("#modelDownloadProgress")
  if (!api?.DownloadRecommendedModel) {
    if (progress) progress.textContent = "预览模式下不会下载模型"
    return
  }
  if (button) button.disabled = true
  if (progress) progress.textContent = "正在准备下载…"
  try {
    await api.DownloadRecommendedModel()
    await loadModelCatalog()
  } catch (error) {
    if (button) button.disabled = false
    if (progress) progress.textContent = readableError(error)
  }
}

async function updateTargetLanguage(code) {
  const previous = state.config?.target_language || "auto"
  const next = code || "auto"
  if (next === previous) return
  state.config = { ...state.config, target_language: next }
  syncTargetLanguageSelect()
  if (!window.go?.wailsui?.App?.SaveConfig) return
  try {
    await SaveConfig(state.config)
    const synced = await State()
    if (synced.config) state.config = synced.config
    if (synced.health) state.health = synced.health
    updateEngineIndicators()
  } catch (error) {
    state.config = { ...state.config, target_language: previous }
    syncTargetLanguageSelect()
    state.manualTranslate.error = `设置目标语言失败: ${readableError(error)}`
    updateManualResultBox()
  }
}

async function refreshHealth() {
  if (!window.go?.wailsui?.App) return
  try {
    const next = await State()
    state.health = next.health || {}
    state.startup_status = next.startup_status ?? ""
    state.startup_error = next.startup_error ?? ""
    if (next.config) {
      const previousTheme = state.config?.theme
      state.config = next.config
      if (!state.settings_window && previousTheme !== next.config.theme) {
        applyTheme(next.config.theme)
      }
    }
    if (typeof next.settings_window === "boolean") {
      state.settings_window = next.settings_window
    }
    updateEngineIndicators()
  } catch {
    // The next interval retries
  }
}

async function copyResult(
  text,
  statusSelector = "#copyStatus",
  btnSelector = "#copyBtn",
) {
  const status = document.querySelector(statusSelector)
  const button = document.querySelector(btnSelector)
  const baseStatusClass = status?.classList.contains("pt-copy-status")
    ? "pt-copy-status"
    : "result-copy-status"
  try {
    await navigator.clipboard.writeText(text || "")
    if (status) {
      status.textContent = "已复制"
      status.className = `${baseStatusClass} success`
    }
    if (button) {
      button.innerHTML = '<i data-lucide="check"></i>'
      button.classList.add("is-success")
      button.title = "已复制"
      createIcons({ icons, attrs: { "stroke-width": 1.8 } })
      setTimeout(() => {
        if (button.classList.contains("is-success")) {
          button.classList.remove("is-success")
          button.innerHTML = '<i data-lucide="clipboard"></i>'
          button.title = "复制译文"
          createIcons({ icons, attrs: { "stroke-width": 1.8 } })
        }
        if (status) {
          status.textContent = ""
          status.className = baseStatusClass
        }
      }, 1800)
    }
  } catch {
    if (status) {
      status.textContent = "复制失败"
      status.className = `${baseStatusClass} error`
    }
  }
}

function hideWailsWindow() {
  try {
    if (window.go?.wailsui?.App?.HideWindow) {
      HideWindow()
      return
    }
  } catch {
    // fall through
  }
  try {
    window.close()
  } catch {
    // ignore
  }
}

function closeWindow() {
  if (state.startup_loading) {
    startupDismissed = true
  }
  resultShowTimestamp = 0
  windowShown = false
  lastResultHeight = 0
  resultSignature = ""
  state.settingsDialogOpen = false
  state.manualTranslate = emptyManualTranslateState()
  if (document.querySelector(".result-shell")) {
    app.innerHTML = ""
  }
  hideWailsWindow()
}

function closeResultWindow() {
  resultShowTimestamp = 0
  windowShown = false
  lastResultHeight = 0
  resultSignature = ""
  state.settingsDialogOpen = false
  state.manualTranslate = emptyManualTranslateState()
  if (document.querySelector(".result-shell")) {
    app.innerHTML = ""
  }
  hideWailsWindow()
}

function handleWindowKeydown(event) {
  if (event.key !== "Escape" || event.repeat) return
  if (event.target?.closest?.(".pt-settings-dialog, .pt-history-dialog")) return
  if (state.settings_window) {
    if (document.querySelector(".pt-settings-window-app")) {
      event.preventDefault()
      requestCloseSettingsWindow()
    }
    return
  }

  const action = resolveGlobalEscapeAction({
    settingsDialogOpen: state.settingsDialogOpen,
    filePickerPending,
    startupVisible: state.startup_loading,
    resultVisible:
      state.mode === "result" && Boolean(document.querySelector(".result-shell")),
  })
  if (action === "dismiss-startup") {
    event.preventDefault()
    dismissStartup()
  } else if (action === "close-result") {
    event.preventDefault()
    closeResultWindow()
  }
}

function fitResultWindow() {
  if (!window.runtime?.WindowSetSize) return

  const header = document.querySelector(".result-header")
  const languageBar = document.querySelector(".result-language-bar")
  const content = document.querySelector(".result-content")
  const shell = document.querySelector(".result-shell")
  if (!header || !content || !shell) return

  const contentStyle = getComputedStyle(content)
  const contentPadding =
    parseFloat(contentStyle.paddingTop) + parseFloat(contentStyle.paddingBottom)
  const shellStyle = getComputedStyle(shell)
  const shellSpacing =
    parseFloat(shellStyle.marginTop) +
    parseFloat(shellStyle.marginBottom) +
    parseFloat(shellStyle.borderTopWidth) +
    parseFloat(shellStyle.borderBottomWidth)
  const childrenHeight = Array.from(content.children).reduce((total, child) => {
    const style = getComputedStyle(child)
    return (
      total +
      child.scrollHeight +
      parseFloat(style.marginTop) +
      parseFloat(style.marginBottom)
    )
  }, 0)
  const contentHeight = Math.max(
    180,
    Math.min(
      440,
      Math.ceil(
        shellSpacing +
          header.offsetHeight +
          (languageBar ? languageBar.offsetHeight : 0) +
          contentPadding +
          childrenHeight +
          2,
      ),
    ),
  )

  if (Math.abs(contentHeight - lastResultHeight) < 2) return
  lastResultHeight = contentHeight
  WindowSetSize(425, contentHeight)
}

function showStatus(node, message, type) {
  node.textContent = message
  node.className = node.classList.contains("pt-save-status")
    ? `pt-save-status ${type}`
    : `action-status ${type}`
}

function isValidHotkey(value) {
  const parts = value
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
  return (
    parts.length >= 2 &&
    parts.slice(0, -1).some((part) => /^(ctrl|alt|shift|win)$/i.test(part))
  )
}

function displayHotkeyToExpr(value) {
  return normalizeDisplay(value)
    .split("+")
    .map((part) => {
      const p = part.toLowerCase()
      if (p === "ctrl") return "<ctrl>"
      if (p === "alt") return "<alt>"
      if (p === "shift") return "<shift>"
      if (p === "win") return "<cmd>"
      return p
    })
    .join("+")
}

function normalizeDisplay(value) {
  return value
    .split("+")
    .map((part) => {
      const p = part.trim().toLowerCase()
      if (p === "ctrl" || p === "control") return "Ctrl"
      if (p === "alt") return "Alt"
      if (p === "shift") return "Shift"
      if (p === "win" || p === "cmd" || p === "meta") return "Win"
      return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)
    })
    .join("+")
}

function normalizeKey(key) {
  if (key === " ") return "Space"
  if (key === "+") return "Plus"
  return key.length === 1
    ? key.toUpperCase()
    : key[0].toUpperCase() + key.slice(1)
}

function readableError(error) {
  return String(error?.message || error || "未知错误").replace(/^Error:\s*/, "")
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[char],
  )
}

/* --------------------------------------------------------------------------
 * Main workbench + settings redesign
 * ------------------------------------------------------------------------ */

function renderMainWindow() {
  const info = engineStatusInfo()

  app.innerHTML = `
    <div class="pt-app">
      <header class="pt-titlebar" style="--wails-draggable: drag;">
        <div class="pt-titlebar-left">
          <span class="pt-titlebar-brand" aria-hidden="true"><i data-lucide="languages"></i></span>
          <span class="pt-titlebar-title">文本翻译</span>
          <span class="pt-titlebar-context">PopTrans</span>
        </div>
        <div class="pt-titlebar-right">
          <span class="pt-engine-pill ${info.badgeClass}" id="engineState" title="AI 引擎状态">
            <span class="pt-engine-pill-dot"></span>
            <span id="engineText">${escapeHtml(info.badgeText)}</span>
          </span>
          <button class="pt-chrome-btn" id="openHistoryBtn" type="button" title="翻译历史" aria-label="打开翻译历史"><i data-lucide="history"></i></button>
          <button class="pt-chrome-btn" id="openSettingsBtn" type="button" title="设置" aria-label="打开设置"><i data-lucide="sliders"></i></button>
          <span class="pt-chrome-divider" aria-hidden="true"></span>
          <button class="pt-chrome-btn" id="mainMinBtn" type="button" title="最小化" aria-label="最小化"><i data-lucide="minus"></i></button>
          <button class="pt-chrome-btn" id="mainMaxBtn" type="button" title="最大化 / 还原" aria-label="最大化 / 还原"><i data-lucide="maximize-2"></i></button>
          <span class="pt-chrome-divider" aria-hidden="true"></span>
          <button class="pt-chrome-btn" id="mainCloseBtn" type="button" title="关闭窗口" aria-label="关闭窗口"><i data-lucide="x"></i></button>
        </div>
      </header>

      <div class="pt-engine-banner ${info.ready ? "hidden" : info.isError ? "is-error" : "is-loading"}" id="engineBanner" role="status">
        <span class="pt-engine-banner-dot"></span>
        <span class="pt-engine-banner-text" id="engineBannerText">${escapeHtml(info.bannerText)}</span>
        <button class="pt-engine-banner-action" id="engineBannerActionBtn" type="button">${info.isError ? "切换下载源" : "下载源"}</button>
      </div>

      <div class="pt-workspace">
        ${renderTranslateWorkspaceHTML()}
      </div>

      <dialog class="pt-settings-dialog" id="settingsDialog" aria-labelledby="settingsDialogTitle"></dialog>
      <dialog class="pt-history-dialog" id="historyDialog" aria-labelledby="historyDialogTitle"></dialog>
    </div>
  `

  document.querySelector("#openSettingsBtn")?.addEventListener("click", () => {
    openSettingsRequest()
  })
  document.querySelector("#openHistoryBtn")?.addEventListener("click", () => {
    openHistoryDialog()
  })
  document
    .querySelector("#engineBannerActionBtn")
    ?.addEventListener("click", () => {
      openSettingsRequest()
    })

  const maxBtn = document.querySelector("#mainMaxBtn")
  const syncMaxIcon = async () => {
    if (!maxBtn || !window.runtime?.WindowIsMaximised) return
    try {
      const maximised = await WindowIsMaximised()
      maxBtn.innerHTML = `<i data-lucide="${maximised ? "minimize-2" : "maximize-2"}"></i>`
      maxBtn.title = maximised ? "还原窗口" : "最大化"
      createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    } catch {
      // ignore
    }
  }
  maxBtn?.addEventListener("click", () => {
    if (!window.runtime?.WindowToggleMaximise) return
    WindowToggleMaximise()
    setTimeout(syncMaxIcon, 80)
  })
  syncMaxIcon()
  document.querySelector("#mainMinBtn")?.addEventListener("click", () => {
    if (window.runtime?.WindowMinimise) WindowMinimise()
  })
  document.querySelector("#mainCloseBtn")?.addEventListener("click", closeWindow)

  const dialog = document.querySelector("#settingsDialog")
  dialog?.addEventListener("cancel", (event) => {
    event.preventDefault()
    closeSettingsDialog()
  })
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) closeSettingsDialog()
  })
  const historyDialog = document.querySelector("#historyDialog")
  historyDialog?.addEventListener("cancel", (event) => {
    event.preventDefault()
    closeHistoryDialog()
  })
  historyDialog?.addEventListener("click", (event) => {
    if (event.target === historyDialog) closeHistoryDialog()
  })

  bindTranslateViewEvents()
  updateEngineIndicators()
  if (state.settingsDialogOpen) openSettingsDialog()

  if (healthTimer) clearInterval(healthTimer)
  healthTimer = setInterval(refreshHealth, 1200)
}

function renderTargetLanguageLabel(text) {
  const value = String(text || "")
  const cjk = (value.match(/[\u3400-\u9fff]/g) || []).length
  const total = value.replace(/\s/g, "").length
  if (!total) return "自动互译"
  return cjk / total > 0.3 ? "English" : "中文"
}

function renderTranslateButtonContent() {
  if (state.manualTranslate.isLoading) {
    return '<span class="pt-spinner"></span><span>翻译中...</span>'
  }
  if (state.manualTranslate.ocrLoading) {
    return '<span class="pt-spinner"></span><span>识别中...</span>'
  }
  return '<i data-lucide="arrow-right"></i><span>翻译</span>'
}

function renderTranslateWorkspaceHTML() {
  const source = state.manualTranslate.sourceText || ""
  const hasText = Boolean(source.trim())
  const charCount = source.length
  const isBusy =
    state.manualTranslate.isLoading || state.manualTranslate.ocrLoading
  const elapsedText = state.manualTranslate.elapsedText || ""
  const device = deviceStatusInfo()
  const imageMode = state.manualTranslate.inputMode === "image"

  return `
    <main class="pt-pane pt-workbench-pane">
      <div class="pt-workbench-area">
        <header class="pt-page-intro">
          <div>
            <h1>翻译工作台</h1>
            <p>输入或粘贴文本，自动识别源语言并翻译。</p>
          </div>
          <div class="pt-intro-right">
            <div class="pt-language-pair" aria-label="翻译语言">
              <div class="pt-pair-side pt-pair-source">
                <span class="pt-pair-label">源语言</span>
                <span class="pt-pair-value"><i data-lucide="sparkles"></i>自动检测</span>
              </div>
              <span class="pt-pair-arrow" aria-hidden="true"><i data-lucide="arrow-right"></i></span>
              <label class="pt-pair-side pt-pair-target">
                <span class="pt-pair-label">目标语言</span>
                <select id="targetLanguageSelect" class="pt-pair-select" aria-label="目标语言">
                  ${renderLanguageOptions(state.config?.target_language || "auto")}
                </select>
              </label>
            </div>
          </div>
        </header>

        <div class="pt-workbench-grid">
          <section class="pt-panel pt-source-panel" id="sourceCard" aria-labelledby="sourceHeading">
            <header class="pt-panel-head">
              <div class="pt-panel-title-group">
                <span class="pt-panel-label" id="sourceHeading">原文</span>
                <span class="pt-lang-chip" id="sourceLangModeChip"><i data-lucide="sparkles"></i><span>${imageMode ? "图片识别" : "自动检测"}</span></span>
              </div>
              <div class="pt-panel-actions">
                <div class="pt-source-mode" role="tablist" aria-label="原文输入方式">
                  <button class="pt-source-mode-btn ${imageMode ? "" : "is-active"}" type="button" role="tab" data-source-mode="text" aria-selected="${!imageMode}" ${isBusy ? "disabled" : ""}>文本</button>
                  <button class="pt-source-mode-btn ${imageMode ? "is-active" : ""}" type="button" role="tab" data-source-mode="image" aria-selected="${imageMode}" ${isBusy ? "disabled" : ""}>图片 OCR</button>
                </div>
                <button class="pt-icon-btn" id="clearBtn" type="button" title="清空内容" aria-label="清空内容" ${hasText && !isBusy && !imageMode ? "" : "disabled"} ${imageMode ? "hidden" : ""}>
                  <i data-lucide="trash-2"></i>
                </button>
              </div>
            </header>

            <div class="pt-editor-wrap ${imageMode ? "hidden" : ""}" id="textInputPane">
              <textarea
                id="sourceInput"
                class="pt-source-input"
                placeholder="输入需要翻译的文本，Enter 翻译，Ctrl+Enter 换行；也可粘贴 (Ctrl+V) / 拖拽图片到此处识别..."
                spellcheck="false"
              >${escapeHtml(source)}</textarea>
              <div class="pt-drop-overlay" aria-hidden="true">
                <i data-lucide="image-up"></i>
                <span>松开即可识别图片文字并翻译</span>
              </div>
            </div>

            <div class="pt-ocr-wrap ${imageMode ? "" : "hidden"}" id="imageInputPane">
              <div class="pt-ocr-dropzone" id="ocrDropzone">
                <span class="pt-empty-icon" aria-hidden="true"><i data-lucide="image-up"></i></span>
                <h3 id="ocrDropTitle">把图片放到这里</h3>
                <p>拖入截图，或从本机选择一张图片</p>
                <button class="pt-btn pt-btn-primary pt-ocr-pick-btn" id="ocrPickBtn" type="button">选择图片</button>
                <span class="pt-ocr-formats">PNG · JPG · WebP · BMP · GIF · 最大 10MB</span>
                <span class="pt-ocr-paste">也可以直接 Ctrl+V 粘贴截图</span>
                <input id="imageFileInput" type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif,image/*" hidden />
              </div>
            </div>

            <footer class="pt-panel-foot pt-source-foot">
              <div class="pt-shortcut-hints ${imageMode ? "hidden" : ""}" id="textShortcutHints">
                <span><kbd>Enter</kbd> 翻译</span>
                <span><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 换行</span>
              </div>
              <div class="pt-shortcut-hints ${imageMode ? "" : "hidden"}" id="imageShortcutHints">
                <span>选择或拖入图片，识别完成后自动回到文本</span>
              </div>
              <div class="pt-foot-right">
                <span class="pt-char-count ${imageMode ? "hidden" : ""}" id="charCount">${charCount} 字符</span>
                <button id="doTranslateBtn" class="pt-translate-btn ${imageMode ? "hidden" : ""}" type="button" ${isBusy || !hasText ? "disabled" : ""}>
                  ${renderTranslateButtonContent()}
                </button>
              </div>
            </footer>
          </section>

          <section class="pt-panel pt-target-panel" aria-labelledby="targetHeading">
            <header class="pt-panel-head">
              <div class="pt-panel-title-group">
                <span class="pt-panel-label" id="targetHeading">译文</span>
                <span class="pt-target-caption" id="targetLanguageChip">${escapeHtml(languageLabel(state.config?.target_language || "auto"))}</span>
              </div>
              <div class="pt-panel-actions">
                <span id="manualElapsed" class="pt-elapsed ${elapsedText ? "" : "hidden"}" aria-live="polite">
                  <i data-lucide="clock"></i>
                  <span>${escapeHtml(elapsedText)}</span>
                </span>
                <span id="manualCopyStatus" class="pt-copy-status" aria-live="polite"></span>
                <button class="pt-icon-btn" id="manualCopyBtn" type="button" title="复制译文" aria-label="复制译文" ${!state.manualTranslate.translatedText ? "disabled" : ""}>
                  <i data-lucide="clipboard"></i>
                </button>
              </div>
            </header>

            <div class="pt-result-wrap" id="manualResultBox">${renderResultBoxContent()}</div>

            <footer class="pt-panel-foot pt-target-foot">
              <span class="pt-offline-note" id="manualPrivacyNote">
                <i data-lucide="lock-keyhole"></i>
                <span>本机离线生成</span>
              </span>
              <span class="pt-model-chip" id="manualModelChip">Hy-MT3 · ${device.isGpu ? "GPU" : "CPU"}</span>
            </footer>
          </section>
        </div>
      </div>
    </main>
  `
}

function renderResultBoxContent() {
  const { isLoading, ocrLoading, error, translatedText, notice } =
    state.manualTranslate

  if (ocrLoading) {
    return `
      <div class="pt-loading-box" role="status" aria-live="polite">
        <span class="pt-loading-label"><span class="pt-spinner" aria-hidden="true"></span>正在识别图片中的文字...</span>
        <span class="pt-skeleton"></span><span class="pt-skeleton"></span><span class="pt-skeleton"></span>
      </div>
    `
  }

  if (isLoading) {
    const loadingLabel = isApiMode()
      ? "正在请求模型 API 翻译..."
      : "正在进行本地模型翻译..."
    return `
      <div class="pt-loading-box" role="status" aria-live="polite">
        <span class="pt-loading-label"><span class="pt-spinner" aria-hidden="true"></span>${loadingLabel}</span>
        <span class="pt-skeleton"></span><span class="pt-skeleton"></span><span class="pt-skeleton"></span>
      </div>
    `
  }

  if (error) {
    return `
      <div class="pt-error-box" role="alert">
        <div class="pt-error-title">处理失败</div>
        <div class="pt-error-text">${escapeHtml(error.trim())}</div>
        ${
          state.manualTranslate.sourceText.trim()
            ? `<button class="pt-retry-btn" id="manualRetryBtn" type="button">
                <i data-lucide="rotate-ccw"></i>
                <span>重试</span>
              </button>`
            : ""
        }
      </div>
    `
  }

  if (translatedText && translatedText.trim()) {
    return `<div class="pt-result-text" tabindex="0">${escapeHtml(translatedText.trim())}</div>`
  }

  if (notice) {
    return `
      <div class="pt-empty-box pt-notice-box">
        <span class="pt-empty-icon" aria-hidden="true"><i data-lucide="image-up"></i></span>
        <h3>提示</h3>
        <p>${escapeHtml(notice)}</p>
      </div>
    `
  }

  return `
    <div class="pt-empty-box">
      <span class="pt-empty-icon" aria-hidden="true"><i data-lucide="languages"></i></span>
      <h3>译文会出现在这里</h3>
      <p>输入或粘贴文本，按 Enter 开始翻译。</p>
    </div>
  `
}

function renderSettingsNavItem(target, label, icon, active = false) {
  return `
    <button class="pt-nav-item${active ? " is-active" : ""}" type="button" data-target="${target}" title="${label}" ${active ? 'aria-current="true"' : ""}>
      <i data-lucide="${icon}"></i>
      <span class="pt-nav-label">${label}</span>
    </button>
  `
}

function renderSettingsTab(tab, label, icon) {
  const active = activeSettingsTab === tab
  return `
    <button class="pt-settings-tab${active ? " is-active" : ""}" type="button" role="tab" data-settings-tab="${tab}" aria-selected="${active}" aria-controls="settings-${tab}">
      <i data-lucide="${icon}"></i>
      <span>${label}</span>
    </button>
  `
}

function renderPtThemeCard(value, icon, label, selectedValue) {
  return `
    <label class="pt-theme-card">
      <input type="radio" name="theme" value="${value}" ${selectedValue === value ? "checked" : ""} />
      <i data-lucide="${icon}"></i>
      <span>${label}</span>
    </label>
  `
}

function renderPtSegmentedOption(name, value, checked, label) {
  return `
    <label>
      <input type="radio" name="${name}" value="${value}" ${checked ? "checked" : ""} />
      <span>${label}</span>
    </label>
  `
}

function renderPtSwitch(id, checked, label, attrs = "") {
  return `
    <label class="pt-switch" title="${escapeHtml(label)}">
      <input id="${id}" type="checkbox" role="switch" ${checked ? "checked" : ""} ${attrs} />
      <span class="pt-switch-track" aria-hidden="true"></span>
      <span class="sr-only">${escapeHtml(label)}</span>
    </label>
  `
}

function renderPtHotkeyPicker(id, value, wrapperId, disabled, label) {
  return `
    <div class="pt-hotkey-picker${disabled ? " is-disabled" : ""}" id="${wrapperId}">
      <input class="pt-hotkey-native" id="${id}" value="${escapeHtml(value || "")}" readonly ${disabled ? "disabled" : ""} aria-label="${escapeHtml(label)}" />
      <span class="pt-hotkey-keys" aria-hidden="true"></span>
    </div>
  `
}

function renderDeviceStatusBadge() {
  const device = deviceStatusInfo()
  return `<span class="pt-section-status${device.loading ? " is-loading" : ""}" id="deviceStatusPill">${escapeHtml(device.label)}</span>`
}

function supportedLanguageOptions() {
  const live = state.health?.supported_languages
  if (Array.isArray(live) && live.length) {
    return live
      .map((item) =>
        Array.isArray(item)
          ? { code: String(item[0]), name: String(item[1]) }
          : { code: String(item.code || item.value || ""), name: String(item.name || item.label || item.code || "") },
      )
      .filter((item) => item.code && item.name)
  }
  return FALLBACK_LANGUAGES.map(([code, name]) => ({ code, name }))
}

function languageLabel(code) {
  if (!code || code === "auto") return "自动互译"
  return supportedLanguageOptions().find((item) => item.code === code)?.name || code
}

function renderLanguageOptions(selected = "auto") {
  const options = supportedLanguageOptions()
  const available = options.some((item) => item.code === selected)
  return [
    `<option value="auto"${selected === "auto" ? " selected" : ""}>自动互译（中 ⇄ 英）</option>`,
    ...options.map(
      (item) =>
        `<option value="${escapeHtml(item.code)}"${item.code === selected ? " selected" : ""}>${escapeHtml(item.name)}</option>`,
    ),
    ...(selected !== "auto" && !available
      ? [`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`]
      : []),
  ].join("")
}

function renderSelectionLanguageOptions(selected = "") {
  const followTarget = languageLabel(state.config?.target_language || "auto")
  const options = supportedLanguageOptions()
  const hasSelected = options.some((item) => item.code === selected)
  return [
    `<option value=""${!selected ? " selected" : ""}>跟随「翻译与语言」设置（${escapeHtml(followTarget)}）</option>`,
    ...options.map(
      (item) =>
        `<option value="${escapeHtml(item.code)}"${item.code === selected ? " selected" : ""}>${escapeHtml(item.name)}</option>`,
    ),
    ...(selected && !hasSelected
      ? [`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`]
      : []),
  ].join("")
}

function syncTargetLanguageSelect() {
  const select = document.querySelector("#targetLanguageSelect")
  const selected = state.config?.target_language || "auto"
  const caption = document.querySelector("#targetLanguageChip")
  if (caption) caption.textContent = languageLabel(selected)
  if (!select) return
  const options = supportedLanguageOptions()
  const key = options.map((item) => item.code).join(",")
  if (select.dataset.languageKey !== key) {
    select.dataset.languageKey = key
    select.innerHTML = renderLanguageOptions(selected)
  }
  if (document.activeElement !== select && select.value !== selected) {
    select.value = selected
  }
}

function renderSettingsViewHTML({ standalone = false } = {}) {
  const cfg = state.config || {}
  const themeValue = cfg.theme || "system"
  const deviceValue = cfg.acceleration_device || "auto"
  const modelSourceValue = cfg.model_download_source || "modelscope"
  const ocrEnabled = Boolean(cfg.ocr_enabled)
  const aiIdleRaw = Number(cfg.ai_idle_minutes)
  const aiIdleValue = Number.isInteger(aiIdleRaw) ? aiIdleRaw : 15
  const aiResident = aiIdleValue === 0
  const aiIdleLast = aiIdleValue > 0 ? aiIdleValue : 15
  const uiIdleRaw = Number(cfg.ui_idle_minutes)
  const uiIdleValue = Number.isInteger(uiIdleRaw) ? uiIdleRaw : 5
  const uiResident = uiIdleValue === 0
  const uiIdleLast = uiIdleValue > 0 ? uiIdleValue : 5
  const uiIdleHint = uiResident
    ? "当前：常驻内存"
    : `当前：${uiIdleLast} 分钟后退出`
  const cpuThreads = Number.isInteger(Number(cfg.cpu_threads))
    ? Math.max(0, Number(cfg.cpu_threads))
    : 0
  const serverPort = Number(cfg.server_port) || 8989
  const modelReady = Boolean(state.health?.translator_ready)
  const modelStatusLabel = modelReady
    ? "已就绪"
    : state.health?.translator_status || state.startup_status || "准备中"
  const sectionHidden = (tab) => (activeSettingsTab === tab ? "" : "hidden")
  const provider = cfg.translation_provider === "api" ? "api" : "local"
  const selectedModel = cfg.local_model || ""
  const targetLanguage = cfg.target_language || "auto"
  const apiBaseUrl = cfg.api_base_url || ""
  const apiModel = cfg.api_model || ""
  const apiKey = cfg.api_key || ""

  return `
    <main class="pt-pane pt-settings-pane">
      <header class="pt-settings-masthead">
        <div class="pt-settings-title-row">
          <div>
            <h1 id="settingsDialogTitle">设置</h1>
            <p>让翻译、模型与快捷键都按你的方式工作。</p>
          </div>
          <div class="pt-page-head-actions">
            <div class="pt-save-state" id="saveState" role="status" aria-live="polite" hidden>
              <span class="pt-save-indicator" aria-hidden="true"></span>
              <span id="saveLabel"></span>
            </div>
            ${
              standalone
                ? ""
                : `<button class="pt-icon-btn pt-dialog-close" id="settingsCloseBtn" type="button" title="关闭设置" aria-label="关闭设置"><i data-lucide="x"></i></button>`
            }
          </div>
        </div>
        <nav class="pt-settings-tabs" role="tablist" aria-label="设置分组">
          ${renderSettingsTab("appearance", "外观", "sun")}
          ${renderSettingsTab("shortcuts", "快捷键", "keyboard")}
          ${renderSettingsTab("language", "翻译与语言", "languages")}
          ${renderSettingsTab("models", "模型与引擎", "boxes")}
          ${renderSettingsTab("startup", "启动与资源", "power")}
          ${renderSettingsTab("server", "本地服务", "network")}
        </nav>
      </header>

      <div class="pt-settings-scroll" id="settingsScroll">
        <div class="pt-settings-inner">
          <section class="pt-settings-section" id="appearance" data-settings-section="appearance" ${sectionHidden("appearance")} aria-labelledby="themeHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="sun"></i></span>
              <div>
                <h2 id="themeHeading">外观</h2>
                <p>让窗口以你习惯的明暗方式出现。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">界面主题</div>
                  <div class="pt-row-desc">跟随系统，或固定为浅色 / 深色外观</div>
                </div>
                <div class="pt-row-control">
                  <fieldset class="pt-theme-fieldset">
                    <legend class="sr-only">界面主题</legend>
                    ${renderPtThemeCard("system", "monitor", "跟随系统", themeValue)}
                    ${renderPtThemeCard("light", "sun", "浅色", themeValue)}
                    ${renderPtThemeCard("dark", "moon", "深色", themeValue)}
                  </fieldset>
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="shortcuts" data-settings-section="shortcuts" ${sectionHidden("shortcuts")} aria-labelledby="shortcutsHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="keyboard"></i></span>
              <div>
                <h2 id="shortcutsHeading">快捷键</h2>
                <p>无需离开键盘，快速开始翻译或打开主界面。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">选中文字翻译</div>
                  <div class="pt-row-desc">在任意应用中选中文字后按快捷键翻译</div>
                </div>
                <div class="pt-row-control">
                  ${renderPtHotkeyPicker("hotkeyDisplay", cfg.hotkey_display, "hotkeyField", false, "选中文字翻译快捷键")}
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">选中文字翻译语言</div>
                  <div class="pt-row-desc">划词快捷键使用的目标语言；默认跟随“翻译与语言”设置</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide pt-field-select">
                    <select id="selectionTargetLanguage" aria-label="选中文字翻译语言">
                      ${renderSelectionLanguageOptions(cfg.selection_target_language || "")}
                    </select>
                  </label>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">打开主界面</div>
                  <div class="pt-row-desc">从任意位置呼出文本翻译工作台，不进入设置</div>
                </div>
                <div class="pt-row-control">
                  ${renderPtHotkeyPicker("mainWindowHotkeyDisplay", cfg.main_window_hotkey_display, "mainWindowHotkeyField", false, "打开主界面快捷键")}
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">截图翻译</div>
                  <div class="pt-row-desc">框选屏幕区域，识别文字并自动翻译</div>
                </div>
                <div class="pt-row-control">
                  ${renderPtSwitch("ocrEnabled", ocrEnabled, "启用截图翻译")}
                  ${renderPtHotkeyPicker("ocrHotkeyDisplay", cfg.ocr_hotkey_display, "ocrHotkeyField", !ocrEnabled, "截图翻译快捷键")}
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="language" data-settings-section="language" ${sectionHidden("language")} aria-labelledby="languageHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="languages"></i></span>
              <div>
                <h2 id="languageHeading">翻译与语言</h2>
                <p>选择你希望译文使用的语言；源语言由模型自动判断。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">目标语言</div>
                  <div class="pt-row-desc">自动互译保持中英互译；选择具体语言后，翻译、划词和 OCR 都译为该语言</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide pt-field-select">
                    <select id="targetLanguage" aria-label="目标语言">
                      ${renderLanguageOptions(targetLanguage)}
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="translationModeSection" data-settings-section="models" ${sectionHidden("models")} aria-labelledby="translationModeHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="arrow-right-left"></i></span>
              <div>
                <h2 id="translationModeHeading">翻译方式</h2>
                <p>先决定使用本地模型还是模型 API；切换后点击底部“保存设置”生效。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row pt-row-provider">
                <div class="pt-row-copy">
                  <div class="pt-row-title">当前使用哪种模型</div>
                  <div class="pt-row-desc"><strong>本地模型</strong>：离线、文本不出本机；<strong>模型 API</strong>：把原文发送到你配置的 OpenAI 兼容服务</div>
                </div>
                <div class="pt-row-control">
                  <div class="pt-segmented pt-provider-segmented" role="radiogroup" aria-label="翻译方式">
                    ${renderPtSegmentedOption("translation_provider", "local", provider === "local", "本地模型")}
                    ${renderPtSegmentedOption("translation_provider", "api", provider === "api", "模型 API")}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="inference" data-settings-section="models" ${sectionHidden("models")} aria-labelledby="inferenceHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="cpu"></i></span>
              <div>
                <h2 id="inferenceHeading">推理引擎</h2>
                <p>本地模型可以使用显卡或 CPU 推理；API 模式不占用本地显存。</p>
              </div>
              ${renderDeviceStatusBadge()}
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">硬件加速</div>
                  <div class="pt-row-desc">自动选择可用显卡，加载失败时安全回退到 CPU</div>
                </div>
                <div class="pt-row-control">
                  <div class="pt-segmented" role="radiogroup" aria-label="推理硬件加速">
                    ${renderPtSegmentedOption("acceleration_device", "auto", deviceValue === "auto", "自动选择")}
                    ${renderPtSegmentedOption("acceleration_device", "gpu", deviceValue === "gpu", "GPU 加速")}
                    ${renderPtSegmentedOption("acceleration_device", "cpu", deviceValue === "cpu", "仅 CPU")}
                  </div>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">CPU 线程数</div>
                  <div class="pt-row-desc">0 表示自动检测；主要影响 CPU 推理速度</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field">
                    <input id="cpuThreads" type="number" inputmode="numeric" min="0" max="256" step="1" value="${cpuThreads}" aria-label="CPU 线程数" />
                    <span class="pt-field-suffix">线程</span>
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="modelDownloadSection" data-settings-section="models" ${sectionHidden("models")} aria-labelledby="downloadHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="boxes"></i></span>
              <div>
                <h2 id="downloadHeading">翻译模型</h2>
                <p>选择在本机运行的模型，或接入 OpenAI 兼容 API。</p>
              </div>
            </div>
            <div class="pt-group ${provider === "api" ? "hidden" : ""}" id="localProviderFields">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">本地模型</div>
                  <div class="pt-row-desc">只列出 models 目录下已安装的 GGUF 模型；切换后保存，宿主会重启引擎加载</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide pt-field-select">
                    <select id="localModelSelect" aria-label="本地模型">
                      <option value="">默认推荐模型（Hy-MT3-1.8B）</option>
                      ${selectedModel ? `<option value="${escapeHtml(selectedModel)}" selected>${escapeHtml(selectedModel)}</option>` : ""}
                    </select>
                  </label>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">当前引擎状态</div>
                  <div class="pt-row-desc">模型缺失时不会自动联网下载，需要你在这里手动选择或下载</div>
                </div>
                <div class="pt-row-control">
                  <span class="pt-model-status ${modelReady ? "" : "is-loading"}" id="modelStatus" title="${escapeHtml(modelStatusLabel)}">
                    <span class="pt-model-check" aria-hidden="true"><i data-lucide="check"></i></span>
                    <span id="modelStatusText">${escapeHtml(modelStatusLabel)}</span>
                  </span>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">推荐模型下载</div>
                  <div class="pt-row-desc">Hy-MT3-1.8B · Q4_K_M · 约 1.3GB。只有点击下方按钮才会开始下载。</div>
                </div>
                <div class="pt-row-control pt-download-control">
                  <span class="pt-row-hint" id="modelDownloadProgress"></span>
                  <button class="pt-btn pt-btn-ghost" id="downloadModelBtn" type="button"><i data-lucide="download"></i>下载推荐模型</button>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">下载来源</div>
                  <div class="pt-row-desc">仅在你点击下载推荐模型时使用</div>
                </div>
                <div class="pt-row-control">
                  <div class="pt-segmented" role="radiogroup" aria-label="模型下载来源">
                    ${renderPtSegmentedOption("model_download_source", "modelscope", modelSourceValue === "modelscope", "魔搭 ModelScope")}
                    ${renderPtSegmentedOption("model_download_source", "huggingface", modelSourceValue === "huggingface", "HuggingFace")}
                    ${renderPtSegmentedOption("model_download_source", "custom", modelSourceValue === "custom", "自定义")}
                  </div>
                </div>
              </div>
              <div class="pt-row pt-extra ${modelSourceValue === "custom" ? "" : "hidden"}" id="customSourceField">
                <div class="pt-row-copy">
                  <div class="pt-row-title">自定义镜像地址</div>
                  <div class="pt-row-desc">镜像根地址，或直接指向 .gguf 文件的链接</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide">
                    <input id="modelDownloadBaseUrl" type="url" placeholder="https://mirror.example.com" value="${escapeHtml(cfg.model_download_base_url || "")}" aria-label="自定义模型下载地址" />
                  </label>
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">模型文件提示</div>
                  <div class="pt-row-desc">可在 models 目录放入其他兼容 GGUF 文件并在上方选择；第三方模型效果取决于其是否兼容 Hy-MT3 指令格式</div>
                </div>
              </div>
            </div>

            <div class="pt-group ${provider === "api" ? "" : "hidden"}" id="apiProviderFields">
              <div class="pt-row pt-row-stack">
                <div class="pt-row-copy">
                  <div class="pt-row-title">API Base URL</div>
                  <div class="pt-row-desc">OpenAI 兼容接口地址，例如 https://api.openai.com/v1</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide">
                    <input id="apiBaseUrl" type="url" placeholder="https://api.openai.com/v1" value="${escapeHtml(apiBaseUrl)}" aria-label="API Base URL" />
                  </label>
                </div>
              </div>
              <div class="pt-row pt-row-stack">
                <div class="pt-row-copy">
                  <div class="pt-row-title">API Key</div>
                  <div class="pt-row-desc">仅保存在本机 settings.json，不会写入日志</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide">
                    <input id="apiKey" type="password" autocomplete="off" placeholder="sk-..." value="${escapeHtml(apiKey)}" aria-label="API Key" />
                  </label>
                </div>
              </div>
              <div class="pt-row pt-row-stack">
                <div class="pt-row-copy">
                  <div class="pt-row-title">API 模型名</div>
                  <div class="pt-row-desc">由服务提供方支持；例如 gpt-4o-mini 或其他兼容模型</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field pt-field-wide">
                    <input id="apiModel" type="text" placeholder="模型名称" value="${escapeHtml(apiModel)}" aria-label="API 模型名" />
                  </label>
                </div>
              </div>
              <div class="pt-row pt-provider-note">
                <div class="pt-row-desc">API 模式会把原文发送到你填写的服务；截图 OCR 仍由本机 RapidOCR 完成。</div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="startup" data-settings-section="startup" ${sectionHidden("startup")} aria-labelledby="startupHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="power"></i></span>
              <div>
                <h2 id="startupHeading">启动与资源</h2>
                <p>决定 PopTrans 何时启动，以及何时释放内存。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">开机启动</div>
                  <div class="pt-row-desc">登录 Windows 后在后台启动，仅显示托盘图标</div>
                </div>
                <div class="pt-row-control">
                  ${renderPtSwitch("launchAtLogin", Boolean(cfg.launch_at_login), "开机启动")}
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">界面常驻内存</div>
                  <div class="pt-row-desc">关闭窗口后保留界面进程，再次打开无需等待</div>
                </div>
                <div class="pt-row-control">
                  <span class="pt-row-hint" id="uiIdleHint">${escapeHtml(uiIdleHint)}</span>
                  ${renderPtSwitch("uiResidentToggle", uiResident, "界面常驻内存", `data-last-minutes="${uiIdleLast}"`)}
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">AI 引擎常驻内存</div>
                  <div class="pt-row-desc">关闭后按空闲时间自动释放模型；下次翻译时自动重新加载</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field ${aiResident ? "is-disabled" : ""}" id="aiIdleField">
                    <input id="aiIdleMinutes" type="number" inputmode="numeric" min="0" step="1" value="${aiIdleValue}" ${aiResident ? "disabled" : ""} aria-label="AI 引擎空闲分钟数" />
                    <span class="pt-field-suffix">分钟</span>
                  </label>
                  ${renderPtSwitch("aiResidentToggle", aiResident, "AI 引擎常驻内存", `data-last-minutes="${aiIdleLast}"`)}
                </div>
              </div>
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">运行日志</div>
                  <div class="pt-row-desc">仅排查问题时开启，日志开启后可能包含翻译文本预览</div>
                </div>
                <div class="pt-row-control">
                  ${renderPtSwitch("loggingEnabled", Boolean(cfg.logging_enabled), "运行日志")}
                </div>
              </div>
            </div>
          </section>

          <section class="pt-settings-section" id="server" data-settings-section="server" ${sectionHidden("server")} aria-labelledby="serverHeading">
            <div class="pt-section-head">
              <span class="pt-section-icon" aria-hidden="true"><i data-lucide="network"></i></span>
              <div>
                <h2 id="serverHeading">本地服务</h2>
                <p>供其他工具或脚本调用的本机 HTTP 接口。</p>
              </div>
            </div>
            <div class="pt-group">
              <div class="pt-row">
                <div class="pt-row-copy">
                  <div class="pt-row-title">服务端口</div>
                  <div class="pt-row-desc">仅监听本机回环地址；修改后将自动重启本地 AI 服务</div>
                </div>
                <div class="pt-row-control">
                  <label class="pt-field">
                    <span class="pt-field-prefix">127.0.0.1:</span>
                    <input id="serverPort" type="number" inputmode="numeric" min="1024" max="65535" step="1" value="${serverPort}" aria-label="本地服务端口" />
                  </label>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer class="pt-settings-footer">
        <div class="pt-footer-inner">
          <div class="pt-footer-note">
            <span class="pt-footer-dot" aria-hidden="true"></span>
            <span id="saveStatus" class="pt-save-status" aria-live="polite">更改会在保存后立即生效</span>
          </div>
          <div class="pt-footer-actions">
            <button id="cancelSettingsBtn" class="pt-btn pt-btn-ghost" type="button">${standalone ? "取消" : "返回"}</button>
            <button id="saveBtn" class="pt-btn pt-btn-primary" type="button">保存设置</button>
          </div>
        </div>
      </footer>
    </main>
  `
}

function markSettingsDirty() {
  const box = document.querySelector("#saveState")
  if (!box) return
  if (saveStateHideTimer) {
    clearTimeout(saveStateHideTimer)
    saveStateHideTimer = null
  }
  box.hidden = false
  box.classList.remove("is-saving")
  box.classList.add("is-dirty")
  const label = box.querySelector("#saveLabel")
  if (label) label.textContent = "有未保存的更改"
}

function markSettingsSaving() {
  const box = document.querySelector("#saveState")
  if (!box) return
  if (saveStateHideTimer) {
    clearTimeout(saveStateHideTimer)
    saveStateHideTimer = null
  }
  box.hidden = false
  box.classList.remove("is-dirty")
  box.classList.add("is-saving")
  const label = box.querySelector("#saveLabel")
  if (label) label.textContent = "正在保存…"
}

function markSettingsClean() {
  const box = document.querySelector("#saveState")
  if (!box) return
  if (saveStateHideTimer) clearTimeout(saveStateHideTimer)
  box.hidden = false
  box.classList.remove("is-dirty", "is-saving")
  const label = box.querySelector("#saveLabel")
  if (label) label.textContent = "设置已保存"
  saveStateHideTimer = setTimeout(() => {
    const current = document.querySelector("#saveState")
    if (
      current &&
      !current.classList.contains("is-dirty") &&
      !current.classList.contains("is-saving")
    ) {
      current.hidden = true
    }
  }, 2600)
}

function bindSettingsNavigation() {
  const scroll = document.querySelector("#settingsScroll")
  const tabs = Array.from(document.querySelectorAll("[data-settings-tab]"))
  if (!tabs.length) return

  const activate = (tab) => {
    const next = SETTINGS_TABS.includes(tab) ? tab : "appearance"
    activeSettingsTab = next
    tabs.forEach((button) => {
      const selected = button.dataset.settingsTab === next
      button.classList.toggle("is-active", selected)
      button.setAttribute("aria-selected", String(selected))
      button.tabIndex = selected ? 0 : -1
    })
    document.querySelectorAll("[data-settings-section]").forEach((section) => {
      section.hidden = section.dataset.settingsSection !== next
    })
    if (scroll) scroll.scrollTop = 0
  }

  tabs.forEach((button, index) => {
    button.addEventListener("click", () => activate(button.dataset.settingsTab))
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
      event.preventDefault()
      let nextIndex = index
      if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length
      else if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length
      else if (event.key === "Home") nextIndex = 0
      else if (event.key === "End") nextIndex = tabs.length - 1
      tabs[nextIndex].focus()
      activate(tabs[nextIndex].dataset.settingsTab)
    })
  })

  activate(activeSettingsTab)
}

function beginFilePicker(input) {
  if (!input) return
  clearFilePickerPending()
  filePickerPending = true
  filePickerPendingTimer = setTimeout(() => {
    filePickerPending = false
    filePickerPendingTimer = null
  }, 60000)
  input.value = ""
  input.click()
}

function clearFilePickerPending() {
  filePickerPending = false
  if (filePickerPendingTimer) {
    clearTimeout(filePickerPendingTimer)
    filePickerPendingTimer = null
  }
}

function handleWindowFocusAfterPicker() {
  if (!filePickerPending) return
  setTimeout(clearFilePickerPending, 120)
}

function setSourceInputMode(mode) {
  const next = mode === "image" ? "image" : "text"
  state.manualTranslate.inputMode = next
  syncSourceModeControls()
  if (next === "text") {
    document.querySelector("#sourceInput")?.focus()
  } else {
    document.querySelector("#ocrPickBtn")?.focus()
  }
}

function syncSourceModeControls() {
  const imageMode = state.manualTranslate.inputMode === "image"
  const isBusy =
    state.manualTranslate.isLoading || state.manualTranslate.ocrLoading
  const textPane = document.querySelector("#textInputPane")
  const imagePane = document.querySelector("#imageInputPane")
  if (!textPane || !imagePane) return

  textPane.classList.toggle("hidden", imageMode)
  imagePane.classList.toggle("hidden", !imageMode)
  document.querySelectorAll("[data-source-mode]").forEach((button) => {
    const active = button.dataset.sourceMode === (imageMode ? "image" : "text")
    button.classList.toggle("is-active", active)
    button.setAttribute("aria-selected", String(active))
    button.disabled = isBusy
  })

  const chip = document.querySelector("#sourceLangModeChip span:last-child")
  if (chip) chip.textContent = imageMode ? "图片识别" : "自动检测"
  const clearBtn = document.querySelector("#clearBtn")
  if (clearBtn) clearBtn.hidden = imageMode
  const charCount = document.querySelector("#charCount")
  if (charCount) charCount.classList.toggle("hidden", imageMode)
  const translateBtn = document.querySelector("#doTranslateBtn")
  if (translateBtn) translateBtn.classList.toggle("hidden", imageMode)
  document
    .querySelector("#textShortcutHints")
    ?.classList.toggle("hidden", imageMode)
  document
    .querySelector("#imageShortcutHints")
    ?.classList.toggle("hidden", !imageMode)

  const pickBtn = document.querySelector("#ocrPickBtn")
  if (pickBtn) {
    pickBtn.disabled = isBusy
    pickBtn.textContent = state.manualTranslate.ocrLoading ? "识别中..." : "选择图片"
  }
  const dropTitle = document.querySelector("#ocrDropTitle")
  if (dropTitle) {
    dropTitle.textContent = state.manualTranslate.ocrLoading
      ? "正在识别图片…"
      : "把图片放到这里"
  }
  document
    .querySelector("#ocrDropzone")
    ?.classList.toggle("is-loading", state.manualTranslate.ocrLoading)
}

function renderSettingsWindow() {
  app.innerHTML = `
    <div class="pt-app pt-settings-window-app">
      <header class="pt-titlebar" style="--wails-draggable: drag;">
        <div class="pt-titlebar-left">
          <span class="pt-titlebar-brand" aria-hidden="true"><i data-lucide="languages"></i></span>
          <span class="pt-titlebar-title">设置</span>
          <span class="pt-titlebar-context">PopTrans</span>
        </div>
        <div class="pt-titlebar-right">
          <button class="pt-chrome-btn" id="settingsWindowMinBtn" type="button" title="最小化设置与主界面" aria-label="最小化设置与主界面"><i data-lucide="minus"></i></button>
          <button class="pt-chrome-btn" id="settingsWindowCloseBtn" type="button" title="关闭设置" aria-label="关闭设置"><i data-lucide="x"></i></button>
        </div>
      </header>
      <div class="pt-settings-window-body">
        ${renderSettingsViewHTML({ standalone: true })}
      </div>
    </div>
  `
  document
    .querySelector("#settingsWindowCloseBtn")
    ?.addEventListener("click", () => {
      setHotkeyRecording(false)
      requestCloseSettingsWindow()
    })
  document
    .querySelector("#settingsWindowMinBtn")
    ?.addEventListener("click", minimizeSettingsWindow)
  bindSettingsViewEvents()
  bindSettingsNavigation()
  updateEngineIndicators()
  loadModelCatalog().catch(() => {})
  if (healthTimer) clearInterval(healthTimer)
  healthTimer = setInterval(refreshHealth, 1200)
}

async function openSettingsRequest() {
  const bridge = window.go?.wailsui?.App?.OpenSettingsWindow
  if (bridge) {
    try {
      await bridge()
    } catch (error) {
      console.warn("open settings window failed", error)
    }
    return
  }
  openSettingsDialog()
}

async function requestCloseSettingsWindow() {
  const bridge = window.go?.wailsui?.App?.CloseSettingsWindow
  if (bridge) {
    try {
      await bridge()
      return
    } catch (error) {
      console.warn("close settings window failed", error)
    }
  }
  if (!window.go && state.settings_window) {
    window.close()
  }
}

async function minimizeSettingsWindow() {
  const bridge = window.go?.wailsui?.App?.MinimizeSettingsWindow
  if (bridge) {
    try {
      await bridge()
      return
    } catch (error) {
      console.warn("minimize settings window failed", error)
    }
  }
  if (window.runtime?.WindowMinimise) WindowMinimise()
}

function renderHistoryDialogHTML() {
  return `
    <div class="pt-history-shell">
      <header class="pt-history-head">
        <div>
          <h2 id="historyDialogTitle">翻译历史</h2>
          <p>翻译成功后会保存在本机；可搜索、删除单条或清空全部。</p>
        </div>
        <button class="pt-icon-btn" id="historyCloseBtn" type="button" title="关闭翻译历史" aria-label="关闭翻译历史"><i data-lucide="x"></i></button>
      </header>
      <div class="pt-history-tools">
        <label class="pt-history-search">
          <i data-lucide="search"></i>
          <input id="historySearch" type="search" placeholder="搜索原文或译文…" autocomplete="off" aria-label="搜索翻译历史" />
        </label>
        <span class="pt-history-count" id="historyCount"></span>
        <button class="pt-btn pt-btn-ghost" id="clearHistoryBtn" type="button">清空全部</button>
      </div>
      <div class="pt-history-list" id="historyList"></div>
    </div>
  `
}

function formatHistoryTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value || ""
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function renderHistoryList() {
  const list = document.querySelector("#historyList")
  if (!list) return
  const query = historyQuery.trim().toLowerCase()
  const filtered = historyEntries.filter((entry) => {
    if (!query) return true
    return `${entry.source || ""}\n${entry.result || ""}`
      .toLowerCase()
      .includes(query)
  })
  const count = document.querySelector("#historyCount")
  if (count) {
    count.textContent = query
      ? `${filtered.length} / ${historyEntries.length} 条`
      : `${historyEntries.length} 条`
  }
  const clearBtn = document.querySelector("#clearHistoryBtn")
  if (clearBtn) clearBtn.disabled = historyEntries.length === 0

  if (!filtered.length) {
    list.innerHTML = `
      <div class="pt-history-empty">
        <i data-lucide="${query ? "search" : "history"}"></i>
        <strong>${query ? "没有匹配的历史记录" : "还没有翻译记录"}</strong>
        <p>${query ? "换一个关键词试试。" : "完成一次翻译后，结果会自动出现在这里。"}</p>
      </div>
    `
    createIcons({ icons, attrs: { "stroke-width": 1.8 } })
    return
  }

  list.innerHTML = filtered
    .map((entry) => {
      const providerLabel = entry.provider === "api" ? "模型 API" : "本地模型"
      const targetLabel = languageLabel(entry.target_language || "auto")
      const modeLabel = entry.mode === "selection" ? "划词" : "文本"
      return `
        <article class="pt-history-item">
          <div class="pt-history-meta">
            <span class="pt-history-provider">${providerLabel}</span>
            <span>${escapeHtml(modeLabel)}</span>
            <span>译为 ${escapeHtml(targetLabel)}</span>
            <time>${escapeHtml(formatHistoryTime(entry.created_at))}</time>
          </div>
          <div class="pt-history-source">${escapeHtml(entry.source || "")}</div>
          <div class="pt-history-result">${escapeHtml(entry.result || "")}</div>
          <div class="pt-history-item-actions">
            <button class="pt-icon-btn pt-history-delete" type="button" title="删除这条历史" aria-label="删除这条历史" data-history-action="delete" data-history-id="${escapeHtml(entry.id || "")}">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </article>
      `
    })
    .join("")
  createIcons({ icons, attrs: { "stroke-width": 1.8 } })
}

async function loadHistoryEntries() {
  const list = document.querySelector("#historyList")
  if (!list) return
  list.innerHTML = `<div class="pt-history-empty"><span class="pt-spinner"></span><p>正在加载翻译历史…</p></div>`
  try {
    const api = window.go?.wailsui?.App
    if (api?.ListTranslationHistory) {
      const entries = await api.ListTranslationHistory()
      historyEntries = Array.isArray(entries) ? entries : []
    } else {
      // Vite-only preview sample; production always has the Wails bridge.
      historyEntries = [
        {
          id: "preview-local",
          created_at: new Date().toISOString(),
          source: "PopTrans provides fast and private translation.",
          result: "PopTrans 提供快速而私密的翻译服务。",
          provider: "local",
          target_language: "zh",
          mode: "workbench",
        },
        {
          id: "preview-api",
          created_at: new Date(Date.now() - 3600000).toISOString(),
          source: "A good interface gets out of the way.",
          result: "好的界面不会喧宾夺主。",
          provider: "api",
          target_language: "zh",
          mode: "selection",
        },
      ]
    }
    renderHistoryList()
  } catch (error) {
    list.innerHTML = `<div class="pt-history-empty"><p>加载翻译历史失败：${escapeHtml(readableError(error))}</p></div>`
  }
}

async function deleteHistoryEntry(id) {
  if (!id) return
  try {
    await window.go?.wailsui?.App?.DeleteTranslationHistory?.(id)
    historyEntries = historyEntries.filter((entry) => entry.id !== id)
    renderHistoryList()
  } catch (error) {
    const list = document.querySelector("#historyList")
    if (list) list.insertAdjacentHTML("afterbegin", `<div class="pt-history-error">删除失败：${escapeHtml(readableError(error))}</div>`)
  }
}

async function clearHistoryEntries() {
  if (!historyEntries.length) return
  if (!window.confirm("确定清空全部翻译历史吗？此操作无法撤销。")) return
  try {
    await window.go?.wailsui?.App?.ClearTranslationHistory?.()
    historyEntries = []
    historyQuery = ""
    const search = document.querySelector("#historySearch")
    if (search) search.value = ""
    renderHistoryList()
  } catch (error) {
    const list = document.querySelector("#historyList")
    if (list) list.insertAdjacentHTML("afterbegin", `<div class="pt-history-error">清空失败：${escapeHtml(readableError(error))}</div>`)
  }
}

function closeHistoryDialog() {
  const dialog = document.querySelector("#historyDialog")
  if (!dialog) return
  if (dialog.open) dialog.close()
  dialog.innerHTML = ""
}

function openHistoryDialog() {
  const dialog = document.querySelector("#historyDialog")
  if (!dialog || dialog.open) return
  historyQuery = ""
  dialog.innerHTML = renderHistoryDialogHTML()
  dialog.querySelector("#historyCloseBtn")?.addEventListener("click", closeHistoryDialog)
  dialog.querySelector("#clearHistoryBtn")?.addEventListener("click", clearHistoryEntries)
  dialog.querySelector("#historySearch")?.addEventListener("input", (event) => {
    historyQuery = event.currentTarget.value || ""
    renderHistoryList()
  })
  dialog.querySelector("#historyList")?.addEventListener("click", (event) => {
    const button = event.target?.closest?.('[data-history-action="delete"]')
    if (button) deleteHistoryEntry(button.dataset.historyId)
  })
  dialog.showModal()
  createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  loadHistoryEntries()
}

function openSettingsDialog() {
  const dialog = document.querySelector("#settingsDialog")
  if (!dialog) return
  state.settingsDialogOpen = true
  if (dialog.open) return
  dialog.innerHTML = renderSettingsViewHTML()
  bindSettingsViewEvents()
  bindSettingsNavigation()
  createIcons({ icons, attrs: { "stroke-width": 1.8 } })
  updateEngineIndicators()
  loadModelCatalog().catch(() => {})
  dialog.showModal()
  dialog.querySelector("#settingsCloseBtn")?.focus()
}

function closeSettingsDialog({ restoreTheme = true, notifyHost = true } = {}) {
  const dialog = document.querySelector("#settingsDialog")
  const wasHostMode = state.mode === "settings"
  state.settingsDialogOpen = false
  if (dialog?.open) dialog.close()
  if (dialog) dialog.innerHTML = ""
  if (restoreTheme) applyTheme(state.config?.theme || "system")
  if (wasHostMode) state.mode = "translate"
  if (wasHostMode && notifyHost && window.go?.wailsui?.App?.ShowTranslate) {
    try {
      const result = ShowTranslate()
      if (result && typeof result.catch === "function") {
        result.catch(() => {})
      }
    } catch {
      // keep the locally closed state if the host is unavailable
    }
  }
  requestAnimationFrame(() => {
    if (document.querySelector(".pt-app")) {
      document.querySelector("#openSettingsBtn")?.focus()
    }
  })
}

window.addEventListener("focus", handleWindowFocusAfterPicker)
window.addEventListener("focus", () => {
  ensureMainWindowUsable()
})
window.addEventListener("dragover", (event) => {
  event.preventDefault()
})
window.addEventListener("drop", (event) => {
  if (!event.target?.closest?.("#sourceCard")) {
    event.preventDefault()
  }
})
window.addEventListener("keydown", handleWindowKeydown)
systemTheme.addEventListener("change", () => {
  if (activeTheme === "system") applyTheme("system")
})
bindStateEvents()
loadState()
