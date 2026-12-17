// Type definitions for screen-control
// Project: SkyDive Mobile
// Definitions by: SkyDive Mobile Team

import { NativeModules } from 'react-native';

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

declare const ScreenControl: ScreenControlModule;

export default ScreenControl;

export const {
  setBrightness,
  getBrightness,
  setKeepAwake,
  getKeepAwake,
  setOrientation,
  getOrientation,
  lockOrientation,
  unlockOrientation,
}: ScreenControlModule;