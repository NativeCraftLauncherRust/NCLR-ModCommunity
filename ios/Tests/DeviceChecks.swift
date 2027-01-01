#if NCLR_CHECKS && targetEnvironment(simulator)
  import SwiftUI
  import Foundation

  // Compiled only by the simulator test step. A fresh local test server is required.
  @MainActor func runDeviceChecks(_ app: Store) async {
    guard checking, origin == "http://127.0.0.1:17824" else { return }
    let output = docs.appendingPathComponent("checks.txt")
    var results = [String]()
    var stage = "validation"
    func write(_ status: String) {
      try? (results.joined(separator: "\n") + "\n" + status + "\n").write(
        to: output, atomically: true, encoding: .utf8)
    }
    func expect(_ value: Bool, _ name: String) throws {
      guard value else { throw AppError("check: " + name) }
      results.append("PASS " + name)
      write("RUNNING")
    }
    func mail() throws -> String {
      let file = docs.appendingPathComponent("fixture-mail.txt")
      let code = try String(contentsOf: file, encoding: .utf8)
      try FileManager.default.removeItem(at: file)
      return code
    }
    do {
      try expect(!validName("a") && validName("ios_tester") && !validName("a/b"), "username rules")
      try expect(validEmail("ios@example.com") && !validEmail("invalid"), "email rules")
      try expect(sixDigits("x0 12-3.456") == "012345", "one-time code including leading zero")
      try expect(validPassword("abcdefgh") && !validPassword("abc"), "password rules")
      try expect(
        bundled.dict.count == 34 && read(resource("openapi.json"))["paths"].dict.count > 80,
        "offline pages and API index")
      try expect(
        read(resource("initial.json")).items.count > 0
          && read(resource("releases.json")).array.count > 0, "offline discovery and releases")
      let data = Data("abc".utf8)
      let file = docs.appendingPathComponent("file.tmp")
      try data.write(to: file)
      defer { try? FileManager.default.removeItem(at: file) }
      try await verified(
        file, hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", count: 3)
      try expect(true, "verified file")
      var rejected = false
      do { try await verified(file, hash: "invalid", count: 3) } catch { rejected = true }
      try expect(rejected, "reject modified content")
      let name = "client_" + String(UUID().uuidString.prefix(7)).lowercased()
      let password = UUID().uuidString
      let addr = name + "@example.com"
      stage = "register"
      let response = try await app.register(name, password, addr)
      try expect(
        response["recoveryCodes"].strs.count == 8 && response["emailVerificationSent"].flag,
        "registration and mail handoff")
      stage = "app login"
      try await app.loginWithPassword(name, password)
      try expect(app.needsVerification, "unverified account detected")
      try expect(Vault.read()?.sessionID == app.session.str("sessionId"), "keychain round trip")
      let list = try await app.request("/api/auth/sessions")
      try expect(
        list.items.count == 1 && list.items.first?.str("kind") == "app", "no leftover web session")
      stage = "verify"
      let code = try mail()
      var bad = false
      do { try await app.verify(code == "123456" ? "123457" : "123456") } catch let e as ServerError
      { bad = e.code == "invalid_code" }
      try expect(bad && app.signed, "wrong code preserves login")
      try await app.sendCode(to: addr)
      try await app.verify(try mail())
      try expect(app.user["emailVerified"].flag, "resend and verify")
      let newAddress = "new-" + addr
      try await app.sendCode(to: newAddress)
      try await app.verify(try mail())
      try expect(app.user.str("email") == newAddress, "change verified email")
      stage = "profile"
      _ = try await app.request(
        "/api/auth/profile", "PATCH",
        [
          "displayName": "NCLR test", "bio": "community", "private": false,
          "preferences": ["new_follower": true],
        ])
      await app.refresh()
      try expect(app.user.str("displayName") == "NCLR test", "edit and reread profile")
      let restored = Store()
      await restored.refresh()
      try expect(restored.user.id == app.user.id && restored.signed, "restored session")
      stage = "token rotation"
      let before = app.account.credential?.refresh
      app.account.credential?.expires = .distantPast
      async let a = app.request("/api/auth/session")
      async let b = app.request("/api/auth/sessions")
      let (who, devices) = try await (a, b)
      try expect(
        who["user"].id == app.user.id && devices.items.count == 1
          && Vault.read()?.refresh != before, "concurrent refresh and token rotation")
      stage = "community"
      let post = try await app.request("/feed", "POST", ["kind": "share", "body": "Test activity"])
      let comments = "/feed/" + post.id + "/comments"
      let comment = try await app.request(comments, "POST", ["body": "Test reply"])
      _ = try await app.request("/comments/" + comment.id, "PATCH", ["body": "Revised reply"])
      _ = try await app.request("/reactions/post/" + post.id, "PUT", ["enabled": true])
      let thread = try await app.request(comments)
      try expect(
        thread.items.first?.str("body") == "Revised reply", "publish, react, comment, edit")
      _ = try await app.request("/comments/" + comment.id, "DELETE")
      let group = try await app.request(
        "/collections", "POST",
        ["name": "My pack", "description": "Saved projects", "public": true])
      let lib = try await app.request("/me/library")
      try expect(
        lib["collections"].array.contains { $0.id == group.id }, "create and read collection")
      _ = try await app.request("/collections/" + group.id, "DELETE")
      stage = "password and recovery"
      let replacement = UUID().uuidString
      _ = try await app.request(
        "/api/auth/password", "PATCH", ["current": password, "password": replacement])
      let reset = try await app.request(
        "/api/auth/recovery-codes", "POST", ["password": replacement])
      try expect(reset["recoveryCodes"].strs.count == 8, "password change and new recovery codes")
      _ = try await app.request("/api/auth/logout", "POST", [:])
      try expect(!app.signed && Vault.read() == nil, "logout clears keychain")
      let final = UUID().uuidString
      _ = try await app.request(
        "/api/auth/recover", "POST",
        ["username": name, "code": reset["recoveryCodes"].strs[0], "password": final])
      try await app.loginWithPassword(name, final)
      try expect(app.signed, "reset and login with a recovery code")
      stage = "close"
      _ = try await app.request(
        "/api/auth/close-account", "POST", ["action": "request-deletion", "confirm": true])
      try expect(!app.signed && Vault.read() == nil, "account closure")
      write("COMPLETED \(results.count)")
    } catch {
      let kind =
        (error as? ServerError)?.code ?? (error as? AppError)?.message
        ?? String((error as NSError).code)
      write("FAILED \(stage) \(kind)")
    }
  }
#endif
