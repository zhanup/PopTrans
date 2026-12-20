package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"translate-plugin/internal/backend"
	"translate-plugin/internal/config"
	applog "translate-plugin/internal/logging"
	win "translate-plugin/internal/platform/windows"
	"translate-plugin/internal/translationhistory"
	"translate-plugin/internal/uidaemon"
)

const (
	mainWindowClass  = "TranslateGoMainWindow"
	trayIconID       = 1001
	hotkeyTranslate  = 2001
	hotkeyOCR        = 2002
	hotkeyMainWindow = 2003

	menuIDStatus      = 3001
	menuIDHotkey      = 3002
	menuIDOCR         = 3003
	menuIDExit        = 3004
	menuIDToggleOCR   = 3005
	menuIDSettings    = 3006
	menuIDTranslate   = 3007
	menuIDSettingsKey = 3008

	wmTray                 = win.WmApp + 1
	wmTranslateDone        = win.WmApp + 2
	wmTranslateError       = win.WmApp + 3
	wmBackendStatus        = win.WmApp + 4
	wmTranslateLoad        = win.WmApp + 5
	wmLegacySettingsClosed = win.WmApp + 6
	wmHotkeyPause          = win.WmApp + 7
	wmHotkeyResume         = win.WmApp + 8
	wmConfigSaved          = win.WmApp + 9
	wmMainWindowHidden     = win.WmApp + 10
	wmOpenSettingsWindow   = win.WmApp + 11
	wmSettingsWindowReady  = win.WmApp + 12
	wmSettingsWindowClosed = win.WmApp + 13
	wmMinimizeMainWindow   = win.WmApp + 14
)

var (
	currentApp  *App
	mainWndProc = syscall.NewCallback(mainWindowProc)

	errOCREmptyResult    = errors.New("OCR 未识别到文本")
	errOCRTranslateEmpty = errors.New("OCR 翻译结果为空")
)

type App struct {
	baseDir                string
	cfg                    config.Config
	client                 *backend.Client
	supervisor             *backend.Supervisor
	hwnd                   win.HWND
	icon                   win.HWND
	overlay                *SelectionOverlay
	ui                     *uidaemon.Manager
	hotkeysSuspended       bool
	hotkeyRecording        bool
	mainWindowHotkeyActive bool
	settingsWindowOpen     bool
	settingsWindowHWND     win.HWND
	settingsWindowMainHWND win.HWND
	settingsWindowCmd      *exec.Cmd
	// autostart marks a login-triggered launch (--autostart): warm the AI
	// engine in the background but skip the startup UI window so the process
	// only appears in the tray.
	autostart bool

	statusMu sync.Mutex
	status   string

	resultMu  sync.Mutex
	source    string
	result    string
	lastErr   string
	elapsedMS int64
	busy      bool

	backendIdleMu      sync.Mutex
	backendIdleUsers   int
	mainWindowOpen     bool
	backendIdleGen     uint64
	backendIdleTimer   *time.Timer
	backendIdleTimeout time.Duration
	backendStopping    bool
	backendStopDone    chan struct{}
	backendStopHook    func()

	startupCancelMu sync.Mutex
	startupRunning  bool
	startupCancel   context.CancelFunc
}

func New() (*App, error) {
	baseDir := config.ResolveBaseDir()
	cfg, err := config.Load(baseDir)
	if err != nil {
		return nil, err
	}
	log.Printf(
		"app config loaded: base_dir=%s hotkey=%q hotkey_display=%q main_window_hotkey=%q main_window_hotkey_display=%q ocr_enabled=%t ocr_hotkey=%q ocr_hotkey_display=%q server_port=%d provider=%q target_language=%q",
		baseDir,
		cfg.Hotkey,
		cfg.HotkeyDisplay,
		cfg.MainWindowHotkey,
		cfg.MainWindowHotkeyDisplay,
		cfg.OcrEnabled,
		cfg.OcrHotkey,
		cfg.OcrHotkeyDisplay,
		cfg.ServerPort,
		cfg.TranslationProvider,
		cfg.TargetLanguage,
	)

	client := backend.NewClient(config.BackendURL(cfg.ServerPort))
	app := &App{
		baseDir:            baseDir,
		cfg:                cfg,
		client:             client,
		supervisor:         backend.NewSupervisor(baseDir, client),
		status:             "正在初始化...",
		backendIdleTimeout: cfg.AIIdleTimeout(),
		autostart:          hasArg("--autostart"),
	}
	app.ui = uidaemon.NewManager(baseDir, app.resolveWailsExe, app.handleUIDaemonEvent)
	return app, nil
}

func (a *App) Run() error {
	currentApp = a
	log.Printf("app run start")
	if a.resolveWailsExe() == "" {
		return errors.New("required Wails UI translate-ui.exe not found")
	}

	if err := win.RegisterClass(mainWindowClass, mainWndProc); err != nil {
		log.Printf("app register class failed: %v", err)
		return err
	}

	hwnd, err := win.CreateWindow(0, mainWindowClass, "选中翻译 Go 前端", 0, 0, 0, 0, 0, 0, 0, 0)
	if err != nil {
		log.Printf("app create main window failed: %v", err)
		return err
	}
	a.hwnd = hwnd
	log.Printf("app main window created: hwnd=%d", a.hwnd)

	// 打包发行版把 icon.ico 放在 baseDir 根；开发布局图标在 assets/。
	iconPath := filepath.Join(a.baseDir, "icon.ico")
	if _, statErr := os.Stat(iconPath); statErr != nil {
		iconPath = filepath.Join(a.baseDir, "assets", "icon.ico")
	}
	a.icon = win.LoadTrayIcon(iconPath)
	if err := win.AddTrayIcon(a.hwnd, trayIconID, a.icon, a.trayTip(), wmTray); err != nil {
		log.Printf("app add tray icon failed: %v", err)
		win.DestroyWindow(a.hwnd)
		return err
	}
	log.Printf("app tray icon added")

	// 按配置校准开机自启动注册表项：开启时保证 Run 键指向当前 exe（安装
	// 目录移动也能自动修正路径），关闭时清除残留项。
	if err := a.syncLaunchAtLogin(); err != nil {
		log.Printf("app sync launch at login failed: %v", err)
	}

	if err := a.registerHotkeys(); err != nil {
		log.Printf("app register hotkeys failed: %v", err)
		a.unregisterHotkeys()
		win.DeleteTrayIcon(a.hwnd, trayIconID)
		win.DestroyWindow(a.hwnd)
		return err
	}
	log.Printf("app hotkeys registered")

	// Open the workbench immediately so the user can interact with settings and UI
	// without blocking on model download/load; the AI engine warms up in background.
	// Login autostart skips opening the UI window until the first tray/hotkey action.
	if a.autostart {
		go a.ensureBackendReady()
	} else {
		go func() {
			if err := a.showWailsTranslate(); err != nil {
				log.Printf("app startup translate UI failed: %v", err)
				a.setStatus("翻译窗口启动失败")
				go a.ensureBackendReady()
			}
		}()
	}

	go a.monitorClickOutsideApp()
	_, err = win.MessageLoop()
	log.Printf("app message loop exited: %v", err)
	return err
}

