import SwiftUI

func validName(_ name: String) -> Bool {
  name.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$", options: .regularExpression) != nil
}
func validEmail(_ s: String) -> Bool {
  s.count <= 254 && s.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
}
func validPassword(_ s: String) -> Bool { (8...256).contains(s.utf16.count) }
func sixDigits(_ value: String) -> String {
  String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
}
struct AuthForm: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  @Environment(\.accessibilityReduceMotion) var reduce
  @State var mode = 0
  @State private var name = ""
  @State private var password = ""
  @State private var confirm = ""
  @State private var email = ""
  @State private var recovery = ""
  @State private var error = ""
  @State private var success = ""
  @State private var busy = false
  @State private var codes = [String]()
  @State private var verify = false
  @State private var sentAt: Date?
  @State private var deliveryFailed = false
  @State private var agreed = false
  @State private var oauth = GitHubAuthorization()
  @FocusState private var focused: Field?
  enum Field: Hashable { case username, address, password, repeatPassword, recovery }
  var username: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
  var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
  var invalid: String {
    if !validName(username) { return "用户名为 3–32 位，以字母或数字开头，可包含下划线和连字符。" }
    if mode == 1 {
      if app.caps["features"]["registration"].exists && !app.caps["features"]["registration"].flag {
        return "社区暂时关闭了注册。"
      }
      if !validEmail(address) { return "请输入有效的邮箱地址。" }
      if !agreed { return "请先阅读并同意服务条款和隐私政策。" }
    }
    if mode == 2 && recovery.range(of: "^[A-Za-z0-9_-]{24}$", options: .regularExpression) == nil {
      return "请输入完整的 24 位恢复码。"
    }
    if mode != 0 && !validPassword(password) { return "密码长度需为 8–256 位。" }
    if mode != 0 && confirm != password { return "两次输入的密码不一致。" }
    return password.isEmpty ? "请输入密码。" : ""
  }
  var body: some View {
    Group {
      if !codes.isEmpty {
        BackupCodes(codes: codes) {
          codes = []
          if app.signed {
            verify = true
          } else {
            mode = 0
            success = "注册成功，请登录后继续验证邮箱。"
          }
        }
      } else if verify {
        VerifyEmail(
          address: app.user.str("email"), sentAt: sentAt, deliveryFailed: deliveryFailed,
          onDone: { dismiss() })
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            WelcomeCard(
              icon: ["person.fill", "person.badge.plus", "key.fill"][mode],
              title: ["欢迎回来", "加入 NCLR", "找回账号"][mode],
              subtitle: ["同步收藏，继续关注你喜欢的模组。", "用常用邮箱接收六位验证码。", "准备好注册时保存的恢复码。"][mode])
            Picker("账号操作", selection: $mode) {
              Text("登录").tag(0)
              Text("注册").tag(1)
              Text("找回").tag(2)
            }.pickerStyle(.segmented)
            fields
            if mode == 1 {
              HStack(spacing: 6) {
                Button {
                  agreed.toggle()
                } label: {
                  Image(systemName: agreed ? "checkmark.circle.fill" : "circle").font(.title3)
                    .frame(width: 30, height: 34)
                }.accessibilityLabel("同意条款").accessibilityValue(agreed ? "已同意" : "未同意")
                Text("我已阅读并同意")
                NavigationLink("服务条款") { Policy(kind: "terms") }
                NavigationLink("隐私政策") { Policy(kind: "privacy") }
              }.font(.footnote)
            }
            ErrorText(error)
            if !success.isEmpty {
              Label(success, systemImage: "checkmark.circle").foregroundStyle(green)
            }
            ActionButton(title: ["登录", "注册并发送验证码", "重设密码"][mode], busy: busy) {
              Task { await submit() }
            }
            if mode == 0 && app.caps["oauth"].flag {
              Button("使用 GitHub 登录") { Task { await github() } }.frame(maxWidth: .infinity)
            }
          }.disabled(busy).frame(maxWidth: 510).padding(20)
        }.scrollDismissesKeyboard(.interactively)
          .onChange(of: mode) { _, _ in
            focused = nil
            error = ""
            success = ""
            password = ""
            confirm = ""
            recovery = ""
            agreed = false
          }
          .animation(reduce ? nil : .snappy, value: mode)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("取消") { dismiss() }.disabled(busy)
            }
          }
      }
    }.interactiveDismissDisabled(busy || !codes.isEmpty)
      .background(surface.ignoresSafeArea())
      .navigationBarTitleDisplayMode(.inline)
  }
  var fields: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Image(systemName: "person").foregroundStyle(green)
        TextField("用户名", text: $name).textContentType(.username).focused(
          $focused, equals: .username
        ).submitLabel(.next).onSubmit {
          focused = mode == 1 ? .address : mode == 2 ? .recovery : .password
        }
      }
      if mode == 1 {
        Divider()
        HStack {
          Image(systemName: "envelope").foregroundStyle(green)
          TextField("邮箱地址", text: $email).keyboardType(.emailAddress).textContentType(.emailAddress)
            .focused($focused, equals: .address).submitLabel(.next).onSubmit { focused = .password }
        }
      }
      if mode == 2 {
        Divider()
        SecureField("24 位一次性恢复码", text: $recovery).focused($focused, equals: .recovery).submitLabel(
          .next
        ).onSubmit { focused = .password }
      }
      Divider()
      HStack {
        Image(systemName: "lock").foregroundStyle(green)
        SecureField(mode == 0 ? "密码" : "新密码，至少 8 位", text: $password).textContentType(
          mode == 0 ? .password : .newPassword
        ).focused($focused, equals: .password).submitLabel(mode == 0 ? .go : .next).onSubmit {
          if mode == 0 { Task { await submit() } } else { focused = .repeatPassword }
        }
      }
      if mode != 0 {
        Divider()
        SecureField("再次输入密码", text: $confirm).textContentType(.newPassword).focused(
          $focused, equals: .repeatPassword
        ).submitLabel(.go).onSubmit { Task { await submit() } }
      }
    }.autocorrectionDisabled().textInputAutocapitalization(.never).padding(4).panel()
  }
  func github() async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    do {
      try await oauth.signIn(app)
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
  func submit() async {
    guard !busy else { return }
    focused = nil
    success = ""
    error = invalid
    guard error.isEmpty else { return }
    busy = true
    defer { busy = false }
    do {
      if mode == 2 {
        _ = try await app.request(
          "/api/auth/recover", "POST",
          ["username": username, "code": recovery, "password": password])
        mode = 0
        password = ""
        confirm = ""
        recovery = ""
        error = ""
        Task {
          try? await Task.sleep(for: .milliseconds(180))
          success = "密码已重设，请用新密码登录。"
        }
        return
      }
      if mode == 1 {
        let result = try await app.register(username, password, address)
        deliveryFailed = !result["emailVerificationSent"].flag
        sentAt = deliveryFailed ? nil : Date()
        let backup = result["recoveryCodes"].strs
        do { try await app.loginWithPassword(username, password) } catch {
          self.error = "注册成功，保存恢复码后请重新登录。" + error.localizedDescription
        }
        password = ""
        confirm = ""
        codes = backup
        if codes.isEmpty { if app.signed { verify = true } else { mode = 0 } }
      } else {
        try await app.loginWithPassword(username, password)
        password = ""
        if app.needsVerification { verify = true } else { dismiss() }
      }
    } catch { self.error = error.localizedDescription }
  }
}
extension Store {
  func register(_ name: String, _ password: String, _ email: String) async throws -> J {
    try await request(
      "/api/auth/register", "POST", ["username": name, "password": password, "email": email])
  }
  func sendCode(to email: String) async throws {
    _ = try await request("/api/auth/email", "POST", ["email": email])
  }
  func verify(_ code: String) async throws {
    _ = try await request("/api/auth/email/verify", "POST", ["code": code])
    await refresh()
  }
}
struct VerifyEmail: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) private var dismiss
  @State var address: String
  @State var sentAt: Date?
  var deliveryFailed = false
  var onDone: (() -> Void)? = nil
  @State private var code = ""
  @State private var error = ""
  @State private var sending = false
  @State private var checkingCode = false
  @State private var previous = ""
  @State private var complete = false
  @FocusState private var focus: Bool
  var target: String { address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
  var busy: Bool { sending || checkingCode }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        WelcomeCard(
          icon: complete ? "checkmark.seal.fill" : "envelope.open.fill",
          title: complete ? "邮箱已验证" : app.user["emailVerified"].flag ? "更换邮箱" : "验证邮箱",
          subtitle: complete ? "可以继续使用社区功能了。" : "验证码 10 分钟内有效，请使用最新邮件中的数字。")
        if complete {
          Text(target).privacySensitive()
          ActionButton(title: "完成") { finish() }
        } else {
          VStack(alignment: .leading, spacing: 14) {
            TextField("接收验证码的邮箱", text: $address).textContentType(.emailAddress)
              .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(
                .emailAddress
              ).privacySensitive().disabled(busy)
            Divider()
            TimelineView(.periodic(from: .now, by: 1)) { time in
              let wait = max(0, Int(ceil(60 - time.date.timeIntervalSince(sentAt ?? .distantPast))))
              Button(
                sending ? "发送中…" : wait > 0 ? "\(wait) 秒后可重发" : sentAt == nil ? "发送验证码" : "重新发送验证码"
              ) { Task { await send() } }
              .disabled(wait > 0 || busy || !validEmail(target))
            }
          }.panel()
          if let sentAt, previous == target {
            Label("验证码已发送，请检查收件箱和垃圾邮件。", systemImage: "paperplane.fill").foregroundStyle(green)
              .font(.footnote)
            Text("发送时间 \(sentAt.formatted(date:.omitted,time:.shortened))").font(.caption)
              .foregroundStyle(.secondary)
          } else if deliveryFailed && sentAt == nil {
            Text("注册已完成，但邮件服务没有成功发出验证码。请点上方按钮重新发送。").font(.footnote).foregroundStyle(.orange)
          } else if !app.user["emailVerified"].flag {
            Text("已有邮件可直接填码，未收到可点发送验证码。").font(.footnote).foregroundStyle(.secondary)
          }
          TextField("六位验证码", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
            .focused($focus)
            .font(.title2.monospacedDigit().bold()).tracking(code.isEmpty ? 0 : 9)
            .multilineTextAlignment(.center)
            .onChange(of: code) { _, v in
              code = sixDigits(v)
              error = ""
            }.padding(6).panel().privacySensitive()
          ErrorText(error)
          ActionButton(title: "确认验证", busy: checkingCode) { Task { await check() } }.disabled(
            code.count != 6 || sending || !validEmail(target)
              || (previous.isEmpty
                ? target != app.user.str("email").lowercased() : previous != target)
          )
        }
      }.frame(maxWidth: 510).padding(20)
    }.scrollDismissesKeyboard(.interactively)
      .onAppear { if sentAt != nil && previous.isEmpty { previous = target } }
      .onChange(of: address) { _, _ in
        code = ""
        error = ""
      }
      .background(surface.ignoresSafeArea()).interactiveDismissDisabled(busy)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          if !complete { Button("稍后") { finish() }.disabled(busy) }
        }
        ToolbarItemGroup(placement: .keyboard) {
          Spacer()
          Button("完成") { focus = false }
        }
      }.sensoryFeedback(.success, trigger: complete)
  }
  func finish() { if let onDone { onDone() } else { dismiss() } }
  func send() async {
    guard !busy else { return }
    let requested = target
    sending = true
    error = ""
    defer { sending = false }
    do {
      try await app.sendCode(to: requested)
      previous = requested
      sentAt = Date()
      code = ""
      focus = true
    } catch { self.error = error.localizedDescription }
  }
  func check() async {
    guard !busy else { return }
    checkingCode = true
    error = ""
    focus = false
    defer { checkingCode = false }
    do {
      try await app.verify(code)
      address = app.user.str("email")
      code = ""
      complete = true
    } catch { self.error = error.localizedDescription }
  }
}
struct BackupCodes: View {
  let codes: [String]
  var done: () -> Void
  @Environment(\.scenePhase) var scene
  @State private var copied = false
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 17) {
        WelcomeCard(icon: "key.fill", title: "保存恢复码", subtitle: "每个恢复码只可使用一次，关闭后无法再次查看。")
        Text("请将这些恢复码存进密码管理器。不要发给其他人。").font(.subheadline)
        VStack(alignment: .leading, spacing: 11) {
          ForEach(codes, id: \.self) { s in
            Text(s).font(.body.monospaced()).minimumScaleFactor(0.7).lineLimit(1)
          }
        }.frame(maxWidth: .infinity).privacySensitive().blur(radius: scene == .active ? 0 : 16)
          .panel()
        Button(copied ? "已复制，2 分钟后清除" : "复制全部恢复码") {
          UIPasteboard.general.setItems(
            [["public.utf8-plain-text": codes.joined(separator: "\n")]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
          copied = true
        }
        ActionButton(title: "已安全保存，继续", action: done)
      }.frame(maxWidth: 510).padding(20)
    }.interactiveDismissDisabled(true)
  }
}
