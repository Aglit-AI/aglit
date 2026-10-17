// Versioned shared-admin-v1 worker. Legacy v2 source and receipts remain unchanged.
import Foundation
import Darwin
import OpenDirectory
import CryptoKit

let uuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
let digestPattern = "^[0-9a-f]{64}$"
let sourcePattern = "^[0-9a-f]{40}$"
let macPattern = "^[0-9a-f]{2}(:[0-9a-f]{2}){5}$"
let serialPattern = "^[A-Za-z0-9]{8,32}$"
var attachedGroupAdmitted = false

func request(_ bytes: Data) throws -> [String: String] {
    let value = try stringMap(bytes)
    let common: Set<String> = ["kind", "action", "setupMode", "credentialPolicy", "factoryId", "ownerVmId", "requestNonce", "workerSourceCommit", "expectedMac", "cloneVZIdentifierSha256", "cloneConfigurationSha256"]
    let action = value["action"]
    try require(value["kind"] == "aglit-customer-mac-pristine-enrollment-v3" && value["setupMode"] == "pristine-first-boot" && value["credentialPolicy"] == "shared-admin-v1" && ["identify", "enroll", "status"].contains(action ?? ""))
    var expected = common
    if action != "identify" { expected.insert("expectedSerial") }
    if action == "enroll" { expected.formUnion(["guestPassword", "sshPublicKey"]) }
    try require(Set(value.keys) == expected)
    for key in ["factoryId", "ownerVmId"] { try require(matches(value[key]!, uuidPattern)) }
    for key in ["requestNonce", "cloneVZIdentifierSha256", "cloneConfigurationSha256"] { try require(matches(value[key]!, digestPattern)) }
    try require(matches(value["workerSourceCommit"]!, sourcePattern) && matches(value["expectedMac"]!, macPattern))
    if action != "identify" { try require(matches(value["expectedSerial"]!, serialPattern)) }
    if action == "enroll" {
        try require(value["guestPassword"] == "admin"); try publicKey(value["sshPublicKey"]!)
    }
    return value
}