func (a *App) Close() {
	log.Printf("app close start")
	a.closeSettingsWindowForExit()
	a.startupCancelMu.Lock()
	if a.startupCancel != nil {
		a.startupCancel()
	}
	a.startupCancelMu.Unlock()

	if a.overlay != nil {
		a.overlay.Close()
	}
	if a.ui != nil {
		a.ui.Stop()
	}
	a.unregisterHotkeys()
	win.DeleteTrayIcon(a.hwnd, trayIconID)
	a.cancelBackendIdleStop()
	a.supervisor.Stop()
	log.Printf("app close complete")
}

func (a *App) registerHotkeys() error {
	a.mainWindowHotkeyActive = false

	mainHotkey, err := win.ParseHotkey(a.cfg.Hotkey)
	if err != nil {
		return fmt.Errorf("parse main hotkey: %w", err)
	}
	if err := win.RegisterHotKey(a.hwnd, hotkeyTranslate, mainHotkey); err != nil {
		return fmt.Errorf("register main hotkey: %w", err)
	}
	log.Printf("app main hotkey registered: expr=%q modifiers=%d keycode=%d", a.cfg.Hotkey, mainHotkey.Modifiers, mainHotkey.KeyCode)

	if a.cfg.OcrEnabled {
		if err := a.registerOCRHotkey(); err != nil {
			a.unregisterHotkeys()
			return err
		}
	} else {
		log.Printf("app ocr hotkey skipped: disabled in config")
	}

	a.registerMainWindowHotkey()
	return nil
}

// registerMainWindowHotkey registers the shortcut that opens the main
// workbench. It is optional: a conflict must not prevent the host from starting.
func (a *App) registerMainWindowHotkey() {
	hotkey, err := win.ParseHotkey(a.cfg.MainWindowHotkey)
	if err != nil {
		log.Printf("app main window hotkey invalid, staying inactive: expr=%q err=%v", a.cfg.MainWindowHotkey, err)
		return
	}
	if err := win.RegisterHotKey(a.hwnd, hotkeyMainWindow, hotkey); err != nil {
		log.Printf("app main window hotkey unavailable, staying inactive: expr=%q err=%v", a.cfg.MainWindowHotkey, err)
		return
	}
	a.mainWindowHotkeyActive = true
	log.Printf("app main window hotkey registered: expr=%q modifiers=%d keycode=%d", a.cfg.MainWindowHotkey, hotkey.Modifiers, hotkey.KeyCode)
}

func (a *App) registerOCRHotkey() error {
	ocrHotkey, err := win.ParseHotkey(a.cfg.OcrHotkey)
	if err != nil {
		return fmt.Errorf("parse ocr hotkey: %w", err)
	}
	if err := win.RegisterHotKey(a.hwnd, hotkeyOCR, ocrHotkey); err != nil {
		return fmt.Errorf("register ocr hotkey: %w", err)
	}
	log.Printf("app ocr hotkey registered: expr=%q modifiers=%d keycode=%d", a.cfg.OcrHotkey, ocrHotkey.Modifiers, ocrHotkey.KeyCode)
	return nil
}

func (a *App) suspendHotkeys() {
	a.hotkeyRecording = true
	if err := a.applyHotkeySuspension(); err != nil {
		log.Printf("suspend hotkeys for recording: %v", err)
	}
}

func (a *App) resumeHotkeys() error {
	a.hotkeyRecording = false
	return a.applyHotkeySuspension()
}

// applyHotkeySuspension joins the independent reasons for pausing global
// shortcuts. Recording inside the settings window must not re-enable them while
// that window is still modal.
func (a *App) applyHotkeySuspension() error {
	shouldSuspend := a.hotkeyRecording || a.settingsWindowOpen
	if shouldSuspend {
		if !a.hotkeysSuspended ||
			(a.settingsWindowOpen && !a.hotkeyRecording && !a.mainWindowHotkeyActive) {
			a.unregisterHotkeys()
			if a.settingsWindowOpen && !a.hotkeyRecording {
				// Keep only the "open main/settings" shortcut available while the
				// settings window is open. It focuses settings instead of the
				// blocked main workbench. Translation and OCR shortcuts stay off.
				a.registerMainWindowHotkey()
			}
			a.hotkeysSuspended = true
			log.Printf("app hotkeys suspended (settings=%t recording=%t mainShortcut=%t)", a.settingsWindowOpen, a.hotkeyRecording, a.mainWindowHotkeyActive)
		}
		return nil
	}
	if !a.hotkeysSuspended {
		return nil
	}
	a.unregisterHotkeys()
	if err := a.registerHotkeys(); err != nil {
		a.unregisterHotkeys()
		a.hotkeysSuspended = true
		return err
	}
	a.hotkeysSuspended = false
	log.Printf("app hotkeys resumed")
	return nil
}

func (a *App) unregisterHotkeys() {
	win.UnregisterHotKey(a.hwnd, hotkeyTranslate)
	win.UnregisterHotKey(a.hwnd, hotkeyOCR)
	win.UnregisterHotKey(a.hwnd, hotkeyMainWindow)
	a.mainWindowHotkeyActive = false
}

func (a *App) restoreConfig(prev config.Config, keepSuspended bool) {
	a.unregisterHotkeys()
	a.cfg = prev
	_ = a.registerHotkeys()
	if keepSuspended {
		a.unregisterHotkeys()
	}
}

