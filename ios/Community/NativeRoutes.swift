import CryptoKit
import SwiftUI

func policyTitle(_ key: String) -> String {
  switch key {
  case "terms": return text("服务条款", "Terms of service")
  case "privacy": return text("隐私政策", "Privacy policy")
  default: return text("社区准则", "Community guidelines")
  }
}

struct Policy: View {
  @EnvironmentObject var app: Store
  let kind: String
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        Image(systemName: kind == "privacy" ? "hand.raised.fill" : "doc.text.fill").foregroundStyle(
          green
        ).font(.largeTitle)
        switch kind {
        case "terms":
          Text(
            text(
              "上传文件前，请确认你拥有发布和授权分发的权利，并选择适用许可证。",
              "Before uploading a file, confirm that you have permission to publish and distribute it and choose the applicable license."
            ))
          Text(
            text(
              "模组需要通过格式检查和人工审核才可发布。请根据版本平台、Horizon API 和文件哈希判断适用性。",
              "Mods go through format checks and manual review before publication. Check the platform, Horizon API and file hash before use."
            ))
        case "privacy":
          Text(
            text(
              "系统存储你的公开资料、内容、账户凭据的哈希和会话记录。已绑定邮箱仅在账户设置中可见。",
              "The service stores your public profile, content, credential hashes and session records. Verified email is visible in your account settings."
            ))
          Text(
            text(
              "可在账户设置中调整公开资料、通知偏好、设备会话，或申请删除账户。",
              "Manage profile visibility, notification preferences, device sessions and account deletion requests in Settings."
            ))
        default:
          Text(
            text(
              "尊重其他用户，请勿上传恶意内容、冒用身份、刷屏或泄露个人资料。",
              "Respect other members. Malicious uploads, impersonation, spam and disclosure of personal information are prohibited."
            ))
          Text(
            text(
              "请使用项目、版本、动态、评论或用户页面中的举报入口提交问题。",
              "Use the report control on project, version, activity, comment or user pages to flag a problem."
            ))
        }
        Divider()
        if !app.caps.str("operator").isEmpty { Text(app.caps.str("operator")) }
        Text(
          app.caps.str("contact").isEmpty
            ? text(
              "社区暂未登记运营主体和版权联系信息。",
              "Operator and copyright contact details have not been configured.")
            : app.caps.str("contact")
        ).foregroundStyle(.secondary)
      }.lineSpacing(6).textSelection(.enabled).frame(maxWidth: 720, alignment: .leading).padding(22)
    }.navigationTitle(policyTitle(kind))
  }
}

struct DestinationLink: View {
  @EnvironmentObject var app: Store
  let name: String, path: String, icon: String
  init(_ name: String, _ path: String, _ icon: String = "arrow.up.right") {
    self.name = name
    self.path = path
    self.icon = icon
  }
  @ViewBuilder var body: some View {
    if let url = URL(string: path, relativeTo: rootURL)?.absoluteURL, url.scheme == "https" {
      if url.host == "nclauncher.top" {
        let local = url.path(percentEncoded: false)
        let p = local.hasPrefix("/en/") ? String(local.dropFirst(3)) : local
        if p == "/mods" || p == "/mods/" || p == "/mods/discover" {
          Button {
            app.tab = 0
          } label: {
            LabelRow("safari", name)
          }
        } else if p == "/mods/community" {
          Button {
            app.tab = 1
          } label: {
            LabelRow("bubble.left", name)
          }
        } else {
          NavigationLink {
            NativePage(path: p)
          } label: {
            LabelRow("doc.text", name)
          }
        }
      } else if path == repo + "/issues/new" {
        NavigationLink {
          IssueComposer()
        } label: {
          LabelRow("bubble.left", name)
        }
      } else if path == repo + "/issues" {
        NavigationLink {
          IssueList()
        } label: {
          LabelRow("list.bullet", name)
        }
      } else {
        Link(destination: url) { LabelRow(icon, name) }.buttonStyle(.borderless)
      }
    }
  }
}

