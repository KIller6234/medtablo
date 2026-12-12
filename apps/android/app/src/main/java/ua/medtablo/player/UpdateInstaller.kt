package ua.medtablo.player

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.util.Log
import java.io.File

/**
 * Installs a downloaded APK through PackageInstaller. There is NO silent install: without device
 * owner rights Android asks the person at the TV to confirm (the system dialog is started from
 * [InstallResultReceiver]). The SHA-256 was checked before this is called.
 */
object UpdateInstaller {
    const val ACTION = "ua.medtablo.player.INSTALL_RESULT"

    /** The file is deleted by [InstallResultReceiver] when the system reports the end of the install. */
    fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setSize(apk.length())
        // Sessions of an earlier run (killed, or never committed) would pile up in the system.
        runCatching { installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } } }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                apk.inputStream().use { input ->
                    session.openWrite("medtablo-update.apk", 0, apk.length()).use { out ->
                        input.copyTo(out)
                        session.fsync(out)
                    }
                }
                val intent = Intent(context, InstallResultReceiver::class.java).setAction(ACTION)
                // Mutable on purpose: the system fills in the status extras.
                val pending = PendingIntent.getBroadcast(
                    context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                )
                session.commit(pending.intentSender)
            }
        } catch (e: Exception) {
            // A half written session would stay in the system for days.
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    /** Where the downloaded update lives; the same place for the controller and the receiver. */
    fun updateFile(context: Context): File = File(File(context.cacheDir, "updates"), "update.apk")

    fun deleteUpdateFile(context: Context) {
        File(context.cacheDir, "updates").deleteRecursively()
    }
}

/** Receives the installer status: asks the user when needed, logs the result (no secrets in it). */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val prefs = Prefs(context)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(confirm)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                Log.i(TAG, "update installed")
                prefs.clearUpdateFailure()
                UpdateInstaller.deleteUpdateFile(context)
            }
            else -> {
                // Includes a refusal at the TV (STATUS_FAILURE_ABORTED): wait before offering it again.
                Log.w(TAG, "update failed (status $status): ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
                val code = prefs.updatePendingCode
                if (code > 0) prefs.recordUpdateFailure(code, System.currentTimeMillis())
                UpdateInstaller.deleteUpdateFile(context)
            }
        }
    }

    private companion object { const val TAG = "MedTabloUpdate" }
}