func (a *App) ensureBackendReady() {
	a.startupCancelMu.Lock()
	if a.startupRunning {
		a.startupCancelMu.Unlock()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), backend.StartupReadyTimeout)
	a.startupRunning = true
	a.startupCancel = cancel
	a.startupCancelMu.Unlock()

	log.Printf("app ensure backend ready start")
	defer cancel()
	defer func() {
		a.startupCancelMu.Lock()
		a.startupRunning = false
		a.startupCancel = nil
		a.startupCancelMu.Unlock()
	}()

	var health backend.Health
	var healthErr error
	err := a.withBackend(ctx, func(status string) {
		if status == "" {
			status = "等待模型加载中..."
		}
		log.Printf("app backend status callback: %q", status)
		a.setStatus(status)
	}, func(context.Context) error {
		health, healthErr = a.client.Health(context.Background())
		return nil
	})
	if err != nil {
		log.Printf("app ensure backend ready failed: %v", err)
		a.setStatus("本地 API 启动失败")
		return
	}

	if healthErr != nil {
		log.Printf("app final backend health failed: %v", healthErr)
		a.setStatus("本地 API 已启动")
		return
	}
	log.Printf("app final backend health: translator_ready=%t translator_status=%q ocr_loaded=%t", health.TranslatorReady, health.TranslatorStatus, health.OCRLoaded)
	if health.TranslatorReady {
		a.setStatus("就绪")
	} else if health.TranslatorStatus != "" {
		a.setStatus(health.TranslatorStatus)
	}
}

func (a *App) handleTranslate() {
	a.resultMu.Lock()
	if a.busy {
		a.resultMu.Unlock()
		return
	}
	a.busy = true
	a.resultMu.Unlock()

	log.Printf("app handle translate start")
	a.setStatus("正在捕获选中文本...")

	go func() {
		defer func() {
			a.resultMu.Lock()
			a.busy = false
			a.resultMu.Unlock()
		}()

		text, err := a.captureSelectedText()
		if err != nil {
			log.Printf("app capture selected text failed: %v", err)
			a.setStatus("未捕获到文本")
			a.pushError("", err.Error())
			return
		}

		text = strings.TrimSpace(text)
		if text == "" {
			log.Printf("app capture selected text empty after trim")
			a.setStatus("未捕获到文本")
			a.pushError("", "未检测到选中文本")
			return
		}
		log.Printf("app capture selected text success: chars=%d preview=%q", len(text), previewText(text, 120))

		a.setStatus("正在翻译...")
		a.pushLoading(text)

		ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
		defer cancel()

		startedAt := time.Now()
		var result string
		err = a.withBackend(ctx, func(status string) {
			if status == "" {
				status = "等待模型加载中..."
			}
			a.setStatus(status)
		}, func(reqCtx context.Context) error {
			var translateErr error
			// An empty selection target means "follow the global target
			// language" in the backend; a non-empty value overrides it for the
			// selected-text shortcut only.
			result, translateErr = a.client.TranslateWithTarget(
				reqCtx,
				text,
				strings.TrimSpace(a.cfg.SelectionTargetLanguage),
			)
			return translateErr
		})
		if err != nil {
			log.Printf("app translate failed: %v", err)
			a.setStatus("翻译失败")
			a.pushError(text, err.Error())
			return
		}

		elapsedMS := time.Since(startedAt).Milliseconds()
		log.Printf("app translate success: elapsed_ms=%d result_chars=%d preview=%q", elapsedMS, len(result), previewText(result, 120))
		historyProvider := a.cfg.TranslationProvider
		historyTarget := a.cfg.SelectionTargetLanguage
		if historyTarget == "" {
			historyTarget = a.cfg.TargetLanguage
		}
		if _, historyErr := translationhistory.Add(a.baseDir, translationhistory.Entry{
			Source:         text,
			Result:         strings.TrimSpace(result),
			Provider:       historyProvider,
			TargetLanguage: historyTarget,
			Mode:           "selection",
		}); historyErr != nil {
			log.Printf("append selection translation history failed: %v", historyErr)
		}
		a.setStatus("就绪")
		a.pushResult(text, result, elapsedMS)
	}()
}

func (a *App) captureSelectedText() (string, error) {
	log.Printf("capture selected text: native path start")
	text, err := win.CaptureSelectedText()
	if err == nil && strings.TrimSpace(text) != "" {
		log.Printf("capture selected text: native path success chars=%d preview=%q", len(text), previewText(text, 120))
		return text, nil
	}

	log.Printf("capture selected text: native path failed: %v", err)
	if err != nil {
		return "", err
	}
	return "", fmt.Errorf("no selected text detected")
}

func (a *App) handleOCRGo() {
	if !a.cfg.OcrEnabled {
		log.Printf("app handle ocr ignored: disabled")
		a.pushError("", "OCR 已在设置中禁用")
		return
	}

	a.resultMu.Lock()
	if a.busy {
		a.resultMu.Unlock()
		return
	}
	a.busy = true
	a.resultMu.Unlock()

	log.Printf("app handle ocr start")
	a.setStatus("OCR 框选区域...")

	a.overlay = NewSelectionOverlay(a.handleOCRSelection, a.handleOCRCancel)
	if err := a.overlay.Show(a.hwnd); err != nil {
		log.Printf("app show ocr overlay failed: %v", err)
		a.finishBusy()
		a.setStatus("OCR 失败")
		a.pushError("", err.Error())
	}
}

func (a *App) handleOCRCancel() {
	a.overlay = nil
	a.finishBusy()
	a.setStatus("就绪")
}

func (a *App) handleOCRSelection(rect win.Rect) {
	a.overlay = nil
	a.setStatus("OCR 识别中...")

	go func() {
		defer a.finishBusy()

		time.Sleep(80 * time.Millisecond)
		pngBytes, err := win.CaptureScreenPNG(rect)
		if err != nil {
			log.Printf("app ocr screen capture failed: %v", err)
			a.setStatus("OCR 失败")
			a.pushError("", err.Error())
			return
		}

		// Open the loading popup only after the screenshot is captured so the
		// popup cannot appear inside the OCR selection, while still providing
		// immediate feedback during recognition and translation.
		a.pushLoading("")

		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()

		a.setStatus("正在识别 OCR 文本...")

		startedAt := time.Now()
		var text string
		var translation string
		err = a.withBackend(ctx, func(status string) {
			if status == "" {
				status = "等待模型加载中..."
			}
			a.setStatus(status)
		}, func(reqCtx context.Context) error {
			var ocrErr error
			text, ocrErr = a.client.OCRImage(reqCtx, pngBytes)
			if ocrErr != nil {
				return ocrErr
			}

			text = strings.TrimSpace(text)
			if text == "" {
				return errOCREmptyResult
			}

			// Update the existing popup as soon as OCR finishes, then keep the
			// translation section in its loading state while translation runs.
			a.pushLoading(text)
			a.setStatus("正在翻译 OCR 文本...")

			translation, ocrErr = a.client.Translate(reqCtx, text)
			if ocrErr != nil {
				return ocrErr
			}
			translation = strings.TrimSpace(translation)
			if translation == "" {
				return errOCRTranslateEmpty
			}
			return nil
		})
		if err != nil {
			if errors.Is(err, errOCREmptyResult) {
				log.Printf("app ocr returned empty text")
				a.setStatus("OCR 未识别到文本")
				a.pushError("", err.Error())
				return
			}
			if errors.Is(err, errOCRTranslateEmpty) {
				log.Printf("app ocr translate returned empty result")
				a.setStatus("OCR 翻译失败")
				a.pushError(text, err.Error())
				return
			}
			log.Printf("app ocr request failed: %v", err)
			a.setStatus("OCR 失败")
			a.pushError("", err.Error())
			return
		}

		elapsedMS := time.Since(startedAt).Milliseconds()
		log.Printf("app ocr translate success: elapsed_ms=%d source_chars=%d result_chars=%d source_preview=%q result_preview=%q", elapsedMS, len(text), len(translation), previewText(text, 80), previewText(translation, 80))
		a.setStatus("就绪")
		a.pushResult(text, translation, elapsedMS)
	}()
}

