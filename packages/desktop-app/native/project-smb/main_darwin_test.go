package main

import (
 "encoding/json"
 "errors"
 "io"
 "io/fs"
 "os"
 "path/filepath"
 "testing"
 "time"
)

// newTestProject serves dir with an ignore policy that allows every path.
func newTestProject(t *testing.T) (*project, string) {
 t.Helper()
 dir, err := filepath.EvalSymlinks(t.TempDir())
 if err != nil { t.Fatal(err) }
 root, err := os.OpenRoot(dir)
 if err != nil { t.Fatal(err) }
 t.Cleanup(func() { root.Close() })
 replies := make(chan []bool, 4096)
 for i := 0; i < cap(replies); i++ { replies <- []bool{true} }
 return &project{root: root, directory: dir, replies: replies, output: json.NewEncoder(io.Discard), seen: map[string]version{}}, dir
}

// otherWriter changes the file outside this SMB session, as the host or another teammate would.
func otherWriter(t *testing.T, path string, data string) {
 t.Helper()
 time.Sleep(20 * time.Millisecond)
 if err := os.WriteFile(path, []byte(data), 0o644); err != nil { t.Fatal(err) }
}

func TestStaleWholeFileWriteIsRefused(t *testing.T) {
 p, dir := newTestProject(t)
 file := filepath.Join(dir, "notes.txt")
 if err := os.WriteFile(file, []byte("original"), 0o644); err != nil { t.Fatal(err) }
 if _, err := p.ReadFile("notes.txt"); err != nil { t.Fatal(err) }
 otherWriter(t, file, "teammate edit")
 err := p.WriteFile("notes.txt", []byte("stale copy"), 0o644)
 if !errors.Is(err, fs.ErrPermission) { t.Fatalf("stale write error = %v, want permission error", err) }
 if got, _ := os.ReadFile(file); string(got) != "teammate edit" { t.Fatalf("teammate edit lost: file = %q", got) }
 // After reading the new version again, the session may write.
 if _, err := p.ReadFile("notes.txt"); err != nil { t.Fatal(err) }
 if err := p.WriteFile("notes.txt", []byte("merged"), 0o644); err != nil { t.Fatalf("fresh write refused: %v", err) }
 if got, _ := os.ReadFile(file); string(got) != "merged" { t.Fatalf("file = %q, want merged", got) }
}

func TestStaleHandleWriteAndTruncateAreRefused(t *testing.T) {
 p, dir := newTestProject(t)
 file := filepath.Join(dir, "code.go")
 if err := os.WriteFile(file, []byte("package a"), 0o644); err != nil { t.Fatal(err) }
 opened, err := p.OpenFile("code.go")
 if err != nil { t.Fatal(err) }
 h := opened.(*handle)
 defer h.Close()
 buf := make([]byte, 9)
 if _, err := h.ReadAt(buf, 0); err != nil && !errors.Is(err, io.EOF) { t.Fatal(err) }
 otherWriter(t, file, "package b // teammate")
 if _, err := h.WriteAt([]byte("package c"), 0); !errors.Is(err, fs.ErrPermission) { t.Fatalf("stale WriteAt error = %v, want permission error", err) }
 if err := h.Truncate(0); !errors.Is(err, fs.ErrPermission) { t.Fatalf("stale Truncate error = %v, want permission error", err) }
 if got, _ := os.ReadFile(file); string(got) != "package b // teammate" { t.Fatalf("teammate edit lost: file = %q", got) }
}

func TestOwnConsecutiveWritesAreAllowed(t *testing.T) {
 p, dir := newTestProject(t)
 file := filepath.Join(dir, "log.txt")
 if err := os.WriteFile(file, []byte(""), 0o644); err != nil { t.Fatal(err) }
 opened, err := p.OpenFile("log.txt")
 if err != nil { t.Fatal(err) }
 h := opened.(*handle)
 defer h.Close()
 if _, err := h.WriteAt([]byte("one "), 0); err != nil { t.Fatal(err) }
 if _, err := h.WriteAt([]byte("two "), 4); err != nil { t.Fatalf("second own write refused: %v", err) }
 if _, err := h.WriteAt([]byte("three"), 8); err != nil { t.Fatalf("third own write refused: %v", err) }
 if got, _ := os.ReadFile(file); string(got) != "one two three" { t.Fatalf("file = %q", got) }
}
