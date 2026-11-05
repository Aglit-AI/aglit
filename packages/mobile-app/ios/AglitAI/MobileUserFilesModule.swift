import React
import UIKit
import UniformTypeIdentifiers
import PhotosUI
import Photos
import ImageIO

@objc(MobileUserFilesModule)
final class MobileUserFilesModule: RCTEventEmitter, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
  private struct Grant: Codable { let id: String; let name: String; let bookmark: Data?; let photo: String? }
  private struct Selection { let scope: String; let resolve: RCTPromiseResolveBlock; let reject: RCTPromiseRejectBlock }
  private let io = DispatchQueue(label: "ai.aglit.selected-files")
  private var pending: Selection?
  private weak var picker: UIViewController?
  private let storageKey = "aglit.selected-files.v1"
  private let textLimit = 262144
  private let imageLimit = 20 * 1024 * 1024
  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { [] }
  private func fail(_ message: String) -> NSError { NSError(domain: "AglitSelectedFiles", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
  private func checkScope(_ scope: String) throws {
    guard scope.range(of: "^[A-Za-z0-9._-]{1,128}$", options: .regularExpression) != nil else { throw fail("Invalid computer scope") }
    if UserDefaults.standard.bool(forKey: "aglit.selected-files.deleted." + scope) { throw fail("This employee was permanently deleted") }
  }
  private func records() throws -> [String: [Grant]] {
    guard let data = UserDefaults.standard.data(forKey: storageKey) else { return [:] }
    return try JSONDecoder().decode([String: [Grant]].self, from: data)
  }
  private func add(_ grant: Grant, scope: String) throws {
    try checkScope(scope)
    var all = try records(), own = all[scope] ?? []
    guard own.count < 64 else { throw fail("Selected-file limit reached") }
    own.append(grant); all[scope] = own
    UserDefaults.standard.set(try JSONEncoder().encode(all), forKey: storageKey)
  }
  private func find(_ scope: String, _ id: String) throws -> Grant {
    try checkScope(scope)
    guard let grant = try records()[scope]?.first(where: { $0.id == id }) else { throw fail("Select this file through Files or Photos first") }
    return grant
  }
  private func photoRoot() throws -> URL {
    let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("AglitSelectedPhotos", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }
  private func withURL<T>(_ grant: Grant, _ action: (URL) throws -> T) throws -> T {
    if let photo = grant.photo {
      guard photo == (photo as NSString).lastPathComponent else { throw fail("Invalid photo grant") }
      return try action(photoRoot().appendingPathComponent(photo))
    }
    guard let bookmark = grant.bookmark else { throw fail("Invalid document grant") }
    var stale = false
    let url = try URL(resolvingBookmarkData: bookmark, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale)
    let accessing = url.startAccessingSecurityScopedResource()
    defer { if accessing { url.stopAccessingSecurityScopedResource() } }
    return try action(url)
  }
  private func text(_ url: URL) throws -> String {
    guard try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max <= textLimit else { throw fail("Text files must be at most 256 KB") }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    let data = try handle.read(upToCount: textLimit + 1) ?? Data()
    guard data.count <= textLimit, let value = String(data: data, encoding: .utf8) else { throw fail("This editor supports UTF-8 text documents") }
    return value
  }
  private func entry(_ grant: Grant) -> [String: String] { ["id": grant.id, "name": grant.name, "kind": "file"] }
  private func work(_ reject: @escaping RCTPromiseRejectBlock, _ action: @escaping () throws -> Void) {
    io.async { do { try action() } catch { reject("selected_file", error.localizedDescription, error) } }
  }
  @objc func deleteScope(_ scope: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    if pending?.scope == scope { reject("selected_file", "Finish importing files before deleting this employee", nil); return }
    work(reject) {
      guard scope.range(of: "^[A-Za-z0-9._-]{1,128}$", options: .regularExpression) != nil else { throw self.fail("Invalid computer scope") }
      UserDefaults.standard.set(true, forKey: "aglit.selected-files.deleted." + scope)
      var all = try self.records()
      for grant in all[scope] ?? [] {
        if let photo = grant.photo {
          guard photo == (photo as NSString).lastPathComponent else { throw self.fail("Invalid photo grant") }
          let file = try self.photoRoot().appendingPathComponent(photo)
          if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        }
      }
      // Remove this employee's grants, never the user's original document or Photos asset.
      all.removeValue(forKey: scope)
      UserDefaults.standard.set(try JSONEncoder().encode(all), forKey: self.storageKey)
      resolve(nil)
    }
  }
  @objc func list(_ scope: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    work(reject) { try self.checkScope(scope); resolve(try (self.records()[scope] ?? []).map(self.entry)) }
  }
  private func present(_ scope: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock, photos: Bool) {
    DispatchQueue.main.async {
      do { try self.checkScope(scope) } catch { reject("selected_file", error.localizedDescription, error); return }
      guard self.pending == nil, UIApplication.shared.applicationState == .active,
            var controller = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap({ $0.windows }).first(where: { $0.isKeyWindow })?.rootViewController else {
        reject("picker_unavailable", "Return to Aglit and close any existing picker", nil); return
      }
      while let next = controller.presentedViewController { controller = next }
      self.pending = Selection(scope: scope, resolve: resolve, reject: reject)
      if photos {
        var configuration = PHPickerConfiguration(); configuration.filter = .images; configuration.selectionLimit = 1
        let picker = PHPickerViewController(configuration: configuration); picker.delegate = self
        self.picker = picker; controller.present(picker, animated: true)
      } else {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: false)
        picker.allowsMultipleSelection = false; picker.delegate = self
        self.picker = picker; controller.present(picker, animated: true)
      }
    }
  }
  @objc func pickFiles(_ scope: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) { present(scope, resolve: resolve, reject: reject, photos: false) }
  @objc func pickPhotos(_ scope: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) { present(scope, resolve: resolve, reject: reject, photos: true) }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { let selection = pending; pending = nil; picker = nil; selection?.resolve([]) }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let selection = pending else { return }; pending = nil; picker = nil
    guard let url = urls.first else { selection.resolve([]); return }
    work(selection.reject) {
      let accessing = url.startAccessingSecurityScopedResource(); defer { if accessing { url.stopAccessingSecurityScopedResource() } }
      guard !(try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory ?? true) else { throw self.fail("Select a file") }
      let grant = Grant(id: UUID().uuidString, name: url.lastPathComponent, bookmark: try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil), photo: nil)
      try self.add(grant, scope: selection.scope); selection.resolve([self.entry(grant)])
    }
  }
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard let selection = pending else { return }; pending = nil; self.picker = nil; picker.dismiss(animated: true)
    guard let provider = results.first?.itemProvider else { selection.resolve([]); return }
    provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, error in
      guard let url else { selection.reject("photo_import", error?.localizedDescription ?? "Photo unavailable", error); return }
      // The provider's temporary URL is valid only during this callback.
      self.io.sync {
        do {
          try self.checkScope(selection.scope)
          guard try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max <= self.imageLimit else { throw self.fail("Choose a photo smaller than 20 MB") }
          guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(source) > 0,
                let imageType = CGImageSourceGetType(source) else { throw self.fail("Selected photo is unavailable") }
          let id = UUID().uuidString, ext = UTType(imageType as String)?.preferredFilenameExtension ?? "jpg"
          let filename = "\(id).\(ext)", destination = try self.photoRoot().appendingPathComponent(filename)
          try FileManager.default.copyItem(at: url, to: destination)
          do {
            let grant = Grant(id: id, name: "Photo.\(ext)", bookmark: nil, photo: filename)
            try self.add(grant, scope: selection.scope); selection.resolve([self.entry(grant)])
          } catch { try? FileManager.default.removeItem(at: destination); throw error }
        } catch { selection.reject("photo_import", error.localizedDescription, error) }
      }
    }
  }
  @objc func read(_ scope: String, id: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    work(reject) {
      let grant = try self.find(scope, id); guard grant.photo == nil else { throw self.fail("Photos are binary images, not text documents") }
      let value = try self.withURL(grant) { url -> String in
        var coordinationError: NSError?, result: Result<String, Error>?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinationError) { target in result = Result { try self.text(target) } }
        if let error = coordinationError { throw error }; guard let result else { throw self.fail("Document unavailable") }; return try result.get()
      }; resolve(value)
    }
  }
  @objc func write(_ scope: String, id: String, content: String, expectedContent: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    work(reject) {
      let grant = try self.find(scope, id); guard grant.photo == nil else { throw self.fail("Photos cannot be overwritten with text") }
      let data = Data(content.utf8); guard data.count <= self.textLimit else { throw self.fail("Text files must be at most 256 KB") }
      try self.withURL(grant) { url in
        var coordinationError: NSError?, failure: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordinationError) { target in
          do {
            let prior = try self.text(target)
            if let expectedContent, prior != expectedContent { throw self.fail("The document changed. Read it again before saving") }
            try data.write(to: target, options: .atomic)
          } catch { failure = error }
        }
        if let error = coordinationError { throw error }; if let failure { throw failure }
      }; resolve(nil)
    }
  }
  @objc func savePhoto(_ scope: String, id: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    work(reject) {
      let grant = try self.find(scope, id)
      let temporary = try self.withURL(grant) { url -> URL in
        guard try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max <= self.imageLimit,
              let source = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(source) > 0 else { throw self.fail("Choose an image smaller than 20 MB") }
        let target = try self.photoRoot().appendingPathComponent("save-\(UUID().uuidString).\(url.pathExtension)")
        try FileManager.default.copyItem(at: url, to: target); return target
      }
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
        guard status == .authorized || status == .limited else { try? FileManager.default.removeItem(at: temporary); reject("photos_permission", "Allow adding photos in iPhone Settings", nil); return }
        var identifier: String?
        PHPhotoLibrary.shared().performChanges({ identifier = PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: temporary)?.placeholderForCreatedAsset?.localIdentifier }) { success, error in
          try? FileManager.default.removeItem(at: temporary)
          if success, let identifier { resolve(["assetIdentifier": identifier]) }
          else { reject("photo_save", error?.localizedDescription ?? "Photo was not saved", error) }
        }
      }
    }
  }
  @objc func openLink(_ value: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard value.count <= 2048, let url = URL(string: value), let scheme = url.scheme?.lowercased(),
            !["file", "data", "javascript", "about", "prefs", "app-prefs"].contains(scheme),
            (!["http", "https"].contains(scheme) || url.host != nil), UIApplication.shared.applicationState == .active else { reject("app_link", "Open an explicit app or website link while Aglit is active", nil); return }
      UIApplication.shared.open(url, options: [:]) { opened in if opened { resolve(nil) } else { reject("app_link", "No installed app can open this link", nil) } }
    }
  }
  override func invalidate() {
    DispatchQueue.main.async { self.picker?.dismiss(animated: false); self.pending?.reject("picker_cancelled", "Picker closed", nil); self.pending = nil; self.picker = nil }
    super.invalidate()
  }
}