func (a *App) finishBusy() {
	a.resultMu.Lock()
	a.busy = false
	a.resultMu.Unlock()
}

func (a *App) pushResult(source, result string, elapsedMS int64) {
	a.resultMu.Lock()
	a.source = source
	a.result = result
	a.lastErr = ""
	a.elapsedMS = elapsedMS
	a.resultMu.Unlock()
	log.Printf("app push result: elapsed_ms=%d source_chars=%d result_chars=%d", elapsedMS, len(source), len(result))
	win.PostMessage(a.hwnd, wmTranslateDone, 0, 0)
}

func (a *App) pushError(source, errMsg string) {
	a.resultMu.Lock()
	a.source = source
	a.result = ""
	a.lastErr = errMsg
	a.elapsedMS = 0
	a.resultMu.Unlock()
	log.Printf("app push error: source_chars=%d error=%q", len(source), errMsg)
	win.PostMessage(a.hwnd, wmTranslateError, 0, 0)
}

func (a *App) pushLoading(source string) {
	a.resultMu.Lock()
	a.source = source
	a.result = ""
	a.lastErr = ""
	a.elapsedMS = 0
	a.resultMu.Unlock()
	log.Printf("app push loading: source_chars=%d preview=%q", len(source), previewText(source, 120))
	win.PostMessage(a.hwnd, wmTranslateLoad, 0, 0)
}

func (a *App) setStatus(status string) {
	a.statusMu.Lock()
	if a.status == status {
		a.statusMu.Unlock()
		return
	}
	prev := a.status
	a.status = status
	a.statusMu.Unlock()
	log.Printf("app status update: %q -> %q", prev, status)
	win.PostMessage(a.hwnd, wmBackendStatus, 0, 0)
}

func (a *App) trayTip() string {
	a.statusMu.Lock()
	defer a.statusMu.Unlock()
	return "选中翻译 Go 前端 - " + a.status
}

func (a *App) showTrayMenu() {
	ocrToggleText := "启用 OCR"
	if a.cfg.OcrEnabled {
		ocrToggleText = "禁用 OCR"
	}
	mainWindowHotkeyText := a.cfg.MainWindowHotkeyDisplay
	if !a.mainWindowHotkeyActive {
		mainWindowHotkeyText += "（未生效）"
	}

	items := []win.MenuItem{
		{ID: menuIDStatus, Text: "状态: " + a.status, Disabled: true},
		{ID: menuIDHotkey, Text: "翻译快捷键: " + a.cfg.HotkeyDisplay, Disabled: true},
		{ID: menuIDOCR, Text: "OCR 快捷键: " + a.cfg.OcrHotkeyDisplay, Disabled: true},
		{ID: menuIDSettingsKey, Text: "打开主界面快捷键: " + mainWindowHotkeyText, Disabled: true},
		{Separator: true},
		{ID: menuIDTranslate, Text: "打开主界面"},
		{ID: menuIDSettings, Text: "设置"},
		{ID: menuIDToggleOCR, Text: ocrToggleText},
		{Separator: true},
		{ID: menuIDExit, Text: "退出"},
	}
	win.ShowTrayMenu(a.hwnd, items)
}

func (a *App) openTranslate() {
	if a.rejectMainWhileSettingsOpen() {
		return
	}
	if err := a.showWailsTranslate(); err != nil {
		log.Printf("app show wails translate failed: %v", err)
		a.setStatus("翻译窗口启动失败")
		return
	}
	log.Printf("app show wails translate success")
}

// handleOpenShortcut implements the Ctrl+Alt+S behavior: focus the settings
// window when it is open, otherwise open the main workbench.
func (a *App) handleOpenShortcut() {
	if a.settingsWindowOpen {
		// Bring both pages back together: main workbench underneath and the
		// settings window on top. This also restores a paired minimize.
		mainHwnd := win.FindWindowByTitle(config.MainWindowTitle)
		if mainHwnd != 0 && win.IsMinimized(mainHwnd) {
			// Restoring a minimized Wails window through WindowShow can race its
			// WebView2 focus callback. A native restore avoids that race and keeps
			// the already-rendered workbench state intact.
			win.ShowWindow(mainHwnd, win.SWRestore)
		} else if mainHwnd == 0 || !win.IsWindowVisible(mainHwnd) {
			if err := a.showWailsTranslate(); err != nil {
				log.Printf("open shortcut restore main failed: %v", err)
			}
		}
		if a.settingsWindowHWND != 0 && win.IsWindow(a.settingsWindowHWND) {
			win.ShowWindow(a.settingsWindowHWND, win.SWRestore)
			win.ForceForegroundWindow(a.settingsWindowHWND)
			log.Printf("open shortcut restored main and focused settings window")
		}
		return
	}
	a.openTranslate()
}

