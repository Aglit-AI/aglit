'use strict';
module.exports = String.raw`ObjC.import('Foundation');
const env = $.NSProcessInfo.processInfo.environment;
const root = ObjC.unwrap(env.objectForKey('AGLIT_DRIVE_ROOT'));
const home = ObjC.unwrap(env.objectForKey('AGLIT_DRIVE_HOME'));
const fm = $.NSFileManager.defaultManager;
const target = $.NSURL.fileURLWithPath(root);
function resolvedPath(url) {
 try {
  const resolved = $.NSURL.URLByResolvingAliasFileAtURLOptionsError(url, 768, Ref());
  return resolved && ObjC.unwrap(resolved.URLByResolvingSymlinksInPath.path);
 } catch (_) { return null; }
}
function existing(url) { return resolvedPath(url) === ObjC.unwrap(target.URLByResolvingSymlinksInPath.path); }
function install(directory) {
 const filename = directory + '/' + ObjC.unwrap(env.objectForKey('AGLIT_DRIVE_LABEL'));
 const url = $.NSURL.fileURLWithPath(filename);
 const present = fm.fileExistsAtPath(filename);
 if (present && existing(url)) return {status:'ready',shortcut:filename,action:'unchanged'};
 const migrating = present && resolvedPath(url) === root + '/folder-sync';
 if (present && !migrating) return {status:'collision'};
 const bookmark = target.bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(1024, $(), $(), Ref());
 if (!bookmark) throw Error('Cannot create Finder bookmark');
 const temporary = directory + '/.aglit-drive-' + ObjC.unwrap($.NSUUID.UUID.UUIDString) + '.alias';
 const temporaryURL = $.NSURL.fileURLWithPath(temporary);
 let created = false;
 try {
  if (!$.NSURL.writeBookmarkDataToURLOptionsError(bookmark, temporaryURL, 0, Ref())) throw Error('Cannot write Finder shortcut');
  created = true;
  if (migrating && !fm.replaceItemAtURLWithItemAtURLBackupItemNameOptionsResultingItemURLError(url, temporaryURL, $(), 0, Ref(), Ref())) throw Error('Cannot update Finder shortcut');
  if (!migrating && !fm.moveItemAtURLToURLError(temporaryURL, url, Ref())) {
   if (existing(url)) return {status:'ready',shortcut:filename,action:'unchanged'};
   throw Error('Finder shortcut name unavailable');
  }
  created = false;
  if (!existing(url)) throw Error('Finder shortcut did not resolve');
  return {status:'ready',shortcut:filename,action:migrating?'updated':'created'};
 } finally { if (created) fm.removeItemAtURLError(temporaryURL, Ref()); }
}
let result;
try { result = install(home + '/Desktop'); } catch (_) { result = {status:'unavailable'}; }
if (result.status !== 'ready') {
 const desktopStatus = result.status;
 result = install(home);
 result.desktop = desktopStatus;
}
result.kind = 'finder-alias'; result.root = root;
JSON.stringify(result);`;
