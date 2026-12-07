package ua.medtablo.player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.util.Log

/**
 * Starts the player after boot. On Android 10+ a background activity start is only allowed
 * if the app holds the "display over other apps" permission (see README); otherwise the system
 * drops it and the box must be set up with the app as launcher.
 *
 * Diagnostics: `adb logcat -s MedTabloBoot`.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val overlay = Settings.canDrawOverlays(context)
        val decision = BootPolicy.decide(intent.action, Build.VERSION.SDK_INT, overlay)
        Log.i(TAG, "received ${intent.action}, sdk=${Build.VERSION.SDK_INT}, overlayGranted=$overlay, decision=$decision")
        if (decision == BootPolicy.Decision.IGNORE) return
        if (decision == BootPolicy.Decision.START_NEEDS_OVERLAY_GRANT) {
            Log.w(TAG, "Overlay permission missing: the system will probably block the start. " +
                "Run: adb shell appops set ${context.packageName} SYSTEM_ALERT_WINDOW allow")
        }
        try {
            context.startActivity(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            Log.i(TAG, "startActivity(MainActivity) called (not proof that the system allowed it)")
        } catch (e: RuntimeException) {
            Log.w(TAG, "Autostart blocked: ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    private companion object {
        const val TAG = "MedTabloBoot"
    }
}
