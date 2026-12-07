package ua.medtablo.player

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.view.KeyEvent
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Opened only by holding OK for 5 s or pressing it 7 times quickly (see SettingsGesture).
 * Programmatic UI keeps it dependency-free and D-pad friendly.
 */
class SettingsActivity : Activity() {
    private lateinit var guard: ReleaseGuard
    private lateinit var overlayHint: TextView
    private lateinit var overlayButton: Button

    // The user may still be holding or tapping OK: swallow that so it cannot "click" a button here.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (SettingsGesture.isConfirmKey(event.keyCode) &&
            guard.shouldSwallow(SystemClock.uptimeMillis(), event.action == KeyEvent.ACTION_UP, event.repeatCount)
        ) {
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        guard = ReleaseGuard(SystemClock.uptimeMillis())
        val prefs = Prefs(this)
        val canEdit = SettingsPolicy.canEditUrl(BuildConfig.DEBUG, BuildConfig.ALLOW_URL_EDIT)
        val pad = (32 * resources.displayMetrics.density).toInt()

        val title = TextView(this).apply { text = getString(R.string.settings_title); textSize = 28f }
        val input = EditText(this).apply {
            setText(prefs.playerUrl)
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            textSize = 22f
            if (!canEdit) {
                isEnabled = false // read-only: shows the current URL
                isFocusable = false
            }
        }
        val error = TextView(this).apply { textSize = 18f; setTextColor(0xFFFF6B6B.toInt()) }
        val save = Button(this).apply {
            text = getString(R.string.settings_save)
            visibility = if (canEdit) View.VISIBLE else View.GONE
            setOnClickListener {
                if (!canEdit) return@setOnClickListener
                val url = UrlValidator.normalize(input.text.toString(), BuildConfig.DEBUG)
                if (url == null) {
                    error.text = getString(R.string.settings_invalid_url)
                } else {
                    prefs.playerUrl = url
                    finish()
                }
            }
        }
        val reset = Button(this).apply {
            text = getString(R.string.settings_reset)
            setOnClickListener {
                confirmReset {
                    prefs.resetPending = true
                    error.text = getString(R.string.settings_reset_done)
                }
            }
        }
        overlayHint = TextView(this).apply { textSize = 18f }
        overlayButton = Button(this).apply {
            text = getString(R.string.settings_overlay_open)
            setOnClickListener {
                try {
                    startActivity(
                        Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                } catch (_: RuntimeException) {
                    // Not present on every TV build: the hint above tells how to grant it via adb or system settings.
                    error.text = getString(R.string.settings_overlay_unavailable)
                }
            }
        }
        val cancel = Button(this).apply {
            text = getString(R.string.settings_cancel)
            setOnClickListener { finish() }
        }

        setContentView(
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(pad, pad, pad, pad)
                setBackgroundColor(0xFF101820.toInt())
                listOf(title, input, error, save, reset, overlayHint, overlayButton, cancel).forEach {
                    addView(it, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                }
            },
        )
        if (!canEdit) error.text = getString(R.string.settings_url_locked)
        cancel.requestFocus() // an accidental OK only closes the screen
    }

    // The permission is granted on a system screen, so re-check every time we come back.
    override fun onResume() {
        super.onResume()
        val granted = Settings.canDrawOverlays(this)
        overlayHint.text =
            if (granted) getString(R.string.settings_overlay_ok) else getString(R.string.settings_overlay_missing, packageName)
        overlayHint.setTextColor(if (granted) 0xFF9BE08B.toInt() else 0xFFFFD166.toInt())
        overlayButton.visibility = if (granted) View.GONE else View.VISIBLE
    }

    private fun confirmReset(reset: () -> Unit) {
        val dialog = AlertDialog.Builder(this)
            .setMessage(R.string.settings_reset_confirm)
            .setNegativeButton(R.string.settings_cancel, null)
            .setPositiveButton(R.string.settings_reset_yes) { _, _ -> reset() }
            .show()
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).requestFocus()
    }
}
