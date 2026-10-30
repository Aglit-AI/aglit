#!/usr/bin/env python3
"""Inspect an actual unsigned Store upload against the admitted native Host."""
import hashlib, json, os, pathlib, re, stat, sys, zipfile
import xml.etree.ElementTree as ET
from urllib.parse import unquote
def need(value, message):
    if not value:
        raise ValueError(message)
def digest(stream):
    value = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        value.update(block)
    return value.hexdigest()
def main():
    need(sys.platform == "win32" and len(sys.argv) == 4, "Native Windows Store inspection required")
    archive, native, expected_path = map(pathlib.Path, sys.argv[1:])
    expected = json.loads(expected_path.read_text(encoding="utf-8"))
    need(set(expected) == {"identityName", "publisher", "publisherDisplayName", "displayName", "applicationId", "version"}, "Closed expected Store identity required")
    original = {}
    for directory, dirs, names in os.walk(native, followlinks=False):
        for name in dirs + names:
            file = pathlib.Path(directory, name)
            need(not file.is_symlink() and not (file.stat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT), "Native Store payload links denied")
        for name in names:
            file = pathlib.Path(directory, name)
            need(file.is_file() and file.stat().st_nlink == 1, "Regular independent native Store files required")
            key = file.relative_to(native).as_posix()
            with file.open("rb") as stream:
                original[key] = (file.stat().st_size, digest(stream))
    need(original and "Aglit AI.exe" in original and "resources/app.asar" in original, "Actual thin Host payload required")
    pins = json.loads((pathlib.Path(__file__).resolve().parents[2] / "host-setup-shared/src/contracts/customer-windows-codex-release.json").read_text(encoding="utf-8"))
    need(original.get("resources/customer-windows-codex.msix") == (pins["bytes"], pins["sha256"]), "Exact bundled official Windows Codex installer required")
    seen, payload, total = set(), {}, 0
    with zipfile.ZipFile(archive) as package:
        entries = package.infolist()
        need(len(entries) < 20000, "Bounded Store inventory required")
        for item in entries:
            # AppX ZIP entries use OPC URI names (for example Aglit%20AI.exe).
            # Decode once before matching native names; reject aliases below.
            need(not re.search(r"%(?![0-9A-Fa-f]{2})|%(?:2[fF]|5[cC])", item.filename), "Canonical Store URI required")
            name = unquote(item.filename, encoding="utf-8", errors="strict")
            need(name and not name.endswith("/") and "\\" not in name and ":" not in name and not name.startswith("/") and all(part not in ("", ".", "..") for part in name.split("/")) and name.casefold() not in seen, "Canonical unique Store file required")
            need(not item.flag_bits & 1 and item.file_size <= 2 * 1024**3 and stat.S_IFMT(item.external_attr >> 16) != stat.S_IFLNK, "Regular bounded Store entry required")
            seen.add(name.casefold())
            total += item.file_size
            need(total <= 8 * 1024**3, "Bounded Store package required")
            if name.startswith("app/"):
                with package.open(item) as stream:
                    payload[name[4:]] = (item.file_size, digest(stream))
        need(payload == original, "Store payload differs from the admitted native Host")
        extras = {item.filename for item in entries if not item.filename.startswith("app/")}
        icon_variants = {f"assets/Square44x44Logo.targetsize-{size}{form}.png"
                         for size in (16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256)
                         for form in ("", "_altform-unplated", "_altform-lightunplated")}
        need(extras == {"AppxManifest.xml", "AppxBlockMap.xml", "[Content_Types].xml", "resources.pri", "assets/StoreLogo.png", "assets/Square150x150Logo.png", "assets/Square44x44Logo.png", "assets/Wide310x150Logo.png"} | icon_variants, "Exact unsigned Store package resources required")
        raw = package.read("AppxManifest.xml")
        need(len(raw) < 65536 and b"<!DOCTYPE" not in raw and b"<!ENTITY" not in raw, "Plain Store manifest required")
        document = ET.fromstring(raw)
        ns = {"p": "http://schemas.microsoft.com/appx/manifest/foundation/windows10", "uap": "http://schemas.microsoft.com/appx/manifest/uap/windows10", "rescap": "http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities", "uap10": "http://schemas.microsoft.com/appx/manifest/uap/windows10/10"}
        identity = document.find("p:Identity", ns)
        need(identity is not None and identity.attrib == {"Name": expected["identityName"], "ProcessorArchitecture": "x64", "Publisher": expected["publisher"], "Version": expected["version"] + ".0"}, "Exact Store package identity required")
        properties = document.find("p:Properties", ns)
        need(properties.find("p:DisplayName", ns).text == expected["displayName"] and properties.find("p:PublisherDisplayName", ns).text == expected["publisherDisplayName"], "Aglit Store branding required")
        applications = document.findall("p:Applications/p:Application", ns)
        need(len(applications) == 2 and applications[0].attrib == {"Id": expected["applicationId"], "Executable": r"app\Aglit AI.exe", "EntryPoint": "Windows.FullTrustApplication"}, "Exact full-trust Host entry required")
        host_visual = applications[0].find("uap:VisualElements", ns)
        need(host_visual is not None and host_visual.get("BackgroundColor") == "transparent", "Transparent Host icon background required")
        billing = applications[1]
        need(billing.attrib == {"Id": "StoreBilling", "Executable": r"app\resources\store-billing\AglitStoreBilling.exe", "EntryPoint": "Windows.FullTrustApplication"}, "Exact normal-user Store billing application required")
        visual = billing.find("uap:VisualElements", ns)
        need(visual is not None and visual.get("AppListEntry") is None and visual.get("BackgroundColor") == "transparent", "Listed native billing application required")
        need("resources/store-billing/AglitStoreBilling.exe" in original, "Actual native Store billing executable required")
        import ctypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.LoadLibraryExW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint32]
        kernel.LoadLibraryExW.restype = ctypes.c_void_p
        kernel.FindResourceW.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        kernel.FindResourceW.restype = ctypes.c_void_p
        kernel.SizeofResource.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        kernel.LoadResource.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        kernel.LoadResource.restype = ctypes.c_void_p
        kernel.LockResource.argtypes = [ctypes.c_void_p]
        kernel.LockResource.restype = ctypes.c_void_p
        kernel.FreeLibrary.argtypes = [ctypes.c_void_p]
        for executable in ("Aglit AI.exe", "resources/store-billing/AglitStoreBilling.exe"):
            module = kernel.LoadLibraryExW(str(native / executable), None, 2)
            need(module, "Actual native PE resource required")
            try:
                resource = kernel.FindResourceW(module, 1, 24)
                need(resource, "Native execution manifest required")
                size = kernel.SizeofResource(module, resource)
                need(0 < size < 65536, "Bounded native execution manifest required")
                pe_manifest = ET.fromstring(ctypes.string_at(kernel.LockResource(kernel.LoadResource(module, resource)), size))
                level = pe_manifest.find(".//{urn:schemas-microsoft-com:asm.v3}requestedExecutionLevel")
                need(level is not None and level.get("level") == "asInvoker" and level.get("uiAccess") == "false", "Native Host and billing must not request elevation")
            finally:
                kernel.FreeLibrary(module)
        capabilities = document.find("p:Capabilities", ns)
        need(capabilities is not None and len(capabilities) == 1 and [(node.tag, node.get("Name")) for node in capabilities] == [("{"+ns["rescap"]+"}Capability", "runFullTrust")], "Closed standard-user Host capability required")
        family = document.find("p:Dependencies/p:TargetDeviceFamily", ns)
        need(family is not None and family.get("Name") == "Windows.Desktop" and family.get("MinVersion") == "10.0.22000.0", "Windows 11 desktop package required")
    print(json.dumps({"kind": "aglit-native-windows-store-byte-inspection-v1", "payloadFiles": len(payload), "payloadBytes": sum(row[0] for row in payload.values()), "storeSigned": False, "installed": False}))
if __name__ == "__main__":
    main()
