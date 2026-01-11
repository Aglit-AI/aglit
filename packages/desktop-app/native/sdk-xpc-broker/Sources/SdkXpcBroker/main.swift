import Foundation
import Security
import Darwin

@objc protocol SdkXpcBrokerProtocol {
  func handle(_ payload: Data, withReply reply: @escaping (Data) -> Void)
}

private struct IpcRequest: Codable {
  let method: String
  let path: String
  let body: AnyCodable?
  let params: [String: String]?
  let headers: [String: String]?
}

private struct IpcEnvelope: Codable {
  let id: String
  let request: IpcRequest
}

private struct IpcResponse: Codable {
  let id: String?
  let ok: Bool?
  let result: AnyCodable?
  let error: String?
  let type: String?
}

private struct BrokerInput: Codable {
  let request: IpcRequest
  let timeoutMs: Int?
  let callerPid: Int32?
}

private struct BrokerBootstrap: Codable {
  let endpoint: String
  let token: String
  let xpcServiceName: String?
}

private struct BrokerOutput: Codable {
  let ok: Bool
  let result: AnyCodable?
  let error: String?
}

private struct ConsentRequest: Codable {
  let teamId: String
  let bundleId: String
  let executablePath: String?
  let pid: Int32
}

private struct ConsentResponse: Codable {
  let decision: String
}

private struct TrustedAppsStore: Codable {
  let version: Int
  let apps: [TrustedAppEntry]
}

private struct TrustedAppEntry: Codable {
  let teamId: String
  let bundleId: String
  let executablePath: String?
}

private struct SigningIdentity {
  let teamId: String
  let bundleId: String
  let executablePath: String?
  let pid: Int32
}

private struct AnyCodable: Codable {
  let value: Any

  init(_ value: Any) {
    self.value = value
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let boolValue = try? container.decode(Bool.self) {
      value = boolValue
    } else if let intValue = try? container.decode(Int.self) {
      value = intValue
    } else if let doubleValue = try? container.decode(Double.self) {
      value = doubleValue
    } else if let stringValue = try? container.decode(String.self) {
      value = stringValue
    } else if let dictValue = try? container.decode([String: AnyCodable].self) {
      value = dictValue.mapValues { $0.value }
    } else if let arrayValue = try? container.decode([AnyCodable].self) {
      value = arrayValue.map { $0.value }
    } else if container.decodeNil() {
      value = NSNull()
    } else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported value")
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch value {
    case let boolValue as Bool:
      try container.encode(boolValue)
    case let intValue as Int:
      try container.encode(intValue)
    case let doubleValue as Double:
      try container.encode(doubleValue)
    case let stringValue as String:
      try container.encode(stringValue)
    case let dictValue as [String: Any]:
      try container.encode(dictValue.mapValues { AnyCodable($0) })
    case let arrayValue as [Any]:
      try container.encode(arrayValue.map { AnyCodable($0) })
    case _ as NSNull:
      try container.encodeNil()
    default:
      let context = EncodingError.Context(
        codingPath: container.codingPath,
        debugDescription: "Unsupported value"
      )
      throw EncodingError.invalidValue(value, context)
    }
  }
}

private struct LineReader {
  private var buffer = Data()
  private let fd: Int32

  init(fd: Int32) {
    self.fd = fd
  }

  mutating func readLine(timeoutMs: Int) -> String? {
    let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000.0)
    var temp = [UInt8](repeating: 0, count: 4096)

    while true {
      if let newlineIndex = buffer.firstIndex(of: 0x0A) {
        let lineData = buffer[..<newlineIndex]
        buffer = buffer[(newlineIndex + 1)...]
        return String(data: lineData, encoding: .utf8)
      }

      let remainingMs = Int(deadline.timeIntervalSinceNow * 1000.0)
      if remainingMs <= 0 {
        return nil
      }

      var pollFd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
      let pollResult = withUnsafeMutablePointer(to: &pollFd) { ptr in
        return poll(ptr, 1, Int32(remainingMs))
      }
      if pollResult <= 0 {
        continue
      }

      let readCount = read(fd, &temp, temp.count)
      if readCount <= 0 {
        return nil
      }
      buffer.append(contentsOf: temp[0..<readCount])
    }
  }
}

private func writeLine(_ fd: Int32, _ line: String) throws {
  let data = Array(line.utf8) + [0x0A]
  var offset = 0
  while offset < data.count {
    let count = data.count - offset
    let written = data.withUnsafeBytes { ptr in
      write(fd, ptr.baseAddress!.advanced(by: offset), count)
    }
    if written <= 0 {
      throw NSError(domain: "sdk-xpc-broker", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "Failed to write to socket"
      ])
    }
    offset += written
  }
}

