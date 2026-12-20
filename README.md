# SkyDive Voice Assistant Mobile

An Android voice assistant built with Expo and React Native. It connects to a FastAPI backend using Groq and runs phone actions through local JavaScript tools and a custom Android accessibility module.

## Features

- Typed and in-app voice commands
- Floating microphone for commands outside the app
- Idle and listening floating-mic icons
- Native screen reading, field typing, taps, holds, and scrolling
- Fast local commands for flashlight, battery, apps, alarms, scrolling, and navigation
- App and web-app opening
- Notes and clipboard tools
- Calendar events and reminder notifications
- Location and battery tools
- Contacts-based calling and SMS
- Email composer
- Multi-step tool execution
- Automatic WebSocket reconnection
- Request cancellation when a new mic request starts

## Repository Structure

```text
SkyDive Mobile/
├── app/                 React Native / Expo Android app
│   ├── App.tsx          Main UI and WebSocket client
│   ├── tools.ts         Local phone tool implementations
│   ├── quick.ts         Fast local command parser
│   ├── app.json         Expo app configuration
│   ├── eas.json         EAS build profiles
│   └── modules/
│       └── screen-control/
│           ├── index.ts
│           └── android/ Android AccessibilityService module
└── backend/
    ├── server.py        FastAPI WebSocket and Groq agent
    └── requirements.txt
```

## Requirements

Install the following:

- Windows 10 or 11
- Python 3.10+
- Node.js 20+
- npm
- Android Studio
- Android SDK and platform tools
- An Android phone
- Expo Account with EAS access

Optional for local APK builds:

- Android SDK `ANDROID_HOME` or `sdk.dir`
- USB debugging enabled on the phone

## 1. Clone the Repository

```powershell
git clone https://github.com/sushanth-web/SkyDive-Agent-But-For-Mobile.git
cd "SkyDive-Agent-But-For-Mobile"
```

## 2. Configure the Backend

Create a backend environment file:

```powershell
cd backend
Copy-Item .env.example .env
```

Set values in `backend/.env`:

```dotenv
GROQ_API_KEY=your_groq_api_key
APP_TOKEN=replace_with_a_long_random_token
MODEL=openai/gpt-oss-20b
TZ_NAME=Asia/Kolkata
RATE_LIMIT_RETRIES=5
RATE_LIMIT_RETRY_DELAY=1
MODEL_TIMEOUT_SECONDS=45
```

Generate a strong app token:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Never commit `.env`.

Create and activate the virtual environment:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```

Start the backend:

```powershell
uvicorn server:app --host 0.0.0.0 --port 8765
```

Health check:

```powershell
curl.exe http://127.0.0.1:8765/
```

Expected response:

```json
{"ok":true}
```

## 3. Configure the App

Open [app/App.tsx](./app/App.tsx) and update the server URL:

```typescript
const SERVER_URL = "ws://YOUR_COMPUTER_IPV4:8765/ws?token=YOUR_APP_TOKEN";
```

When using Wi-Fi:

```powershell
ipconfig
```

Use the phone-accessible IPv4 address from the active network adapter.

Examples:

- Local Wi-Fi: `ws://192.168.1.50:8765/ws?token=...`
- Production HTTPS: `wss://assistant.example.com/ws?token=...`

The app token must exactly match `APP_TOKEN` in `backend/.env`.

Install JavaScript dependencies:

```powershell
cd ..\app
npm install
```

## 4. Build or Run the Android App

### Download a Cloud-Build APK

For the fastest setup, download the latest Android preview APK:

