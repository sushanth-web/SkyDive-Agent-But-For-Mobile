import ExpoModulesCore
import UIKit

public class ScreenControlModule: Module {
  private var isKeepAwakeEnabled = false

  public func definition() -> ModuleDefinition {
    Name("ScreenControl")

    AsyncFunction("setBrightness") { (brightness: Double, promise: Promise) in
      DispatchQueue.main.async {
        let clampedBrightness = max(0.0, min(1.0, brightness))
        UIScreen.main.brightness = clampedBrightness
        promise.resolve()
      }
    }

    AsyncFunction("getBrightness") { (promise: Promise) in
      DispatchQueue.main.async {
        let brightness = UIScreen.main.brightness
        promise.resolve(brightness)
      }
    }

    AsyncFunction("setKeepAwake") { (enabled: Bool, promise: Promise) in
      DispatchQueue.main.async {
        UIApplication.shared.isIdleTimerDisabled = enabled
        self.isKeepAwakeEnabled = enabled
        promise.resolve()
      }
    }

    AsyncFunction("getKeepAwake") { (promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(self.isKeepAwakeEnabled)
      }
    }

    AsyncFunction("setOrientation") { (orientation: String, promise: Promise) in
      DispatchQueue.main.async {
        let orientationMask: UIInterfaceOrientationMask
        switch orientation.lowercased() {
        case "portrait":
          orientationMask = .portrait
        case "landscape":
          orientationMask = .landscape
        default:
          orientationMask = .all
        }

        if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
           let window = windowScene.windows.first {
          window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
        }

        // Note: iOS doesn't support programmatic orientation locking at app level easily
        // This is a limitation of iOS - orientation is typically handled via Info.plist and view controllers
        promise.resolve()
      }
    }

    AsyncFunction("getOrientation") { (promise: Promise) in
      DispatchQueue.main.async {
        let orientation = UIDevice.current.orientation
        switch orientation {
        case .portrait, .portraitUpsideDown:
          promise.resolve("portrait")
        case .landscapeLeft, .landscapeRight:
          promise.resolve("landscape")
        default:
          promise.resolve("any")
        }
      }
    }

    AsyncFunction("lockOrientation") { (orientation: String, promise: Promise) in
      DispatchQueue.main.async {
        // iOS doesn't support locking orientation at the app level programmatically
        // This would require a custom UINavigationController or similar approach
        promise.resolve()
      }
    }

    AsyncFunction("unlockOrientation") { (promise: Promise) in
      DispatchQueue.main.async {
        // iOS doesn't support unlocking orientation at the app level programmatically
        promise.resolve()
      }
    }

    // ----- Screen control (iOS stubs - not fully implemented) -----
    // iOS doesn't have accessibility service like Android, so these are placeholders

    Function("isEnabled") { () -> Bool in
      return false // iOS doesn't support this via accessibility service
    }

    Function("openAccessibilitySettings") { () -> Bool in
      if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url)
        return true
      }
      return false
    }

    AsyncFunction("readScreen") { (promise: Promise) in
      promise.resolve("failed: screen reading not available on iOS")
    }

    AsyncFunction("fillField") { (label: String, text: String, promise: Promise) in
      promise.resolve("failed: fill field not available on iOS")
    }

    AsyncFunction("tapElement") { (label: String, promise: Promise) in
      promise.resolve("failed: tap element not available on iOS")
    }

    AsyncFunction("holdElement") { (label: String, durationMs: Int, promise: Promise) in
      promise.resolve("failed: hold element not available on iOS")
    }

    AsyncFunction("scroll") { (direction: String, amount: String, promise: Promise) in
      promise.resolve("failed: scroll not available on iOS")
    }

    AsyncFunction("swipe") { (gesture: String, promise: Promise) in
      promise.resolve("failed: swipe not available on iOS")
    }

    AsyncFunction("removeFromRecents") { (packageName: String?, promise: Promise) in
      promise.resolve("failed: remove from recents not available on iOS")
    }

    AsyncFunction("closeApp") { (promise: Promise) in
      promise.resolve("failed: close app not available on iOS")
    }

    // ----- Floating mic (iOS stubs) -----
    Function("startFloatingMic") { () -> String in
      return "failed: floating mic not available on iOS"
    }

    Function("stopFloatingMic") { () -> Bool in
      return false
    }

    Function("isBubbleOn") { () -> Bool in
      return false
    }

    Function("setBubbleStatus") { (state: String, text: String) -> Bool in
      return false
    }

    AsyncFunction("askApproval") { (question: String, promise: Promise) in
      promise.resolve(false)
    }
  }
}