struct NativePage: View {
  @EnvironmentObject var app: Store
  let path: String
  var body: some View {
    let p = path.hasSuffix("/") ? path : path + "/"
    let parts = p.split(separator: "/").map(String.init)
    if p == "/download/" || p == "/changelog/" {
      Releases()
    } else if p == "/feedback/" {
      IssueComposer()
    } else if p == "/support/" {
      Supporters()
    } else if p == "/docs/community/" {
      DeveloperDocs()
    } else if p == "/docs/community/openapi.json/" {
      APIReference()
    } else if p == "/api/v1/capabilities/" {
      ScrollView {
        Text(app.caps.pretty).font(.caption.monospaced()).textSelection(.enabled).padding()
      }.navigationTitle("服务配置")
    } else if p.hasPrefix("/docs/community/") && !bundled[p].exists {
      PlainDocument(path: String(p.dropLast()))
    } else if p.hasPrefix("/mods/dashboard/") || p == "/mods/developer/" {
      if app.signed {
        if app.creator { Workspace() } else { Developer() }
      } else {
        Button("登录后访问") { app.login = true }
      }
    } else if p.hasPrefix("/mods/admin/") {
      Admin()
    } else if p.hasPrefix("/mods/project/") && parts.count >= 3 {
      Project(slug: parts[2])
    } else if p.hasPrefix("/mods/user/") && parts.count >= 3 {
      Profile(username: parts[2])
    } else if p.hasPrefix("/mods/collections/") && parts.count >= 3 {
      CollectionDetail(id: parts[2])
    } else if p == "/mods/collections/" {
      ScrollView { Collections().padding() }
    } else if p == "/mods/settings/" || p == "/mods/login/" || p == "/mods/register/"
      || p == "/mods/recover/"
    {
      Account()
    } else if p == "/mods/library/" {
      Library()
    } else if p == "/mods/notifications/" {
      Notifications()
    } else if ["/mods/terms/", "/mods/privacy/", "/mods/guidelines/"].contains(p) {
      Policy(kind: parts.last ?? "terms")
    } else if bundled[p].exists {
      Article(path: p)
    } else {
      ContentUnavailableView("暂无对应内容", systemImage: "doc.questionmark", description: Text(path))
    }
  }
}

struct DeveloperDocs: View {
  var body: some View {
    List {
      NavigationLink("自动投稿配置") { Article(path: "/docs/community/publish/") }
      NavigationLink("App 接入指南") { PlainDocument(path: "/docs/community/app.md") }
      NavigationLink("启动器公告接入") { PlainDocument(path: "/docs/community/launcher-notices.md") }
      NavigationLink("GitHub Actions 投稿示例") {
        PlainDocument(path: "/docs/community/nclr-submit.yml")
      }
      NavigationLink("OpenAPI 接口索引") { APIReference() }
    }.navigationTitle("社区开发文档")
  }
}
struct PlainDocument: View {
  let path: String
  @State var contents = ""
  @State var error = ""
  @State var retry = 0
  @EnvironmentObject var app: Store
  var body: some View {
    ScrollView {
      if !error.isEmpty {
        Text(error)
        Button("重新加载") { retry += 1 }
      }
      if contents.isEmpty && error.isEmpty {
        ProgressView()
      } else {
        Text(contents).font(.callout.monospaced()).textSelection(.enabled).frame(
          maxWidth: 760, alignment: .leading
        ).padding()
      }
    }.navigationTitle((path as NSString).lastPathComponent).navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if !contents.isEmpty {
          Button("导出") {
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent(
              (path as NSString).lastPathComponent)
            do {
              try contents.write(to: dest, atomically: true, encoding: .utf8)
              app.share = ShareItem(url: dest)
            } catch { app.problem = error.localizedDescription }
          }
        }
      }
      .task(id: retry) {
        error = ""
        guard let url = URL(string: origin + path), url.host == rootURL.host else { return }
        do {
          let (data, r) = try await app.client.data(from: url)
          guard (r as? HTTPURLResponse)?.statusCode == 200, r.mimeType != "text/html" else {
            throw AppError("文档暂时无法读取")
          }
          contents = String(decoding: data, as: UTF8.self)
        } catch { self.error = error.localizedDescription }
      }
  }
}
struct APIReference: View {
  @EnvironmentObject var app: Store
  @State var spec = read(resource("openapi.json"))
  @State var query = ""
  var body: some View {
    List {
      NavigationLink("查看和导出完整 JSON") { PlainDocument(path: "/docs/community/openapi.json") }
      ForEach(
        spec["paths"].dict.keys.sorted().filter {
          query.isEmpty || $0.localizedCaseInsensitiveContains(query)
        }, id: \.self
      ) { path in
        NavigationLink {
          ScrollView {
            Text(spec["paths"][path].pretty).font(.caption.monospaced()).textSelection(.enabled)
              .padding()
          }.navigationTitle(path).navigationBarTitleDisplayMode(.inline)
        } label: {
          VStack(alignment: .leading) {
            Text(spec["paths"][path].dict.keys.sorted().joined(separator: " · ").uppercased()).font(
              .caption.bold()
            ).foregroundStyle(green)
            Text(path).font(.callout.monospaced())
          }
        }
      }
    }.navigationTitle("OpenAPI").searchable(text: $query, prompt: "搜索接口路径").task {
      if let (data, _) = try? await app.client.data(
        from: rootURL.appendingPathComponent("docs/community/openapi.json")),
        J.decode(data)["paths"].exists
      {
        spec = J.decode(data)
      }
    }
  }
}

