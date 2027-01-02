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

    RegisterGeneratedPlugins(registry: flutterViewController)

    super.awakeFromNib()
  }
}
