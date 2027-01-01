import SwiftUI

struct Discover: View {
  @EnvironmentObject var app: Store
  @State var q = ""
  @State var sort = "trending"
  @State var filters: [String: String] = [:]
  @State var showFilters = false
  @State var data = J()
  @State var home = J()
  @State var busy = false
  @State var problem = ""
  @State var grid = false
  @State var offset = 0
  @State var release = read(resource("releases.json")).array.first?.str("version") ?? "NCLR"
  @FocusState var focused: Bool
  let picks = [
    ("trending", "热门", "Trending"), ("updated", "更新", "Updated"), ("official", "官方", "Official"),
    ("downloads", "下载", "Popular"), ("favorites", "收藏", "Saved"), ("new", "最新", "New"),
    ("relevance", "相关", "Relevant"),
  ]
  var args: String {
    var p = filters
    p["q"] = q.trimmingCharacters(in: .whitespaces)
    p["limit"] = "24"
    p["sort"] = sort == "official" ? "updated" : sort
    if sort == "official" { p["official"] = "1" }
    return endpoint("/projects", p)
  }
  var clean: Bool { q.isEmpty && filters.values.allSatisfy { $0.isEmpty } && sort == "trending" }
  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 16) {
        HStack {
          Image(systemName: "magnifyingglass")
          TextField(text("搜索模组、作者或 ID", "Search mods or creators"), text: $q)
            .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused)
            .submitLabel(.search).onSubmit {
              sort = q.isEmpty ? "trending" : "relevance"
              offset += 1
            }
          if !q.isEmpty {
            Button {
              q = ""
              sort = "trending"
            } label: {
              Image(systemName: "xmark.circle.fill")
            }
          }
          Button {
            showFilters = true
          } label: {
            Image(
              systemName: filters.values.contains(where: { !$0.isEmpty })
                ? "line.3.horizontal.decrease.circle.fill" : "slider.horizontal.3"
            ).foregroundStyle(green).frame(width: 32, height: 34)
          }
        }.padding(.horizontal, 13).padding(.vertical, 6).foregroundStyle(.secondary).background(
          tintBG, in: RoundedRectangle(cornerRadius: 16))
        if q.isEmpty && !focused && filters.values.allSatisfy({ $0.isEmpty }) {
          NavigationLink {
            Releases()
          } label: {
            Banner(version: release)
          }.buttonStyle(.plain)
          HStack(spacing: 8) {
            NavigationLink {
              ScrollView { Collections().padding() }.navigationTitle("模组合集")
            } label: {
              Shortcut(icon: "square.stack.3d.up.fill", title: text("合集", "Packs"), hue: .orange)
            }
            NavigationLink {
              Notices()
            } label: {
              Shortcut(icon: "megaphone.fill", title: text("公告", "Notices"), hue: .indigo)
            }
            NavigationLink {
              Article(path: "/docs/")
            } label: {
              Shortcut(icon: "book.fill", title: text("指南", "Guide"))
            }
            NavigationLink {
              IssueComposer()
            } label: {
              Shortcut(
                icon: "bubble.left.and.text.bubble.right.fill", title: text("反馈", "Feedback"),
                hue: .pink)
            }
          }.buttonStyle(.plain)
          if let note = home["announcements"].array.first {
            NavigationLink {
              Announcements()
            } label: {
              Label(note.str("title"), systemImage: "megaphone.fill").font(.subheadline).lineLimit(
                1)
            }
          }
        }
        HStack {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 20) {
              ForEach(picks, id: \.0) { p in
                Button {
                  withAnimation(.snappy) { sort = p.0 }
                } label: {
                  Text(text(p.1, p.2)).font(.subheadline.bold()).foregroundStyle(
                    sort == p.0 ? Color.primary : Color.secondary
                  ).padding(.vertical, 11).overlay(alignment: .bottom) {
                    if sort == p.0 { Capsule().fill(green).frame(width: 21, height: 3) }
                  }
                }
              }
            }
          }
          Button {
            withAnimation(.snappy) { grid.toggle() }
          } label: {
            Image(systemName: grid ? "list.bullet" : "square.grid.2x2").frame(width: 34, height: 40)
          }
        }
        if !problem.isEmpty {
          Button {
            offset += 1
          } label: {
            Label(problem, systemImage: "arrow.clockwise").font(.footnote)
          }
        }
        let cols = [GridItem(.adaptive(minimum: grid ? 142 : 315), spacing: 20)]
        LazyVGrid(columns: cols, spacing: 12) { Rows(data.items) { m in ModRow(m: m, grid: grid) } }
        if busy { ProgressView().frame(maxWidth: .infinity) }
        if !busy && data.items.isEmpty { ContentUnavailableView.search(text: q) }
        if data["hasMore"].flag && !busy {
          Button("加载更多") { Task { await fetch(true) } }.frame(maxWidth: .infinity)
        }
      }.padding(.horizontal, 18).padding(.bottom, 18)
    }.background(
      LinearGradient(
        colors: [green.opacity(0.13), surface, surface], startPoint: .topLeading, endPoint: .bottom
      ).ignoresSafeArea()
    )
    .navigationTitle("NCLR " + text("社区", "Community")).navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        NavigationLink {
          Site()
        } label: {
          Image(systemName: "book")
        }
      }
      ToolbarItem(placement: .topBarTrailing) {
        if app.signed {
          NavigationLink {
            Notifications()
          } label: {
            Image(systemName: app.unread > 0 ? "bell.badge" : "bell")
          }
        } else {
          Button {
            app.login = true
          } label: {
            Image(systemName: "bell")
          }
        }
      }
    }
    .sheet(isPresented: $showFilters) { FilterSheet(filters: $filters) }
    .sensoryFeedback(.selection, trigger: sort)
    .scrollDismissesKeyboard(.interactively)
    .task {
      if !data.exists {
        let d = read(cache)
        data = d.exists ? d : read(resource("initial.json"))
      }
      home = (try? await app.request("/home")) ?? J()
      if let latest = try? await releaseList().first { release = latest.str("version") }
    }
    .task(id: args + "#\(offset)") {
      if !q.isEmpty { try? await Task.sleep(for: .milliseconds(380)) }
      if !Task.isCancelled { await fetch(false) }
    }
    .refreshable { await fetch(false) }
  }
  func fetch(_ next: Bool) async {
    let query = args
    busy = true
    problem = ""
    defer { if query == args { busy = false } }
    do {
      let path = next ? endpoint(query, ["page": String(data["page"].n + 1)]) : query
      let d = try await app.request(path)
      guard !Task.isCancelled, query == args else { return }
      if next {
        var more = d.dict
        more["items"] = (data.items + d.items).map(\.raw)
        data = J(more)
      } else {
        data = d
        if clean { data.save(cache) }
      }
    } catch {
      guard !Task.isCancelled, query == args else { return }
      if !next && !clean { data = J() }
      problem = clean ? "正在显示缓存，轻点重试" : "未能加载，轻点重试"
    }
  }
}
struct Banner: View {
  var version: String
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Label(text("启动器更新", "Launcher release"), systemImage: "sparkles").font(.caption.bold())
        .foregroundStyle(.mint)
      Text("NCLR " + version).font(.system(.title, design: .rounded, weight: .bold))
        .contentTransition(.numericText()).minimumScaleFactor(0.7).lineLimit(1)
      Label(text("查看更新", "What's new"), systemImage: "arrow.up.right").font(.caption.bold())
        .foregroundStyle(.black).padding(.horizontal, 14).padding(.vertical, 8).background(
          .white, in: Capsule())
    }.foregroundStyle(.white).padding(22).frame(
      maxWidth: .infinity, minHeight: 154, alignment: .leading
    )
    .background {
      GeometryReader { g in
        Image(uiImage: UIImage(contentsOfFile: resource("mist.webp").path) ?? UIImage()).resizable()
          .scaledToFill().frame(width: g.size.width, height: g.size.height).clipped()
        LinearGradient(
          colors: [.black.opacity(0.72), .black.opacity(0.03)], startPoint: .leading,
          endPoint: .trailing)
      }
    }.clipShape(RoundedRectangle(cornerRadius: 22))
  }
}
struct FilterSheet: View {
  @EnvironmentObject var app: Store
  @Binding var filters: [String: String]
  @Environment(\.dismiss) var dismiss
  @State var draft = [String: String]()
  var body: some View {
    NavigationStack {
      Form {
        Picker(
          "分类",
          selection: Binding(get: { draft["category"] ?? "" }, set: { draft["category"] = $0 })
        ) {
          Text("全部").tag("")
          ForEach(app.categoryLabels.keys.sorted(), id: \.self) { k in
            Text(app.categoryLabels[k] ?? k).tag(k)
          }
        }
        Picker(
          "平台",
          selection: Binding(get: { draft["platform"] ?? "" }, set: { draft["platform"] = $0 })
        ) {
          Text("全部").tag("")
          ForEach(["ios", "ipados", "macos", "linux", "windows", "android"], id: \.self) {
            Text($0).tag($0)
          }
        }
        ForEach(["api", "nclr", "game", "tag", "author", "since"], id: \.self) { key in
          TextField(
            [
              "api": "Horizon API", "game": "游戏版本", "nclr": "NCLR 版本", "tag": "标签", "author": "作者",
              "since": "起始日期 YYYY-MM-DD",
            ][key] ?? key, text: Binding(get: { draft[key] ?? "" }, set: { draft[key] = $0 })
          ).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
      }.navigationTitle("筛选模组").navigationBarTitleDisplayMode(.inline).toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("重置") { draft = [:] } }
        ToolbarItem(placement: .confirmationAction) {
          Button("应用") {
            filters = draft
            dismiss()
          }
        }
      }
    }.onAppear { draft = filters }
  }
}
struct ModRow: View {
  @EnvironmentObject var app: Store
  var m: J
  var grid = false
  var body: some View {
    HStack {
      NavigationLink {
        Project(slug: m.str("slug"), seed: m)
      } label: {
        let layout =
          grid
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 9))
          : AnyLayout(HStackLayout(spacing: 12))
        layout {
          Artwork(hash: m.str("icon"))
          VStack(alignment: .leading, spacing: 5) {
            Text(m.str("name")).font(.headline).lineLimit(grid ? 2 : 1)
            Text(m.first("titleAuthor", "username")).font(.caption).foregroundStyle(.secondary)
              .lineLimit(1)
            HStack(spacing: 6) {
              Text(app.categoryLabels[m.str("category")] ?? m.str("category"))
              Label(m["transfers"].n.formatted(), systemImage: "arrow.down.to.line")
            }.font(.caption2).foregroundStyle(.secondary).lineLimit(1)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }.contentShape(Rectangle())
      }.buttonStyle(.plain)
      if !grid {
        NavigationLink {
          Project(slug: m.str("slug"), seed: m, versionsFirst: true)
        } label: {
          Image(
            systemName: app.files.contains { $0.str("slug") == m.str("slug") }
              ? "checkmark" : "arrow.down.to.line"
          ).font(.system(size: 16, weight: .semibold)).frame(width: 39, height: 39).background(
            green.opacity(0.1), in: Circle())
        }.accessibilityLabel("选择下载版本")
      }
    }.padding(13).background(tintBG, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .contextMenu {
        Button(app.stars.contains { $0.id == m.id } ? "取消本机收藏" : "本机收藏") { app.mark(m) }
        ShareLink(item: URL(string: origin + "/mods/project/" + escape(m.str("slug")))!)
      }
  }
}
struct ModList: View {
  let mods: [J]
  var body: some View { LazyVStack(spacing: 12) { Rows(mods) { m in ModRow(m: m) } } }
}
struct DescriptionText: View {
  let mod: J
  @State var result = ""
  @State var busy = false
  @EnvironmentObject var app: Store
  @AppStorage("language") var lang = "zh"
  var body: some View {
    let raw = mod.first("description", "summary")
    VStack(alignment: .leading, spacing: 10) {
      Button(result.isEmpty ? text("翻译介绍", "Translate") : text("显示原文", "Original")) {
        if !result.isEmpty {
          result = ""
          return
        }
        Task {
          busy = true
          defer { busy = false }
          do {
            let field = mod.str("description").isEmpty ? "summary" : "description"
            let data = try await app.request("/translations/" + mod.id + "/" + lang + "/" + field)
            let pairs = data["entries"].array.map { $0.strs }.filter {
              $0.count == 2 && !$0[0].isEmpty
            }.sorted { $0[0].count > $1[0].count }
            if pairs.isEmpty {
              app.show("当前没有可用翻译")
              return
            }
            result = pairs.reduce(raw) { $0.replacingOccurrences(of: $1[0], with: $1[1]) }
          } catch { app.problem = error.localizedDescription }
        }
      }.disabled(busy).font(.subheadline)
      if busy { ProgressView() }
      Text(result.isEmpty ? raw : result).textSelection(.enabled)
    }
  }
}
struct Project: View {
  @EnvironmentObject var app: Store
  var slug: String, seed = J(), versionsFirst = false
  @State var section = 0
  @State var channel = ""
  @State var api = ""
  @State var platform = ""
  @State var nclr = ""
  @State var game = ""
  @State var picked: J?
  var path: String { "/projects/" + escape(slug) }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        Loader(path) { d in
          let m = d["project"]
          HStack(spacing: 14) {
            Artwork(hash: m.str("icon"), size: 74)
            VStack(alignment: .leading, spacing: 6) {
              Text(m.str("name")).font(.title2.bold())
              NavigationLink {
                Profile(username: m.str("username"))
              } label: {
                Label(m.first("titleAuthor", "username"), systemImage: "person.circle").font(
                  .subheadline)
              }
            }
          }
          HStack {
            stat(m["transfers"].n.formatted(), "下载")
            Divider()
            stat(m["favorites"].s, "收藏")
            Divider()
            stat(m.str("api"), "API")
          }.frame(height: 52)
          if d["latestStable"]["file"]["url"].exists {
            let latest = d["latestStable"]
            Button {
              picked = latest
            } label: {
              Label(
                "下载 \(latest.str("version")) · \(bytes(latest["file"]["size"].n))",
                systemImage: "arrow.down.circle.fill"
              ).frame(maxWidth: .infinity)
            }.buttonStyle(.borderedProminent).controlSize(.large)
          }
          actions(m)
          Picker("内容", selection: $section) {
            Text("介绍").tag(0)
            Text("版本").tag(1)
            Text("评论").tag(2)
            Text("反馈").tag(3)
          }.pickerStyle(.segmented)
          if section == 0 {
            DescriptionText(mod: m)
            Rows(d["maintainers"].array) { owner in
              NavigationLink {
                Profile(username: owner.str("username"))
              } label: {
                Label(owner.first("displayName", "username"), systemImage: "person.badge.key")
              }
            }
            Rows(m["screenshots"].array) { x in
              AsyncImage(url: URL(string: origin + "/media/" + x.s + ".webp")) { im in
                im.resizable().scaledToFit()
              } placeholder: {
                ProgressView()
              }
            }
            LabeledContent("授权协议", value: m.str("license"))
            LabeledContent("作者", value: m["authors"].strs.joined(separator: " · "))
            Text(m["tags"].strs.joined(separator: " · ")).foregroundStyle(.secondary)
            if !m.str("sourceUrl").isEmpty { DestinationLink("源代码", m.str("sourceUrl")) }
            if !m.str("issuesUrl").isEmpty { DestinationLink("项目问题", m.str("issuesUrl")) }
            Loader(path + "/related") { related in
              if !related.items.isEmpty {
                Text("相关模组").font(.headline)
                ModList(mods: related.items)
              }
            }
          } else if section == 1 {
            versions
          } else if section == 2 {
            Conversation(path: path + "/comments")
          } else {
            Feedback(path: path + "/feedback")
          }
        }

      }.padding().frame(maxWidth: 820, alignment: .leading)
    }.navigationTitle(seed.str("name")).navigationBarTitleDisplayMode(.inline)
      .toolbar { ShareLink(item: URL(string: origin + "/mods/project/" + escape(slug))!) }
      .task(id: slug) { if versionsFirst { section = 1 } }
      .confirmationDialog(
        "选择的版本将保存到「资料库」，请在启动器中自行导入。",
        isPresented: Binding(get: { picked != nil }, set: { if !$0 { picked = nil } }),
        titleVisibility: .visible, presenting: picked
      ) { v in
        Button("下载 \(v.str("version")) · \(bytes(v["file"]["size"].n))") {
          app.download(v, slug: slug, name: seed.first("name", "slug"))
        }
      }
  }
  func stat(_ value: String, _ label: String) -> some View {
    VStack {
      Text(value).font(.headline)
      Text(label).font(.caption).foregroundStyle(.secondary)
    }.frame(maxWidth: .infinity)
  }
  func actions(_ m: J) -> some View {
    let local = app.stars.contains { $0.id == m.id }
    let fav = app.interactions["favorites"].strs.contains(m.id)
    return HStack {
      Button {
        app.mark(m)
      } label: {
        Label(local ? "已收藏" : "本机收藏", systemImage: local ? "star.fill" : "star")
      }
      Spacer()
      Button {
        if app.require() { app.perform(path + "/favorite", "PUT", ["enabled": !fav]) }
      } label: {
        Label(fav ? "取消收藏" : "账号收藏", systemImage: fav ? "heart.fill" : "heart")
      }
      Spacer()
      Menu {
        Reaction(kind: "project", target: m.id, count: m["likes"].n)
        NavigationLink("举报项目") { Report(kind: "project", target: slug) }
        NavigationLink("添加到合集") { AddToCollection(slug: slug, project: m.id) }
      } label: {
        Image(systemName: "ellipsis.circle").frame(width: 36, height: 36)
      }
    }.font(.subheadline)
  }
  func openVersion(_ v: J) async {
    do {
      let selected = try await app.request(path + "/versions/" + escape(v.str("version")))
      guard let u = URL(string: selected.str("appUrl")), u.scheme == "nclr", u.host == "mods",
        u.path == "/" + selected.str("projectId"), selected.id == v.id,
        selected.str("slug") == slug,
        URLComponents(url: u, resolvingAgainstBaseURL: false)?.queryItems?.first(where: {
          $0.name == "version"
        })?.value == v.str("version")
      else { throw AppError("该版本暂时不能直接打开，请下载后从文件导入。") }
      let ok = await UIApplication.shared.open(u, options: [:])
      if !ok { app.problem = "未找到支持此链接的 NCLR 启动器。也可以下载文件后手动导入。" }
    } catch { app.problem = error.localizedDescription }
  }
  @ViewBuilder var versions: some View {
    DisclosureGroup("版本筛选") {
      Picker("通道", selection: $channel) {
        ForEach(["", "stable", "beta", "alpha"], id: \.self) { v in
          Text(v.isEmpty ? "全部" : v).tag(v)
        }
      }
      TextField("平台 ios / ipados", text: $platform)
      TextField("Horizon API", text: $api)
      TextField("NCLR", text: $nclr)
      TextField("游戏版本", text: $game)
    }.textFieldStyle(.roundedBorder).textInputAutocapitalization(.never)
    Loader(
      endpoint(
        path + "/versions",
        ["channel": channel, "platform": platform, "api": api, "game": game, "nclr": nclr])
    ) { d in
      if d.items.isEmpty { Text("没有符合条件的版本") }
      Rows(d.items) { v in
        VStack(alignment: .leading, spacing: 9) {
          HStack {
            Text(v.str("version")).font(.headline)
            Text(v.str("channel")).foregroundStyle(.secondary)
            Spacer()
            if v["file"]["url"].exists { Button("下载") { picked = v }.buttonStyle(.bordered) }
          }
          Text(
            "API \(v.str("api")) · \(v["platforms"].strs.joined(separator:", ")) · \(bytes(v["file"]["size"].n))"
          ).font(.caption)
          ForEach(["gameVersions", "nclrVersions"], id: \.self) { k in
            if !v[k].strs.isEmpty {
              Text((k == "gameVersions" ? "游戏 " : "NCLR ") + v[k].strs.joined(separator: ", "))
            }
          }
          Rows(v["dependencies"].array + v["conflicts"].array) { x in
            Text([x.str("kind"), x.str("internalId"), x.str("version")].joined(separator: " · "))
              .font(.footnote)
          }
          Text(v.first("changelog", "note")).font(.subheadline)
          DisclosureGroup("SHA-256") {
            Text(v["file"].str("sha256")).font(.caption.monospaced()).textSelection(.enabled)
          }
          if !v["dependencies"].array.isEmpty || !v["conflicts"].array.isEmpty {
            DisclosureGroup("查看依赖与冲突") {
              Loader(endpoint(path + "/dependencies", ["version": v.str("version")])) { d in
                ForEach(["dependencies", "conflicts"], id: \.self) { k in
                  Rows(d[k].array) { dep in
                    let caption = (k == "dependencies" ? "依赖 · " : "冲突 · ") + dep.str("internalId")
                    if dep.str("slug").isEmpty {
                      Text(caption)
                    } else {
                      NavigationLink(caption) { Project(slug: dep.str("slug")) }
                    }
                  }
                }
              }
            }
          }
          Button("用 NCLR 打开此版本") { Task { await openVersion(v) } }.font(.callout)
          NavigationLink("举报此版本") { Report(kind: "version", target: v.id) }.font(.caption)
        }.panel()
      }
    }
  }
}
