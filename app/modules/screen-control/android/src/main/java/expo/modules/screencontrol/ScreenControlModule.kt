package expo.modules.screencontrol

import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val NOT_ENABLED =
  "failed: screen control is off. Turn on 'Voice Assistant Screen Control' in Settings > Accessibility."

// Connects the JavaScript functions to the native code.
class ScreenControlModule : Module() {
  private fun setFlashlight(on: Boolean): String {
    val context = appContext.reactContext ?: return "failed: no app context"
    return try {
      val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
      val cameraId = cameraManager.cameraIdList.firstOrNull { id ->
        cameraManager.getCameraCharacteristics(id)
          .get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
      } ?: return "failed: flashlight unavailable"
      cameraManager.setTorchMode(cameraId, on)
      "flashlight ${if (on) "on" else "off"}"
    } catch (error: Exception) {
      "failed: ${error.message ?: "could not change flashlight"}"
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ScreenControl")

    // Sent to JavaScript when you finish speaking into the floating mic.
    Events("onVoiceCommand")

    OnCreate {
      ScreenControlService.commandListener = { text ->
        sendEvent("onVoiceCommand", mapOf("text" to text))
      }
    }

    OnDestroy {
      ScreenControlService.commandListener = null
    }

    // ----- Screen control -----

    Function("isEnabled") {
      ScreenControlService.instance != null
    }

    Function("setFlashlight") { on: Boolean ->
      setFlashlight(on)
    }

    Function("openAccessibilitySettings") {
      val context = appContext.reactContext
      if (context != null) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
      true
    }

    AsyncFunction("readScreen") {
      ScreenControlService.instance?.describeScreen() ?: NOT_ENABLED
    }

    AsyncFunction("fillField") { label: String, text: String ->
      ScreenControlService.instance?.fillField(label, text) ?: NOT_ENABLED
    }

    AsyncFunction("tapElement") { label: String ->
      ScreenControlService.instance?.tapElement(label) ?: NOT_ENABLED
    }

    AsyncFunction("holdElement") { label: String, durationMs: Int ->
      ScreenControlService.instance?.holdElement(label, durationMs) ?: NOT_ENABLED
    }

    AsyncFunction("scroll") { direction: String, amount: String ->
      ScreenControlService.instance?.scroll(direction, amount) ?: NOT_ENABLED
    }

    AsyncFunction("swipe") { gesture: String ->
      ScreenControlService.instance?.swipe(gesture) ?: NOT_ENABLED
    }

    AsyncFunction("removeFromRecents") { packageName: String? ->
      ScreenControlService.instance?.removeFromRecents(packageName) ?: NOT_ENABLED
    }

    AsyncFunction("closeApp") {
      ScreenControlService.instance?.closeApp() ?: NOT_ENABLED
    }

    // ----- Floating mic -----

    // Starts the notification and shows the bubble. Returns "ok" or an error.
    Function("startFloatingMic") {
      val context = appContext.reactContext
      val service = ScreenControlService.instance
      if (context == null) {
        "failed: no app context"
      } else if (service == null) {
        NOT_ENABLED
      } else {
        try {
          val intent = Intent(context, MicForegroundService::class.java)
          if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
          else context.startService(intent)
          service.showBubble()
          "ok"
        } catch (error: Exception) {
          "failed: ${error.message}"
        }
      }
    }

    Function("stopFloatingMic") {
      val context = appContext.reactContext
      ScreenControlService.instance?.hideBubble()
      if (context != null) {
        context.stopService(Intent(context, MicForegroundService::class.java))
      }
      true
    }

    Function("isBubbleOn") {
      ScreenControlService.instance?.isBubbleShown() ?: false
    }

    // state: idle, listening, thinking, working, done or error
    Function("setBubbleStatus") { state: String, text: String ->
      ScreenControlService.instance?.setStatus(state, text)
      true
    }

    // Shows a Yes/No card over the other app and waits for your tap.
    AsyncFunction("askApproval") { question: String, promise: Promise ->
      val service = ScreenControlService.instance
      if (service == null) {
        promise.resolve(false)
      } else {
        service.askApproval(question) { answer -> promise.resolve(answer) }
      }
    }
  }
}