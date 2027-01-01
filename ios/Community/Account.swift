import PhotosUI

import SwiftUI

struct PictureUpload: View {
  @EnvironmentObject var app: Store
  let title: String
  @Binding var hash: String
  var path = "/media"
  @State var photo: PhotosPickerItem?
  @State var busy = false
  @State var error = ""
  var body: some View {
    VStack(alignment: .leading) {
      HStack {
        if !hash.isEmpty { Artwork(hash: hash, size: 48, authenticated: true) }
        PhotosPicker(selection: $photo, matching: .images) { Label(title, systemImage: "photo") }
          .disabled(busy).buttonStyle(.borderless)
        if busy { ProgressView() }
        if !hash.isEmpty {
          Spacer()
          Button("移除") {
            hash = ""
            photo = nil
          }.buttonStyle(.borderless)
        }
      }
      ErrorText(error)
    }.onChange(of: photo) { _, value in
      guard let value else { return }
      Task {
        busy = true
        error = ""
        defer { busy = false }
        do {
          guard let raw = try await value.loadTransferable(type: Data.self),
            let img = UIImage(data: raw)
          else { throw AppError("无法读取图片") }
          let side: CGFloat = path.hasSuffix("avatar") ? 512 : 1600
          let factor = min(1, side / max(1, max(img.size.width, img.size.height)))
          let sz = CGSize(width: img.size.width * factor, height: img.size.height * factor)
          let fmt = UIGraphicsImageRendererFormat()
          fmt.scale = 1
          let rendered = UIGraphicsImageRenderer(size: sz, format: fmt).image { _ in
            img.draw(in: CGRect(origin: .zero, size: sz))
          }
          var jpeg = Data()
          for q in [0.84, 0.70, 0.54, 0.40, 0.25] {
            jpeg = rendered.jpegData(compressionQuality: CGFloat(q)) ?? Data()
            if jpeg.count <= (path.hasSuffix("avatar") ? 150 * 1024 : 5 * 1024 * 1024) { break }
          }
          guard !jpeg.isEmpty else { throw AppError("图片压缩失败") }
          let file = FileManager.default.temporaryDirectory.appendingPathComponent(
            UUID().uuidString + ".jpg")
          try jpeg.write(to: file)
          defer { try? FileManager.default.removeItem(at: file) }
          let res = try await app.request(
            path, "POST", upload: file,
            headers: ["Content-Type": "image/jpeg", "Content-Length": String(jpeg.count)])
          hash = res.str("hash")
        } catch { self.error = error.localizedDescription }
      }
    }
  }
}
struct Account: View {
  @EnvironmentObject var app: Store
  @AppStorage("theme") var theme = "system"
  @AppStorage("language") var lang = "zh"
  @State var quit = false
  var body: some View {
    List {
      Section {
        if app.signed {
          NavigationLink {
            Profile(username: app.user.str("username"))
          } label: {
            HStack(spacing: 14) {
              Artwork(hash: app.user.str("avatar"), size: 64)
              VStack(alignment: .leading, spacing: 5) {
                Text(app.user.first("displayName", "username")).font(.title3.bold())
                Text("@" + app.user.str("username")).font(.subheadline).foregroundStyle(.secondary)
                if app.user["emailVerified"].flag {
                  Label("邮箱已验证", systemImage: "checkmark.seal.fill").font(.caption).foregroundStyle(
                    green)
                }
              }
            }.padding(.vertical, 7)
          }
          if !app.user["emailVerified"].flag {
            NavigationLink {
              VerifyEmail(address: app.user.str("email"))
            } label: {
              LabelRow("envelope.badge", "验证邮箱，解锁社区互动")
            }
          }
        } else {
          Button {
            app.login = true
          } label: {
            WelcomeCard(icon: "person.fill", title: "登录 NCLR", subtitle: "把喜欢的模组放进收藏，随时接着看。")
          }.buttonStyle(.plain).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
          HStack {
            Button("创建账号") {
              app.authMode = 1
              app.login = true
            }
            Spacer()
            Button("找回密码") {
              app.authMode = 2
              app.login = true
            }
          }.buttonStyle(.borderless).font(.subheadline.weight(.semibold)).listRowBackground(
            Color.clear)
        }
      }
      if app.signed {
        Section {
          NavigationLink {
            Notifications()
          } label: {
            LabelRow("bell", "通知")
          }.badge(app.unread)
          NavigationLink {
            People(path: "/me/following")
          } label: {
            LabelRow("person.2", "我的关注")
          }
          NavigationLink {
            EditProfile()
          } label: {
            LabelRow("person.crop.circle", "编辑资料与偏好")
          }
          NavigationLink {
            AccountSecurity()
          } label: {
            LabelRow("lock", "账号与安全")
          }
        }
        Section("创作与管理") {
          NavigationLink {
            Developer()
          } label: {
            LabelRow("hammer", "开发者中心")
          }
          if app.creator {
            NavigationLink {
              Workspace()
            } label: {
              LabelRow("shippingbox", "创作者工作台")
            }
          }
          if app.moderator {
            NavigationLink {
              Admin()
            } label: {
              LabelRow("checkmark.shield", "管理后台")
            }
          }
        }
      }
      Section {
        Picker("外观", selection: $theme) {
          Text("跟随系统").tag("system")
          Text("浅色").tag("light")
          Text("深色").tag("dark")
        }
        Picker("文档与导航语言", selection: $lang) {
          Text("简体中文").tag("zh")
          Text("English").tag("en")
        }
      }
      Section {
        NavigationLink {
          IssueComposer()
        } label: {
          LabelRow("bubble.left", "意见与反馈")
        }
        ForEach(["terms", "privacy", "guidelines"], id: \.self) { key in
          NavigationLink {
            Policy(kind: key)
          } label: {
            LabelRow(key == "privacy" ? "hand.raised" : "doc.text", policyTitle(key))
          }
        }
      }
      if app.signed { Button("退出登录", role: .destructive) { quit = true } }
      Text("NCLR 社区 2.1.0").font(.caption).foregroundStyle(.secondary).listRowBackground(
        Color.clear)
    }.navigationTitle(text("我的", "Profile")).refreshable { await app.refresh() }
      .confirmationDialog("退出当前账号？", isPresented: $quit) {
        Button("退出登录", role: .destructive) { app.perform("/api/auth/logout", message: "已退出") }
      }
  }
}
struct AccountSecurity: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  @State var action = ""
  var body: some View {
    List {
      Section("登录与验证") {
        NavigationLink {
          VerifyEmail(address: app.user.str("email"))
        } label: {
          VStack(alignment: .leading, spacing: 6) {
            LabelRow("envelope", app.user["emailVerified"].flag ? "更换已验证邮箱" : "验证邮箱")
            Text(app.user.str("email")).font(.caption).foregroundStyle(.secondary)
              .privacySensitive()
          }
        }
        NavigationLink("修改密码") { PasswordForm() }
        NavigationLink("更新恢复码") { PasswordForm(recovery: true) }
        NavigationLink("登录设备") { DeviceSessions() }
        if app.user["githubBound"].flag { LabeledContent("GitHub", value: "已绑定") }
      }
      Section {
        Button("停用账号", role: .destructive) { action = "disable" }
        Button("申请删除账号", role: .destructive) { action = "request-deletion" }
      } footer: {
        Text("两项操作都会立即停用账号并退出所有设备。删除申请由社区处理。")
      }
    }.navigationTitle("账号与安全")
      .confirmationDialog(
        action == "disable" ? "停用此账号并退出所有设备？" : "停用账号并提交删除申请？",
        isPresented: Binding(get: { !action.isEmpty }, set: { if !$0 { action = "" } }),
        titleVisibility: .visible, presenting: action
      ) { op in
        Button(op == "disable" ? "确认停用" : "确认申请删除", role: .destructive) {
          app.perform("/api/auth/close-account", "POST", ["action": op, "confirm": true]) {
            dismiss()
          }
        }
      }
  }
}
struct PasswordForm: View {
  var recovery = false
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  @State private var current = ""
  @State private var newValue = ""
  @State private var confirm = ""
  @State private var error = ""
  @State private var submitting = false
  @State private var ask = false
  @State private var codes = [String]()
  var body: some View {
    Group {
      if codes.isEmpty {
        Form {
          Section {
            SecureField("当前密码", text: $current).textContentType(.password)
            if !recovery {
              SecureField("新密码，至少 8 位", text: $newValue).textContentType(.newPassword)
              SecureField("确认新密码", text: $confirm).textContentType(.newPassword)
            }
          } footer: {
            Text(recovery ? "新恢复码生成后，旧恢复码立即失效。" : "修改成功后，其他设备将自动退出。")
          }
          ErrorText(error)
          Button(recovery ? "生成新恢复码" : "保存密码") { ask = true }.disabled(
            submitting || current.isEmpty || (!recovery && !validPassword(newValue)))
        }
      } else {
        BackupCodes(codes: codes) { dismiss() }
      }
    }.navigationTitle(recovery ? "更新恢复码" : "修改密码")
      .navigationBarBackButtonHidden(!codes.isEmpty || submitting)
      .confirmationDialog(
        recovery ? "使旧恢复码失效？" : "保存新密码并退出其他设备？", isPresented: $ask, titleVisibility: .visible
      ) {
        Button("确认") { Task { await save() } }
      }
  }
  func save() async {
    guard !submitting else { return }
    submitting = true
    error = ""
    defer { submitting = false }
    do {
      if recovery {
        codes = try await app.request("/api/auth/recovery-codes", "POST", ["password": current])[
          "recoveryCodes"
        ].strs
        current = ""
      } else {
        guard confirm == newValue else { throw AppError("两次输入的新密码不一致。") }
        _ = try await app.request(
          "/api/auth/password", "PATCH", ["current": current, "password": newValue])
        current = ""
        newValue = ""
        confirm = ""
        await app.refresh()
        app.revision += 1
        app.show("密码已修改")
        dismiss()
      }
    } catch { self.error = error.localizedDescription }
  }
}
struct DeviceSessions: View {
  @EnvironmentObject var app: Store
  @State private var revoke = ""
  var body: some View {
    List {
      Loader("/api/auth/sessions") { d in
        Rows(d.items) { s in
          let here = s.id == app.session.str("sessionId")
          HStack(spacing: 12) {
            Image(systemName: s.str("kind") == "app" ? "iphone" : "desktopcomputer").font(.title2)
              .foregroundStyle(green)
            VStack(alignment: .leading, spacing: 5) {
              Text(s.str("label")).font(.headline)
              Text("登录于 " + String(s.str("createdAt").prefix(10))).font(.caption).foregroundStyle(
                .secondary)
              if s["expires"].n > 0 {
                Text(
                  "有效至 "
                    + Date(timeIntervalSince1970: TimeInterval(s["expires"].n)).formatted(
                      date: .abbreviated, time: .omitted)
                ).font(.caption).foregroundStyle(.secondary)
              }
            }
            Spacer()
            if here {
              Text("本机").font(.caption).foregroundStyle(green)
            } else {
              Button("退出", role: .destructive) { revoke = s.id }.buttonStyle(.borderless)
            }
          }
        }
        if d.items.count > 1 { Button("退出其他所有设备", role: .destructive) { revoke = "all" } }
      }
    }.navigationTitle("登录设备").refreshable { app.revision += 1 }
      .confirmationDialog(
        "确认让选中的设备退出？",
        isPresented: Binding(get: { !revoke.isEmpty }, set: { if !$0 { revoke = "" } }),
        titleVisibility: .visible, presenting: revoke
      ) { id in
        Button("退出", role: .destructive) {
          app.perform(
            "/api/auth/sessions" + (id == "all" ? "" : "/" + escape(id)), "DELETE", message: "已退出")
        }
      }
  }
}
struct EditProfile: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  @State var name = ""
  @State var bio = ""
  @State var avatar = ""
  @State var cover = ""
  @State var hidden = false
  @State var prefs = [String: Bool]()
  let options = [
    "review_result": "审核结果", "published": "发布成功", "version_update": "版本更新", "comment_reply": "评论回复",
    "new_follower": "新关注者", "feedback_result": "反馈结果", "feedback_received": "新反馈",
    "version_revoked": "版本撤销",
  ]
  var body: some View {
    Form {
      Section("个人资料") {
        TextField("昵称", text: $name)
        TextField("简介", text: $bio, axis: .vertical)
        PictureUpload(title: "头像", hash: $avatar, path: "/media/avatar")
        ForEach(["pendingAvatar", "pendingBackground"], id: \.self) { k in
          if !app.user.str(k).isEmpty {
            HStack {
              Artwork(hash: app.user.str(k))
              Text(k == "pendingAvatar" ? "头像审核中" : "背景审核中")
            }
          }
        }
        PictureUpload(title: "背景", hash: $cover)
        Toggle("隐藏主页资料与活动", isOn: $hidden)
      }
      Section("通知偏好") {
        ForEach(options.keys.sorted(), id: \.self) { key in
          Toggle(
            options[key]!, isOn: Binding(get: { prefs[key] ?? true }, set: { prefs[key] = $0 }))
        }
      }
      Button("保存") {
        var d: [String: Any] = [
          "displayName": name, "bio": bio, "private": hidden, "preferences": prefs,
        ]
        if avatar != app.user.str("avatar") {
          d["avatar"] = avatar.isEmpty ? NSNull() as Any : avatar
        }
        if cover != app.user.str("background") {
          d["background"] = cover.isEmpty ? NSNull() as Any : cover
        }
        app.perform("/api/auth/profile", "PATCH", d) { dismiss() }
      }.disabled(name.isEmpty)

    }.navigationTitle("编辑资料").onAppear {
      let u = app.user
      name = u.str("displayName")
      bio = u.str("bio")
      hidden = u["private"].flag
      avatar = u.str("avatar")
      cover = u.str("background")
      prefs = u["preferences"].dict as? [String: Bool] ?? [:]
    }
  }
}
let notificationNames = [
  "published": "发布成功", "version_update": "有新版本", "review_result": "审核结果",
  "version_revoked": "版本已撤销",
  "comment_reply": "收到回复", "new_follower": "有人关注了你", "feedback_result": "反馈进展",
  "feedback_received": "新反馈",
  "developer_application_received": "开发者申请", "developer_application_result": "开发者申请结果",
  "profile_image_submitted": "资料图片待审核",
  "profile_image_result": "资料图片审核结果", "announcement": "社区公告", "review_pending": "待审核项目",
]
struct Notifications: View {
  @EnvironmentObject var app: Store
  var body: some View {
    List {
      Button("全部标为已读") { app.perform("/notifications/read", "POST", ["all": true]) }
      Loader("/notifications") { d in
        if d.items.isEmpty { Text("暂无通知") }
        Rows(d.items) { n in
          let x = n["data"]
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              if !n["readAt"].exists { Circle().fill(green).frame(width: 7, height: 7) }
              Text(notificationNames[n.str("kind")] ?? n.str("kind")).font(.subheadline.bold())
              Spacer()
              Text(String(n.str("createdAt").prefix(10))).font(.caption).foregroundStyle(.secondary)
            }
            Text(
              [
                "title", "username", "project", "version", "message", "note", "reason", "status",
                "body",
              ].map {
                x.str($0)
              }.filter { !$0.isEmpty }.joined(separator: " · "))
            if !x.str("project").isEmpty {
              NavigationLink("查看项目") { Project(slug: x.str("project")) }
            }
            if !n["readAt"].exists {
              Button("标为已读") { app.perform("/notifications/read", "POST", ["id": n.id]) }
                .buttonStyle(.borderless)
            }
          }
        }
      }
    }.navigationTitle("通知")
  }
}
