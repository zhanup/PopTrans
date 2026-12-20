package translationhistory

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

const (
	FileName   = "history.json"
	MaxEntries = 200
	lockName   = "history.lock"
)

// Entry is one successful translation shown in the history dialog.
type Entry struct {
	ID             string `json:"id"`
	CreatedAt      string `json:"created_at"`
	Source         string `json:"source"`
	Result         string `json:"result"`
	Provider       string `json:"provider"`
	TargetLanguage string `json:"target_language"`
	Mode           string `json:"mode,omitempty"`
}

func historyPath(baseDir string) string {
	return filepath.Join(baseDir, FileName)
}

func loadUnlocked(baseDir string) ([]Entry, error) {
	data, err := os.ReadFile(historyPath(baseDir))
	if errors.Is(err, os.ErrNotExist) {
		return []Entry{}, nil
	}
	if err != nil {
		return nil, err
	}
	var entries []Entry
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	if entries == nil {
		entries = []Entry{}
	}
	return entries, nil
}

func writeUnlocked(baseDir string, entries []Entry) error {
	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return err
	}
	tmp := historyPath(baseDir) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, historyPath(baseDir))
}

// List returns history newest first.
func List(baseDir string) ([]Entry, error) {
	return loadUnlocked(baseDir)
}

func newID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err == nil {
		return hex.EncodeToString(buf)
	}
	return stringsFromTime(time.Now())
}

func stringsFromTime(t time.Time) string {
	return t.UTC().Format("20060102150405.000000000")
}

func withLock(baseDir string, fn func() error) error {
	lockPath := filepath.Join(baseDir, lockName)
	deadline := time.Now().Add(3 * time.Second)
	for {
		f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			_ = f.Close()
			break
		}
		if !errors.Is(err, os.ErrExist) {
			return err
		}
		if info, statErr := os.Stat(lockPath); statErr == nil && time.Since(info.ModTime()) > 5*time.Second {
			_ = os.Remove(lockPath)
			continue
		}
		if time.Now().After(deadline) {
			return errors.New("翻译历史正在被其他进程使用")
		}
		time.Sleep(20 * time.Millisecond)
	}
	defer os.Remove(lockPath)
	return fn()
}

// Add prepends one successful translation and caps the history size.
func Add(baseDir string, entry Entry) (Entry, error) {
	if entry.ID == "" {
		entry.ID = newID()
	}
	if entry.CreatedAt == "" {
		entry.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if entry.Provider == "" {
		entry.Provider = "local"
	}
	err := withLock(baseDir, func() error {
		entries, err := loadUnlocked(baseDir)
		if err != nil {
			return err
		}
		entries = append([]Entry{entry}, entries...)
		if len(entries) > MaxEntries {
			entries = entries[:MaxEntries]
		}
		return writeUnlocked(baseDir, entries)
	})
	if err != nil {
		return Entry{}, err
	}
	return entry, nil
}

func Delete(baseDir, id string) error {
	return withLock(baseDir, func() error {
		entries, err := loadUnlocked(baseDir)
		if err != nil {
			return err
		}
		next := make([]Entry, 0, len(entries))
		for _, entry := range entries {
			if entry.ID != id {
				next = append(next, entry)
			}
		}
		return writeUnlocked(baseDir, next)
	})
}

func Clear(baseDir string) error {
	return withLock(baseDir, func() error {
		return writeUnlocked(baseDir, []Entry{})
	})
}
