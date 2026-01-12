import Foundation
import Security
import Darwin

@objc protocol SdkXpcBrokerProtocol {
  func handle(_ payload: Data, withReply reply: @escaping (Data) -> Void)
}

private struct IpcConfig: Codable {
  let version: Int
  let transport: String
  let endpoint: String?
  let token: String?
  let helperPath: String?
  let xpcEndpointPath: String?
  let xpcServiceName: String?
}

private struct IpcRequest: Codable {
  let method: String
  let path: String
  let body: AnyCodable?
  let params: [String: String]?
  let headers: [String: String]?
}

private struct HelperInput: Codable {
  let configPath: String?
  let timeoutMs: Int?
  let request: IpcRequest
}

private struct BrokerInput: Codable {
  let request: IpcRequest
  let timeoutMs: Int?
  let callerPid: Int32?
}

private struct BrokerOutput: Codable {
  let ok: Bool
  let result: AnyCodable?
  let error: String?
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
      let mapped = dictValue.mapValues { AnyCodable($0) }
      try container.encode(mapped)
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

private func resolveUserDataPath() -> String {
  if let override = ProcessInfo.processInfo.environment["AGLIT_USER_DATA_PATH"], !override.isEmpty {
    if override.hasPrefix("~/") {
      return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(String(override.dropFirst(2))).path
    }
    if override.hasPrefix("~") {
      return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(String(override.dropFirst(1))).path
    }
    return override
  }
  return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aglit-ai").path
}

private func resolveConfigPath(_ override: String?) -> String {
  if let override = override, !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return NSString(string: override.trimmingCharacters(in: .whitespacesAndNewlines)).expandingTildeInPath
  }
  let ipcDir = ProcessInfo.processInfo.environment["AGLIT_SDK_IPC_DIR"]?.trimmingCharacters(in: .whitespacesAndNewlines)
  let baseDir = (ipcDir?.isEmpty == false) ? ipcDir! : (resolveUserDataPath() as NSString).appendingPathComponent("ipc")
  return (baseDir as NSString).appendingPathComponent("sdk-ipc.json")
}

private func resolveXpcServiceName(_ override: String?, config: IpcConfig?) -> String {
  if let override = override, !override.isEmpty {
    return override
  }
  if let configName = config?.xpcServiceName, !configName.isEmpty {
    return configName
  }
  return ProcessInfo.processInfo.environment["AGLIT_SDK_XPC_SERVICE_NAME"] ?? "ai.aglit.sdk.broker"
}

private func loadConfig(_ configPath: String) throws -> IpcConfig {
  let resolved = resolveConfigPath(configPath)
  let data = try Data(contentsOf: URL(fileURLWithPath: resolved))
  let decoder = JSONDecoder()
  return try decoder.decode(IpcConfig.self, from: data)
}

