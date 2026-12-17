package expo.modules.screencontrol

import android.content.Context
import android.provider.Settings
import android.view.OrientationEventListener
import android.view.WindowManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.AsyncFunction
import expo.modules.kotlin.types.SupportedType

class ScreenControlModule : Module() {
  private var isKeepAwakeEnabled = false
  private var originalFlags: Int = 0

  override fun definition() = ModuleDefinition {
    Name("ScreenControl")

    AsyncFunction("setBrightness") { brightness: Double, promise: Promise ->
      try {
        val context = requireContext()
        val clampedBrightness = max(0.0, min(1.0, brightness))
        val brightnessValue = (clampedBrightness * 255).toInt()

        // Try to set system brightness (requires WRITE_SETTINGS permission)
        try {
          Settings.System.putInt(
            context.contentResolver,
            Settings.System.SCREEN_BRIGHTNESS,
            brightnessValue
          )
          Settings.System.putInt(
            context.contentResolver,
            Settings.System.SCREEN_BRIGHTNESS_MODE,
            Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
          )
        } catch (e: SecurityException) {
          // Fallback: set window brightness for current activity
          currentActivity?.runOnUiThread {
            val window = currentActivity?.window
            val layoutParams = window?.attributes
            layoutParams?.screenBrightness = clampedBrightness.toFloat()
            window?.attributes = layoutParams!!
          }
        }

        promise.resolve()
      } catch (e: Exception) {
        promise.reject("ERR_BRIGHTNESS", "Failed to set brightness", e)
      }
    }

    AsyncFunction("getBrightness") { promise: Promise ->
      try {
        val context = requireContext()
        val brightness = Settings.System.getInt(
          context.contentResolver,
          Settings.System.SCREEN_BRIGHTNESS,
          255
        )
        val normalizedBrightness = brightness / 255.0
        promise.resolve(normalizedBrightness)
      } catch (e: Exception) {
        promise.reject("ERR_BRIGHTNESS", "Failed to get brightness", e)
      }
    }

    AsyncFunction("setKeepAwake") { enabled: Boolean, promise: Promise ->
      try {
        currentActivity?.runOnUiThread {
          val window = currentActivity?.window
          if (enabled) {
            // Store original flags
            originalFlags = window?.attributes?.flags ?: 0
            // Add FLAG_KEEP_SCREEN_ON
            window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          } else {
            // Restore original flags
            window?.attributes?.flags = originalFlags
          }
          isKeepAwakeEnabled = enabled
          promise.resolve()
        }
      } catch (e: Exception) {
        promise.reject("ERR_KEEP_AWAKE", "Failed to set keep awake", e)
      }
    }

    AsyncFunction("getKeepAwake") { promise: Promise ->
      promise.resolve(isKeepAwakeEnabled)
    }

    AsyncFunction("setOrientation") { orientation: String, promise: Promise ->
      try {
        currentActivity?.runOnUiThread {
          val requestedOrientation = when (orientation.lowercase()) {
            "portrait" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            "landscape" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            else -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
          }
          currentActivity?.requestedOrientation = requestedOrientation
          promise.resolve()
        }
      } catch (e: Exception) {
        promise.reject("ERR_ORIENTATION", "Failed to set orientation", e)
      }
    }

    AsyncFunction("getOrientation") { promise: Promise ->
      try {
        val orientation = currentActivity?.resources?.configuration?.orientation
        val orientationString = when (orientation) {
          android.content.res.Configuration.ORIENTATION_PORTRAIT -> "portrait"
          android.content.res.Configuration.ORIENTATION_LANDSCAPE -> "landscape"
          else -> "any"
        }
        promise.resolve(orientationString)
      } catch (e: Exception) {
        promise.reject("ERR_ORIENTATION", "Failed to get orientation", e)
      }
    }

    AsyncFunction("lockOrientation") { orientation: String, promise: Promise ->
      // Same as setOrientation for Android
      currentActivity?.runOnUiThread {
        val requestedOrientation = when (orientation.lowercase()) {
          "portrait" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          "landscape" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
          else -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        currentActivity?.requestedOrientation = requestedOrientation
        promise.resolve()
      }
    }

    AsyncFunction("unlockOrientation") { promise: Promise ->
      currentActivity?.runOnUiThread {
        currentActivity?.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        promise.resolve()
      }
    }
  }
}