import MapKit
import SwiftUI

struct ContentView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        if model.isSignedIn {
            TabView(selection: $model.tab) {
                BoardMap()
                    .tabItem { Label("Map", systemImage: "map") }
                    .tag(AppModel.Tab.map)
                MessageList()
                    .tabItem { Label("Messages", systemImage: "list.bullet") }
                    .tag(AppModel.Tab.messages)
            }
        } else {
            SignIn()
        }
    }
}

/// Follows the board live, but only while this map is on screen: every search costs data.
private struct BoardMap: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    private var isVisible: Bool { scenePhase == .active && model.tab == .map }

    var body: some View {
        Group {
            if let location = model.board?.location {
                LocationMap(title: "Board", location: location)
            } else {
                ContentUnavailableView("No location yet", systemImage: "mappin.slash")
            }
        }
        .safeAreaInset(edge: .bottom) {
            VStack {
                status.font(.headline)
                if let location = model.board?.location {
                    HStack(spacing: 4) {
                        Text("Within about \(Int(location.accuracy.rounded())) m,")
                        if let at = location.at { Text("\(at, style: .relative) ago") }
                    }
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity)
            .padding()
            .background(.regularMaterial)
        }
        .task(id: isVisible) {
            if isVisible { await model.follow() }
        }
    }

    @ViewBuilder private var status: some View {
        if let error = model.followError {
            Text(error).foregroundStyle(.red)
        } else if let board = model.board {
            if !board.connected {
                Text("The board is off or has no connection.")
            } else if board.searching {
                HStack {
                    ProgressView()
                    Text("Looking for the board…")
                }
            } else {
                Text("Following the board")
            }
        } else {
            Text("Connecting…")
        }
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
    @State private var camera: MapCameraPosition

    init(title: String, location: ButtonMessage.Location) {
        self.title = title
        self.location = location
        _camera = State(initialValue: Self.camera(for: location))
    }

    private var center: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: location.latitude, longitude: location.longitude)
    }

    /// Wide enough to see the whole circle, but never closer than a few streets.
    private static func camera(for location: ButtonMessage.Location) -> MapCameraPosition {
        let span = max(location.accuracy * 3, 300)
        return .region(MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: location.latitude, longitude: location.longitude),
            latitudinalMeters: span, longitudinalMeters: span))
    }

    var body: some View {
        Map(position: $camera) {
            MapCircle(center: center, radius: location.accuracy)
                .foregroundStyle(.blue.opacity(0.15))
                .stroke(.blue, lineWidth: 1)
            // A pin in the middle of a large circle would look more certain than it is.
            if location.accuracy <= 200 { Marker(title, coordinate: center) }
        }
        .onChange(of: location) { _, location in
            // Leave the map alone once someone has moved it.
            if !camera.positionedByUser { recenter(on: location) }
        }
        .overlay(alignment: .topTrailing) {
            if camera.positionedByUser {
                Button("Center", systemImage: "scope") { recenter(on: location) }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderedProminent)
                    .padding()
            }
        }
    }

    private func recenter(on location: ButtonMessage.Location) {
        withAnimation { camera = Self.camera(for: location) }
    }
}