private func connectAndSend(request: IpcRequest, timeoutMs: Int, endpoint: String, token: String) throws -> AnyCodable? {
  let socketFd = socket(AF_UNIX, SOCK_STREAM, 0)
  if socketFd < 0 {
    throw NSError(domain: "sdk-xpc-broker", code: 2, userInfo: [
      NSLocalizedDescriptionKey: "socket_open_failed"
    ])
  }

  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let endpointBytes = endpoint.utf8CString
  withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
    let bound = UnsafeMutableRawPointer(ptr).bindMemory(to: CChar.self, capacity: endpointBytes.count)
    for index in 0..<endpointBytes.count {
      bound[index] = endpointBytes[index]
    }
  }

  let addrSize = socklen_t(MemoryLayout<sockaddr_un>.size)
  let connectResult = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
      connect(socketFd, sockPtr, addrSize)
    }
  }

  if connectResult != 0 {
    close(socketFd)
    throw NSError(domain: "sdk-xpc-broker", code: 3, userInfo: [
      NSLocalizedDescriptionKey: "socket_connect_failed"
    ])
  }

  var reader = LineReader(fd: socketFd)

  let handshake = ["type": "handshake", "token": token]
  let handshakeData = try JSONSerialization.data(withJSONObject: handshake, options: [])
  if let line = String(data: handshakeData, encoding: .utf8) {
    try writeLine(socketFd, line)
  }

  guard let handshakeLine = reader.readLine(timeoutMs: timeoutMs),
        let handshakeBytes = handshakeLine.data(using: .utf8),
        let handshakeResponse = try? JSONDecoder().decode(IpcResponse.self, from: handshakeBytes),
        handshakeResponse.ok == true else {
    close(socketFd)
    throw NSError(domain: "sdk-xpc-broker", code: 4, userInfo: [
      NSLocalizedDescriptionKey: "handshake_failed"
    ])
  }

  let requestId = UUID().uuidString
  let envelope = IpcEnvelope(id: requestId, request: request)
  let encoded = try JSONEncoder().encode(envelope)
  if let line = String(data: encoded, encoding: .utf8) {
    try writeLine(socketFd, line)
  }

  while let line = reader.readLine(timeoutMs: timeoutMs) {
    guard let data = line.data(using: .utf8),
          let response = try? JSONDecoder().decode(IpcResponse.self, from: data) else {
      continue
    }
    if response.id == requestId {
      close(socketFd)
      if response.ok == true {
        return response.result
      }
      throw NSError(domain: "sdk-xpc-broker", code: 5, userInfo: [
        NSLocalizedDescriptionKey: response.error ?? "ipc_error"
      ])
    }
  }

  close(socketFd)
  throw NSError(domain: "sdk-xpc-broker", code: 6, userInfo: [
    NSLocalizedDescriptionKey: "ipc_timeout"
  ])
}

private func logError(_ message: String) {
  if let data = (message + "\n").data(using: .utf8) {
    FileHandle.standardError.write(data)
  }
}

private func resolveTrustedAppsPath() -> String? {
  if let override = ProcessInfo.processInfo.environment["AGLIT_SDK_TRUSTED_APPS_PATH"], !override.isEmpty {
    return NSString(string: override).expandingTildeInPath
  }
  return nil
}

private func loadTrustedApps() -> [TrustedAppEntry] {
  guard let path = resolveTrustedAppsPath() else {
    return []
  }
  guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)) else {
    return []
  }
  guard let store = try? JSONDecoder().decode(TrustedAppsStore.self, from: data) else {
    return []
  }
  return store.apps
}

private func isTrusted(teamId: String, bundleId: String, executablePath: String?) -> Bool {
  let normalizedPath = executablePath.map { normalizePath($0) }
  return loadTrustedApps().contains(where: { entry in
    if let entryPath = entry.executablePath, let normalized = normalizedPath {
      if normalizePath(entryPath) == normalized {
        return true
      }
    }
    if !entry.teamId.isEmpty && !entry.bundleId.isEmpty {
      return entry.teamId == teamId && entry.bundleId == bundleId
    }
    return false
  })
}