struct IssueComposer: View {
  @State var title = ""
  @State var version = ""
  @State var steps = ""
  @State var result = ""
  var message: String { "NCLR \(version)\n\n复现步骤\n\(steps)\n\n预期与实际结果\n\(result)" }
  var url: URL? { URL(string: endpoint(repo + "/issues/new", ["title": title, "body": message])) }
  var body: some View {
    Form {
      Section {
        NavigationLink("查看已有问题") { IssueList() }
      } footer: {
        Text("启动器问题由 GitHub Issues 接收。单个模组的问题可在模组详情的「反馈」里直接提交。")
      }
      Section("新问题") {
        TextField("简短标题", text: $title)
        TextField("启动器版本和设备型号", text: $version)
        TextField("怎样复现这个问题？", text: $steps, axis: .vertical).lineLimit(3...8)
        TextField("预期与实际结果", text: $result, axis: .vertical).lineLimit(3...8)
      }
      Section {
        if let url, url.absoluteString.count <= 7000 {
          Link("在 GitHub 确认并提交", destination: url).disabled(title.isEmpty || steps.isEmpty)
        } else {
          Text("草稿过长，请缩短后提交或导出草稿。")
        }
        ShareLink(item: title + "\n" + message) {
          Label("导出草稿", systemImage: "square.and.arrow.up")
        }
      } footer: {
        Text("请先删除邮箱、令牌和个人信息。选择 GitHub 后，草稿会作为网址参数发送给 GitHub。")
      }
    }.navigationTitle("问题反馈")
  }
}

struct IssueList: View {
  @State private var rows = [J]()
  @State private var error = ""
  @State private var query = ""
  @State private var page = 1
  @State private var more = true
  @State private var busy = false
  var body: some View {
    List {
      ForEach(rows.indices, id: \.self) { i in
        let item = rows[i]
        if query.isEmpty || item.str("title").localizedCaseInsensitiveContains(query) {
          NavigationLink {
            ScrollView {
              Text(item.str("body")).textSelection(.enabled).padding()
              if let u = URL(string: item.str("html_url")), u.host == "github.com" {
                Link("在 GitHub 参与讨论", destination: u)
              }
            }.navigationTitle(item.str("title")).navigationBarTitleDisplayMode(.inline)
          } label: {
            VStack(alignment: .leading) {
              Text("#" + item.str("number")).font(.caption.bold()).foregroundStyle(green)
              Text(item.str("title"))
            }
          }
        }
      }
      ErrorText(error)
      if busy { ProgressView() } else if more { Button("加载更多") { Task { await load() } } }
    }.navigationTitle("已有问题").searchable(text: $query, prompt: "搜索已加载的问题").task {
      if rows.isEmpty { await load() }
    }
  }
  func load() async {
    guard !busy else { return }
    busy = true
    error = ""
    defer { busy = false }
    do {
      let url = URL(
        string:
          "https://api.github.com/repos/NativeCraftLauncherRust/NCLR/issues?state=all&per_page=30&page=\(page)"
      )!
      let (data, r) = try await URLSession.shared.data(from: url)
      guard (r as? HTTPURLResponse)?.statusCode == 200 else {
        throw AppError("GitHub 暂时无法读取，请稍后重试。")
      }
      let list = J.decode(data).array
      rows += list.filter { !$0["pull_request"].exists }
      more = list.count == 30
      page += 1
    } catch { self.error = error.localizedDescription }
  }
}

struct LauncherFile: View {
  let item: J
  @EnvironmentObject var app: Store
  @State private var job: Task<Void, Never>?
  @State private var state = ""
  @State private var error = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job == nil {
        Button {
          job = Task { await download() }
        } label: {
          Label("下载 NCLR " + item.str("version") + " · IPA", systemImage: "arrow.down.circle")
        }.buttonStyle(.borderless)
      } else {
        HStack {
          ProgressView()
          Text(state).font(.footnote)
          Spacer()
          Button("取消") { job?.cancel() }.buttonStyle(.borderless)
        }
      }
      Text("SHA-256  " + item.str("hash")).font(.caption2.monospaced()).textSelection(.enabled)
        .foregroundStyle(.secondary)
      ErrorText(error)
    }
  }
  func download() async {
    state = "正在下载，请保持前台"
    error = ""
    defer { job = nil }
    do {
      guard let url = URL(string: item.str("url")),
        url.absoluteString.hasPrefix(repo + "/releases/download/"),
        url.pathExtension.lowercased() == "ipa"
      else { throw AppError("安装包地址无效") }
      let (temp, r) = try await URLSession.shared.download(from: url)
      guard (r as? HTTPURLResponse)?.statusCode == 200, r.url?.scheme == "https",
        let host = r.url?.host, host == "github.com" || host.hasSuffix(".githubusercontent.com")
      else { throw AppError("下载失败，请稍后再试。") }
      let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let file = dir.appendingPathComponent(url.lastPathComponent)
      try FileManager.default.moveItem(at: temp, to: file)
      state = "正在核对 SHA-256"
      do {
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size > 0 else { throw AppError("下载文件为空") }
        try await verified(file, hash: item.str("hash"), count: size)
        try Task.checkCancellation()
        app.share = ShareItem(url: file)
      } catch {
        try? FileManager.default.removeItem(at: file)
        throw error
      }
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
}