- [Download SkyDive Voice Assistant APK](https://expo.dev/artifacts/eas/xnevcN1XBv0GkdChS-2hrNIcVftNUBML0Afvy82T31w.apk)

Install the APK on an Android phone. This app profile is standalone and opens without Metro or a QR code.

The app communicates with the AWS backend:

```text
ws://13.201.84.133/ws
```

Do not use the preview APK for source-code changes that require native rebuilds. Use an APK rebuild or EAS Update for later updates.

### Start Metro with a Development Client

```powershell
npx expo start --dev-client
```

Use this command only for local development after installing an EAS development APK.

Metro then displays a QR code:

1. Start Metro on the laptop.
2. Keep the laptop and phone on the same Wi-Fi network.
3. Open the development APK.
4. Scan the QR code displayed in the terminal.
5. The app bundle will load from the laptop.

If you do not want to scan a QR code, install the standalone preview APK instead and stop the Metro server with `Ctrl+C`.

### Build a Local Development APK

```powershell
npm run android
```

This requires Android Studio and a valid local Android SDK.

### Build a Development APK with EAS Cloud

Authenticate:

```powershell
npx eas-cli whoami
```

Build:

```powershell
npx eas-cli build --platform android --profile development
```

The development profile produces an APK for internal installation.

## 5. First Launch Setup

After installing the app:

1. Grant microphone permission.
2. Grant contacts permission.
3. Grant location permission when needed.
4. Grant calendar permission when needed.
5. Grant notification permission when needed.
6. Enable the camera permission for flashlight support.
7. Open Android Accessibility settings.
8. Enable **Voice Assistant Screen Control**.
9. Return to the app and confirm it shows **Connected**.

For the floating mic:

1. Tap **Floating mic: off**.
2. Tap the mic bubble once to listen.
3. Tap it twice quickly to close it.
4. Text responses appear below the floating icon.

The floating mic does not listen continuously. Recognition starts only after the bubble is tapped.

## 6. Basic Commands

Examples:

```text
What's my battery?
Turn on flashlight
Turn off flashlight
Set an alarm for 6:30 AM
Open Instagram
Call Teja
Send Hello Birthday to Teja
Send this email to test@example.com
Read this screen
Type Hyderabad in the search field
Scroll down
Scroll up
Scroll left
Scroll right
Tap Send
Go back
Go home
```

Sensitive or action buttons are not blocked by the app. Commands should only perform operations the user explicitly requested.

## 7. Development Commands

Backend:

```powershell
cd backend
.venv\Scripts\Activate.ps1
uvicorn server:app --host 0.0.0.0 --port 8765 --reload
```

App:

```powershell
cd app
npm run start
npm run lint
npx tsc --noEmit
```

Android EAS builds:

```powershell
npx eas-cli build --platform android --profile development
npx eas-cli build --platform android --profile preview
npx eas-cli build --platform android --profile production
```

## 8. Production Deployment

Deploy the FastAPI backend to a cloud service such as:

- AWS App Runner
- AWS ECS Fargate
- EC2
- Render
- Railway

Use:

- `WSS`, not plain `WS`
- HTTPS and a domain
- AWS Secrets Manager or the hosting provider's secret manager
- Separate development and production app tokens
- Secret-free Docker images
- Cloud logs and health checks
- Request and WebSocket rate limits

Example production WebSocket URL:

```text
wss://assistant.example.com/ws?token=YOUR_PRODUCTION_APP_TOKEN
```

Update `SERVER_URL` in [app/App.tsx](./app/App.tsx) before the production build.

Do not place `GROQ_API_KEY` in app source code or `app.json`.

The Android app uses:

- Expo Development Client for rapid local work
- EAS APK builds for internal testing
- EAS AAB builds or Google Play for production

## 9. Troubleshooting

### App says Offline

- Confirm `uvicorn` is running.
- Confirm the phone and computer are on the same Wi-Fi network.
- Replace `192.168.x.x` with the laptop's current IPv4 address.
- Confirm `APP_TOKEN` matches `SERVER_URL`.
- Firewall must allow TCP port `8765`.

### Floating mic is unavailable

- Enable **Voice Assistant Screen Control** in Accessibility settings.
- Grant microphone permission.
- Verify speech recognition is available on the phone.
- Restart the app after changing Accessibility permissions.

### Calls or SMS cannot find a contact

- Grant contacts permission.
- Test the exact contact name.
- Ensure the contact has at least one phone number.

### Flashlight does not work

- Grant camera permission.
- Confirm the phone has a rear flashlight.
- Some devices do not expose a torch through CameraManager.

### Screen control does not work

- Enable the Accessibility service.
- Confirm the target app is readable by Android.
- Open the app fully before requesting `read_screen`.
- Protected apps may block Accessibility content.

### Build fails

```powershell
cd app
npm install
npx tsc --noEmit
npx eas-cli build --platform android --profile development
```

For local Gradle builds, verify `ANDROID_HOME` or `android/local.properties`.

## License

MIT