func publicKey(_ text: String) throws {
    try require(matches(text, "^ssh-ed25519 [A-Za-z0-9+/]{68}$"))
    let encoded = text.split(separator: " ")[1]
    guard let bytes = Data(base64Encoded: String(encoded)) else { throw EnrollmentRejected.guardFailed }
    let expected = Data([0, 0, 0, 11]) + Data("ssh-ed25519".utf8) + Data([0, 0, 0, 32])
    try require(bytes.count == 51 && bytes.prefix(19) == expected)
}
func factory(_ custody: Custody, _ input: [String: String]) throws -> [String: String] {
    _ = try custody.directory(factoryRoot, privateDirectory: true)
    let value = try stringMap(custody.read(factoryRoot + "/manifest.json", maximum: 16384, privateFile: true))
    let names: Set<String> = ["kind", "setupMode", "credentialPolicy", "factoryId", "factoryMac", "factoryVZIdentifierSha256", "factoryConfigurationSha256", "workerSourceCommit", "workerSha256", "workerSchemaSha256", "guestAgentSourceCommit", "guestAgentSha256", "servicePlistSha256", "sshConfigSha256", "sshServicePlistSha256", "factoryRecipeSha256"]
    try require(Set(value.keys) == names && value["kind"] == "aglit-customer-mac-pristine-factory-v3" && value["setupMode"] == "pristine-first-boot" && value["credentialPolicy"] == "shared-admin-v1")
    try require(matches(value["factoryId"]!, uuidPattern) && matches(value["factoryMac"]!, macPattern))
    for key in ["workerSourceCommit", "guestAgentSourceCommit"] { try require(matches(value[key]!, sourcePattern)) }
    for key in ["workerSha256", "workerSchemaSha256", "guestAgentSha256", "servicePlistSha256", "sshConfigSha256", "sshServicePlistSha256", "factoryRecipeSha256", "factoryVZIdentifierSha256", "factoryConfigurationSha256"] { try require(matches(value[key]!, digestPattern)) }
    try require(value["factoryId"] == input["factoryId"] && value["workerSourceCommit"] == input["workerSourceCommit"])
    for (path, key) in [(workerPath, "workerSha256"), (workerSchemaPath, "workerSchemaSha256"), (agentPath, "guestAgentSha256"), (servicePath, "servicePlistSha256"), (sshServicePath, "sshServicePlistSha256"), (sshRoot + "/aglit_customer_sshd_config", "sshConfigSha256")] {
        try require(sha256(custody.read(path, maximum: 128 * 1024 * 1024)) == value[key])
    }
    try signedArtifact(workerPath); try signedArtifact(agentPath)
    let bytes = try custody.read(servicePath, maximum: 16384)
    let service = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
    let serviceKeys: Set<String> = ["Label", "ProgramArguments", "UserName", "RunAtLoad", "KeepAlive", "WorkingDirectory", "Umask", "EnvironmentVariables"]
    try require(service != nil && Set(service!.keys) == serviceKeys)
    try require(service!["Label"] as? String == "ai.aglit.customer-bootstrap" && service!["UserName"] as? String == "root")
    try require(service!["ProgramArguments"] as? [String] == [agentPath, "--run-rpc", "--exec-wrapper=" + workerPath, "--exec-wrapper=--rpc-gate"])
    try require(service!["RunAtLoad"] as? Bool == true && service!["KeepAlive"] as? Bool == true && service!["WorkingDirectory"] as? String == "/" && service!["Umask"] as? Int == 63)
    try require(service!["EnvironmentVariables"] as? [String: String] == publicEnvironment)
    let running = try command("/bin/launchctl", ["print", "system/ai.aglit.customer-bootstrap"]).1
    try require(matches(running, "(?m)^\\s*pid = " + String(getppid()) + "\\s*$"))
    // sshd -T loads its host key. Pristine identify/enroll deliberately have
    // none yet; admit the exact fixed bytes before any enrollment side effect.
    try require(try custody.read(sshRoot + "/aglit_customer_sshd_config", maximum: 16384) == guestSshConfiguration)
    try require(value["factoryVZIdentifierSha256"] != input["cloneVZIdentifierSha256"] && value["factoryConfigurationSha256"] != input["cloneConfigurationSha256"])
    try guestSshPolicy(custody)
    return value
}

func effectiveGuestSshConfiguration() throws {
    let settings = try command("/usr/sbin/sshd", ["-T", "-f", sshRoot + "/aglit_customer_sshd_config"]).1
    for setting in ["passwordauthentication no", "kbdinteractiveauthentication no", "permitrootlogin no", "pubkeyauthentication yes", "allowusers admin", "hostkey /etc/ssh/ssh_host_ed25519_key"] {
        try require(settings.split(separator: "\n").contains(Substring(setting)))
    }
}

func localNode() throws -> ODNode { try ODNode(session: ODSession.default(), type: UInt32(kODNodeTypeLocalNodes)) }
func noCustomerAccounts(_ node: ODNode) throws {
    let query = try ODQuery(node: node, forRecordTypes: kODRecordTypeUsers,
        attribute: kODAttributeTypeRecordName, matchType: UInt32(kODMatchAny), queryValues: nil,
        returnAttributes: [kODAttributeTypeUniqueID], maximumResults: 256)
    guard let rows = try query.resultsAllowingPartial(false) as? [ODRecord] else { throw EnrollmentRejected.guardFailed }
    try require(rows.count < 256)
    for record in rows {
        let values = try record.values(forAttribute: kODAttributeTypeUniqueID) as? [String]
        try require(values?.count == 1 && Int(values![0]) != nil && Int(values![0])! < 500)
        try require(record.recordName != "admin")
    }
    let homes = try FileManager.default.contentsOfDirectory(atPath: "/Users")
    try require(Set(homes).isSubset(of: ["Shared", ".localized", ".DS_Store"]))
    for path in [accountHome, "/private/etc/kcpassword", factoryRoot + "/enrollment.json", factoryRoot + "/enrollment.lock"] {
        var info = stat(); try require(lstat(path, &info) == -1 && errno == ENOENT)
    }
    let names = try FileManager.default.contentsOfDirectory(atPath: sshRoot)
    try require(!names.contains { $0.hasPrefix("ssh_host_") && ($0.hasSuffix("_key") || $0.hasSuffix("_key.pub")) })
    var setup = stat(); try require(lstat("/private/var/db/.AppleSetupDone", &setup) == -1 && errno == ENOENT)
}

