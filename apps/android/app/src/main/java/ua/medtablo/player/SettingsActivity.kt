package ua.medtablo.player

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/** Opened only by a 5 s long press of OK. Programmatic UI keeps it dependency-free and D-pad friendly. */
class SettingsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
                prefs.resetPending = true
                error.text = getString(R.string.settings_reset_done)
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
                listOf(title, input, error, save, reset, cancel).forEach {
                    addView(it, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                }
            },
        )
        if (canEdit) input.requestFocus() else error.text = getString(R.string.settings_url_locked)
    }
}