// monitorClickOutsideApp minimizes the active PopTrans window when the user
// clicks outside the app. It detects real mouse presses, not programmatic focus
// changes, so restoring windows from a hotkey or opening a native dialog cannot
// trigger a false minimize. When settings is open, clicking outside minimizes
// both the settings window and the main workbench.
func (a *App) monitorClickOutsideApp() {
	ticker := time.NewTicker(35 * time.Millisecond)
	defer ticker.Stop()

	buttonWasDown := win.IsMouseButtonDown()
	foreground := win.ForegroundWindowHWND()
	for range ticker.C {
		down := win.IsMouseButtonDown()
		currentForeground := win.ForegroundWindowHWND()
		if !down {
			buttonWasDown = false
			foreground = currentForeground
			continue
		}
		if buttonWasDown {
			buttonWasDown = true
			continue
		}
		buttonWasDown = true
		point := win.GetCursorPos()
		// Let the Windows shell handle taskbar icon clicks itself. Those clicks
		// toggle between restore and minimize; minimizing here as an "outside
		// click" makes the shell immediately restore the window again.
		if isTaskbarPoint(point) {
			continue
		}
		mainHwnd := win.FindWindowByTitle(config.MainWindowTitle)
		settingsHwnd := win.FindWindowByTitle(config.SettingsWindowTitle)

		if settingsHwnd != 0 && win.IsWindowVisible(settingsHwnd) && !win.IsMinimized(settingsHwnd) && foreground == settingsHwnd {
			if rect, err := win.GetWindowRect(settingsHwnd); err == nil && rect.Contains(point) {
				continue
			}
			// Clicking the blocked main workbench must keep its warning beep,
			// not minimize the dialog. Only a truly outside click minimizes both.
			if mainHwnd != 0 && win.IsWindowVisible(mainHwnd) && !win.IsMinimized(mainHwnd) {
				if rect, err := win.GetWindowRect(mainHwnd); err == nil && rect.Contains(point) {
					continue
				}
			}
			win.ShowWindow(settingsHwnd, win.SWMinimize)
			if mainHwnd != 0 && win.IsWindowVisible(mainHwnd) && !win.IsMinimized(mainHwnd) {
				win.ShowWindow(mainHwnd, win.SWMinimize)
			}
			log.Printf("click outside: minimized settings and main windows")
			continue
		}

		if mainHwnd == 0 || !win.IsWindowVisible(mainHwnd) || win.IsMinimized(mainHwnd) || foreground != mainHwnd {
			continue
		}
		rect, err := win.GetWindowRect(mainHwnd)
		if err != nil || rect.Right-rect.Left < 600 || rect.Contains(point) {
			continue
		}
		win.ShowWindow(mainHwnd, win.SWMinimize)
		log.Printf("click outside: minimized main window")
	}
}

func isTaskbarPoint(point win.Point) bool {
	for _, className := range []string{"Shell_TrayWnd", "Shell_SecondaryTrayWnd"} {
		hwnd := win.FindWindowByClass(className)
		if hwnd == 0 {
			continue
		}
		if rect, err := win.GetWindowRect(hwnd); err == nil && rect.Contains(point) {
			return true
		}
	}
	return false
}

func (a *App) showWailsTranslate() error {
	go a.ensureBackendReady()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := a.ui.ShowTranslate(ctx); err != nil {
		return err
	}
	a.setMainWindowOpen(true)
	log.Printf("app wake ai engine after translate opened")
	return nil
}

func (a *App) openSettings() {
	a.openSettingsWindow()
}

func (a *App) showWailsSettings() error {
	go a.ensureBackendReady()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := a.ui.ShowSettings(ctx); err != nil {
		return err
	}
	a.setMainWindowOpen(true)
	// 设置弹窗会展示引擎状态徽标。若 AI 引擎正处于休眠（空闲自动回收），
	// 这里必须像翻译/OCR 一样主动拉起，否则徽标会一直停在“正在启动”的
	// 加载动画上，因为没有任何路径去唤醒引擎。
	log.Printf("app wake ai engine after settings opened")
	return nil
}

func (a *App) rejectMainWhileSettingsOpen() bool {
	if !a.settingsWindowOpen {
		return false
	}
	win.MessageBeepWarning()
	if a.settingsWindowHWND != 0 && win.IsWindow(a.settingsWindowHWND) {
		win.ForceForegroundWindow(a.settingsWindowHWND)
	}
	log.Printf("main window activation rejected while settings window is open")
	return true
}

// openSettingsWindow starts a dedicated translate-ui process whose only job is
// the settings window. Wails v2 owns one window per process, so a real
// independent native window requires a second process.
func (a *App) openSettingsWindow() {
	if a.settingsWindowOpen {
		if a.settingsWindowHWND != 0 && win.IsWindow(a.settingsWindowHWND) {
			win.ForceForegroundWindow(a.settingsWindowHWND)
			return
		}
		return
	}
	callbackURL, callbackToken, err := a.ui.CallbackCredentials()
	if err != nil {
		log.Printf("open settings window: callback unavailable: %v", err)
		a.setStatus("设置窗口启动失败")
		return
	}
	exePath, err := win.TrustedExecutable(a.resolveWailsExe(), "translate-ui.exe")
	if err != nil {
		log.Printf("open settings window: resolve executable: %v", err)
		a.setStatus("设置窗口启动失败")
		return
	}
	cmd := exec.Command(exePath, "--settings-window")
	cmd.Dir = filepath.Dir(exePath)
	env := config.EnvironmentWith(os.Environ(), "POPTRANS_BASE_DIR", a.baseDir)
	env = config.EnvironmentWith(env, "POPTRANS_UI_CALLBACK_URL", callbackURL)
	env = config.EnvironmentWith(env, "POPTRANS_UI_CALLBACK_TOKEN", callbackToken)
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
	if err := cmd.Start(); err != nil {
		log.Printf("open settings window: start: %v", err)
		a.setStatus("设置窗口启动失败")
		return
	}

	a.settingsWindowOpen = true
	a.settingsWindowCmd = cmd
	a.settingsWindowHWND = 0
	a.settingsWindowMainHWND = 0
	a.setMainWindowOpen(true)
	if err := a.applyHotkeySuspension(); err != nil {
		log.Printf("suspend hotkeys for settings window: %v", err)
	}
	go a.ensureBackendReady()
	log.Printf("settings window process started: pid=%d", cmd.Process.Pid)

	pid := cmd.Process.Pid
	go func() {
		err := cmd.Wait()
		log.Printf("settings window process exited: pid=%d err=%v", pid, err)
		if a.hwnd != 0 {
			win.PostMessage(a.hwnd, wmSettingsWindowClosed, 0, 0)
		}
	}()
	go func() {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			hwnd := win.FindWindowByTitle(config.SettingsWindowTitle)
			if hwnd != 0 && win.WindowProcessID(hwnd) == uint32(pid) {
				win.PostMessage(a.hwnd, wmSettingsWindowReady, uintptr(hwnd), uintptr(pid))
				return
			}
			time.Sleep(60 * time.Millisecond)
		}
		log.Printf("settings window did not appear: pid=%d", pid)
	}()
}

