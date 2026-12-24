package smb

// build-project-smb.cjs copies this file into the vendored SMB library.
//
// macOS looks up a file by asking for a listing with that one name as the pattern, so the
// library's order of work (stat every child, then compare names) made each lookup cost a whole
// folder, and opening a folder of n files cost n folders.

import (
	"path"
	"sort"
	"strings"

	filesystem "github.com/go-filesystems/interface"
)

// entryLister is a filesystem that can compare names before it checks and stats entries.
type entryLister interface {
	ListEntries(dir string, match func(string) bool, add func(string, filesystem.Stat, filesystem.FileTimes)) error
}

// Only * and ? are wildcards in SMB. A name such as [id].tsx is an ordinary name.
var literalNames = strings.NewReplacer(`\`, `\\`, `[`, `\[`, `]`, `\]`)

func matcher(pattern string) func(string) bool {
	if pattern == "" || pattern == "*" {
		return func(string) bool { return true }
	}
	upper := literalNames.Replace(strings.ToUpper(pattern))
	return func(name string) bool {
		ok, err := path.Match(upper, strings.ToUpper(name))
		return err == nil && ok
	}
}

func listMatching(fsys filesystem.Filesystem, lister entryLister, dir, pattern string) ([]dirEntry, uint32) {
	match := matcher(pattern)
	var out []dirEntry
	if match(".") {
		self, err := fsys.Stat(dir)
		if err != nil {
			return nil, statusFor(err, statusObjectNameNotFound)
		}
		out = append(out, dirEntry{name: ".", st: self, times: timesOf(fsys, dir)})
	}
	if match("..") {
		parent := path.Dir(dir)
		st, err := fsys.Stat(parent)
		if err != nil {
			parent = dir
			if st, err = fsys.Stat(dir); err != nil {
				return nil, statusFor(err, statusObjectNameNotFound)
			}
		}
		out = append(out, dirEntry{name: "..", st: st, times: timesOf(fsys, parent)})
	}
	first := len(out)
	err := lister.ListEntries(dir, match, func(name string, st filesystem.Stat, times filesystem.FileTimes) {
		out = append(out, dirEntry{name: name, st: st, times: &times})
	})
	if err != nil {
		return nil, statusFor(err, statusObjectNameNotFound)
	}
	// Pages of one listing must keep one order.
	children := out[first:]
	sort.SliceStable(children, func(i, j int) bool {
		return strings.ToUpper(children[i].name) < strings.ToUpper(children[j].name)
	})
	return out, statusSuccess
}

// foldedName finds the entry whose name differs from want only by case.
func foldedName(lister entryLister, dir, want string) (string, bool) {
	var found string
	err := lister.ListEntries(dir, func(name string) bool { return strings.EqualFold(name, want) },
		func(name string, _ filesystem.Stat, _ filesystem.FileTimes) {
			if found == "" || name < found {
				found = name
			}
		})
	return found, err == nil && found != ""
}
