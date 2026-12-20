package translationhistory

import "testing"

func TestAddListDeleteAndClear(t *testing.T) {
	dir := t.TempDir()
	first, err := Add(dir, Entry{Source: "Hello", Result: "你好"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := Add(dir, Entry{Source: "Bye", Result: "再见", Provider: "api"})
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == "" || second.ID == "" || first.ID == second.ID {
		t.Fatalf("invalid ids: %q %q", first.ID, second.ID)
	}
	entries, err := List(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 || entries[0].ID != second.ID || entries[1].ID != first.ID {
		t.Fatalf("unexpected order: %+v", entries)
	}
	if err := Delete(dir, second.ID); err != nil {
		t.Fatal(err)
	}
	entries, _ = List(dir)
	if len(entries) != 1 || entries[0].ID != first.ID {
		t.Fatalf("delete failed: %+v", entries)
	}
	if err := Clear(dir); err != nil {
		t.Fatal(err)
	}
	entries, _ = List(dir)
	if len(entries) != 0 {
		t.Fatalf("clear failed: %+v", entries)
	}
}

func TestAddCapsHistoryAtMaxEntries(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < MaxEntries+3; i++ {
		if _, err := Add(dir, Entry{Source: "s", Result: "r"}); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := List(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != MaxEntries {
		t.Fatalf("history len = %d, want %d", len(entries), MaxEntries)
	}
}
