package windows

import (
	"log"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	procEnableWindow        = modUser32.NewProc("EnableWindow")
	procMessageBeep         = modUser32.NewProc("MessageBeep")
	procIsWindow            = modUser32.NewProc("IsWindow")
	procIsWindowVisible     = modUser32.NewProc("IsWindowVisible")
	procIsIconic            = modUser32.NewProc("IsIconic")
	procSetWindowsHookExW   = modUser32.NewProc("SetWindowsHookExW")
	procCallNextHookEx      = modUser32.NewProc("CallNextHookEx")
	procUnhookWindowsHookEx = modUser32.NewProc("UnhookWindowsHookEx")
)

const (
	whMouseLL         = 14
	whKeyboardLL      = 13
	wmLButtonDown     = 0x0201
	wmRButtonDown     = 0x0204
	wmMButtonDown     = 0x0207
	wmLButtonUp       = 0x0202
	wmRButtonUp       = 0x0205
	wmMButtonUp       = 0x0208
	wmMouseWheel      = 0x020A
	wmMouseHWheel     = 0x020E
	wmKeyDown         = 0x0100
	wmKeyUp           = 0x0101
	wmSysKeyDown      = 0x0104
	wmSysKeyUp        = 0x0105
	mbIconExclamation = 0x00000030
	swpNoMove0        = 0x0002
	swpNoSize         = 0x0001
	swpShowWindow     = 0x0040
)

type mouseLLHookStruct struct {
	Pt        Point
	MouseData uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

type keyboardLLHookStruct struct {
	VkCode    uint32
	ScanCode  uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

var (
	mouseGuardMu       sync.Mutex
	mouseGuardHook     uintptr
	mouseGuardCallback uintptr
	keyboardGuardHook  uintptr
	keyboardGuardCb    uintptr
	mouseGuardMain     HWND
	mouseGuardSettings HWND
	mouseGuardLastBeep time.Time
)

func EnableWindow(hwnd HWND, enabled bool) {
	if hwnd == 0 {
		return
	}
	value := uintptr(0)
	if enabled {
		value = 1
	}
	procEnableWindow.Call(uintptr(hwnd), value)
}

func IsWindow(hwnd HWND) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := procIsWindow.Call(uintptr(hwnd))
	return ret != 0
}

func IsWindowVisible(hwnd HWND) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := procIsWindowVisible.Call(uintptr(hwnd))
	return ret != 0
}

func IsMinimized(hwnd HWND) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := procIsIconic.Call(uintptr(hwnd))
	return ret != 0
}

// WindowProcessID returns the process that owns a top-level window.
func WindowProcessID(hwnd HWND) uint32 {
	_, pid := GetWindowThreadProcessId(hwnd)
	return pid
}

// SetWindowOwner gives child a Win32 owner. Owned windows stay above their
// owner without forcing them above every unrelated application on the desktop.
func SetWindowOwner(child, owner HWND) bool {
	if child == 0 {
		return false
	}
	const gwlpHWNDParent = ^uintptr(7) // -8 sign-extended
	ret, _, _ := procSetWindowLongPtrW.Call(uintptr(child), gwlpHWNDParent, uintptr(owner))
	return ret != 0
}

// SetWindowTopMost places a window in the topmost band without changing its
// geometry. Used together with the owner relationship while settings are modal.
func SetWindowTopMost(hwnd HWND) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := procSetWindowPos.Call(
		uintptr(hwnd),
		^uintptr(0), // HWND_TOPMOST (-1)
		0,
		0,
		0,
		0,
		uintptr(swpNoMove0|swpNoSize|swpShowWindow),
	)
	return ret != 0
}

func SetWindowNotTopMost(hwnd HWND) {
	if hwnd == 0 {
		return
	}
	procSetWindowPos.Call(
		uintptr(hwnd),
		^uintptr(1), // HWND_NOTOPMOST (-2)
		0,
		0,
		0,
		0,
		uintptr(swpNoMove0|swpNoSize|swpShowWindow),
	)
}

// MessageBeepWarning plays the Windows exclamation sound for a blocked click.
func MessageBeepWarning() {
	procMessageBeep.Call(mbIconExclamation)
}

