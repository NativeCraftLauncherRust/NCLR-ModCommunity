import CryptoKit

import SwiftUI

import UIKit

import UniformTypeIdentifiers

#if NCLR_CHECKS && targetEnvironment(simulator)
  let checking = ProcessInfo.processInfo.environment["NCLR_RUN_TESTS"] == "1"
  let origin = checking ? "http://127.0.0.1:17824" : "https://nclauncher.top"
#else
  let origin = "https://nclauncher.top"
#endif

let repo = "https://github.com/NativeCraftLauncherRust/NCLR"
let green = Color(
  uiColor: UIColor { t in
    t.userInterfaceStyle == .dark
      ? UIColor(red: 0.23, green: 0.86, blue: 0.71, alpha: 1)
      : UIColor(red: 0.015, green: 0.46, blue: 0.386, alpha: 1)
  })
let rootURL = URL(string: origin)!
func text(_ zh: String, _ en: String) -> String {
  UserDefaults.standard.string(forKey: "language") == "en" ? en : zh
}
func escape(_ s: String) -> String {
  s.addingPercentEncoding(
    withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? ""
}
func endpoint(_ path: String, _ params: [String: String]) -> String {
  let parts = params.filter { !$0.value.isEmpty }.sorted { $0.key < $1.key }.map {
    escape($0.key) + "=" + escape($0.value)
  }
  return parts.isEmpty
    ? path : path + (path.contains("?") ? "&" : "?") + parts.joined(separator: "&")
}
func resource(_ name: String) -> URL {
  Bundle.main.bundleURL.appendingPathComponent("ContentData").appendingPathComponent(name)
}
func bytes(_ n: Int) -> String {
  ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file)
}
func read(_ url: URL) -> J {
  guard let data = try? Data(contentsOf: url) else { return J() }
  return J.decode(data)
}
struct J {
  var raw: Any
  init(_ value: Any = NSNull()) { raw = value }
  static func decode(_ data: Data) -> J {
    J((try? JSONSerialization.jsonObject(with: data)) ?? NSNull())
  }
  var dict: [String: Any] { raw as? [String: Any] ?? [:] }
  var array: [J] { (raw as? [Any] ?? []).map { J($0) } }
  var strs: [String] { array.map { $0.s } }
  var s: String { (raw as? String) ?? (raw as? NSNumber)?.stringValue ?? "" }
  var n: Int { (raw as? NSNumber)?.intValue ?? Int(s) ?? 0 }
  var flag: Bool { (raw as? NSNumber)?.boolValue ?? false }
  var exists: Bool { !(raw is NSNull) }
  subscript(_ k: String) -> J { J(dict[k] ?? NSNull()) }
  func str(_ k: String) -> String { self[k].s }
  func first(_ keys: String...) -> String { keys.map { str($0) }.first { !$0.isEmpty } ?? "" }
  var id: String { first("id", "slug", "username", "hash", "version") }
  var items: [J] { raw is [Any] ? array : self["items"].array }
  var pretty: String {
    if !JSONSerialization.isValidJSONObject(raw) { return s }
    return
      (try? String(
        decoding: JSONSerialization.data(
          withJSONObject: raw, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]),
        as: UTF8.self)) ?? ""
  }
  func save(_ url: URL) {
    if let d = try? JSONSerialization.data(withJSONObject: raw) {
      try? d.write(to: url, options: .atomic)
    }
  }
}
struct AppError: LocalizedError {
  var message: String
  init(_ m: String) { message = m }
  var errorDescription: String? { message }
}
struct ShareItem: Identifiable {
  let url: URL
  var id: String { url.absoluteString }
}
let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
let saved = support.appendingPathComponent("favourites.json")
let records = support.appendingPathComponent("downloads.json")
let cache = support.appendingPathComponent("catalog.json")
let bundled = read(resource("pages.json"))
let builtInIcons = read(resource("icons.json"))
let categories = ["utility": "实用工具", "visual": "画面", "gameplay": "玩法", "library": "工具库"]
let tintBG = Color(uiColor: .secondarySystemGroupedBackground)
let surface = Color(uiColor: .systemGroupedBackground)
final class SameOrigin: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
@MainActor final class Store: ObservableObject {
  @Published var session = J()
  @Published var interactions = J()
  @Published var caps = J()
  @Published var taxonomy = J()
  var categoryLabels: [String: String] {
    var labels = categories
    for row in taxonomy.items {
      let value = text(row.first("nameZh", "name"), row.str("name"))
      if !value.isEmpty && !row.id.isEmpty { labels[row.id] = value }
    }
    return labels
  }
  @Published var stars = read(saved).array
  @Published var files = read(records).array.filter {
    FileManager.default.fileExists(atPath: docs.appendingPathComponent($0.str("filename")).path)
  }
  @Published var progress: [String: Double] = [:]
  @Published var pending: [String: J] = [:]
  let account = AppSession()
  @Published var verifyEmail = false
  @Published var authMode = 0
  @Published var share: ShareItem?
  @Published var problem: String?
  @Published var notice: String?
  @Published var revision = 0
  @Published var unread = 0
  @Published var tab = 0
  @Published var login = false
  var tasks: [String: Task<Void, Never>] = [:]
  var observer: Task<Void, Never>?
  var user: J { session["user"] }
  var signed: Bool { user.exists }
  var roles: [String] { user["roles"].strs }
  var admin: Bool { roles.contains("superadmin") || roles.contains("admin") }
  var moderator: Bool { admin || roles.contains("reviewer") }
  var creator: Bool { admin || roles.contains("creator") }
  lazy var client: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldSetCookies = false
    c.httpCookieStorage = nil
    c.urlCache = nil
    c.timeoutIntervalForRequest = 35
    c.timeoutIntervalForResource = 1800
    return URLSession(configuration: c, delegate: SameOrigin(), delegateQueue: nil)
  }()
  init() {
    try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
    #if targetEnvironment(simulator)
      if let value = ProcessInfo.processInfo.environment["NCLR_PREVIEW_TAB"], let page = Int(value),
        (0...4).contains(page)
      {
        tab = page
      }
    #endif
    let defaults = UserDefaults.standard
    if !FileManager.default.fileExists(atPath: saved.path), let data = defaults.data(forKey: "favs")
    {
      stars = J.decode(data).dict.values.map { J($0) }.filter { !$0.str("slug").isEmpty }
      J(stars.map(\.raw)).save(saved)
    }
    if !FileManager.default.fileExists(atPath: records.path),
      let rows = defaults.array(forKey: "downloads")
    {
      files = rows.map { J($0) }.filter { x in
        let name = x.str("filename")
        return name.hasSuffix(".hmod") && !name.contains("/") && x.str("sha").count == 64
      }
      checkFiles()
    }
  }
  func show(_ msg: String) {
    observer?.cancel()
    notice = msg
    observer = Task {
      try? await Task.sleep(for: .seconds(2))
      if !Task.isCancelled { notice = nil }
    }
  }
  func require() -> Bool {
    if !signed {
      login = true
      return false
    }
    if needsVerification {
      verifyEmail = true
      return false
    }
    return true
  }
  func mark(_ mod: J) {
    if stars.contains(where: { $0.id == mod.id }) {
      stars.removeAll { $0.id == mod.id }
    } else {
      stars.insert(mod, at: 0)
    }
    J(stars.map(\.raw)).save(saved)
  }
  func perform(
    _ path: String, _ verb: String = "POST", _ data: [String: Any] = [:], message: String = "已保存",
    then: (() -> Void)? = nil
  ) {
    Task {
      do {
        _ = try await request(path, verb, data)
        if path.hasPrefix("/api/auth") || path.hasPrefix("/notifications")
          || path.hasSuffix("/follow") || path.hasSuffix("/favorite")
          || path.hasPrefix("/reactions/")
        {
          await refresh()
        }
        if path.hasPrefix("/admin/taxonomy/"), let fresh = try? await request("/categories") {
          taxonomy = fresh
        }
        revision += 1
        show(message)
        then?()
      } catch let e as ServerError where e.code == "email_verification_required" {
        verifyEmail = true
      } catch { problem = error.localizedDescription }
    }
  }
}
struct Rows<Content: View>: View {
  let items: [J]
  let row: (J) -> Content
  init(_ items: [J], @ViewBuilder _ row: @escaping (J) -> Content) {
    self.items = items
    self.row = row
  }
  var body: some View {
    ForEach(Array(items.enumerated()), id: \.offset) { pair in row(pair.element) }
  }
}
struct Loader<Content: View>: View {
  @EnvironmentObject var app: Store
  var path: String
  var content: (J) -> Content
  @State private var data = J()
  @State private var error = ""
  @State private var loading = false
  @State private var version = 0
  init(_ path: String, @ViewBuilder content: @escaping (J) -> Content) {
    self.path = path
    self.content = content
  }
  @State private var resolved = ""
  @State private var loadedPath = ""
  @State private var viewer = ""
  var body: some View {
    let key = path + "#\(app.revision)-\(version)-" + app.user.id
    Group {
      if resolved != key {
        ProgressView().frame(maxWidth: .infinity).task(id: key) {
          await load(next: false)
          if !Task.isCancelled { resolved = key }
        }
      }
      if data.exists && loadedPath == path && viewer == app.user.id { content(data) }
      if !error.isEmpty {
        VStack {
          Text(error).foregroundStyle(.secondary)
          Button("重试") { version += 1 }
        }
      }
      if resolved == key && loading { ProgressView().frame(maxWidth: .infinity) }
      if resolved == key && data["hasMore"].flag && !loading {
        Button("加载更多") { Task { await load(next: true) } }
      }
    }
  }
  func load(next: Bool) async {
    loading = true
    error = ""
    defer { loading = false }
    do {
      let url = next ? endpoint(path, ["page": String(data["page"].n + 1)]) : path
      let response = try await app.request(url)
      try Task.checkCancellation()
      if next {
        var d = response.dict
        d["items"] = (data.items + response.items).map(\.raw)
        data = J(d)
      } else {
        data = response
        loadedPath = path
        viewer = app.user.id
      }
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
}
struct LabelRow: View {
  let icon: String, title: String
  init(_ icon: String, _ title: String) {
    self.icon = icon
    self.title = title
  }
  var body: some View {
    Label {
      Text(title).foregroundStyle(.primary)
    } icon: {
      Image(systemName: icon).foregroundStyle(green)
    }
  }
}
struct Artwork: View {
  @EnvironmentObject var app: Store
  @State var privatePreview: UIImage?

  var hash: String
  var size: CGFloat = 54
  var authenticated = false
  var body: some View {
    AsyncImage(url: hash.isEmpty ? nil : URL(string: origin + "/media/\(hash).webp")) { img in
      img.resizable().scaledToFill()
    } placeholder: {
      ZStack {
        if let privatePreview {
          Image(uiImage: privatePreview).resizable().scaledToFill()
        } else if !hash.isEmpty, let data = Data(base64Encoded: builtInIcons.str(hash)),
          let image = UIImage(data: data)
        {
          Image(uiImage: image).resizable().scaledToFill()
        } else {
          green.opacity(0.12)
          Image(systemName: "shippingbox.fill").foregroundStyle(green).font(.title2)
        }
      }
    }
    .frame(width: size, height: size).clipShape(
      RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
    )
    .task(id: hash + app.user.id) {
      privatePreview = nil
      guard app.signed, hash.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
        let url = URL(string: origin + "/media/" + hash + ".webp")
      else { return }
      guard
        authenticated || size >= 150 || hash == app.user.str("pendingAvatar")
          || hash == app.user.str("pendingBackground")
      else { return }
      var req = URLRequest(url: url)
      do { try await app.authorize(&req) } catch { return }
      if let (data, res) = try? await app.client.data(for: req), !Task.isCancelled,
        (res as? HTTPURLResponse)?.statusCode == 200
      {
        privatePreview = UIImage(data: data)
      }
    }
  }
}
struct ErrorText: View {
  var error: String
  init(_ s: String) { error = s }
  var body: some View {
    if !error.isEmpty { Text(error).foregroundStyle(.red).font(.footnote).textSelection(.enabled) }
  }
}
struct Padded: ViewModifier {
  func body(content: Content) -> some View {
    content.padding(16).background(tintBG, in: RoundedRectangle(cornerRadius: 20))
  }
}
extension View { func panel() -> some View { modifier(Padded()) } }
