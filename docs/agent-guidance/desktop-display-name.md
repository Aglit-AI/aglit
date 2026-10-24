# Desktop display name

The desktop runtime and thin Host use **Aglit Mini Computer** on macOS, Windows, and Linux. Mobile retains its separately configured title.

The product name, runtime app/menu/window names, Windows file metadata, NSIS shortcut and uninstall labels, Store manifest, macOS localized bundle names, Linux launcher name, and new GitHub release titles use the desktop display name. NSIS removes legacy Aglit and Aglit AI shortcuts during installation.

Keep `executableName: Aglit AI`, raw macOS bundle display keys, application IDs, profile directories, publisher names, and updater artifact filenames stable. Existing native admission, signing, installation, update, and recovery contracts depend on them. macOS localizes every shipped locale before signing while retaining its established bundle filename. The Windows Store listing name and listing artwork require their separate Partner Center update; changing package metadata does not publish those listing changes.

Merged source is not an installed release. Verify generated Windows version resources, shortcuts and uninstall labels, macOS localized names, and Linux launcher metadata in native builds before publishing. Preserve existing Pipeline progression holds.
