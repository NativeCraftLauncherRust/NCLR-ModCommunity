import SwiftUI

struct ActionButton: View {
  var title: String
  var busy = false
  var action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack {
        if busy { ProgressView().tint(.white) }
        Text(title).font(.headline)
        if !busy { Image(systemName: "arrow.right").font(.subheadline.bold()) }
      }.frame(maxWidth: .infinity, minHeight: 44)
    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
      .tint(Color(red: 0.02, green: 0.45, blue: 0.37)).disabled(busy)
  }
}

struct WelcomeCard: View {
  var icon: String
  var title: String
  var subtitle: String
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var shown = false
  var body: some View {
    HStack(alignment: .center, spacing: 18) {
      VStack(alignment: .leading, spacing: 9) {
        Text(title).font(.system(.title, design: .rounded, weight: .bold))
        Text(subtitle).font(.subheadline).lineSpacing(3).foregroundStyle(.white.opacity(0.94))
      }
      Spacer(minLength: 0)
      Image(systemName: icon).font(.system(size: 31, weight: .semibold))
        .foregroundStyle(Color(red: 0.1, green: 0.29, blue: 0.25))
        .frame(width: 64, height: 64)
        .background(
          Color(red: 0.8, green: 0.97, blue: 0.77), in: RoundedRectangle(cornerRadius: 21)
        )
        .rotationEffect(.degrees(shown && !reduced ? 9 : 0))
        .offset(y: shown || reduced ? 0 : 10)
        .accessibilityHidden(true)
    }.padding(22).frame(maxWidth: .infinity, minHeight: 148, alignment: .leading)
      .foregroundStyle(.white)
      .background {
        GeometryReader { g in
          Image(uiImage: UIImage(contentsOfFile: resource("mist.webp").path) ?? UIImage())
            .resizable().scaledToFill().frame(width: g.size.width, height: g.size.height).clipped()
          LinearGradient(
            colors: [
              Color(red: 0.02, green: 0.17, blue: 0.18).opacity(0.97),
              Color(red: 0.02, green: 0.27, blue: 0.25).opacity(0.85), Color.teal.opacity(0.22),
            ], startPoint: .leading, endPoint: .trailing)
        }
      }.clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
      .onAppear {
        withAnimation(reduced ? nil : .spring(duration: 0.55, bounce: 0.36)) { shown = true }
      }
  }
}

struct Shortcut: View {
  let icon: String
  let title: String
  var hue: Color = green
  var body: some View {
    VStack(spacing: 10) {
      Image(systemName: icon).font(.system(size: 21, weight: .semibold))
        .foregroundStyle(hue).frame(width: 49, height: 46)
        .background(hue.opacity(0.11), in: RoundedRectangle(cornerRadius: 16))
      Text(title).font(.footnote.weight(.medium)).foregroundStyle(.primary).minimumScaleFactor(0.72)
        .lineLimit(1)
    }.frame(maxWidth: .infinity, minHeight: 72).contentShape(Rectangle())
  }
}

struct LibraryIntro: View {
  @EnvironmentObject var app: Store
  var body: some View {
    HStack(spacing: 20) {
      Image(systemName: "square.stack.3d.up.fill").font(.largeTitle).foregroundStyle(green)
        .rotationEffect(.degrees(-9))
      VStack(alignment: .leading, spacing: 6) {
        Text("\(app.files.count) 个模组").font(.title3.bold()).contentTransition(.numericText())
        Text(
          "占用 " + bytes(app.files.reduce(0) { $0 + $1["size"].n }) + " · 本机收藏 \(app.stars.count)"
        ).font(.subheadline).foregroundStyle(.secondary)
      }
      Spacer()
    }.padding(18).background(
      LinearGradient(
        colors: [green.opacity(0.14), Color.indigo.opacity(0.09)], startPoint: .topLeading,
        endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 20))
  }
}
