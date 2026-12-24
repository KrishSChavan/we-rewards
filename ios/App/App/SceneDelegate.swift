import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = WindowControlsAwareBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// Keeps the page out from under the iPadOS window controls.
///
/// Since iPadOS 26 an app can run in a resizable window whose close, minimise
/// and tile buttons float over the top-leading corner of its content, and an
/// iPhone-only app on an iPad gets one too. The plain safe area does not
/// include those buttons, so the page's env(safe-area-inset-top) left the
/// WeRewards header and wordmark underneath them (seen on an iPad Air 11-inch
/// simulator after App Review's 2026-11-23 Guideline 4 rejection). The
/// corner-adapted safe area does include them, so the difference between the
/// two goes in as extra top inset. WKWebView then reports a larger
/// env(safe-area-inset-top) and the page's existing padding does the rest, with
/// no CSS change. Wherever there are no window controls (every iPhone, and an
/// iPhone app shown full screen on iPad) the two are equal and this adds 0.
///
/// Measured on the WINDOW, never on this controller's view: the view's safe area
/// already includes additionalSafeAreaInsets, so measuring there would feed the
/// inset back into itself, and it could never shrink again when the window goes
/// back to full screen.
final class WindowControlsAwareBridgeViewController: CAPBridgeViewController {
    /// Runs before the page loads, so the plugin is there for its first script.
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(WeRewardsNativePlugin())
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        clearWindowControls()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        clearWindowControls()
    }

    private func clearWindowControls() {
        guard #available(iOS 26.0, *), let window = view.window else { return }
        let adapted = window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
        let extra = max(0, adapted - window.safeAreaInsets.top)
        if additionalSafeAreaInsets.top != extra {
            additionalSafeAreaInsets.top = extra
        }
    }
}
