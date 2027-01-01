'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Use the same Go bootstrap locations as the native mobile builders. Go checks
// the requested toolchain and dependencies against its module checksum database.
function buildProjectSmb(arch) {
  const goarch = { arm64: 'arm64', x64: 'amd64' }[arch];
  if (!goarch || process.platform !== 'darwin') throw Error('Expected a Mac project SMB build target');
  const desktop = path.resolve(__dirname, '..');
  const directory = path.join(desktop, '.build', 'project-smb', arch);
  fs.mkdirSync(directory, { recursive: true });
  const build = fs.mkdtempSync(path.join(directory, '.build-'));
  const tools = path.join(os.homedir(), '.aglit-ai/toolchains/go1.26.10');
  const go = [path.join(tools,'bin/go'), path.join(tools,'go/bin/go')].find(file => fs.existsSync(file)) || 'go';
  try {
    const source = path.join(desktop, 'native/project-smb');
    const env = { ...process.env, GOOS:'darwin', GOARCH:goarch, GOWORK:'off', CGO_ENABLED:'0', GOTOOLCHAIN:'go1.27.4' };
    for (const name of ['go.mod','go.sum','main_darwin.go']) {
      fs.copyFileSync(path.join(source,name),path.join(build,name));
    }
    // A canonical SMB2 WRITE pays credits for Length. The pinned server
    // includes the 48-byte fixed WRITE header in that calculation, rejecting
    // normal Windows writes exactly on a 64 KiB boundary. Keep its original
    // conservative accounting for every other request and body layout.
    execFileSync(go,['mod','vendor'],{cwd:build,env,stdio:'inherit'});
    const creditFile = path.join(build,'vendor/github.com/go-filesystems/smb/credit.go');
    const original = fs.readFileSync(creditFile,'utf8');
    const anchor = 'size := uint32(len(body))';
    if (original.split(anchor).length !== 2) throw Error('Review credit accounting in the pinned SMB dependency');
    const canonicalWrite = [
      anchor,
      'if h.command == cmdWrite && len(body) >= 48 &&',
      '    binary.LittleEndian.Uint16(body[0:]) == 49 && binary.LittleEndian.Uint16(body[2:]) == 112 &&',
      '    uint64(binary.LittleEndian.Uint32(body[4:])) == uint64(len(body)-48) {',
      '    size = uint32(len(body)-48)',
      '}',
    ].join('\n');
    fs.writeFileSync(creditFile,original.replace(anchor,canonicalWrite));
    // A lookup of one name must not check and stat every file in its folder.
    const library = path.dirname(creditFile);
    fs.copyFileSync(path.join(source,'smb/listing.go'),path.join(library,'aglit_listing.go'));
    for (const [name, start, use] of [
      ['dir.go', 'func (c *conn) listDir(of *openFile, pattern string) ([]dirEntry, uint32) {',
        'if lister, ok := of.share.fsys.(entryLister); ok { return listMatching(of.share.fsys, lister, of.path, pattern) }'],
      ['casefold.go', 'func foldedMatch(fsys filesystem.Filesystem, dir, want string) (string, bool) {',
        'if lister, ok := fsys.(entryLister); ok { return foldedName(lister, dir, want) }'],
    ]) {
      const file = path.join(library,name), text = fs.readFileSync(file,'utf8');
      if (text.split(start).length !== 2) throw Error('Review folder listing in the pinned SMB dependency');
      fs.writeFileSync(file,text.replace(start, () => start + '\n\t' + use));
    }
    // Keep CREATE and ReplaceIfExists atomic at the source across devices.
    // The pinned library otherwise calls an overwriting WriteFile after Stat
    // and drops the client's no-replace flag on FILE_RENAME_INFORMATION.
    for (const [name, anchor, replacement] of [
      // Preserve policy denials while exposing stale saves as conflicts.
      ['file.go', 'case errors.Is(err, os.ErrPermission):',
        'case isProjectWriteConflict(err):\n\t\treturn statusFileLockConflict\n\tcase errors.Is(err, os.ErrPermission):'],
      ['file.go', 'func statusFor(',
        'func isProjectWriteConflict(err error) bool { var conflict interface{ SMBWriteConflict() }; return errors.As(err, &conflict) }\n\nfunc statusFor('],
      ['file.go', '} else if err := sh.fsys.WriteFile(p, nil, 0o644); err != nil {',
        '} else if err := sh.fsys.(interface{ CreateExclusive(string, os.FileMode) error }).CreateExclusive(p, 0o644); err != nil {'],
      ['info.go', 'of.share.fsys.Rename(of.path, to)',
        'of.share.fsys.(interface{ RenameWithReplace(string,string,bool) error }).RenameWithReplace(of.path, to, in[0] != 0)'],
    ]) {
      const file = path.join(library,name), text = fs.readFileSync(file,'utf8');
      if (text.split(anchor).length !== 2) throw Error('Review write semantics in the pinned SMB dependency');
      fs.writeFileSync(file,text.replace(anchor,replacement));
    }
    // Omit compressed DWARF from the distributed helper. Its compressed
    // location tables produced a spurious email match during release scanning.
    execFileSync(go,['build','-mod=vendor','-trimpath','-ldflags=-w','-o',path.join(build,'project-smb'),'.'],{cwd:build,env,stdio:'inherit'});
    fs.renameSync(path.join(build, 'project-smb'), path.join(directory, 'project-smb'));
  } finally { fs.rmSync(build, { recursive: true, force: true }); }
}
module.exports = { buildProjectSmb };
if (require.main === module) buildProjectSmb(process.argv[2] || process.arch);