func (a *App) handleSettingsWindowReady(hwnd win.HWND, pid uint32) {
	if !a.settingsWindowOpen || hwnd == 0 || !win.IsWindow(hwnd) {
		return
	}
	if a.settingsWindowCmd == nil || a.settingsWindowCmd.Process == nil ||
		uint32(a.settingsWindowCmd.Process.Pid) != pid {
		return
	}
	a.settingsWindowHWND = hwnd

	mainHwnd := win.FindWindowByTitle(config.MainWindowTitle)
	if mainHwnd != 0 && win.IsWindowVisible(mainHwnd) && !win.IsMinimized(mainHwnd) {
		a.settingsWindowMainHWND = mainHwnd
		win.SetWindowOwner(hwnd, mainHwnd)
		// Do not call EnableWindow on the Wails host: restoring focus to a
		// disabled WebView2 window makes Wails' programmatic Focus fail and exit.
		// Mouse/keyboard guards plus suspended hotkeys enforce the modal input block.
		if err := win.InstallModalMouseGuard(mainHwnd, hwnd); err != nil {
			log.Printf("settings modal mouse guard unavailable: %v", err)
		}
	} else {
		a.settingsWindowMainHWND = 0
	}
	win.SetWindowTopMost(hwnd)
	win.ForceForegroundWindow(hwnd)
	log.Printf("settings window ready: hwnd=%d owner=%d", hwnd, mainHwnd)
}

func (a *App) finishSettingsWindowModal() {
	win.UninstallModalMouseGuard()
	if mainHwnd := a.settingsWindowMainHWND; mainHwnd != 0 && win.IsWindow(mainHwnd) {
		win.ForceForegroundWindow(mainHwnd)
	}
	settingsHwnd := a.settingsWindowHWND
	a.settingsWindowHWND = 0
	if settingsHwnd != 0 && win.IsWindow(settingsHwnd) {
		win.SetWindowNotTopMost(settingsHwnd)
		win.SetWindowOwner(settingsHwnd, 0)
	}
	a.settingsWindowMainHWND = 0
	a.settingsWindowCmd = nil
	a.settingsWindowOpen = false
	if err := a.applyHotkeySuspension(); err != nil {
		log.Printf("resume hotkeys after settings window: %v", err)
		a.pushError("", err.Error())
	}
	// If the workbench was hidden before settings opened, let the backend idle
	// policy run again. If it is still visible, keep the window-open hold.
	mainHwnd := win.FindWindowByTitle(config.MainWindowTitle)
	if mainHwnd == 0 || !win.IsWindowVisible(mainHwnd) {
		a.setMainWindowOpen(false)
	}
}

func (a *App) closeSettingsWindowForExit() {
	if !a.settingsWindowOpen && a.settingsWindowCmd == nil {
		return
	}
	if a.settingsWindowCmd != nil && a.settingsWindowCmd.Process != nil {
		_ = a.settingsWindowCmd.Process.Kill()
	}
	win.UninstallModalMouseGuard()
	a.settingsWindowHWND = 0
	a.settingsWindowMainHWND = 0
	a.settingsWindowCmd = nil
	a.settingsWindowOpen = false
}

func (a *App) reloadSettings() {
	next, err := config.Load(a.baseDir)
	if err != nil {
		log.Printf("app reload settings failed: %v", err)
		a.pushError("", err.Error())
		return
	}
	if next == a.cfg {
		return
	}
	loggingChanged := next.LoggingEnabled != a.cfg.LoggingEnabled
	portChanged := next.ServerPort != a.cfg.ServerPort
	deviceChanged := next.AccelerationDevice != a.cfg.AccelerationDevice
	threadsChanged := next.CpuThreads != a.cfg.CpuThreads
	downloadChanged := next.ModelDownloadSource != a.cfg.ModelDownloadSource ||
		next.ModelDownloadBaseURL != a.cfg.ModelDownloadBaseURL
	providerChanged := next.TranslationProvider != a.cfg.TranslationProvider ||
		next.LocalModel != a.cfg.LocalModel ||
		next.APIBaseURL != a.cfg.APIBaseURL ||
		next.APIKey != a.cfg.APIKey ||
		next.APIModel != a.cfg.APIModel
	if err := a.applySettings(next); err != nil {
		log.Printf("app apply reloaded settings failed: %v", err)
		a.pushError("", err.Error())
		return
	}
	if loggingChanged || portChanged || deviceChanged || threadsChanged || providerChanged ||
		(downloadChanged && !config.ModelInstalled(a.baseDir)) {
		go a.restartBackendForConfigChange(portChanged)
	}
}

func (a *App) applySettings(next config.Config) error {
	prev := a.cfg
	keepSuspended := a.hotkeysSuspended
	launchChanged := next.LaunchAtLogin != prev.LaunchAtLogin
	a.unregisterHotkeys()

	a.cfg = next
	if err := a.registerHotkeys(); err != nil {
		// Another application may own the requested hotkey. Preserve all other
		// updated settings while restoring the previous hotkeys.
		log.Printf("app hotkey registration failed, keeping previous hotkeys: %v", err)
		a.cfg.Hotkey = prev.Hotkey
		a.cfg.HotkeyDisplay = prev.HotkeyDisplay
		a.cfg.OcrHotkey = prev.OcrHotkey
		a.cfg.OcrHotkeyDisplay = prev.OcrHotkeyDisplay
		a.cfg.MainWindowHotkey = prev.MainWindowHotkey
		a.cfg.MainWindowHotkeyDisplay = prev.MainWindowHotkeyDisplay
		a.unregisterHotkeys()
		if restoreErr := a.registerHotkeys(); restoreErr != nil {
			log.Printf("app restore previous hotkeys failed (hotkeys unavailable): %v", restoreErr)
			a.setStatus("快捷键被占用，暂时无法注册")
		} else {
			log.Printf("app previous hotkeys restored")
		}
	}

	if err := config.Save(a.baseDir, a.cfg); err != nil {
		log.Printf("app save settings failed, restoring previous config: %v", err)
		a.restoreConfig(prev, keepSuspended)
		return err
	}

	if launchChanged {
		if err := a.syncLaunchAtLogin(); err != nil {
			log.Printf("app set launch at login failed, restoring previous config: %v", err)
			a.restoreConfig(prev, keepSuspended)
			_ = config.Save(a.baseDir, prev)
			return fmt.Errorf("设置开机启动失败: %w", err)
		}
	}

	if keepSuspended {
		a.unregisterHotkeys()
	}
	_ = applog.Configure(filepath.Join(a.baseDir, "translate.log"), a.cfg.LoggingEnabled)
	a.setBackendIdleTimeout(a.cfg.AIIdleTimeout())
	a.setStatus("设置已保存")
	return nil
}

// syncLaunchAtLogin writes or clears the HKCU Run entry so the app launches at
// login, according to the current config. The host process path (os.Executable)
// is used so the entry tracks the install location across directory moves.
func (a *App) syncLaunchAtLogin() error {
	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("get executable path: %w", err)
	}
	if err := win.SetLaunchAtLogin("PopTrans", exePath, a.cfg.LaunchAtLogin); err != nil {
		return err
	}
	if a.cfg.LaunchAtLogin {
		log.Printf("app launch at login enabled: path=%s", exePath)
	} else {
		log.Printf("app launch at login disabled/cleared")
	}
	return nil
}