// InstallModalMouseGuard suppresses clicks aimed at the disabled main window
// while the independent settings window is open, and gives Windows audible
// feedback. It must be called from the thread that owns the message loop.
func InstallModalMouseGuard(mainHwnd, settingsHwnd HWND) error {
	mouseGuardMu.Lock()
	defer mouseGuardMu.Unlock()
	mouseGuardMain = mainHwnd
	mouseGuardSettings = settingsHwnd
	mouseGuardLastBeep = time.Time{}
	if mouseGuardHook != 0 {
		return nil
	}

	callback := syscall.NewCallback(mouseGuardProc)
	hmod, _, _ := procGetModuleHandleW.Call(0)
	hook, _, err := procSetWindowsHookExW.Call(whMouseLL, callback, hmod, 0)
	if hook == 0 {
		log.Printf("install modal mouse guard failed: %v", err)
		return err
	}
	mouseGuardHook = hook
	mouseGuardCallback = callback
	keyboardCallback := syscall.NewCallback(keyboardGuardProc)
	keyboardHook, _, keyboardErr := procSetWindowsHookExW.Call(whKeyboardLL, keyboardCallback, hmod, 0)
	if keyboardHook == 0 {
		log.Printf("install modal keyboard guard failed: %v", keyboardErr)
	} else {
		keyboardGuardHook = keyboardHook
		keyboardGuardCb = keyboardCallback
	}
	log.Printf("modal mouse guard installed: main=%d settings=%d", mainHwnd, settingsHwnd)
	return nil
}

func UninstallModalMouseGuard() {
	mouseGuardMu.Lock()
	hook := mouseGuardHook
	keyboardHook := keyboardGuardHook
	mouseGuardHook = 0
	mouseGuardCallback = 0
	keyboardGuardHook = 0
	keyboardGuardCb = 0
	mouseGuardMain = 0
	mouseGuardSettings = 0
	mouseGuardMu.Unlock()
	if hook != 0 {
		procUnhookWindowsHookEx.Call(hook)
	}
	if keyboardHook != 0 {
		procUnhookWindowsHookEx.Call(keyboardHook)
	}
	if hook != 0 || keyboardHook != 0 {
		log.Printf("modal input guards removed")
	}
}

func mouseGuardProc(nCode int, wParam, lParam uintptr) uintptr {
	if nCode < 0 || lParam == 0 {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}

	switch uint32(wParam) {
	case wmLButtonDown, wmRButtonDown, wmMButtonDown,
		wmLButtonUp, wmRButtonUp, wmMButtonUp, wmMouseWheel, wmMouseHWheel:
	default:
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}

	mouseGuardMu.Lock()
	mainHwnd := mouseGuardMain
	settingsHwnd := mouseGuardSettings
	lastBeep := mouseGuardLastBeep
	mouseGuardMu.Unlock()
	if mainHwnd == 0 || settingsHwnd == 0 {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}

	info := (*mouseLLHookStruct)(unsafe.Pointer(lParam))
	point := info.Pt
	mainRect, err := GetWindowRect(mainHwnd)
	if err != nil || !mainRect.Contains(point) {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}
	if settingsRect, err := GetWindowRect(settingsHwnd); err == nil && settingsRect.Contains(point) {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}

	if time.Since(lastBeep) > 280*time.Millisecond {
		mouseGuardMu.Lock()
		mouseGuardLastBeep = time.Now()
		mouseGuardMu.Unlock()
		MessageBeepWarning()
	}
	// Consume the event so the disabled main window cannot receive or act on it.
	return 1
}

// keyboardGuardProc blocks keyboard input aimed at the main workbench while
// the independent settings window is open. It intentionally checks the actual
// foreground HWND rather than disabling the Wails window: a disabled WebView2
// host can fail its programmatic focus call and terminate the UI process.
func keyboardGuardProc(nCode int, wParam, lParam uintptr) uintptr {
	if nCode < 0 || lParam == 0 {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}
	switch uint32(wParam) {
	case wmKeyDown, wmKeyUp, wmSysKeyDown, wmSysKeyUp:
	default:
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}

	mouseGuardMu.Lock()
	mainHwnd := mouseGuardMain
	lastBeep := mouseGuardLastBeep
	mouseGuardMu.Unlock()
	if mainHwnd == 0 {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}
	foreground, _, _ := procGetForegroundWindow.Call()
	if HWND(foreground) != mainHwnd {
		ret, _, _ := procCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
		return ret
	}
	if uint32(wParam) == wmKeyDown || uint32(wParam) == wmSysKeyDown {
		if time.Since(lastBeep) > 280*time.Millisecond {
			mouseGuardMu.Lock()
			mouseGuardLastBeep = time.Now()
			mouseGuardMu.Unlock()
			MessageBeepWarning()
		}
	}
	return 1
}
