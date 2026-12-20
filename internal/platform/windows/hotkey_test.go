package windows

import "testing"

func TestParseDefaultSettingsHotkey(t *testing.T) {
	hk, err := ParseHotkey("<ctrl>+<alt>+s")
	if err != nil {
		t.Fatalf("ParseHotkey returned error: %v", err)
	}
	if hk.Modifiers != ModControl|ModAlt {
		t.Fatalf("modifiers = %d, want %d", hk.Modifiers, ModControl|ModAlt)
	}
	if hk.KeyCode != 'S' {
		t.Fatalf("key code = %d, want %d", hk.KeyCode, 'S')
	}
}
