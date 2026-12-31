import MapKit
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
        @Bindable var model = model
        NavigationStack(path: $model.path) {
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
                    NavigationLink(value: message) {
                        VStack(alignment: .leading) {
                            Text(message.title)
                            HStack {
                                MessageTime(message: message)
                                if message.location != nil { Image(systemName: "mappin.and.ellipse") }
                            }
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        }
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
            .navigationDestination(for: ButtonMessage.self) { MessageDetail(message: $0).id($0.id) }
            .toolbar {
                Button("Sign out") { Task { await model.signOut() } }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    Task { await model.locate() }
                } label: {
                    HStack {
                        if model.isLocating {
                            ProgressView()
                            Text("Asking the board…")
                        } else {
                            Label("Where is the board?", systemImage: "location")
                        }
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(model.isLocating)
                .padding()
                .background(.bar)
            }
        }
    }
}

private struct MessageTime: View {
    let message: ButtonMessage

    var body: some View {
        Text(message.receivedAt, format: .dateTime.day().month().hour().minute().second())
    }
}

/// One message with the place it was sent from.
private struct MessageDetail: View {
    let message: ButtonMessage

    var body: some View {
        Group {
            if let location = message.location {
                LocationMap(title: message.title, location: location)
            } else {
                ContentUnavailableView(
                    "No location", systemImage: "mappin.slash",
                    description: Text("The board could not find out where it was."))
            }
        }
        .safeAreaInset(edge: .bottom) {
            VStack {
                Text(message.title).font(.headline)
                MessageTime(message: message)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                if let location = message.location {
                    Text("Within about \(Int(location.accuracy.rounded())) m")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity)
            .padding()
            .background(.regularMaterial)
        }
        .navigationTitle("Message")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct LocationMap: View {
    let title: String
    let location: ButtonMessage.Location

    private var center: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: location.latitude, longitude: location.longitude)
    }

    /// Wide enough to see the whole circle, but never closer than a few streets.
    private var region: MKCoordinateRegion {
        let span = max(location.accuracy * 3, 500)
        return MKCoordinateRegion(center: center, latitudinalMeters: span, longitudinalMeters: span)
    }

    var body: some View {
        Map(initialPosition: .region(region)) {
            MapCircle(center: center, radius: location.accuracy)
                .foregroundStyle(.blue.opacity(0.15))
                .stroke(.blue, lineWidth: 1)
            Marker(title, coordinate: center)
        }
    }
}