private func requestConsent(_ request: ConsentRequest) -> String? {
  guard let socketPath = ProcessInfo.processInfo.environment["AGLIT_SDK_CONSENT_SOCKET"],
        !socketPath.isEmpty else {
    return nil
  }

  let socketFd = socket(AF_UNIX, SOCK_STREAM, 0)
  if socketFd < 0 {
    return nil
  }

  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let endpointBytes = socketPath.utf8CString
  withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
    let bound = UnsafeMutableRawPointer(ptr).bindMemory(to: CChar.self, capacity: endpointBytes.count)
    for index in 0..<endpointBytes.count {
      bound[index] = endpointBytes[index]
    }
  }

  let addrSize = socklen_t(MemoryLayout<sockaddr_un>.size)
  let connectResult = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
      connect(socketFd, sockPtr, addrSize)
    }
  }
  if connectResult != 0 {
    close(socketFd)
    return nil
  }

  do {
    let payload = try JSONEncoder().encode(request)
    if let line = String(data: payload, encoding: .utf8) {
      try writeLine(socketFd, line)
    }
  } catch {
    close(socketFd)
    return nil
  }

  var reader = LineReader(fd: socketFd)
  guard let responseLine = reader.readLine(timeoutMs: 60_000),
        let responseData = responseLine.data(using: .utf8),
        let response = try? JSONDecoder().decode(ConsentResponse.self, from: responseData) else {
    close(socketFd)
    return nil
  }

  close(socketFd)
  return response.decision
}

private func resolveExecutablePath(pid: Int32) -> String? {
  var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
  let result = proc_pidpath(pid, &buffer, UInt32(buffer.count))
  if result <= 0 {
    return nil
  }
  return String(cString: buffer)
}

private func normalizePath(_ path: String) -> String {
  return NSString(string: path).resolvingSymlinksInPath
}

private func resolveSigningIdentity(pid: Int32) -> SigningIdentity? {
  var codeRef: SecCode?
  let attributes: [CFString: Any] = [kSecGuestAttributePid: pid]
  let status = SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, SecCSFlags(), &codeRef)
  guard status == errSecSuccess, let code = codeRef else {
    if let path = resolveExecutablePath(pid: pid) {
      return SigningIdentity(teamId: "", bundleId: "", executablePath: path, pid: pid)
    }
    return nil
  }

  var staticCode: SecStaticCode?
  let staticStatus = SecCodeCopyStaticCode(code, SecCSFlags(), &staticCode)
  guard staticStatus == errSecSuccess, let resolvedCode = staticCode else {
    if let path = resolveExecutablePath(pid: pid) {
      return SigningIdentity(teamId: "", bundleId: "", executablePath: path, pid: pid)
    }
    return nil
  }

  var signingInfo: CFDictionary?
  let infoStatus = SecCodeCopySigningInformation(resolvedCode, SecCSFlags(), &signingInfo)
  let info: [CFString: Any]? = (infoStatus == errSecSuccess) ? (signingInfo as? [CFString: Any]) : nil
  let teamId = info?[kSecCodeInfoTeamIdentifier] as? String ?? ""
  let identifier = info?[kSecCodeInfoIdentifier] as? String ?? ""
  let executableUrl = info?[kSecCodeInfoMainExecutable] as? URL
  let executablePath = executableUrl?.path ?? resolveExecutablePath(pid: pid)
  return SigningIdentity(teamId: teamId, bundleId: identifier, executablePath: executablePath, pid: pid)
}

private func resolveConsentIdentity(startPid: Int32) -> SigningIdentity? {
  var currentPid = startPid
  var fallback: SigningIdentity?
  for _ in 0..<6 {
    if let identity = resolveSigningIdentity(pid: currentPid) {
      if !identity.teamId.isEmpty || !identity.bundleId.isEmpty {
        return identity
      }
      if fallback == nil && identity.executablePath != nil {
        fallback = identity
      }
    }
    if currentPid <= 1 {
      break
    }
    guard let nextPid = parentPid(of: currentPid) else {
      break
    }
    currentPid = nextPid
  }

  return fallback
}

private func displayBundleId(for identity: SigningIdentity?) -> String {
  guard let identity = identity else {
    return "unknown"
  }
  if !identity.bundleId.isEmpty {
    return identity.bundleId
  }
  if let executablePath = identity.executablePath {
    return URL(fileURLWithPath: executablePath).lastPathComponent
  }
  return "unknown"
}

private func parentPid(of pid: Int32) -> Int32? {
  var info = proc_bsdinfo()
  let size = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
  if size <= 0 {
    return nil
  }
  return Int32(info.pbi_ppid)
}