// No OD record deletion or cryptographic ownership transfer is attempted. A
// new image cannot enroll while any factory crypto authority remains. Unknown
// native output is a prerequisite failure, never evidence of clean ownership.
func noFactoryCryptoAuthority() throws {
    let value = try command("/usr/sbin/diskutil", ["apfs", "listUsers", "/"]).1
    try require(matches(value, "^No cryptographic users for disk[0-9]+s[0-9]+(?:s[0-9]+)?$") ||
        matches(value, "^Cryptographic users for disk[0-9]+s[0-9]+(?:s[0-9]+)? \\(0 found\\)$"))
}

func createFile(_ directory: Int32, _ name: String, _ data: Data, _ mode: mode_t) throws {
    let fd = openat(directory, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode)
    try require(fd >= 0); defer { close(fd) }; var count = 0
    while count < data.count {
        let size = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!.advanced(by: count), data.count - count) }
        try require(size > 0); count += size
    }
    try require(fsync(fd) == 0)
}
func createGuest(_ node: ODNode, _ input: [String: String]) throws -> String {
    let attributes: [AnyHashable: Any] = [kODAttributeTypeUniqueID: "501", kODAttributeTypePrimaryGroupID: "20",
        kODAttributeTypeNFSHomeDirectory: accountHome, kODAttributeTypeUserShell: "/bin/zsh", kODAttributeTypeFullName: "Aglit"]
    let record = try node.createRecord(withRecordType: kODRecordTypeUsers, name: "admin", attributes: attributes)
    // A just-created record has no old password. The native API performs the
    // first password assignment without exposing it to a command or environment.
    try record.changePassword(nil, toPassword: input["guestPassword"]!); try record.synchronize()
    try record.verifyPassword(input["guestPassword"]!); try record.authenticationAllowed()
    let admin = try node.record(withRecordType: kODRecordTypeGroups, name: "admin", attributes: [kODAttributeTypePrimaryGroupID])
    try require(try admin.values(forAttribute: kODAttributeTypePrimaryGroupID) as? [String] == ["80"])
    try admin.addMemberRecord(record)
    // The SDK imports this BOOL-with-NSError API as throwing Void. Membership
    // rejection follows its error convention, rather than a nonexistent Bool.
    try admin.isMemberRecord(record)
    let generated = try record.values(forAttribute: kODAttributeTypeGUID) as? [String]
    try require(generated?.count == 1 && UUID(uuidString: generated![0]) != nil)
    try require(mkdir(accountHome, 0o700) == 0 && chown(accountHome, 501, 20) == 0)
    let parent = open(accountHome, O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(parent >= 0); defer { close(parent) }
    try require(mkdirat(parent, ".ssh", 0o700) == 0)
    let ssh = openat(parent, ".ssh", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(ssh >= 0); defer { close(ssh) }
    try createFile(ssh, "authorized_keys", Data((input["sshPublicKey"]! + "\n").utf8), 0o600)
    try require(fchownat(ssh, "authorized_keys", 501, 20, AT_SYMLINK_NOFOLLOW) == 0 && fchown(ssh, 501, 20) == 0)
    return generated![0].lowercased()
}

func hostKey(_ custody: Custody) throws -> (String, String) {
    let path = sshRoot + "/ssh_host_ed25519_key"
    // This empty passphrase is the standard unattended host-key format, not a
    // user credential. All secret user credentials stay in the private FIFO.
    _ = try command("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path])
    return try currentHostKey(custody)
}
func currentHostKey(_ custody: Custody) throws -> (String, String) {
    let path = sshRoot + "/ssh_host_ed25519_key"
    try custody.privateKeyMetadata(path)
    let bytes = try custody.read(path + ".pub", maximum: 1024)
    let parts = String(decoding: bytes, as: UTF8.self).split(separator: " ")
    try require(parts.count >= 2); let key = String(parts[0]) + " " + parts[1]; try publicKey(key)
    try require(try command("/usr/bin/ssh-keygen", ["-y", "-f", path]).1 == key)
    let raw = Data(base64Encoded: String(parts[1]))!
    return (key, "SHA256:" + Data(SHA256.hash(data: raw)).base64EncodedString().replacingOccurrences(of: "=", with: ""))
}
func currentClientKey() throws -> String {
    let users = open("/Users", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(users >= 0); defer { close(users) }
    var info = stat(); try require(fstat(users, &info) == 0 && info.st_uid == 0 && (info.st_mode & 0o022) == 0)
    let home = openat(users, "admin", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(home >= 0); defer { close(home) }
    try require(fstat(home, &info) == 0 && info.st_uid == 501 && (info.st_mode & 0o777) == 0o700)
    let ssh = openat(home, ".ssh", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(ssh >= 0); defer { close(ssh) }
    try require(fstat(ssh, &info) == 0 && info.st_uid == 501 && (info.st_mode & 0o777) == 0o700)
    let fd = openat(ssh, "authorized_keys", O_RDONLY | O_NOFOLLOW | O_NONBLOCK); try require(fd >= 0); defer { close(fd) }
    try require(fstat(fd, &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG && info.st_uid == 501 &&
        (info.st_mode & 0o777) == 0o600 && info.st_nlink == 1 && info.st_size == 81)
    let before = FileStamp(info); var bytes = [UInt8](repeating: 0, count: 82)
    try require(Darwin.read(fd, &bytes, bytes.count) == 81 && fstat(fd, &info) == 0 && FileStamp(info) == before)
    try require(bytes[80] == 10); let key = String(decoding: bytes.prefix(80), as: UTF8.self); try publicKey(key); return key
}
let proofKeys: Set<String> = ["credentialPolicy", "credentialPolicyVerified", "kind", "status", "setupMode", "factoryId", "ownerVmId", "requestNonce", "enrollmentNonce", "factoryVZIdentifierSha256", "factoryConfigurationSha256", "cloneVZIdentifierSha256", "cloneConfigurationSha256", "workerSchemaSha256", "setupMarkerCreated", "guestSshEnabled", "firstGuiLoginVerified", "controllerVZRandomizationVerifiedByWorker", "workerSourceCommit", "workerSha256",
    "guestAgentSourceCommit", "guestAgentSha256", "factoryRecipeSha256", "actualMac", "actualSerial", "guestUser", "guestUid", "guestGeneratedUid",
    "sshHostPublicKey", "sshHostFingerprint", "sshClientPublicKey", "guestCredentialCreated", "guestCredentialVerified", "passwordEntropyProven",
    "sshHostKeyRegenerated", "sipEnabled", "authenticatedRootEnabled", "gatekeeperEnabled", "screenSharingEnabled", "factoryCryptoAuthorityAbsentBeforeEnrollment",
    "postLoginVolumeOwnershipVerified", "runtimeReady", "modelAccountsCopied", "distributionEligible", "observedAtUTC", "observationAction"]
func proof(_ value: [String: Any]) throws {
    try require(Set(value.keys) == proofKeys && value["kind"] as? String == "aglit-customer-mac-pristine-enrollment-receipt-v3" && value["status"] as? String == "enrolled" && value["setupMode"] as? String == "pristine-first-boot" && value["credentialPolicy"] as? String == "shared-admin-v1" && value["credentialPolicyVerified"] as? Bool == true)
    for key in ["credentialPolicyVerified", "guestCredentialCreated", "guestCredentialVerified", "passwordEntropyProven", "sshHostKeyRegenerated", "sipEnabled", "authenticatedRootEnabled", "gatekeeperEnabled",
        "screenSharingEnabled", "factoryCryptoAuthorityAbsentBeforeEnrollment", "postLoginVolumeOwnershipVerified", "runtimeReady", "modelAccountsCopied", "distributionEligible", "setupMarkerCreated", "guestSshEnabled", "firstGuiLoginVerified", "controllerVZRandomizationVerifiedByWorker"] {
        try require(value[key] is NSNumber && CFGetTypeID(value[key] as! NSNumber) == CFBooleanGetTypeID())
    }
    for key in ["guestCredentialCreated", "sshHostKeyRegenerated", "sipEnabled", "authenticatedRootEnabled", "gatekeeperEnabled", "factoryCryptoAuthorityAbsentBeforeEnrollment", "setupMarkerCreated", "guestSshEnabled"] {
        try require(value[key] as? Bool == true)
    }
    for key in ["passwordEntropyProven", "screenSharingEnabled", "postLoginVolumeOwnershipVerified", "runtimeReady", "modelAccountsCopied", "distributionEligible", "firstGuiLoginVerified", "controllerVZRandomizationVerifiedByWorker"] {
        try require(value[key] as? Bool == false)
    }
    try require(value["guestUser"] as? String == "admin" && value["guestUid"] as? Int == 501 &&
        value["observationAction"] as? String == "enroll" && value["guestCredentialVerified"] as? Bool == true)
    for (key, pattern) in [("factoryId", uuidPattern), ("ownerVmId", uuidPattern), ("requestNonce", digestPattern), ("enrollmentNonce", digestPattern),
        ("workerSourceCommit", sourcePattern), ("guestAgentSourceCommit", sourcePattern), ("workerSha256", digestPattern), ("guestAgentSha256", digestPattern),
        ("factoryRecipeSha256", digestPattern), ("actualMac", macPattern), ("actualSerial", serialPattern), ("workerSchemaSha256", digestPattern), ("factoryVZIdentifierSha256", digestPattern), ("factoryConfigurationSha256", digestPattern), ("cloneVZIdentifierSha256", digestPattern), ("cloneConfigurationSha256", digestPattern)] {
        try require((value[key] as? String).map { matches($0, pattern) } == true)
    }
    try require(value["requestNonce"] as? String == value["enrollmentNonce"] as? String)
    try require((value["guestGeneratedUid"] as? String).flatMap { UUID(uuidString: $0) } != nil)
    try require((value["observedAtUTC"] as? String).flatMap { ISO8601DateFormatter().date(from: $0) } != nil)
    try require((value["sshHostFingerprint"] as? String).map { matches($0, "^SHA256:[A-Za-z0-9+/]{43}$") } == true)
    guard let host = value["sshHostPublicKey"] as? String, let client = value["sshClientPublicKey"] as? String else { throw EnrollmentRejected.guardFailed }
    try publicKey(host); try publicKey(client)
}
func status(_ custody: Custody, _ input: [String: String], _ manifest: [String: String], _ mac: String, _ serial: String) throws -> [String: Any] {
    guard let saved = try JSONSerialization.jsonObject(with: custody.read(factoryRoot + "/enrollment.json", maximum: 16384, privateFile: true)) as? [String: Any] else { throw EnrollmentRejected.guardFailed }
    try proof(saved)
    for key in ["factoryId", "ownerVmId", "workerSourceCommit", "cloneVZIdentifierSha256", "cloneConfigurationSha256"] { try require(saved[key] as? String == input[key]) }
    for key in ["workerSha256", "workerSchemaSha256", "guestAgentSourceCommit", "guestAgentSha256", "factoryRecipeSha256", "factoryVZIdentifierSha256", "factoryConfigurationSha256"] { try require(saved[key] as? String == manifest[key]) }
    try require(saved["actualMac"] as? String == mac && saved["actualSerial"] as? String == serial)
    try completedSetupMarker(); try securityGuard(sshEnabled: true)
    let node = try localNode(); let record = try node.record(withRecordType: kODRecordTypeUsers, name: "admin", attributes: [kODAttributeTypeUniqueID, kODAttributeTypeGUID])
    try require(try record.values(forAttribute: kODAttributeTypeUniqueID) as? [String] == ["501"])
    let guid = try record.values(forAttribute: kODAttributeTypeGUID) as? [String]
    try require(guid?.count == 1 && guid![0].lowercased() == saved["guestGeneratedUid"] as? String)
    try record.authenticationAllowed()
    let (key, fingerprint) = try currentHostKey(custody)
    try require(key == saved["sshHostPublicKey"] as? String && fingerprint == saved["sshHostFingerprint"] as? String)
    try effectiveGuestSshConfiguration()
    try require(try currentClientKey() == saved["sshClientPublicKey"] as? String)
    var response = saved; response["requestNonce"] = input["requestNonce"]; response["observationAction"] = "status"
    response["guestCredentialVerified"] = false // No password is accepted/reverified by status.
    response["observedAtUTC"] = ISO8601DateFormatter().string(from: Date()); return response
}

@main struct CustomerGuestEnrollment {
    static func main() {
        do { try run() } catch {
            print("{\"kind\":\"aglit-customer-mac-pristine-enrollment-failure-v3\",\"status\":\"rejected\"}")
            if attachedGroupAdmitted && getpgrp() == getpid() { kill(-getpgrp(), SIGKILL) }
            exit(2)
        }
    }
    static func run() throws {
        try require(CommandLine.arguments == [workerPath, "--rpc-gate", workerPath, "--enroll"])
        try parentGuard()
        attachedGroupAdmitted = true
        // The native attached RPC owns this whole group. A stuck OS framework
        // operation cannot leave a worker or its same-group commands running.
        signal(SIGALRM) { _ in
            let pid = getpid(); if getpgrp() == pid { kill(-pid, SIGKILL) }; _exit(2)
        }
        alarm(180); defer { alarm(0) }
        var bytes = try privateInput(); defer { bytes.resetBytes(in: bytes.startIndex..<bytes.endIndex) }
        let input = try request(bytes); let custody = Custody(); let manifest = try factory(custody, input)
        try rejectEnvironmentOverrides()
        let (mac, serial) = try machineIdentity()
        try require(mac == input["expectedMac"] && mac != manifest["factoryMac"])
        if input["action"] != "identify" { try require(serial == input["expectedSerial"]) }
        try securityGuard(sshEnabled: input["action"] == "status"); try custody.stable()
        if input["action"] == "status" {
            let response = try status(custody, input, manifest, mac, serial)
            try custody.stable(); print(String(decoding: try JSONSerialization.data(withJSONObject: response, options: [.sortedKeys]), as: UTF8.self)); return
        }
        let node = try localNode(); try noCustomerAccounts(node); try noFactoryCryptoAuthority(); try custody.stable()
        if input["action"] == "identify" {
            var response: [String: Any] = ["credentialPolicy": "shared-admin-v1", "kind": "aglit-customer-mac-pristine-identity-v3", "status": "identified", "setupMode": "pristine-first-boot",
                "actualMac": mac, "actualSerial": serial, "factoryCryptoAuthorityAbsentBeforeEnrollment": true,
                "guestCredentialCreated": false, "setupMarkerCreated": false, "firstGuiLoginVerified": false,
                "postLoginVolumeOwnershipVerified": false, "runtimeReady": false, "modelAccountsCopied": false,
                "distributionEligible": false, "controllerVZRandomizationVerifiedByWorker": false,
                "observedAtUTC": ISO8601DateFormatter().string(from: Date())]
            for key in ["factoryId", "ownerVmId", "requestNonce", "workerSourceCommit", "cloneVZIdentifierSha256", "cloneConfigurationSha256"] { response[key] = input[key]! }
            for key in ["workerSha256", "workerSchemaSha256", "guestAgentSourceCommit", "guestAgentSha256", "factoryRecipeSha256", "factoryVZIdentifierSha256", "factoryConfigurationSha256"] { response[key] = manifest[key]! }
            try custody.stable(); print(String(decoding: try JSONSerialization.data(withJSONObject: response, options: [.sortedKeys]), as: UTF8.self)); return
        }
        // This durable lock is the first external side effect, after complete
        // request/schema, publisher, factory/clone, account and security checks.
        let root = try custody.directory(factoryRoot, privateDirectory: true)
        try require(mkdirat(root, "enrollment.lock", 0o700) == 0 && fsync(root) == 0); umask(0o077)
        let (key, fingerprint) = try hostKey(custody)
        let userGuid = try createGuest(node, input)
        _ = try command("/usr/sbin/sshd", ["-t", "-f", sshRoot + "/aglit_customer_sshd_config"])
        try effectiveGuestSshConfiguration()
        try enableGuestSSH(custody)
        // This marker selects loginwindow after native account/key creation. It is
        // not GUI, SecureToken, volume-ownership or Setup Assistant acceptance.
        let setupParent = try custody.directory("/private/var/db")
        try createFile(setupParent, ".AppleSetupDone", Data("Aglit pristine first-account enrollment\n".utf8), 0o600)
        try completedSetupMarker(); try securityGuard(sshEnabled: true); try parentGuard(); try custody.stable()
        let receipt: [String: Any] = ["credentialPolicy": "shared-admin-v1", "credentialPolicyVerified": true, "kind": "aglit-customer-mac-pristine-enrollment-receipt-v3", "status": "enrolled", "setupMode": "pristine-first-boot",
            "factoryVZIdentifierSha256": manifest["factoryVZIdentifierSha256"]!, "factoryConfigurationSha256": manifest["factoryConfigurationSha256"]!,
            "cloneVZIdentifierSha256": input["cloneVZIdentifierSha256"]!, "cloneConfigurationSha256": input["cloneConfigurationSha256"]!,
            "workerSchemaSha256": manifest["workerSchemaSha256"]!, "setupMarkerCreated": true, "guestSshEnabled": true,
            "firstGuiLoginVerified": false, "controllerVZRandomizationVerifiedByWorker": false,
            "factoryId": input["factoryId"]!, "ownerVmId": input["ownerVmId"]!, "requestNonce": input["requestNonce"]!,
            "enrollmentNonce": input["requestNonce"]!, "workerSourceCommit": manifest["workerSourceCommit"]!,
            "workerSha256": manifest["workerSha256"]!, "guestAgentSourceCommit": manifest["guestAgentSourceCommit"]!,
            "guestAgentSha256": manifest["guestAgentSha256"]!, "factoryRecipeSha256": manifest["factoryRecipeSha256"]!,
            "actualMac": mac, "actualSerial": serial, "guestUser": "admin", "guestUid": 501, "guestGeneratedUid": userGuid,
            "sshHostPublicKey": key, "sshHostFingerprint": fingerprint, "sshClientPublicKey": input["sshPublicKey"]!, "guestCredentialCreated": true,
            "guestCredentialVerified": true, "passwordEntropyProven": false, "sshHostKeyRegenerated": true,
            "sipEnabled": true, "authenticatedRootEnabled": true, "gatekeeperEnabled": true, "screenSharingEnabled": false,
            "factoryCryptoAuthorityAbsentBeforeEnrollment": true, "postLoginVolumeOwnershipVerified": false,
            "runtimeReady": false, "modelAccountsCopied": false, "distributionEligible": false,
            "observedAtUTC": ISO8601DateFormatter().string(from: Date()), "observationAction": "enroll"]
        try proof(receipt); try require(try currentClientKey() == input["sshPublicKey"])
        let data = try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys])
        try createFile(root, "enrollment.json", data + Data([10]), 0o600); try require(fsync(root) == 0)
        print(String(decoding: data, as: UTF8.self))
    }
}
