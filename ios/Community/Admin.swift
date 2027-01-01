import SwiftUI

let sections: [(String, String)] = [
  ("overview", "概览"), ("reviews", "模组审核"), ("profile-images", "资料图片审核"),
  ("developer-applications", "开发者审核"), ("launcher-notices", "启动器公告"), ("users", "用户"),
  ("projects", "项目"), ("versions", "版本"), ("reports", "举报"), ("collections", "合集推荐"),
  ("comments", "评论"), ("posts", "动态"), ("taxonomy", "分类与标签"), ("announcements", "社区公告"),
  ("storage", "文件存储"), ("jobs", "后台任务"), ("audit", "审计日志"), ("health", "服务健康"),
]
let reviews = ["reviews", "profile-images", "developer-applications"]
let basic = ["overview", "reviews", "reports", "comments", "posts"]
struct Admin: View {
  @EnvironmentObject var app: Store
  var body: some View {
    List {
      if app.moderator {
        ForEach(sections, id: \.0) { s in
          if app.admin || basic.contains(s.0) {
            NavigationLink(s.1) { AdminSection(key: s.0, title: s.1) }
          }
        }

      } else {
        Text("需要审核员或管理员权限")
      }
    }.navigationTitle("管理后台")
  }
}
struct ConfirmAction: View {
  @EnvironmentObject var app: Store
  let label: String, path: String
  var method = "POST", fields = [String: Any]()
  @State var asking = false
  var body: some View {
    Button(label) { asking = true }.buttonStyle(.borderless)
      .confirmationDialog("确认执行「\(label)」？", isPresented: $asking, titleVisibility: .visible) {
        Button("确认提交", role: .destructive) {
          var payload = fields
          payload["confirm"] = true
          app.perform(path, method, payload)
        }
      } message: {
        Text(path)
      }
  }
}
struct AdminSection: View {
  @EnvironmentObject var app: Store
  var key: String, title: String
  @State var q = ""
  @State var status = ""
  var path: String {
    endpoint(key == "taxonomy" ? "/categories" : "/admin/" + key, ["q": q, "status": status])
  }
  var body: some View {
    List {
      if key == "launcher-notices" || key == "announcements" || key == "taxonomy" {
        NavigationLink("新建") { AdminEditor(key: key) }
      }
      if key == "jobs" {
        ConfirmAction(label: "生成注册表", path: "/admin/jobs", fields: ["kind": "registry"])
        ConfirmAction(label: "检查完整性", path: "/admin/jobs", fields: ["kind": "integrity"])
      }
      if !["overview", "health", "taxonomy", "storage"].contains(key) {
        TextField("按状态筛选", text: $status).textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      }
      Loader(path) { d in
        if key == "overview" {
          Metrics(data: d["metrics"])
          ForEach(["worker", "backup", "integrity"], id: \.self) { k in
            LabeledContent(
              ["worker": "后台心跳", "backup": "备份验证", "integrity": "完整性检查"][k] ?? k,
              value: d.str(k).isEmpty ? "暂无记录" : d.str(k))
          }
          ForEach(["free", "reserve", "objectLimit", "stageLimit"], id: \.self) { k in
            LabeledContent(
              ["free": "剩余容量", "reserve": "保留容量", "objectLimit": "发布上限", "stageLimit": "暂存上限"][k]
                ?? k, value: bytes(d[k].n))
          }
          if app.admin {
            ForEach(d["features"].dict.keys.sorted(), id: \.self) { k in
              let enabled = d["features"][k].flag
              ConfirmAction(
                label: (enabled ? "停用 " : "启用 ")
                  + ([
                    "registration": "注册", "comments": "评论", "posts": "动态", "feedback": "反馈",
                    "maintenance": "维护模式",
                  ][k] ?? k), path: "/admin/features", method: "PATCH",
                fields: ["key": k, "enabled": !enabled])
            }
          }
        } else if key == "health" {
          Text(d.pretty).font(.footnote.monospaced()).textSelection(.enabled)
        } else {
          if d.items.isEmpty { Text("当前没有记录") }
          Rows(d.items) { r in
            NavigationLink {
              AdminRecord(key: key, item: r)
            } label: {
              VStack(alignment: .leading, spacing: 5) {
                Text(
                  r.first(
                    "name", "projectName", "title", "username", "body", "slug", "kind", "action",
                    "hash", "id")
                ).lineLimit(2)
                Text(
                  [r.str("version"), r.first("status", "state"), r.str("createdAt")].filter {
                    !$0.isEmpty
                  }.joined(separator: " · ")
                ).font(.caption).foregroundStyle(.secondary)
              }
            }
          }
          if key == "taxonomy" {
            Section("标签") {
              Rows(d["tags"].array) { item in
                NavigationLink(item.first("nameZh", "name", "id")) {
                  AdminEditor(key: "taxonomy", item: item, kind: "tags")
                }
              }
            }
          }
        }
      }.id(path)

    }.navigationTitle(title).searchable(text: $q).refreshable { app.revision += 1 }
  }
}
struct AdminRecord: View {
  @EnvironmentObject var app: Store
  let key: String, item: J
  @State var reason = ""
  @State var rank = ""
  @State var roles = ""
  @State var status = ""
  var target: String { "/admin/" + key + "/" + escape(item.id) }
  var body: some View {
    Form {
      Section("记录") {
        ForEach(item.dict.keys.sorted(), id: \.self) { k in
          let val = item[k]
          if val.exists {
            VStack(alignment: .leading, spacing: 4) {
              Text(k).foregroundStyle(.secondary).font(.caption)
              Text(val.pretty).font(.subheadline).textSelection(.enabled)
            }
          }
        }
      }
      if !["audit", "storage"].contains(key) {
        Section("处理") {
          TextField("操作原因或审核备注", text: $reason, axis: .vertical)
          if reviews.contains(key) {
            if !item.str("downloadUrl").isEmpty {
              Button("下载待审核包") { Task { await downloadReview() } }
            }
            if key == "profile-images" && !item.str("hash").isEmpty {
              Artwork(hash: item.str("hash"), size: 160)
            }
            ForEach(
              key == "reviews" ? ["approve", "reject", "changes"] : ["approve", "reject"],
              id: \.self
            ) { choice in
              ConfirmAction(
                label: ["approve": "通过", "reject": "拒绝", "changes": "要求修改"][choice]!,
                path: target + (key == "reviews" ? "" : "/review"),
                fields: ["decision": choice, "note": reason]
              ).disabled(reason.isEmpty)
            }
          } else {
            operations
          }
        }
      }
    }.navigationTitle("记录详情").navigationBarTitleDisplayMode(.inline)
  }
  @ViewBuilder var operations: some View {
    switch key {
    case "projects", "collections":
      TextField("推荐位置 0–1000", text: $rank).keyboardType(.numberPad)
      if let n = Int(rank) { patch("设为推荐", "featured", n) }
      patch("取消推荐", "featured", NSNull())
      if key == "projects" {
        patch("设为官方", "official", true)
        patch("取消官方", "official", false)
        ForEach(["published", "unlisted", "archived", "revoked"], id: \.self) { s in
          patch(s, "status", s)
        }
      }
    case "versions":
      ConfirmAction(label: "撤销版本", path: target + "/revoke", fields: ["reason": reason]).disabled(
        reason.count < 3)
    case "users":
      if app.roles.contains("superadmin") {
        patch("停用用户", "disabled", true)
        patch("启用用户", "disabled", false)
        TextField("角色 creator,reviewer,admin", text: $roles).textInputAutocapitalization(.never)
        patch("替换全部角色", "roles", roles.split(separator: ",").map { String($0) })
      }
    case "posts", "comments", "reports":
      ForEach(key == "reports" ? ["resolved", "dismissed"] : ["visible", "hidden"], id: \.self) {
        s in patch(s, "status", s)
      }
    case "jobs": ConfirmAction(label: "重试任务", path: target + "/retry")
    case "launcher-notices":
      NavigationLink("编辑") { AdminEditor(key: key, item: item) }
      ConfirmAction(label: "发布公告", path: target + "/publish")
      ConfirmAction(label: "撤回公告", path: target + "/withdraw")
      ConfirmAction(label: "删除公告", path: target, method: "DELETE")
    case "announcements", "taxonomy": NavigationLink("编辑") { AdminEditor(key: key, item: item) }
    default: EmptyView()
    }
  }
  func patch(_ name: String, _ k: String, _ value: Any) -> some View {
    ConfirmAction(label: name, path: target, method: "PATCH", fields: ["reason": reason, k: value])
      .disabled(reason.count < 3)
  }
  func downloadReview() async {
    do {
      var req = URLRequest(url: URL(string: origin + "/api/v1" + target + "/download")!)
      try await app.authorize(&req)
      let (url, r) = try await app.client.download(for: req)
      guard (r as? HTTPURLResponse)?.statusCode == 200 else { throw AppError("审核包不可用") }
      let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(
        UUID().uuidString + ".hmod")
      try FileManager.default.moveItem(at: url, to: tmp)
      try await verified(tmp, hash: item["file"].str("sha256"), count: item["file"]["size"].n)
      app.share = ShareItem(url: tmp)
    } catch { app.problem = error.localizedDescription }
  }
}
struct AdminEditor: View {
  let key: String
  var item = J()
  @State var name = ""
  @State var zh = ""
  @State var id = ""
  @State var kind = "categories"
  @State var message = ""
  @State var enabled = true
  @State var notify = false
  @State var pinned = false
  @State var important = false
  @State var priority = 0
  @State var url = ""
  @State var action = ""
  @State var start = ""
  @State var end = ""
  @State var photo = ""
  @State var images = [String]()
  var body: some View {
    Form {
      if key == "taxonomy" { TextField("标识", text: $id).textInputAutocapitalization(.never) }
      TextField("名称或标题", text: $name)
      if key == "taxonomy" {
        Picker("类型", selection: $kind) {
          Text("分类").tag("categories")
          Text("标签").tag("tags")
        }
        TextField("中文名", text: $zh)
        ConfirmAction(
          label: "保存分类或标签", path: "/admin/taxonomy/" + kind + "/" + escape(id), method: "PUT",
          fields: ["name": name, "nameZh": zh])
      } else {
        TextField("正文", text: $message, axis: .vertical).lineLimit(4...16)
        if key == "announcements" {
          Toggle("启用", isOn: $enabled)
          Toggle("发送通知", isOn: $notify)
          ConfirmAction(
            label: "保存公告", path: "/admin/announcements/" + (item.exists ? escape(id) : "new"),
            method: "PUT",
            fields: ["title": name, "body": message, "active": enabled, "notify": notify])
        } else {
          launcher
        }
      }
    }.navigationTitle("编辑").onAppear {
      name = item.first("title", "name")
      zh = item.str("nameZh")
      message = item.str("body")
      id = item.id
      enabled = !item.exists || item["active"].flag
      pinned = item["pinned"].flag
      important = item.str("level") == "important"
      priority = item["priority"].n
      action = item.str("actionLabel")
      url = item.str("actionUrl")
      start = item.str("startsAt")
      end = item.str("expiresAt")
      images = item["images"].array.map { $0.str("hash") }
    }
  }
  @ViewBuilder var launcher: some View {
    Toggle("置顶", isOn: $pinned)
    Toggle("重要", isOn: $important)
    Stepper("优先级 \(priority)", value: $priority, in: 0...999)
    TextField("按钮标题", text: $action)
    TextField("链接", text: $url).keyboardType(.URL).textInputAutocapitalization(.never)
    TextField("开始日期 ISO 8601", text: $start)
    TextField("截止日期 ISO 8601", text: $end)
    ForEach(images, id: \.self) { h in
      Button("移除图片 " + String(h.prefix(10))) { images.removeAll { $0 == h } }
    }
    if images.count < 9 {
      PictureUpload(title: "添加图片", hash: $photo, path: "/admin/launcher-notices/images").onChange(
        of: photo
      ) { _, v in
        if !v.isEmpty && !images.contains(v) {
          images.append(v)
          photo = ""
        }
      }
    }
    ConfirmAction(
      label: "保存启动器公告", path: "/admin/launcher-notices" + (item.exists ? "/" + item.id : ""),
      method: item.exists ? "PATCH" : "POST", fields: payload)
  }
  var payload: [String: Any] {
    var fields: [String: Any] = [
      "title": name, "body": message, "level": important ? "important" : "normal",
      "priority": priority, "pinned": pinned, "images": images,
    ]
    for (k, v) in ["actionLabel": action, "actionUrl": url, "startsAt": start, "expiresAt": end] {
      fields[k] = v.isEmpty ? NSNull() as Any : v
    }
    return fields
  }
}