func (a *App) restartBackendForConfigChange(portChanged bool) {
	a.setStatus("正在重启本地服务...")
	a.cancelBackendIdleStop()
	ctx, cancel := context.WithTimeout(context.Background(), backend.StartupReadyTimeout)
	defer cancel()

	if portChanged {
		a.supervisor.Stop()
		a.client = backend.NewClient(config.BackendURL(a.cfg.ServerPort))
		a.supervisor = backend.NewSupervisor(a.baseDir, a.client)
	}

	restart := a.supervisor.Restart
	if portChanged {
		restart = func(ctx context.Context, onStatus func(string)) error {
			return a.supervisor.EnsureRunning(ctx, onStatus)
		}
	}
	if err := restart(ctx, func(status string) {
		if status != "" {
			a.setStatus(status)
		}
	}); err != nil {
		a.setStatus("本地服务重启失败")
		a.pushError("", err.Error())
		return
	}
	a.setBackendIdleTimeout(a.cfg.AIIdleTimeout())
	a.setStatus("设置已生效")
}

func (a *App) toggleOCR() {
	next := !a.cfg.OcrEnabled
	log.Printf("app toggle ocr: %t -> %t", a.cfg.OcrEnabled, next)

	if next {
		a.cfg.OcrEnabled = true
		if !a.hotkeysSuspended {
			if err := a.registerOCRHotkey(); err != nil {
				a.cfg.OcrEnabled = false
				log.Printf("app enable ocr failed: %v", err)
				a.pushError("", err.Error())
				return
			}
		}
	} else {
		win.UnregisterHotKey(a.hwnd, hotkeyOCR)
		a.cfg.OcrEnabled = false
	}

	if err := config.Save(a.baseDir, a.cfg); err != nil {
		log.Printf("app save ocr config failed: %v", err)
		a.pushError("", err.Error())
		return
	}

	if next {
		a.setStatus("OCR 已启用")
	} else {
		a.setStatus("OCR 已禁用")
	}
}

func (a *App) withBackend(ctx context.Context, onStatus func(string), fn func(context.Context) error) error {
	a.beginBackendUse()
	defer a.endBackendUse()

	if err := a.supervisor.EnsureRunning(ctx, onStatus); err != nil {
		return err
	}
	return fn(ctx)
}

func (a *App) beginBackendUse() {
	a.backendIdleMu.Lock()
	for a.backendStopping {
		done := a.backendStopDone
		a.backendIdleMu.Unlock()
		<-done
		a.backendIdleMu.Lock()
	}
	a.backendIdleUsers++
	a.backendIdleGen++
	if a.backendIdleTimer != nil {
		a.backendIdleTimer.Stop()
		a.backendIdleTimer = nil
	}
	a.backendIdleMu.Unlock()
}

func (a *App) endBackendUse() {
	a.backendIdleMu.Lock()
	if a.backendIdleUsers > 0 {
		a.backendIdleUsers--
	}
	a.scheduleBackendIdleLocked()
	a.backendIdleMu.Unlock()
}

func (a *App) cancelBackendIdleStop() {
	a.backendIdleMu.Lock()
	defer a.backendIdleMu.Unlock()

	a.backendIdleGen++
	if a.backendIdleTimer != nil {
		a.backendIdleTimer.Stop()
		a.backendIdleTimer = nil
	}
}

func (a *App) setBackendIdleTimeout(timeout time.Duration) {
	a.backendIdleMu.Lock()
	a.backendIdleTimeout = timeout
	a.scheduleBackendIdleLocked()
	a.backendIdleMu.Unlock()
}

func (a *App) setMainWindowOpen(open bool) {
	a.backendIdleMu.Lock()
	a.mainWindowOpen = open
	if open {
		a.backendIdleGen++
		if a.backendIdleTimer != nil {
			a.backendIdleTimer.Stop()
			a.backendIdleTimer = nil
		}
		a.backendIdleMu.Unlock()
		return
	}
	a.scheduleBackendIdleLocked()
	a.backendIdleMu.Unlock()
}

func (a *App) scheduleBackendIdleLocked() {
	if a.backendIdleTimer != nil {
		a.backendIdleTimer.Stop()
		a.backendIdleTimer = nil
	}
	a.backendIdleGen++
	if a.backendIdleUsers != 0 || a.mainWindowOpen {
		return
	}
	timeout := a.backendIdleTimeout
	if timeout <= 0 {
		log.Printf("backend idle auto-stop disabled")
		return
	}
	gen := a.backendIdleGen
	a.backendIdleTimer = time.AfterFunc(timeout, func() {
		a.stopBackendForIdleTimeout(gen, timeout)
	})
	log.Printf("backend idle auto-stop scheduled in %s", timeout)
}

func (a *App) stopBackendForIdleTimeout(gen uint64, timeout time.Duration) {
	a.backendIdleMu.Lock()
	if a.backendIdleGen != gen || a.backendIdleUsers != 0 || a.mainWindowOpen || a.backendStopping {
		a.backendIdleMu.Unlock()
		log.Printf("backend idle stop skipped: state changed or backend busy")
		return
	}
	a.backendIdleTimer = nil
	a.backendStopping = true
	done := make(chan struct{})
	a.backendStopDone = done
	stopFn := a.backendStopHook
	a.backendIdleMu.Unlock()

	log.Printf("backend idle timeout reached (%s), stopping ai engine", timeout)
	if stopFn != nil {
		stopFn()
	} else if a.supervisor != nil {
		a.supervisor.Stop()
	}

	a.backendIdleMu.Lock()
	a.backendStopping = false
	a.backendStopDone = nil
	close(done)
	a.backendIdleMu.Unlock()

	if a.hwnd != 0 {
		a.setStatus("AI 引擎已休眠")
	}
}

func (a *App) showTranslation() {
	a.resultMu.Lock()
	source := a.source
	result := a.result
	elapsedMS := a.elapsedMS
	a.resultMu.Unlock()

	if err := a.showWailsResult(source, result, "", false, elapsedMS); err != nil {
		log.Printf("show translation wails popup failed: %v", err)
		a.setStatus("翻译窗口启动失败")
		return
	}
	log.Printf("show translation wails popup success")
}

func (a *App) showError() {
	a.resultMu.Lock()
	source := a.source
	errMsg := a.lastErr
	a.resultMu.Unlock()

	if err := a.showWailsResult(source, "", errMsg, false, 0); err != nil {
		log.Printf("show error wails popup failed: %v", err)
		a.setStatus("错误窗口启动失败")
		return
	}
	log.Printf("show error wails popup success")
}

