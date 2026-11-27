import UIKit

/// UIKit lifecycle needs no SwiftUI/scene or private API. iOS owns application termination.
@main
final class ZiweiApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = .systemBackground
        window.rootViewController = WebContainer()
        self.window = window
        window.makeKeyAndVisible()
        return true
    }
}
