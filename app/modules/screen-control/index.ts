// The JavaScript side of the module: small wrappers around the native code.
import { requireNativeModule } from "expo-modules-core";

const ScreenControl = requireNativeModule("ScreenControl");

export type BubbleState = "idle" | "listening" | "thinking" | "working" | "done" | "error";

// ----- Screen control -----

export function setFlashlight(on: boolean): string {
  return ScreenControl.setFlashlight(on);
}

// Is the accessibility service switched on in Android settings?
export function isEnabled(): boolean {
  return ScreenControl.isEnabled();
}

// Opens Android's Accessibility settings page.
export function openAccessibilitySettings(): boolean {
  return ScreenControl.openAccessibilitySettings();
}

// Lists the fields, buttons and text on the screen of the app that's open.
export function readScreen(): Promise<string> {
  return ScreenControl.readScreen();
}

// Types text into the field with this label.
export function fillField(label: string, text: string): Promise<string> {
  return ScreenControl.fillField(label, text);
}

// Taps the button with this label.
export function tapElement(label: string): Promise<string> {
  return ScreenControl.tapElement(label);
}

// Long-press (tap and hold) an element.
export function holdElement(label: string, durationMs: number): Promise<string> {
  return ScreenControl.holdElement(label, durationMs);
}

// Scroll in a direction (up, down, left, right) with amount (small, medium, large).
export function scroll(direction: string, amount: string): Promise<string> {
  return ScreenControl.scroll(direction, amount);
}

// System-level swipe gestures (swipe_back, swipe_home, swipe_up, swipe_down).
export function swipe(gesture: string): Promise<string> {
  return ScreenControl.swipe(gesture);
}

// Remove app from recents/overview screen.
export function removeFromRecents(packageName?: string): Promise<string> {
  return ScreenControl.removeFromRecents(packageName);
}

// Close current app and return to home screen.
export function closeApp(): Promise<string> {
  return ScreenControl.closeApp();
}

// ----- Floating mic -----

// Turns the floating mic on. Returns "ok" or an error message.
export function startFloatingMic(): string {
  return ScreenControl.startFloatingMic();
}

export function stopFloatingMic(): boolean {
  return ScreenControl.stopFloatingMic();
}

export function isBubbleOn(): boolean {
  return ScreenControl.isBubbleOn();
}

// Changes the bubble's color and its little text label.
export function setBubbleStatus(state: BubbleState, text: string): boolean {
  return ScreenControl.setBubbleStatus(state, text);
}

// Shows a Yes/No card over the other app. Resolves true if you tap Yes.
export function askApproval(question: string): Promise<boolean> {
  return ScreenControl.askApproval(question);
}

// Calls your function with the words you said into the floating mic.
// Returns a function that stops listening for them.
export function onVoiceCommand(callback: (text: string) => void): () => void {
  const subscription = ScreenControl.addListener("onVoiceCommand", (event: { text: string }) => {
    callback(event.text);
  });
  return () => subscription.remove();
}