private func parentPid(of pid: Int32) -> Int32? {
  var info = proc_bsdinfo()
  let size = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
  if size <= 0 {
    return nil
  }
  return Int32(info.pbi_ppid)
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

private func isParentAllowed() -> Bool {
  let env = ProcessInfo.processInfo.environment
  if env["AGLIT_SDK_ALLOW_UNSIGNED_PARENT"] == "1" {
    return true
  }

  let allowedTeam = env["AGLIT_SDK_ALLOWED_TEAM_ID"] ?? "8DVJD3J343"
  let allowedIdsRaw = env["AGLIT_SDK_ALLOWED_PARENT_IDS"] ?? "ai.aglit.desktop"
  let allowedIds = Set(allowedIdsRaw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
  let allowedPathsRaw = env["AGLIT_SDK_ALLOWED_PARENT_PATHS"] ?? ""
  let allowedPaths = allowedPathsRaw
    .split(separator: ",")
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .map { normalizePath($0) }

  var currentPid = getppid()
  for _ in 0..<6 {
    if let executablePath = resolveExecutablePath(pid: currentPid) {
      let normalized = normalizePath(executablePath)
      if allowedPaths.contains(where: { normalized == $0 }) {
        return true
      }
    }
    if isProcessAllowed(pid: currentPid, allowedTeam: allowedTeam, allowedIds: allowedIds) {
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

private func exitWithError(_ message: String) -> Never {
  let output = BrokerOutput(ok: false, result: nil, error: message)
  if let encoded = try? JSONEncoder().encode(output),
     let json = String(data: encoded, encoding: .utf8) {
    FileHandle.standardOutput.write(Data((json + "\n").utf8))
  }
  exit(1)
}

private func isRetryableError(_ message: String) -> Bool {
  let retryable: Set<String> = [
    "socket_connect_failed",
    "handshake_failed",
    "ipc_timeout",
    "xpc_timeout",
  ]
  return retryable.contains(message)
}

// Extended input format for persistent mode - includes request ID
private struct PersistentHelperInput: Codable {
  let id: String
  let configPath: String?
  let timeoutMs: Int?
  let request: IpcRequest
}

// Extended output format for persistent mode - includes request ID
private struct PersistentBrokerOutput: Codable {
  let id: String
  let ok: Bool
  let result: AnyCodable?
  let error: String?
}

// Persistent XPC connection manager - reuses connection across requests
private class PersistentXpcConnection {
  private var connection: NSXPCConnection?
  private var proxy: SdkXpcBrokerProtocol?
  private let serviceName: String
  private let lock = NSLock()

  init(serviceName: String) {
    self.serviceName = serviceName
  }

  private func ensureConnection() -> SdkXpcBrokerProtocol? {
    lock.lock()
    defer { lock.unlock() }

    if let proxy = proxy {
      return proxy
    }

    let conn = NSXPCConnection(machServiceName: serviceName, options: [])
    conn.remoteObjectInterface = NSXPCInterface(with: SdkXpcBrokerProtocol.self)
    conn.invalidationHandler = { [weak self] in
      self?.lock.lock()
      self?.connection = nil
      self?.proxy = nil
      self?.lock.unlock()
    }
    conn.resume()

    let newProxy = conn.remoteObjectProxyWithErrorHandler { [weak self] _ in
      self?.lock.lock()
      self?.connection?.invalidate()
      self?.connection = nil
      self?.proxy = nil
      self?.lock.unlock()
    } as? SdkXpcBrokerProtocol

    connection = conn
    proxy = newProxy
    return newProxy
  }

  func send(_ payloadData: Data, timeoutMs: Int) -> (Data?, String?) {
    guard let brokerProxy = ensureConnection() else {
      return (nil, "xpc_proxy_unavailable")
    }

    let semaphore = DispatchSemaphore(value: 0)
    var responseData: Data?
    var responseError: String?

    brokerProxy.handle(payloadData) { data in
      responseData = data
      semaphore.signal()
    }

    let waitResult = semaphore.wait(timeout: .now() + .milliseconds(timeoutMs))

    if waitResult == .timedOut {
      return (nil, "xpc_timeout")
    }

    return (responseData, responseError)
  }
}

private func runPersistentMode() {
  if ProcessInfo.processInfo.environment["AGLIT_SDK_HELPER_REQUIRE_SIGNED"] == "1" {
    guard isParentAllowed() else {
      exitWithError("unauthorized_parent")
    }
  }

  // Signal ready for persistent mode
  FileHandle.standardOutput.write(Data("{\"ready\":true}\n".utf8))

  // Cache config and connection
  var cachedConfig: IpcConfig?
  var cachedConfigPath: String?
  var xpcConnection: PersistentXpcConnection?

  // Read lines from stdin continuously
  while let line = readLine() {
    guard !line.isEmpty,
          let lineData = line.data(using: .utf8),
          let input = try? JSONDecoder().decode(PersistentHelperInput.self, from: lineData) else {
      continue
    }

    let requestId = input.id
    let configPath = input.configPath ?? ""

    // Load config if needed (cache it)
    if cachedConfig == nil || cachedConfigPath != configPath {
      do {
        cachedConfig = try loadConfig(configPath)
        cachedConfigPath = configPath

        let serviceName = resolveXpcServiceName(
          ProcessInfo.processInfo.environment["AGLIT_SDK_XPC_SERVICE_NAME"],
          config: cachedConfig
        )
        xpcConnection = PersistentXpcConnection(serviceName: serviceName)
      } catch {
        let output = PersistentBrokerOutput(id: requestId, ok: false, result: nil, error: "missing_config")
        if let encoded = try? JSONEncoder().encode(output),
           let json = String(data: encoded, encoding: .utf8) {
          FileHandle.standardOutput.write(Data((json + "\n").utf8))
        }
        continue
      }
    }

    guard let conn = xpcConnection else {
      let output = PersistentBrokerOutput(id: requestId, ok: false, result: nil, error: "no_connection")
      if let encoded = try? JSONEncoder().encode(output),
         let json = String(data: encoded, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((json + "\n").utf8))
      }
      continue
    }

    let payload = BrokerInput(request: input.request, timeoutMs: input.timeoutMs, callerPid: getppid())
    guard let payloadData = try? JSONEncoder().encode(payload) else {
      let output = PersistentBrokerOutput(id: requestId, ok: false, result: nil, error: "encode_request_failed")
      if let encoded = try? JSONEncoder().encode(output),
         let json = String(data: encoded, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((json + "\n").utf8))
      }
      continue
    }

    let timeoutMs = input.timeoutMs ?? 30_000
    let (responseData, responseError) = conn.send(payloadData, timeoutMs: timeoutMs)

    if let responseError = responseError {
      let output = PersistentBrokerOutput(id: requestId, ok: false, result: nil, error: responseError)
      if let encoded = try? JSONEncoder().encode(output),
         let json = String(data: encoded, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((json + "\n").utf8))
      }
      continue
    }

    guard let responseData = responseData,
          let brokerOutput = try? JSONDecoder().decode(BrokerOutput.self, from: responseData) else {
      let output = PersistentBrokerOutput(id: requestId, ok: false, result: nil, error: "invalid_response")
      if let encoded = try? JSONEncoder().encode(output),
         let json = String(data: encoded, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((json + "\n").utf8))
      }
      continue
    }

    let output = PersistentBrokerOutput(id: requestId, ok: brokerOutput.ok, result: brokerOutput.result, error: brokerOutput.error)
    if let encoded = try? JSONEncoder().encode(output),
       let json = String(data: encoded, encoding: .utf8) {
      FileHandle.standardOutput.write(Data((json + "\n").utf8))
    }
  }
}

private func runOneShotMode() {
  if ProcessInfo.processInfo.environment["AGLIT_SDK_HELPER_REQUIRE_SIGNED"] == "1" {
    guard isParentAllowed() else {
      exitWithError("unauthorized_parent")
    }
  }

  let stdinData = FileHandle.standardInput.readDataToEndOfFile()
  guard !stdinData.isEmpty,
        let input = try? JSONDecoder().decode(HelperInput.self, from: stdinData) else {
    exitWithError("invalid_input")
  }

  let configPath = input.configPath ?? ""
  let config: IpcConfig?
  do {
    config = try loadConfig(configPath)
  } catch {
    exitWithError("missing_config")
  }

  let serviceName = resolveXpcServiceName(
    ProcessInfo.processInfo.environment["AGLIT_SDK_XPC_SERVICE_NAME"],
    config: config
  )
  let payload = BrokerInput(request: input.request, timeoutMs: input.timeoutMs, callerPid: getppid())
  guard let payloadData = try? JSONEncoder().encode(payload) else {
    exitWithError("encode_request_failed")
  }

  let maxAttempts = 5
  for attempt in 1...maxAttempts {
    let connection = NSXPCConnection(machServiceName: serviceName, options: [])
    connection.remoteObjectInterface = NSXPCInterface(with: SdkXpcBrokerProtocol.self)
    connection.resume()

    let semaphore = DispatchSemaphore(value: 0)
    var responseData: Data?
    var responseError: String?

    let proxy = connection.remoteObjectProxyWithErrorHandler { error in
      responseError = error.localizedDescription
      semaphore.signal()
    } as? SdkXpcBrokerProtocol

    guard let brokerProxy = proxy else {
      connection.invalidate()
      exitWithError("xpc_proxy_unavailable")
    }

    brokerProxy.handle(payloadData) { data in
      responseData = data
      semaphore.signal()
    }

    let timeoutMs = input.timeoutMs ?? 30_000
    let waitResult = semaphore.wait(timeout: .now() + .milliseconds(timeoutMs))
    connection.invalidate()

    if waitResult == .timedOut {
      if attempt < maxAttempts {
        usleep(useconds_t(300_000 * attempt))
        continue
      }
      exitWithError("xpc_timeout")
    }

    if let responseError = responseError {
      if attempt < maxAttempts && isRetryableError(responseError) {
        usleep(useconds_t(300_000 * attempt))
        continue
      }
      exitWithError(responseError)
    }

    guard let responseData = responseData,
          let output = try? JSONDecoder().decode(BrokerOutput.self, from: responseData) else {
      if attempt < maxAttempts {
        usleep(useconds_t(300_000 * attempt))
        continue
      }
      exitWithError("invalid_response")
    }

    if output.ok {
      if let encoded = try? JSONEncoder().encode(output),
         let json = String(data: encoded, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((json + "\n").utf8))
        exit(0)
      }
      exitWithError("encode_response_failed")
    }

    let errorMessage = output.error ?? "broker_error"
    if attempt < maxAttempts && isRetryableError(errorMessage) {
      usleep(useconds_t(300_000 * attempt))
      continue
    }
    exitWithError(errorMessage)
  }

  exitWithError("xpc_retry_exhausted")
}

private func main() {
  // Check for persistent mode flag
  if CommandLine.arguments.contains("--persistent") {
    runPersistentMode()
  } else {
    runOneShotMode()
  }
}

main()
