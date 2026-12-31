import SwiftUI
import UserNotifications

@main
struct ButtonApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(AppModel.shared)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await AppModel.shared.start() } }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(
        _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
    ) {
        Task { await AppModel.shared.register(deviceToken: token) }
    }

    func application(
        _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in AppModel.shared.errorText = error.localizedDescription }
    }

    /// The app is open while a message arrives. The live map moves by itself.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        if await AppModel.shared.tab == .messages {
            await openMessage(of: notification)
        } else {
            await AppModel.shared.refresh()
        }
        return [.banner, .list, .sound]
    }

    /// The notification was tapped.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        await openMessage(of: response.notification)
    }

    private func openMessage(of notification: UNNotification) async {
        guard let id = notification.request.content.userInfo["messageId"] as? Int else { return }
        await AppModel.shared.open(messageID: id)
    }
}
