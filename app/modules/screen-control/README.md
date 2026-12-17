# ScreenControl Module

A React Native / Expo module for controlling screen brightness, keep-awake functionality, and screen orientation.

## Features

- **Screen Brightness**: Get and set screen brightness level (0-1)
- **Keep Awake**: Prevent screen from turning off
- **Screen Orientation**: Get/set orientation, lock/unlock orientation

## Installation

This is a local module for the SkyDive Mobile project. It's already included in the `modules/screen-control` directory.

## Usage

```typescript
import ScreenControl, {
  setBrightness,
  getBrightness,
  setKeepAwake,
  getKeepAwake,
  setOrientation,
  getOrientation,
  lockOrientation,
  unlockOrientation,
} from '@/modules/screen-control';

// Set brightness (0-1)
await setBrightness({ brightness: 0.8 });

// Get current brightness
const brightness = await getBrightness();

// Keep screen awake
await setKeepAwake({ enabled: true });

// Check if keep awake is enabled
const isAwake = await getKeepAwake();

// Set orientation
await setOrientation({ orientation: 'landscape' });

// Get current orientation
const orientation = await getOrientation();

// Lock orientation
await lockOrientation('portrait');

// Unlock orientation
await unlockOrientation();
```

## API

### `setBrightness(options: { brightness: number })`
Sets the screen brightness level.
- `brightness`: Number between 0 and 1

### `getBrightness()`
Returns the current screen brightness level as a number between 0 and 1.

### `setKeepAwake(options: { enabled: boolean })`
Enables or disables the keep-awake feature to prevent screen from turning off.

### `getKeepAwake()`
Returns whether keep-awake is currently enabled.

### `setOrientation(options: { orientation: 'portrait' | 'landscape' | 'any' })`
Sets the screen orientation.

### `getOrientation()`
Returns the current screen orientation: `'portrait'`, `'landscape'`, or `'any'`.

### `lockOrientation(orientation: 'portrait' | 'landscape')`
Locks the screen to a specific orientation.

### `unlockOrientation()`
Unlocks the screen orientation, allowing it to rotate freely.

## Platform Support

| Feature | iOS | Android | Web |
|---------|-----|---------|-----|
| Brightness | ✅ | ✅ | ⚠️ (Experimental) |
| Keep Awake | ✅ | ✅ | ✅ (Wake Lock API) |
| Orientation | ⚠️ Limited | ✅ | ✅ (Screen Orientation API) |

### Platform Notes

- **iOS**: Brightness and keep-awake work fully. Orientation locking requires additional setup in Info.plist and view controllers.
- **Android**: All features work fully. Brightness may require WRITE_SETTINGS permission for system-level control.
- **Web**: Uses experimental Screen Wake Lock API and Screen Orientation API. Browser support varies.

## Permissions

### Android
For system-level brightness control, add to `AndroidManifest.xml`:
```xml
<uses-permission android:name="android.permission.WRITE_SETTINGS" />
```

Note: This is a special permission that requires user to grant via Settings app.

## Development

### Building
```bash
npm run build
```

### Testing
```bash
npm test
```

### Type Checking
```bash
npm run typecheck
```

## License

MIT