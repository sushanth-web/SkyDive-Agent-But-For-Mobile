// ScreenControl Module for SkyDive Mobile
// Provides screen brightness control, keep-awake, and screen orientation functionality

import { Platform } from 'react-native';

// Types
export interface ScreenBrightnessOptions {
  /** Brightness level from 0 to 1 */
  brightness: number;
}

export interface KeepAwakeOptions {
  /** Whether to keep the screen awake */
  enabled: boolean;
}

export interface ScreenOrientationOptions {
  /** Screen orientation: 'portrait', 'landscape', 'any' */
  orientation: 'portrait' | 'landscape' | 'any';
}

export interface ScreenControlModule {
  /** Set screen brightness (0-1) */
  setBrightness: (options: ScreenBrightnessOptions) => Promise<void>;

  /** Get current screen brightness */
  getBrightness: () => Promise<number>;

  /** Keep screen awake */
  setKeepAwake: (options: KeepAwakeOptions) => Promise<void>;

  /** Get keep awake status */
  getKeepAwake: () => Promise<boolean>;

  /** Set screen orientation */
  setOrientation: (options: ScreenOrientationOptions) => Promise<void>;

  /** Get current screen orientation */
  getOrientation: () => Promise<'portrait' | 'landscape' | 'any'>;

  /** Lock screen orientation */
  lockOrientation: (orientation: 'portrait' | 'landscape') => Promise<void>;

  /** Unlock screen orientation */
  unlockOrientation: () => Promise<void>;
}

// Web implementation
const webImplementation: ScreenControlModule = {
  setBrightness: async ({ brightness }) => {
    if (typeof window !== 'undefined' && 'screen' in window && 'brightness' in window.screen) {
      // @ts-ignore - experimental API
      window.screen.brightness = brightness;
    } else {
      console.warn('Screen brightness control not supported on web');
    }
  },

  getBrightness: async (): Promise<number> => {
    if (typeof window !== 'undefined' && 'screen' in window && 'brightness' in window.screen) {
      // @ts-ignore - experimental API
      const brightness = window.screen.brightness;
      return typeof brightness === 'number' ? brightness : 1;
    }
    return 1;
  },

  setKeepAwake: async ({ enabled }) => {
    if (typeof window !== 'undefined' && 'wakeLock' in navigator) {
      try {
        if (enabled) {
          // @ts-ignore - wake lock API
          const wakeLock = await navigator.wakeLock.request('screen');
          (window as any).__screenWakeLock = wakeLock;
        } else {
          const wakeLock = (window as any).__screenWakeLock;
          if (wakeLock) {
            await wakeLock.release();
            (window as any).__screenWakeLock = null;
          }
        }
      } catch (error) {
        console.warn('Wake Lock API not supported:', error);
      }
    } else {
      console.warn('Wake Lock API not supported on this browser');
    }
  },

  getKeepAwake: async () => {
    if (typeof window !== 'undefined') {
      return !!(window as any).__screenWakeLock;
    }
    return false;
  },

  setOrientation: async ({ orientation }) => {
    if (typeof window !== 'undefined' && 'screen' in window && 'orientation' in window.screen) {
      try {
        // @ts-ignore - screen orientation API
        await window.screen.orientation.lock(orientation === 'portrait' ? 'portrait-primary' : 'landscape-primary');
      } catch (error) {
        console.warn('Screen orientation lock not supported:', error);
      }
    }
  },

  getOrientation: async () => {
    if (typeof window !== 'undefined' && 'screen' in window && 'orientation' in window.screen) {
      const orientation = (window.screen as any).orientation?.type || '';
      if (orientation.startsWith('portrait')) return 'portrait';
      if (orientation.startsWith('landscape')) return 'landscape';
    }
    return 'any';
  },

  lockOrientation: async (orientation) => {
    await webImplementation.setOrientation({ orientation });
  },

  unlockOrientation: async () => {
    if (typeof window !== 'undefined' && 'screen' in window && 'orientation' in window.screen) {
      try {
        // @ts-ignore
        await window.screen.orientation.unlock();
      } catch (error) {
        console.warn('Screen orientation unlock not supported:', error);
      }
    }
  },
};

// Native module interface - will be implemented by native code
interface NativeScreenControlModule {
  setBrightness(brightness: number): Promise<void>;
  getBrightness(): Promise<number>;
  setKeepAwake(enabled: boolean): Promise<void>;
  getKeepAwake(): Promise<boolean>;
  setOrientation(orientation: string): Promise<void>;
  getOrientation(): Promise<string>;
  lockOrientation(orientation: string): Promise<void>;
  unlockOrientation(): Promise<void>;
}

// Try to load native module
let nativeModule: NativeScreenControlModule | null = null;

if (Platform.OS !== 'web') {
  try {
    // This will be replaced by the actual native module after build
    const { NativeModules } = require('react-native');
    nativeModule = NativeModules.ScreenControl as NativeScreenControlModule;
  } catch (error) {
    console.warn('Native ScreenControl module not available:', error);
  }
}

// Export the appropriate implementation
const ScreenControl: ScreenControlModule = nativeModule
  ? {
      setBrightness: async ({ brightness }) => nativeModule!.setBrightness(brightness),
      getBrightness: () => nativeModule!.getBrightness(),
      setKeepAwake: async ({ enabled }) => nativeModule!.setKeepAwake(enabled),
      getKeepAwake: () => nativeModule!.getKeepAwake(),
      setOrientation: async ({ orientation }) => nativeModule!.setOrientation(orientation),
      getOrientation: async () => nativeModule!.getOrientation() as Promise<'portrait' | 'landscape' | 'any'>,
      lockOrientation: async (orientation) => nativeModule!.lockOrientation(orientation),
      unlockOrientation: () => nativeModule!.unlockOrientation(),
    }
  : webImplementation;

export default ScreenControl;

// Named exports for convenience
export const {
  setBrightness,
  getBrightness,
  setKeepAwake,
  getKeepAwake,
  setOrientation,
  getOrientation,
  lockOrientation,
  unlockOrientation,
} = ScreenControl;