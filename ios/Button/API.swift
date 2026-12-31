import Foundation

struct ButtonMessage: Decodable, Identifiable, Hashable {
    struct Location: Decodable, Hashable {
        let latitude: Double
        let longitude: Double
        /// The board is somewhere within this many meters.
        let accuracy: Double
        /// Only on the live map. A message has its own time.
        let at: Date?
    }

    let id: Int
    let text: String
    let location: Location?
    /// Older messages can be an answer to the app instead of a press of the button.
    let requested: Bool?
    let receivedAt: Date

    /// The text is optional, so there is always something to show.
    var title: String {
        if !text.isEmpty { return text }
        return requested == true ? "Location requested" : "Button pressed"
    }
}

/// What the map shows. The server sends a new one with every change.
struct BoardState: Decodable, Equatable {
    let connected: Bool
    let searching: Bool
    /// Where the board was last seen.
    let location: ButtonMessage.Location?
}

enum APIError: LocalizedError {
    case notSignedIn
    case wrongPassword
    case tooManyAttempts
    case server(Int)

    var errorDescription: String? {
        switch self {
        case .notSignedIn: "Please sign in again."
        case .wrongPassword: "That password isn't right."
        case .tooManyAttempts: "Too many attempts. Try again in 15 minutes."
        case .server(let status): "The server had a problem (\(status))."
        }
    }
}

/// Talks to the button server. See ../../README.md for the requests.
struct API {
    static let baseURL = URL(string: "https://messenger.as4.nl")!

    var token: String?

    func signIn(password: String) async throws -> String {
        struct Answer: Decodable { let token: String }
        do {
            let answer: Answer = try await send("POST", "api/login", body: ["password": password])
            return answer.token
        } catch APIError.notSignedIn {
            throw APIError.wrongPassword
        }
    }

    func messages() async throws -> [ButtonMessage] {
        struct Answer: Decodable { let messages: [ButtonMessage] }
        let answer: Answer = try await send("GET", "api/messages")
        return answer.messages
    }

    /// Follows the board until the task is cancelled or the connection ends. The server only
    /// lets the board look for its location while this is open.
    func follow(onChange: @MainActor (BoardState) -> Void) async throws {
        var request = makeRequest("GET", "api/live")
        request.timeoutInterval = 60 // the server sends something every 30 seconds
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        try check(response)
        for try await line in bytes.lines where line.hasPrefix("data: ") {
            let state = try Self.decoder.decode(BoardState.self, from: Data(line.dropFirst(6).utf8))
            await onChange(state)
        }
    }

    func register(deviceToken: String) async throws {
        // Apps installed from Xcode use Apple's test push service, others the real one.
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        let _: OK = try await send(
            "PUT", "api/device", body: ["token": deviceToken, "environment": environment])
    }

    func signOut() async throws {
        let _: OK = try await send("POST", "api/logout")
    }

    private struct OK: Decodable { let ok: Bool }

    private func send<Answer: Decodable>(
        _ method: String, _ path: String, body: [String: String]? = nil
    ) async throws -> Answer {
        var request = makeRequest(method, path)
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        try check(response)
        return try Self.decoder.decode(Answer.self, from: data)
    }

    private func makeRequest(_ method: String, _ path: String) -> URLRequest {
        var request = URLRequest(url: Self.baseURL.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = 15
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    private func check(_ response: URLResponse) throws {
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200: return
        case 401: throw APIError.notSignedIn
        case 429: throw APIError.tooManyAttempts
        case let status: throw APIError.server(status)
        }
    }

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            // The server sends 2026-12-31T17:57:19.123Z, which .iso8601 does not accept.
            let text = try decoder.singleValueContainer().decode(String.self)
            let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            return try style.parse(text)
        }
        return decoder
    }()
}
