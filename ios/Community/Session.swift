import AuthenticationServices

import CryptoKit

import Foundation

import Security

import SwiftUI

// GitHub owns the authorization screen. No credentials are collected by the app.
import UIKit

struct ServerError: LocalizedError {
  let status: Int
  let code: String
  let detail: String
  var errorDescription: String? {
    let reasons = [
      "invalid_credentials": "用户名或密码不正确，请检查后重试。",
      "invalid_refresh": "登录已过期，请重新登录。",
      "login_required": "请先登录。",
      "invalid_recovery": "恢复码无效或已使用，请检查用户名和恢复码。",
      "invalid_code": "验证码有误或已过期，请使用最新邮件中的六位数字。",
      "email_verification_required": "请在「我的」验证邮箱后继续。",
      "email_taken": "该邮箱已被使用。",
      "email_delivery_failed": "邮件暂时未送达，请稍后重新发送。",
      "email_unavailable": "邮件服务暂时不可用。",
      "username_taken": "这个用户名已被使用，换一个试试。",
      "feature_disabled": "这项功能暂未开放。",
      "forbidden": "当前账号没有操作权限。",
      "rate_limited": "请求过于频繁，请稍后再试。",
      "protected_account": "请先转交最高管理员职责。",
      "oauth_reauthentication_required": "请先重新通过 GitHub 授权。",
      "maintenance": "社区正在维护，请稍后重试。",
      "captcha_required": "服务器要求额外的人机验证，当前版本不能完成此验证。",
      "oauth_unavailable": "服务器尚未启用 GitHub 登录。",
    ]
    return reasons[code] ?? (detail.isEmpty ? "请求未完成（\(status)）" : detail)
  }
}
struct Credential: Codable {
  var access: String
  var refresh: String
  var sessionID: String
  var expires: Date
  init(_ d: J, sessionID: String? = nil) throws {
    access = d.str("accessToken")
    refresh = d.str("refreshToken")
    self.sessionID = sessionID ?? d.str("sessionId")
    expires = Date().addingTimeInterval(Double(d["expiresIn"].n))
    guard access.count == 43, refresh.count == 43, !self.sessionID.isEmpty, d["expiresIn"].n > 0
    else { throw AppError("登录信息不完整，请重新登录。") }
  }
}
enum Vault {
  static var key: [String: Any] {
    var item: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "top.nclauncher.community.session",
      kSecAttrAccount as String: "app-session", kSecAttrSynchronizable as String: false,
    ]
    #if NCLR_CHECKS && targetEnvironment(simulator)
      // The ad hoc simulator test bundle is not issued a team-prefixed group.
      item[kSecAttrAccessGroup as String] = "local.nclr.community.test"
    #endif
    return item
  }
  static func read() -> Credential? {
    var query = key
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return nil }
    return try? JSONDecoder().decode(Credential.self, from: data)
  }
  static func save(_ value: Credential) throws {
    let props: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(value),
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    var status = SecItemUpdate(key as CFDictionary, props as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(key.merging(props) { _, new in new } as CFDictionary, nil)
    }
    if status != errSecSuccess { throw AppError("无法使用系统钥匙串（\(status)），请检查应用签名并解锁设备。") }
  }
  static func remove() { SecItemDelete(key as CFDictionary) }
}
@MainActor
final class AppSession {
  var credential: Credential?
  private var renewal: Task<Credential, Error>?
  init() {
    if UserDefaults.standard.bool(forKey: "activeSession") {
      credential = Vault.read()
    } else {
      Vault.remove()
    }
  }
  func install(_ new: Credential) throws {
    try Vault.save(new)
    credential = new
    UserDefaults.standard.set(true, forKey: "activeSession")
  }
  func clear() {
    renewal?.cancel()
    renewal = nil
    credential = nil
    UserDefaults.standard.set(false, forKey: "activeSession")
    Vault.remove()
  }
  // Refresh tokens are rotated on every use. All concurrent requests join one renewal.
  func valid(using client: URLSession, stale: String? = nil) async throws -> Credential? {
    guard let old = credential else { return nil }
    if let task = renewal { return try await task.value }
    if old.expires.timeIntervalSinceNow > 75 && stale != old.access { return old }
    let task = Task<Credential, Error> {
      var req = URLRequest(url: rootURL.appendingPathComponent("api/auth/refresh"))
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.setValue(origin, forHTTPHeaderField: "Origin")
      req.httpBody = try JSONEncoder().encode(["refreshToken": old.refresh])
      let (data, response) = try await client.data(for: req)
      try Task.checkCancellation()
      guard self.credential?.sessionID == old.sessionID else { throw CancellationError() }
      let code = (response as? HTTPURLResponse)?.statusCode ?? 0
      if code == 401 {
        self.clear()
        throw ServerError(status: 401, code: "invalid_refresh", detail: "")
      }
      guard code == 200 else { throw AppError("无法刷新登录状态，请检查网络后重试。") }
      let next = try Credential(J.decode(data), sessionID: old.sessionID)
      try self.install(next)
      return next
    }
    renewal = task
    defer { if renewal == task { renewal = nil } }
    return try await task.value
  }
}
extension Store {
  var deviceLabel: String {
    UIDevice.current.userInterfaceIdiom == .pad ? "NCLR 社区 · iPad" : "NCLR 社区 · iPhone"
  }
  var needsVerification: Bool {
    signed && !user.str("email").isEmpty && !user["emailVerified"].flag
  }
  func clearSession() {
    account.clear()
    session = J()
    interactions = J()
    unread = 0
    revision += 1
  }
  func authorize(_ req: inout URLRequest, stale: String? = nil) async throws {
    guard let url = req.url, url.scheme == rootURL.scheme, url.host == rootURL.host,
      url.port == rootURL.port
    else { throw AppError("无效的服务地址") }
    do {
      if let token = try await account.valid(using: client, stale: stale) {
        req.setValue("Bearer " + token.access, forHTTPHeaderField: "Authorization")
      }
    } catch {
      if account.credential == nil && signed { clearSession() }
      throw error
    }
  }
  func request(
    _ path: String, _ method: String = "GET", _ body: [String: Any]? = nil, upload: URL? = nil,
    headers: [String: String] = [:]
  ) async throws -> J {
    let full = path.hasPrefix("/api/") ? path : "/api/v1" + path
    guard let url = URL(string: origin + full), url.host == rootURL.host,
      url.path.hasPrefix("/api/")
    else { throw AppError("无效的接口地址") }
    let anonymous = [
      "/api/auth/login", "/api/auth/recover", "/api/auth/register", "/api/auth/github/app",
      "/api/auth/github/exchange",
    ].contains(path)
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.setValue("NCLRCommunity/2.1 (iOS)", forHTTPHeaderField: "User-Agent")
    if method != "GET" {
      req.setValue(origin, forHTTPHeaderField: "Origin")
      if let body {
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      }
    }
    if path == "/api/auth/email" || path == "/api/auth/register" { req.timeoutInterval = 65 }
    for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
    if !anonymous { try await authorize(&req) }
    let identity = account.credential?.sessionID
    for attempt in 0...1 {
      let data: Data
      let response: URLResponse
      if let upload {
        (data, response) = try await client.upload(for: req, fromFile: upload)
      } else {
        (data, response) = try await client.data(for: req)
      }
      guard let http = response as? HTTPURLResponse else { throw AppError("服务器响应无效") }
      let j = J.decode(data)
      guard anonymous || identity == account.credential?.sessionID else {
        throw CancellationError()
      }
      if attempt == 0 && !anonymous && identity != nil
        && (j["error"].str("code") == "login_required"
          || (path == "/api/auth/session" && http.statusCode == 200 && !j["user"].exists))
      {
        let stale = req.value(forHTTPHeaderField: "Authorization").map { String($0.dropFirst(7)) }
        try await authorize(&req, stale: stale)
        continue
      }
      guard (200...299).contains(http.statusCode) else {
        let e = j["error"]
        throw ServerError(status: http.statusCode, code: e.str("code"), detail: e.str("message"))
      }
      if http.statusCode != 204 && !j.exists { throw AppError("未收到有效数据，请稍后重试。") }
      if path == "/api/auth/register" {
        // Legacy registration creates a transient browser session. End it before requesting an app session.
        if let cookie = http.value(forHTTPHeaderField: "Set-Cookie")?.split(separator: ";").first,
          cookie.hasPrefix("__Host-nclr=") || cookie.hasPrefix("nclr_local=")
        {
          var logout = URLRequest(url: rootURL.appendingPathComponent("api/auth/logout"))
          logout.httpMethod = "POST"
          logout.setValue(String(cookie), forHTTPHeaderField: "Cookie")
          logout.setValue(j.str("csrf"), forHTTPHeaderField: "X-CSRF-Token")
          logout.setValue(origin, forHTTPHeaderField: "Origin")
          logout.timeoutInterval = 10
          _ = try? await client.data(for: logout)
        }
      }
      if path == "/api/auth/logout" || path == "/api/auth/close-account" { clearSession() }
      return j
    }
    throw AppError("请重新登录。")
  }
  func installLogin(_ result: J) async throws {
    let value = try Credential(result)
    do { try account.install(value) } catch {
      var req = URLRequest(url: rootURL.appendingPathComponent("api/auth/logout"))
      req.httpMethod = "POST"
      req.setValue("Bearer " + value.access, forHTTPHeaderField: "Authorization")
      _ = try? await client.data(for: req)
      throw error
    }
    session = J(["user": result["user"].raw, "sessionId": value.sessionID] as [String: Any])
    revision += 1
    await refresh()
  }
  func loginWithPassword(_ name: String, _ password: String) async throws {
    let result = try await request(
      "/api/auth/login", "POST",
      ["username": name, "password": password, "kind": "app", "label": deviceLabel])
    try await installLogin(result)
  }
  func refresh() async {
    guard let identity = account.credential?.sessionID else { return }
    do {
      let data = try await request("/api/auth/session")
      guard account.credential?.sessionID == identity else { return }
      if !data["user"].exists {
        clearSession()
        return
      }
      let changed = data["user"].id != user.id
      session = data
      if changed {
        interactions = J()
        unread = 0
        revision += 1
      }
      async let info = request("/me/interactions")
      async let notifications = request("/notifications?limit=1")
      let (a, b) = (try? await info, try? await notifications)
      guard account.credential?.sessionID == identity else { return }
      if let a { interactions = a }
      if let b { unread = b["unread"].n }
    } catch {
      if account.credential == nil && signed { clearSession() }
    }
  }
}
@MainActor
final class GitHubAuthorization: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var dialog: ASWebAuthenticationSession?
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
      ?? ASPresentationAnchor()
  }
  func signIn(_ app: Store) async throws {
    let verifier = UUID().uuidString + UUID().uuidString
    let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let result = try await app.request("/api/auth/github/app", "POST", ["challenge": challenge])
    guard let url = URL(string: result.str("url")), url.scheme == "https", url.host == "github.com",
      url.path == "/login/oauth/authorize"
    else { throw AppError("授权地址无效") }
    defer { dialog = nil }
    let callback: URL = try await withCheckedThrowingContinuation { continuation in
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "nclr") { url, error in
        if let url {
          continuation.resume(returning: url)
        } else {
          continuation.resume(throwing: error ?? CancellationError())
        }
      }
      session.presentationContextProvider = self
      session.prefersEphemeralWebBrowserSession = true
      dialog = session
      if !session.start() { continuation.resume(throwing: AppError("无法启动系统授权。")) }
    }
    guard callback.scheme == "nclr", callback.host == "mods-auth", callback.path == "/callback",
      let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems?.first(
        where: { $0.name == "code" })?.value
    else { throw AppError("授权回调无效") }
    let login = try await app.request(
      "/api/auth/github/exchange", "POST",
      ["verifier": verifier, "code": code, "label": app.deviceLabel])
    try await app.installLogin(login)
  }
}
