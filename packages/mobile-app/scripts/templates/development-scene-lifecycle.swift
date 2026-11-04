
// Development adds its connection probe to the same lifecycle used in production.
final class AglitDevSceneDelegate: AglitSceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    if let window { AglitDevConnection.shared.start(window: window) }
  }

  override func sceneDidBecomeActive(_ scene: UIScene) {
    super.sceneDidBecomeActive(scene)
    AglitDevConnection.shared.probe()
  }
}
