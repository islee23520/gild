import Flutter
import UIKit

class SceneDelegate: FlutterSceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    for ctx in connectionOptions.urlContexts {
      VoiceTriggerBus.shared.handleIncomingUrl(ctx.url)
    }
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for ctx in URLContexts {
      if VoiceTriggerBus.shared.handleIncomingUrl(ctx.url) {
        return
      }
    }
    super.scene(scene, openURLContexts: URLContexts)
  }
}
