import SwiftUI

struct ContentView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.isSignedIn { MessageList() } else { SignIn() }
    }
}

private struct SignIn: View {
    @Environment(AppModel.self) private var model
    @State private var password = ""
    @State private var isBusy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .onSubmit(signIn)
                } footer: {
                    if let error = model.errorText { Text(error).foregroundStyle(.red) }
                }
                Button("Sign in", action: signIn)
                    .disabled(password.isEmpty || isBusy)
            }
            .navigationTitle("Button")
        }
    }

    private func signIn() {
        isBusy = true
        Task {
            await model.signIn(password: password)
            password = ""
            isBusy = false
        }
    }
}

private struct MessageList: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            List {
                if let error = model.errorText {
                    Text(error).foregroundStyle(.red)
                }
                if !model.notificationsAllowed {
                    Button("Notifications are off. Open Settings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            openURL(url)
                        }
                    }
                }
                ForEach(model.messages) { message in
                    VStack(alignment: .leading) {
                        Text(message.text)
                        Text(message.receivedAt, format: .dateTime.day().month().hour().minute().second())
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .overlay {
                if model.messages.isEmpty && model.errorText == nil {
                    ContentUnavailableView(
                        "No messages yet", systemImage: "button.programmable",
                        description: Text("Press Button 2 on the board."))
                }
            }
            .refreshable { await model.refresh() }
            .navigationTitle("Button")
            .toolbar {
                Button("Sign out") { Task { await model.signOut() } }
            }
        }
    }
}
