import Foundation
import UIKit
import Darwin

enum RequestIdentity {
  // Unlike the notification revocation credential, this ID must disappear on uninstall.
  private static func installationID() throws -> String {
    let files = FileManager.default
    var directory = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
      appropriateFor: nil, create: true).appendingPathComponent("RequestIdentity", isDirectory: true)
    try files.createDirectory(at: directory, withIntermediateDirectories: true)
    var attributes = URLResourceValues()
    attributes.isExcludedFromBackup = true
    try directory.setResourceValues(attributes)
    let file = directory.appendingPathComponent("installation-id")
    if files.fileExists(atPath: file.path) {
      let saved = try String(contentsOf: file, encoding: .utf8)
      if let id = UUID(uuidString: saved), id.uuid.6 >> 4 == 4, id.uuid.8 >> 6 == 2 {
        return id.uuidString.lowercased()
      }
    }
    let id = UUID().uuidString.lowercased()
    try Data(id.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    return id
  }

  // Serialized on the main queue by the module. The JS runtime caches the result.
  static func read() -> [String: String] {
    var fields = [String: String]()
    if let id = UIDevice.current.identifierForVendor, id.uuidString != "00000000-0000-0000-0000-000000000000" {
      fields["deviceId"] = id.uuidString.lowercased()
    }
    var info = utsname()
    if uname(&info) == 0 {
      fields["deviceModel"] = withUnsafeBytes(of: &info.machine) {
        String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
      }
    }
    do { fields["installationId"] = try installationID() }
    catch { NSLog("ByPage request identity storage failed: %@", error as NSError) }
    return fields
  }

  // The bridge may supply diagnostics only. Origin and authentication stay native.
  private static let allowed: Set<String> = [
    "X-Bypage-Client", "X-Bypage-Version", "X-Bypage-Build", "X-Bypage-Update-Id",
    "X-Bypage-OS-Version", "X-Bypage-Device-Model", "X-Bypage-Locale", "X-Bypage-Channel",
    "X-Bypage-Environment", "X-Bypage-Device-Id", "X-Bypage-Installation-Id", "X-Bypage-Session-Id"
  ]

  static func apply(_ metadata: [String: String], to request: inout URLRequest) {
    for (key, value) in metadata where allowed.contains(key) && value.utf8.allSatisfy({ (32...126).contains($0) }) {
      request.setValue(value, forHTTPHeaderField: key)
    }
    request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-Bypage-Request-Id")
  }
}