private func isProcessAllowed(pid: Int32, allowedTeam: String, allowedIds: Set<String>) -> Bool {
  var codeRef: SecCode?
  let attributes: [CFString: Any] = [kSecGuestAttributePid: pid]
  let status = SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, SecCSFlags(), &codeRef)
  guard status == errSecSuccess, let code = codeRef else {
    return false
  }

  var staticCode: SecStaticCode?
  let staticStatus = SecCodeCopyStaticCode(code, SecCSFlags(), &staticCode)
  guard staticStatus == errSecSuccess, let resolvedCode = staticCode else {
    return false
  }

  var signingInfo: CFDictionary?
  let infoStatus = SecCodeCopySigningInformation(resolvedCode, SecCSFlags(), &signingInfo)
  guard infoStatus == errSecSuccess, let info = signingInfo as? [CFString: Any] else {
    return false
  }

  let teamId = info[kSecCodeInfoTeamIdentifier] as? String ?? ""
  let identifier = info[kSecCodeInfoIdentifier] as? String ?? ""
  if teamId.isEmpty || identifier.isEmpty {
    return false
  }

  return teamId == allowedTeam && allowedIds.contains(identifier)
}

private func isParentChainAllowed(startPid: Int32) -> Bool {
  let env = ProcessInfo.processInfo.environment
  let allowedTeam = env["AGLIT_SDK_ALLOWED_TEAM_ID"] ?? "8DVJD3J343"
  let allowedIdsRaw = env["AGLIT_SDK_ALLOWED_PARENT_IDS"] ?? "ai.aglit.desktop"
  let allowedIds = Set(allowedIdsRaw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
  let allowedPathsRaw = env["AGLIT_SDK_ALLOWED_PARENT_PATHS"] ?? ""
  let allowedPaths = allowedPathsRaw
    .split(separator: ",")
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .map { normalizePath($0) }

  var currentPid = startPid
  for _ in 0..<6 {
    if let executablePath = resolveExecutablePath(pid: currentPid) {
      let normalized = normalizePath(executablePath)
      if allowedPaths.contains(where: { normalized == $0 }) {
        logError("[sdk-xpc-broker] Allowed parent chain path \(normalized).")
        return true
      }
    }
    if isProcessAllowed(pid: currentPid, allowedTeam: allowedTeam, allowedIds: allowedIds) {
      logError("[sdk-xpc-broker] Allowed parent chain pid \(currentPid).")
      return true
    }
    if currentPid <= 1 {
      break
    }
    guard let nextPid = parentPid(of: currentPid) else {
      break
    }
    currentPid = nextPid
  }

  return false
}

private func isCallerAllowed(startPid: Int32) -> Bool {
  let env = ProcessInfo.processInfo.environment
  if env["AGLIT_SDK_ALLOW_UNSIGNED_CLIENT"] == "1" {
    logError("[sdk-xpc-broker] Allowing unsigned client via env override.")
    return true
  }

  let allowedTeam = env["AGLIT_SDK_ALLOWED_TEAM_ID"] ?? "8DVJD3J343"
  if isParentChainAllowed(startPid: startPid) {
    return true
  }

  let consentIdentity = resolveConsentIdentity(startPid: startPid)
  if let identity = consentIdentity, !identity.teamId.isEmpty, identity.teamId == allowedTeam {
    logError("[sdk-xpc-broker] Allowed caller for team \(identity.teamId).")
    return true
  }

  if isTrusted(
    teamId: consentIdentity?.teamId ?? "",
    bundleId: consentIdentity?.bundleId ?? "",
    executablePath: consentIdentity?.executablePath
  ) {
    logError("[sdk-xpc-broker] Allowed trusted caller \(displayBundleId(for: consentIdentity)).")
    return true
  }

  let requestTeamId =
    consentIdentity?.teamId.isEmpty == false ? consentIdentity!.teamId : "unsigned"
  let requestBundleId = displayBundleId(for: consentIdentity)
  let requestExecutable = consentIdentity?.executablePath

  let decision = requestConsent(
    ConsentRequest(
      teamId: requestTeamId,
      bundleId: requestBundleId,
      executablePath: requestExecutable,
      pid: consentIdentity?.pid ?? startPid
    )
  )
  logError("[sdk-xpc-broker] Consent decision for \(requestBundleId): \(decision ?? "none")")
  return decision == "allow_once" || decision == "allow_always"
}

final class BrokerService: NSObject, SdkXpcBrokerProtocol {
  private let endpoint: String
  private let token: String
  private let retryableErrors: Set<String> = [
    "socket_connect_failed",
    "handshake_failed",
    "ipc_timeout",
  ]
  private let maxAttempts = 5

  init(endpoint: String, token: String) {
    self.endpoint = endpoint
    self.token = token
  }

  private func waitForSocketIfNeeded() {
    if FileManager.default.fileExists(atPath: endpoint) {
      return
    }
    let deadline = Date().addingTimeInterval(3.0)
    while Date() < deadline {
      usleep(200_000)
      if FileManager.default.fileExists(atPath: endpoint) {
        break
      }
    }
  }

  func handle(_ payload: Data, withReply reply: @escaping (Data) -> Void) {
    logError("[sdk-xpc-broker] handle() request received.")
    guard let input = try? JSONDecoder().decode(BrokerInput.self, from: payload) else {
      let output = BrokerOutput(ok: false, result: nil, error: "invalid_input")
      let data = (try? JSONEncoder().encode(output)) ?? Data()
      reply(data)
      return
    }

    let callerPid = input.callerPid ?? -1
    if callerPid <= 0 || !isCallerAllowed(startPid: callerPid) {
      let output = BrokerOutput(ok: false, result: nil, error: "unauthorized")
      let data = (try? JSONEncoder().encode(output)) ?? Data()
      reply(data)
      return
    }

    let timeoutMs = input.timeoutMs ?? 30_000
    var lastError: NSError? = nil

    for attempt in 1...maxAttempts {
      do {
        waitForSocketIfNeeded()
        logError("[sdk-xpc-broker] Forwarding request to local SDK socket (attempt \(attempt)/\(maxAttempts)).")
        let result = try connectAndSend(request: input.request, timeoutMs: timeoutMs, endpoint: endpoint, token: token)
        let output = BrokerOutput(ok: true, result: result, error: nil)
        let data = try JSONEncoder().encode(output)
        logError("[sdk-xpc-broker] Request completed successfully.")
        reply(data)
        return
      } catch {
        let nsError = error as NSError
        lastError = nsError
        let message = nsError.localizedDescription
        logError("[sdk-xpc-broker] Request failed: \(message)")
        if attempt < maxAttempts && retryableErrors.contains(message) {
          let backoffMs = 500 * attempt
          usleep(useconds_t(backoffMs * 1000))
          continue
        }
        break
      }
    }

    let errorMessage = lastError?.localizedDescription ?? "unknown_error"
    let output = BrokerOutput(ok: false, result: nil, error: errorMessage)
    let data = (try? JSONEncoder().encode(output)) ?? Data()
    reply(data)
  }
}

final class BrokerDelegate: NSObject, NSXPCListenerDelegate {
  private let service: BrokerService

  init(service: BrokerService) {
    self.service = service
  }

  func listener(_ listener: NSXPCListener, shouldAcceptNewConnection newConnection: NSXPCConnection) -> Bool {
    logError("[sdk-xpc-broker] Incoming connection from pid \(newConnection.processIdentifier).")
    let interface = NSXPCInterface(with: SdkXpcBrokerProtocol.self)
    newConnection.exportedInterface = interface
    newConnection.exportedObject = service
    newConnection.resume()
    logError("[sdk-xpc-broker] Connection accepted for pid \(newConnection.processIdentifier).")
    return true
  }
}

private func main() {
  let env = ProcessInfo.processInfo.environment
  var bootstrap: BrokerBootstrap?
  if let endpoint = env["AGLIT_SDK_SOCKET_ENDPOINT"], !endpoint.isEmpty,
     let token = env["AGLIT_SDK_SOCKET_TOKEN"], !token.isEmpty {
    bootstrap = BrokerBootstrap(endpoint: endpoint, token: token, xpcServiceName: env["AGLIT_SDK_XPC_SERVICE_NAME"])
  } else {
    let stdinData = FileHandle.standardInput.readDataToEndOfFile()
    if let parsed = try? JSONDecoder().decode(BrokerBootstrap.self, from: stdinData) {
      bootstrap = parsed
    }
  }

  guard let resolvedBootstrap = bootstrap else {
    logError("[sdk-xpc-broker] Missing bootstrap; exiting.")
    exit(1)
  }

  let service = BrokerService(endpoint: resolvedBootstrap.endpoint, token: resolvedBootstrap.token)
  let serviceName = resolvedBootstrap.xpcServiceName ??
    env["AGLIT_SDK_XPC_SERVICE_NAME"] ??
    "ai.aglit.sdk.broker"
  let listener = NSXPCListener(machServiceName: serviceName)
  logError("[sdk-xpc-broker] Listening on mach service \(serviceName)")
  let delegate = BrokerDelegate(service: service)
  listener.delegate = delegate

  listener.resume()
  RunLoop.main.run()
}

main()
