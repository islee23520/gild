import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    let targetSize = NSSize(width: 1440, height: 920)
    self.contentViewController = flutterViewController
    self.title = "Gild"
    self.minSize = NSSize(width: 960, height: 640)
    self.setContentSize(targetSize)
    self.center()

    // Enable native macOS window vibrancy so translucent Gild glass chrome
    // matches herdr-app's frosted backdrop.
    self.isOpaque = false
    self.backgroundColor = .clear
    flutterViewController.backgroundColor = .clear

    if let contentView = self.contentView {
      let visualEffect = NSVisualEffectView(frame: contentView.bounds)
      visualEffect.autoresizingMask = [.width, .height]
      visualEffect.blendingMode = .behindWindow
      visualEffect.material = .underWindowBackground
      visualEffect.state = .active
      contentView.addSubview(visualEffect, positioned: .below, relativeTo: nil)
    }

    RegisterGeneratedPlugins(registry: flutterViewController)

    super.awakeFromNib()
  }
}
