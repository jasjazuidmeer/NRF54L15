# Button: server and iPhone app

Button 2 on the nRF93M1 board sends its location and an optional text over 4G to our own server.
The server stores it and sends a notification to the iPhone through Apple's push service (APNs).

    board --HTTPS--> messenger.as4.nl --HTTPS--> Apple --> iPhone app

- `server/` Node 22 or newer, no packages to install. `npm test` runs the tests.
- `ios/` Xcode 16 or newer, iOS 17 or later. Open `ios/Button.xcodeproj`.

## How they talk

All bodies are JSON. A wrong secret gives 401. Five wrong ones from one address in 15 minutes give 429.

| Who | Request | Body | Answer |
| --- | --- | --- | --- |
| board | `POST /api/messages` | see below | `{"ok": true, "id": 1}` |
| app | `POST /api/login` | `{"password": "..."}` | `{"token": "<session>"}` |
| app | `PUT /api/device` | `{"token": "<hex device token>", "environment": "sandbox"}` or `"production"` | `{"ok": true}` |
| app | `GET /api/messages` | | `{"messages": [{"id", "text", "location", "receivedAt"}]}`, newest first |
| app | `POST /api/logout` | | `{"ok": true}` |
| anyone | `GET /health` | | `{"ok": true}` |

The app sends `Authorization: Bearer <session>` after signing in. The board token can only send.

A message from the board:

    {
      "token": "<board token>",
      "text": "Hello",
      "location": { "latitude": 51.5, "longitude": -0.12, "accuracy": 100 }
    }

`text` and `location` are both optional. `accuracy` is in meters. The app gets an empty `text` or a
`location` of `null` when the board left it out. The notification itself does not hold the location,
so Apple's push service never sees it. The app loads it from our server and shows the map.

Apps installed from Xcode (Debug) use Apple's `sandbox`, TestFlight and App Store use `production`.

## Server settings (environment variables)

| Name | Meaning |
| --- | --- |
| `BOARD_TOKEN` | secret of the board, at least 20 characters |
| `DATA_FILE` | where messages and sign-ins are kept, default `data/button.json` |
| `HOST`, `PORT` | default `127.0.0.1` and `8095`; nginx in front must set `X-Real-IP` |
| `APNS_KEY_FILE` | path of the `.p8` key from the Apple Developer account; without it nothing is pushed |
| `APNS_KEY_ID`, `APNS_TEAM_ID` | from the Apple Developer account |
| `APNS_BUNDLE_ID` | `eu.luciddreams.button` |

Choose the app's password with `npm run set-password` (in the container: `docker exec -it messenger node src/set-password.js`).
Keep the `.p8` key, the board token and the password out of git and out of chats.

## On the MacBook

1. Open `ios/Button.xcodeproj`, select the Button target, Signing & Capabilities, pick your team.
2. Check that Push Notifications is listed there.
3. Connect the iPhone, select it at the top and press Run.
