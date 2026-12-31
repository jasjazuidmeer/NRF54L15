import SwiftUI
import UserNotifications

@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    private(set) var isSignedIn = Keychain.token != nil
    private(set) var messages: [ButtonMessage] = []
    private(set) var notificationsAllowed = true
    private(set) var isLocating = false
    var errorText: String?
    /// The messages opened on top of the list, so at most one.
    var path: [ButtonMessage] = []

    private var api: API { API(token: Keychain.token) }

    func signIn(password: String) async {
        errorText = nil
        do {
            Keychain.token = try await API().signIn(password: password)
            isSignedIn = true
            await start()
        } catch {
            errorText = error.localizedDescription
        }
    }

    /// Asks for permission (iOS only shows the question once) and loads the messages.
    func start() async {
        guard isSignedIn else { return }
        do {
            notificationsAllowed = try await UNUserNotificationCenter.current()
                .requestAuthorization(options: [.alert, .sound])
        } catch {
            notificationsAllowed = false
        }
        // Apple can change the device token, so register on every start.
        UIApplication.shared.registerForRemoteNotifications()
        await refresh()
    }

    func refresh() async {
        guard isSignedIn else { return }
        do {
            messages = try await api.messages()
            errorText = nil
        } catch {
            handle(error)
        }
    }

    /// Loads the messages and opens the one a notification is about, with its map.
    func open(messageID: Int) async {
        await refresh()
        if let message = messages.first(where: { $0.id == messageID }) { path = [message] }
    }

    /// Asks the board where it is, waits for the answer and opens it on the map.
    func locate() async {
        guard isSignedIn, !isLocating else { return }
        isLocating = true
        defer { isLocating = false }
        errorText = nil
        do {
            var status = try await api.locate()
            while status.status == .waiting {
                try await Task.sleep(for: .seconds(2))
                status = try await api.locateStatus()
            }
            guard status.status == .answered, let id = status.messageId else {
                throw APIError.boardSilent
            }
            await open(messageID: id)
        } catch {
            handle(error)
        }
    }

    func register(deviceToken: Data) async {
        guard isSignedIn else { return }
        do {
            try await api.register(deviceToken: deviceToken.map { String(format: "%02x", $0) }.joined())
        } catch {
            handle(error)
        }
    }

    func signOut() async {
        // Sign out here even if the server can't be reached.
        try? await api.signOut()
        forgetSession()
    }

    private func handle(_ error: Error) {
        if case APIError.notSignedIn = error { forgetSession() }
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        errorText = error.localizedDescription
    }

    private func forgetSession() {
        Keychain.token = nil
        isSignedIn = false
        messages = []
        path = []
    }
}
