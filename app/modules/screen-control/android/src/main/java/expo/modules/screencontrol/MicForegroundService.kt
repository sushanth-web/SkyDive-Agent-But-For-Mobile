package expo.modules.screencontrol

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

// Shows a small notification while the floating mic is on.
// While it exists, Android lets the app use the microphone even when another app is open.
class MicForegroundService : Service() {

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    val builder: Notification.Builder
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(
        NotificationChannel("voice_assistant_mic", "Voice assistant mic", NotificationManager.IMPORTANCE_LOW)
      )
      builder = Notification.Builder(this, "voice_assistant_mic")
    } else {
      builder = Notification.Builder(this)
    }

    val notification = builder
      .setContentTitle("Voice assistant is ready")
      .setContentText("Tap the floating mic to talk")
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .build()

    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(1001, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
    } else {
      startForeground(1001, notification)
    }
    return START_NOT_STICKY
  }
}