func (a *App) showLoading() {
	a.resultMu.Lock()
	source := a.source
	a.resultMu.Unlock()

	if err := a.showWailsResult(source, "", "", true, 0); err != nil {
		log.Printf("show loading wails popup failed: %v", err)
		a.setStatus("加载窗口启动失败")
		return
	}
	log.Printf("show loading wails popup success")
}

func (a *App) showWailsResult(source, result, errMsg string, loading bool, elapsedMS int64) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return a.ui.ShowResult(ctx, uidaemon.ResultPayload{
		Source:    source,
		Result:    result,
		Error:     errMsg,
		Loading:   loading,
		ElapsedMS: elapsedMS,
	})
}

func (a *App) handleUIDaemonEvent(event int) {
	switch event {
	case uidaemon.EventSettingsHidden, uidaemon.EventUIExited:
		a.setMainWindowOpen(false)
		win.PostMessage(a.hwnd, wmMainWindowHidden, 0, 0)
	case uidaemon.EventConfigSaved:
		win.PostMessage(a.hwnd, wmConfigSaved, 0, 0)
	case uidaemon.EventOpenSettings:
		win.PostMessage(a.hwnd, wmOpenSettingsWindow, 0, 0)
	case uidaemon.EventMinimizeMain:
		win.PostMessage(a.hwnd, wmMinimizeMainWindow, 0, 0)
	case uidaemon.EventHotkeyPause:
		win.PostMessage(a.hwnd, wmHotkeyPause, 0, 0)
	case uidaemon.EventHotkeyResume:
		win.PostMessage(a.hwnd, wmHotkeyResume, 0, 0)
	case uidaemon.EventWakeBackend:
		go a.ensureBackendReady()
	}
}

func (a *App) resolveWailsExe() string {
	candidates := []string{
		filepath.Join(a.baseDir, "build", "bin", "translate-ui.exe"),
		filepath.Join(a.baseDir, "translate-ui.exe"),
	}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "translate-ui.exe"))
	}
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return ""
}

func mainWindowProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	if currentApp == nil {
		return win.DefWindowProc(win.HWND(hwnd), msg, wParam, lParam)
	}

	if currentApp.overlay != nil && currentApp.overlay.IsWindow(win.HWND(hwnd)) {
		if result, handled := currentApp.overlay.HandleMessage(win.HWND(hwnd), msg, wParam, lParam); handled {
			return result
		}
	}

	switch msg {
	case wmTray:
		switch uint32(lParam) {
		case win.WmLButtonDblClk:
			log.Printf("main window proc: tray double click, open translate")
			currentApp.openTranslate()
		case win.WmRButtonUp:
			log.Printf("main window proc: tray right click, show tray menu")
			currentApp.showTrayMenu()
		}
		return 0
	case win.WmCommand:
		switch uint16(wParam & 0xFFFF) {
		case menuIDTranslate:
			currentApp.openTranslate()
			return 0
		case menuIDToggleOCR:
			currentApp.toggleOCR()
			return 0
		case menuIDSettings:
			currentApp.openSettings()
			return 0
		case menuIDExit:
			currentApp.Close()
			win.DestroyWindow(win.HWND(hwnd))
			return 0
		}
	case win.WmHotkey:
		log.Printf("main window proc: hotkey event id=%d", wParam)
		if int32(wParam) == hotkeyMainWindow {
			currentApp.handleOpenShortcut()
			return 0
		}
		if currentApp.hotkeysSuspended {
			log.Printf("main window proc: hotkey ignored while settings ui is open")
			return 0
		}
		switch int32(wParam) {
		case hotkeyTranslate:
			currentApp.handleTranslate()
			return 0
		case hotkeyOCR:
			currentApp.handleOCRGo()
			return 0
		}
	case wmTranslateDone:
		log.Printf("main window proc: translate done")
		currentApp.showTranslation()
		return 0
	case wmTranslateError:
		log.Printf("main window proc: translate error")
		currentApp.showError()
		return 0
	case wmTranslateLoad:
		log.Printf("main window proc: translate loading")
		currentApp.showLoading()
		return 0
	case wmBackendStatus:
		if err := win.ModifyTrayIcon(currentApp.hwnd, trayIconID, currentApp.icon, currentApp.trayTip(), wmTray); err != nil {
			log.Printf("update tray icon: %v", err)
			return 0
		}
		log.Printf("tray icon status updated")
		return 0
	case wmConfigSaved:
		log.Printf("main window proc: config saved from ui")
		currentApp.reloadSettings()
		return 0
	case wmMainWindowHidden:
		log.Printf("main window proc: main ui hidden or exited")
		if currentApp.settingsWindowOpen {
			currentApp.closeSettingsWindowForExit()
			currentApp.finishSettingsWindowModal()
		}
		currentApp.setMainWindowOpen(false)
		return 0
	case wmOpenSettingsWindow:
		log.Printf("main window proc: open independent settings window")
		currentApp.openSettingsWindow()
		return 0
	case wmSettingsWindowReady:
		currentApp.handleSettingsWindowReady(win.HWND(wParam), uint32(lParam))
		return 0
	case wmSettingsWindowClosed:
		log.Printf("main window proc: settings window closed")
		currentApp.reloadSettings()
		currentApp.finishSettingsWindowModal()
		return 0
	case wmMinimizeMainWindow:
		if hwnd := win.FindWindowByTitle(config.MainWindowTitle); hwnd != 0 {
			if win.IsWindowVisible(hwnd) {
				win.ShowWindow(hwnd, win.SWMinimize)
				log.Printf("main window proc: main window minimized with settings window")
			}
		}
		return 0
	case wmHotkeyPause:
		log.Printf("main window proc: hotkey recording started")
		currentApp.suspendHotkeys()
		return 0
	case wmHotkeyResume:
		log.Printf("main window proc: hotkey recording finished")
		if err := currentApp.resumeHotkeys(); err != nil {
			log.Printf("resume hotkeys after recording: %v", err)
		}
		return 0
	case win.WmClose:
		log.Printf("main window proc: wm_close")
		currentApp.Close()
		win.DestroyWindow(win.HWND(hwnd))
		return 0
	case win.WmDestroy:
		log.Printf("main window proc: wm_destroy")
		win.PostQuitMessage(0)
		return 0
	}

	return win.DefWindowProc(win.HWND(hwnd), msg, wParam, lParam)
}

func previewText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "..."
}

func hasArg(name string) bool {
	for _, arg := range os.Args[1:] {
		if arg == name {
			return true
		}
	}
	return false
}
