import SwiftUI

import UIKit

@main
struct NCLRCommunity: App {
  @StateObject private var app = Store()
  @AppStorage("theme") var theme = "system"
  @AppStorage("language") var lang = "zh"
  @Environment(\.scenePhase) var scene
  var body: some Scene {
    WindowGroup {
      TabView(selection: $app.tab) {
        NavigationStack { Discover() }.tabItem {
          Label(text("发现", "Explore"), systemImage: "safari")
        }.tag(0)
        NavigationStack { Social() }.tabItem {
          Label(text("社区", "Community"), systemImage: "bubble.left.and.bubble.right")
        }.tag(1)
        NavigationStack { Library() }.tabItem {
          Label(text("资料库", "Library"), systemImage: "folder")
        }.badge(app.pending.count).tag(2)
        NavigationStack { Site() }.tabItem { Label(text("官网", "Website"), systemImage: "book") }
          .tag(3)
        NavigationStack { Account() }.tabItem {
          Label(text("我的", "Profile"), systemImage: "person.crop.circle")
        }.badge(app.unread).tag(4)
      }
      .id(lang).tint(green).sensoryFeedback(.selection, trigger: app.tab)
      .overlay(alignment: .bottom) {
        if let msg = app.notice {
          Text(msg).font(.subheadline.bold()).padding().background(.regularMaterial, in: Capsule())
            .padding(.bottom, 85).allowsHitTesting(false)
        }
      }
      .alert(
        "NCLR",
        isPresented: Binding(get: { app.problem != nil }, set: { if !$0 { app.problem = nil } })
      ) {
        Button("好", role: .cancel) {}
      } message: {
        Text(app.problem ?? "")
      }
      .sheet(isPresented: $app.verifyEmail) {
        NavigationStack { VerifyEmail(address: app.user.str("email")) }
      }
      .sheet(isPresented: $app.login, onDismiss: { app.authMode = 0 }) {
        NavigationStack { AuthForm(mode: app.authMode) }
      }
      .sheet(item: $app.share) { s in Sharing(url: s.url) }
      .environmentObject(app)
      .environment(\.locale, Locale(identifier: lang == "zh" ? "zh-Hans" : "en"))
      .preferredColorScheme(theme == "system" ? nil : theme == "dark" ? .dark : .light)
      .task {
        #if NCLR_CHECKS && targetEnvironment(simulator)
          if checking {
            await runDeviceChecks(app)
            return
          }
          if let mode = ProcessInfo.processInfo.environment["NCLR_AUTH_MODE"], let value = Int(mode)
          {
            app.authMode = value
            app.login = true
          }
        #endif
        async let capabilities = app.request("/capabilities")
        async let taxonomy = app.request("/categories")
        await app.refresh()
        if let result = try? await capabilities { app.caps = result }
        if let groups = try? await taxonomy { app.taxonomy = groups }
      }
      .onChange(of: scene) { _, s in
        if s == .active {
          Task { await app.refresh() }
          app.checkFiles()
        }
      }
    }
  }
}
struct Sharing: UIViewControllerRepresentable {
  var url: URL
  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [url], applicationActivities: nil)
  }
  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
