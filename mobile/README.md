# Krikbuzz Live Mobile (Expo + React Native + TypeScript)

Phase 5.1 mobile foundation connecting to the existing Krikbuzz Live FastAPI backend and reusing platform-independent modules from `../packages/shared/`.

## Start the App

```powershell
cd mobile
npm start
```

Press `a` to open in the Android Emulator, or scan the QR code with Expo Go on your phone.

## Environment Configuration

Copy `.env.example` to `.env`:

```env
EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:8000
EXPO_PUBLIC_WS_BASE_URL=ws://10.0.2.2:8000
EXPO_PUBLIC_DEMO_MATCH_ID=demo
```

### Android Emulator
Do **not** use `localhost` or `127.0.0.1` — inside the Android Emulator, `localhost` refers to the emulator itself.
Use:
- `EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:8000`
- `EXPO_PUBLIC_WS_BASE_URL=ws://10.0.2.2:8000`

### Physical Phone (Same Wi-Fi Network)
1. Find your computer's LAN IPv4 address on Windows:
   ```powershell
   ipconfig
   ```
   *(For example, `192.168.1.9`.)*
2. Start FastAPI bound to `0.0.0.0` so devices on your LAN can reach it:
   ```powershell
   cd backend
   .\venv\Scripts\Activate.ps1
   uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
   ```
3. Update `mobile/.env` with your LAN IP:
   ```env
   EXPO_PUBLIC_API_BASE_URL=http://<YOUR_LAN_IP>:8000
   EXPO_PUBLIC_WS_BASE_URL=ws://<YOUR_LAN_IP>:8000
   ```
4. Allow port `8000` through Windows Defender Firewall if prompted (Private networks only).
5. Restart Metro (`npm start -- --clear`) so Expo picks up `.env` changes.

### Production
Always use `https://` and `wss://` endpoints. Never put `DATABASE_URL`, `JWT_SECRET`, or `GROQ_API_KEY` in `mobile/.env`.

## Checks

```powershell
npm run typecheck
npx expo export --platform android
```

## Security Note
Authentication sessions are stored using `expo-secure-store` (Android Keystore / iOS Keychain) — never `AsyncStorage` or `localStorage`.
