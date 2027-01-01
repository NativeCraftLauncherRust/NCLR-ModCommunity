import CryptoKit

import SwiftUI

import UniformTypeIdentifiers

struct Developer: View {
  @EnvironmentObject var app: Store
  @State var why = ""
  @State var experience = ""
  @State var plan = ""
  var body: some View {
    Form {
      Loader("/developers/me") { d in
        if app.creator || d["developer"].flag {
          NavigationLink("创作者工作台") { Workspace() }
        } else {
          if d["application"].exists {
            Text(d["application"].first("status", "state"))
            Text(d["application"].first("note", "reason"))
          }
          TextField("申请理由，至少 20 字", text: $why, axis: .vertical).lineLimit(4...12)
          TextField("开发经历", text: $experience, axis: .vertical)
          TextField("开发计划", text: $plan, axis: .vertical)
          Button("提交申请") {
            app.perform(
              "/developers/applications", "POST",
              ["motivation": why, "experience": experience, "plan": plan])
          }.disabled(why.count < 20 || d["application"].str("status") == "pending")
        }
      }
      NavigationLink("开发 SDK") { Article(path: "/docs/sdk/") }

    }.navigationTitle("开发者")
  }
}
struct Workspace: View {
  var body: some View {
    List {
      Section { NavigationLink("发布新模组") { Publish() } }
      Section("统计与反馈") {
        Loader("/workspace/overview") { d in
          Metrics(data: d["metrics"])
          Rows(d["feedback"].array) { x in
            NavigationLink(x.str("name") + " · " + x.str("body")) { FeedbackThread(item: x) }
          }
        }
      }
      Section("管理项目") {
        Loader("/workspace/projects") { d in
          Rows(d.items) { p in
            NavigationLink {
              Manage(slug: p.str("slug"))
            } label: {
              HStack {
                Artwork(hash: p.str("icon"), size: 40)
                Text(p.str("name"))
                Spacer()
                Text(p.str("status")).font(.caption)
              }
            }
          }
        }
      }
    }.navigationTitle("创作者工作台")
  }
}
struct Metrics: View {
  let data: J
  let names = [
    "published": "已发布", "transfers": "下载", "favorites": "收藏", "pending": "待审核", "users": "用户",
    "versions": "版本", "projects": "项目", "reports": "举报", "comments": "评论", "posts": "动态",
    "storage": "存储", "jobs": "任务",
  ]
  var body: some View {
    ForEach(data.dict.keys.sorted(), id: \.self) { k in
      LabeledContent(names[k] ?? k, value: data.str(k))
    }
  }
}
struct Manage: View {
  @EnvironmentObject var app: Store
  let slug: String
  @State private var renamed = ""
  @State var member = ""
  @State var archive = ""
  @State var visibility = ""
  @State var confirm = false
  var body: some View {
    let path = "/workspace/projects/" + escape(renamed.isEmpty ? slug : renamed)
    List {
      Loader(path) { d in
        Section {
          NavigationLink("编辑项目信息") {
            Publish(original: d["project"], editing: true, onRename: { renamed = $0 })
          }
          NavigationLink("发布新版本") { Publish(original: d["project"]) }
          NavigationLink("发布令牌") { Tokens(path: path + "/publish-tokens") }

          Menu("更改可见性") {
            ForEach(["published", "unlisted", "archived"], id: \.self) { v in
              Button(v) {
                visibility = v
                confirm = true
              }
            }
          }
        }
        Section("维护者") {
          Rows(d["members"].array) { m in
            HStack {
              Text(m.str("username"))
              Spacer()
              Button("移除", role: .destructive) {
                member = m.str("username")
                visibility = "remove"
                confirm = true
              }
            }
          }
          TextField("用户名", text: $member).textInputAutocapitalization(.never)
          Button("添加维护者") {
            visibility = "add"
            confirm = true
          }.disabled(member.isEmpty)
        }
        Section("版本") {
          Rows(d["versions"].array) { v in
            HStack {
              Text(v.str("version"))
              Text(v.str("status")).foregroundStyle(.secondary)
              Spacer()
              if v.str("status") == "published" {
                Button("归档") {
                  archive = v.id
                  visibility = "archive"
                  confirm = true
                }
              }
            }
          }
        }
        Section("项目记录") {
          ForEach(["reviews", "analytics", "favoriteHistory"], id: \.self) { k in
            NavigationLink(
              ["reviews": "审核记录", "analytics": "访问与下载", "favoriteHistory": "收藏变化"][k]!
            ) { List { Rows(d[k].array) { x in Metrics(data: x) } }.navigationTitle(slug) }
          }
        }
      }
    }.navigationTitle(renamed.isEmpty ? slug : renamed).confirmationDialog(
      "确认 \(visibility)？", isPresented: $confirm, titleVisibility: .visible
    ) {
      Button("确认") {
        switch visibility {
        case "archive": app.perform("/workspace/versions/" + archive + "/archive")
        case "remove", "add":
          app.perform(
            path + "/members/" + escape(member), "PUT", ["maintainer": visibility == "add"]
          ) { member = "" }
        default: app.perform(path + "/status", "PATCH", ["status": visibility])
        }
      }
    }
  }
}
struct Tokens: View {
  @EnvironmentObject var app: Store
  let path: String
  @State var label = ""
  @State var token = ""
  @State var remove = ""
  var body: some View {
    Form {
      TextField("令牌名称", text: $label)
      Button("创建令牌") {
        Task {
          do {
            token = try await app.request(path, "POST", ["name": label]).str("token")
            app.revision += 1
            label = ""
          } catch { app.problem = error.localizedDescription }
        }
      }.disabled(label.isEmpty)
      if !token.isEmpty {
        Section("仅本次显示，请安全保存") {
          Text(token).privacySensitive().textSelection(.enabled)
          Button("隐藏") { token = "" }
        }
      }
      Loader(path) { d in
        Rows(d.items) { i in
          HStack {
            Text(i.str("name"))
            Spacer()
            Button("撤销", role: .destructive) { remove = i.id }
          }
        }
      }
      NavigationLink("自动投稿文档") { Article(path: "/docs/community/publish/") }
    }.navigationTitle("发布令牌").confirmationDialog(
      "撤销后将不可恢复", isPresented: Binding(get: { !remove.isEmpty }, set: { if !$0 { remove = "" } }),
      presenting: remove
    ) { id in Button("撤销", role: .destructive) { app.perform(path + "/" + id, "DELETE") } }
  }
}
struct Publish: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  var original = J(), editing = false
  @State var slug = ""
  @State var name = ""
  @State var summary = ""
  @State var descriptionText = ""
  @State var category = "utility"
  @State var license = ""
  @State var tags = ""
  @State var source = ""
  @State var issues = ""
  @State var icon = ""
  @State var shot = ""
  @State var screens = [String]()
  @State var channel = "stable"
  @State var changelog = ""
  @State var platforms: Set<String> = ["ios", "ipados"]
  @State var games = ""
  @State var versions = ""
  @State var official = false
  @State var choose = false
  @State var busy = false
  @State var upload = J()
  @State var error = ""
  @State var confirm = false
  var onRename: ((String) -> Void)? = nil
  @State var draft = false
  @State var initialized = false
  @State var selected: URL?
  @State var key = UUID().uuidString
  @State var job: Task<Void, Never>?
  var creating: Bool { !original.exists }
  var body: some View {
    Form {
      if !editing { fileSection }
      if creating || editing { metadata }
      if !editing { release }
      ErrorText(error)
      if creating { Toggle("保存为草稿", isOn: $draft) }
      Button(editing ? "保存更改" : draft ? "保存草稿" : app.admin ? "直接发布" : "提交审核") { confirm = true }
        .disabled(busy || (!editing && upload.str("status") != "ready"))

    }.navigationTitle(editing ? "编辑项目" : creating ? "发布模组" : "新版本")
      .onAppear {
        if !initialized {
          initialized = true
          populate()
        }
      }
      .fileImporter(isPresented: $choose, allowedContentTypes: [.data]) { result in
        do {
          let file = try result.get()
          selected = file
          key = UUID().uuidString
          job = Task { await send(file) }
        } catch { self.error = error.localizedDescription }
      }
      .onDisappear { job?.cancel() }
      .confirmationDialog("确认提交？管理员提交可能立即公开。", isPresented: $confirm, titleVisibility: .visible) {
        Button("确认") { Task { await submit() } }
      }
  }
  @ViewBuilder var fileSection: some View {
    Section("模组文件") {
      if !upload.exists && !busy {
        Button("从文件选择 .hmod") { choose = true }
        if let selected { Button("重试同一上传") { job = Task { await send(selected) } } }
      }
      if busy { ProgressView("正在传输或校验…") }
      if upload.exists {
        Text(upload.str("name") + " · " + upload.str("status"))
        if upload["metadata"].exists {
          DisclosureGroup("清单") {
            Text(upload["metadata"].pretty).font(.caption.monospaced()).textSelection(.enabled)
          }
        }
        if !busy && upload.str("status") != "ready" {
          Button("刷新扫描状态") {
            job = Task { do { try await scan() } catch { self.error = error.localizedDescription } }
          }
        }
      }
      if busy || upload.exists {
        Button("取消上传", role: .destructive) {
          job?.cancel()
          let id = upload.id
          if !id.isEmpty { app.perform("/uploads/" + id, "DELETE", message: "已取消") }
          upload = J()
          selected = nil
          busy = false
        }
      }
    }
  }
  @ViewBuilder var metadata: some View {
    Section("基本信息") {
      TextField("项目标识", text: $slug).textInputAutocapitalization(.never).autocorrectionDisabled()
      TextField("名称", text: $name)
      TextField("摘要", text: $summary, axis: .vertical)
      TextField("项目说明", text: $descriptionText, axis: .vertical).lineLimit(4...16)
      Picker("分类", selection: $category) {
        ForEach(app.categoryLabels.keys.sorted(), id: \.self) { k in
          Text(app.categoryLabels[k] ?? k).tag(k)
        }
      }
      TextField("授权协议", text: $license)
      TextField("标签，逗号分隔", text: $tags)
      TextField("源代码 URL", text: $source).keyboardType(.URL).textInputAutocapitalization(.never)
      TextField("问题追踪 URL", text: $issues).keyboardType(.URL).textInputAutocapitalization(.never)
      if creating && app.admin { Toggle("官方项目", isOn: $official) }
    }
    Section("图片") {
      PictureUpload(title: "上传图标", hash: $icon)
      ForEach(screens, id: \.self) { h in
        HStack {
          Artwork(hash: h)
          Button("移除") { screens.removeAll { $0 == h } }
        }
      }
      if screens.count < 8 {
        PictureUpload(title: "添加截图", hash: $shot).onChange(of: shot) { _, s in
          if !s.isEmpty && !screens.contains(s) {
            screens.append(s)
            shot = ""
          }
        }
      }
    }
  }
  @ViewBuilder var release: some View {
    Section("版本信息") {
      Picker("发布渠道", selection: $channel) {
        ForEach(["stable", "beta", "alpha"], id: \.self) { Text($0).tag($0) }
      }
      TextField("更新说明", text: $changelog, axis: .vertical)
      DisclosureGroup("支持平台") {
        ForEach(["ios", "ipados", "macos", "linux", "windows", "android"], id: \.self) { p in
          Toggle(
            p,
            isOn: Binding(
              get: { platforms.contains(p) },
              set: { on in if on { platforms.insert(p) } else { platforms.remove(p) } }))
        }
      }
      TextField("游戏版本，逗号分隔", text: $games)
      TextField("NCLR 版本，逗号分隔", text: $versions)
    }
  }
  func populate() {
    guard original.exists else { return }
    slug = original.str("slug")
    name = original.str("name")
    summary = original.str("summary")
    descriptionText = original.str("description")
    category = original.str("category")
    license = original.str("license")
    tags = original["tags"].strs.joined(separator: ",")
    icon = original.str("icon")
    screens = original["screenshots"].strs
    source = original.str("sourceUrl")
    issues = original.str("issuesUrl")
  }
  func send(_ file: URL) async {
    busy = true
    error = ""
    defer { busy = false }
    let ok = file.startAccessingSecurityScopedResource()
    defer { if ok { file.stopAccessingSecurityScopedResource() } }
    do {
      let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      guard file.pathExtension.lowercased() == "hmod", size > 21,
        size <= (app.caps["maxUploadBytes"].n > 0 ? app.caps["maxUploadBytes"].n : 536_870_912)
      else { throw AppError("请选择有效且未超出上传限制的 .hmod") }
      let result = try await app.request(
        "/uploads", "POST", upload: file,
        headers: [
          "Content-Length": String(size), "Content-Type": "application/octet-stream",
          "X-File-Name": escape(file.lastPathComponent), "Idempotency-Key": key,
        ])
      try Task.checkCancellation()
      upload = result
      try await scan()
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
  func scan() async throws {
    busy = true
    error = ""
    defer { busy = false }
    for _ in 0..<80 {
      try Task.checkCancellation()
      switch upload.str("status") {
      case "ready":
        if creating {
          let meta = upload["metadata"]
          if name.isEmpty { name = meta.first("name", "internalId", "id") }
          if slug.isEmpty {
            slug = meta.first("internalId", "id").replacingOccurrences(of: "_", with: "-")
          }
          if license.isEmpty { license = meta.str("license") }
          if icon.isEmpty { icon = upload.str("icon") }
        }
        return
      case "failed", "cancelled": throw AppError(upload.first("error", "status"))
      default:
        try await Task.sleep(for: .seconds(2))
        let next = try await app.request("/uploads/" + upload.id)
        try Task.checkCancellation()
        upload = next
      }
    }
    error = "扫描仍在进行，请稍后刷新。"
  }
  func split(_ s: String) -> [String] {
    s.components(separatedBy: CharacterSet(charactersIn: ",，\n")).map {
      $0.trimmingCharacters(in: .whitespaces)
    }.filter { !$0.isEmpty }
  }
  func submit() async {
    busy = true
    error = ""
    defer { busy = false }
    var p: [String: Any] = [
      "slug": slug, "name": name, "summary": summary, "description": descriptionText,
      "category": category, "license": license, "tags": split(tags), "screenshots": screens,
    ]
    for (k, v) in ["sourceUrl": source, "issuesUrl": issues, "icon": icon] {
      p[k] = v.isEmpty ? NSNull() as Any : v
    }
    if creating && official { p["official"] = true }
    let v: [String: Any] = [
      "uploadId": upload.id, "changelog": changelog, "channel": channel,
      "platforms": platforms.sorted(), "gameVersions": split(games),
      "nclrVersions": split(versions),
    ]
    let path =
      "/workspace/projects"
      + (creating
        ? (draft ? "/draft" : "")
        : "/" + escape(original.str("slug")) + (editing ? "" : "/versions"))
    let payload: [String: Any] = creating ? ["project": p, "version": v] : (editing ? p : v)
    do {
      _ = try await app.request(path, editing ? "PATCH" : "POST", payload)
      app.revision += 1
      if editing { onRename?(slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) }
      app.show("提交成功")
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
}
