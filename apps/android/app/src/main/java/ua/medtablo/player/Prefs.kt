package ua.medtablo.player

import android.content.Context

/** Player URL override set from the settings screen; falls back to the build-time URL. */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("medtablo", Context.MODE_PRIVATE)

    /** A stored value that no longer validates is ignored in favour of the build-time URL. */
    var playerUrl: String
        get() = UrlValidator.normalize(sp.getString(KEY_URL, null), BuildConfig.DEBUG) ?: BuildConfig.PLAYER_URL
        set(value) = sp.edit().putString(KEY_URL, value).apply()

    /** Set by the settings screen; MainActivity wipes web storage on its next resume. */
    var resetPending: Boolean
        get() = sp.getBoolean(KEY_RESET, false)
        set(value) = sp.edit().putBoolean(KEY_RESET, value).apply()

    private companion object {
        const val KEY_URL = "player_url"
        const val KEY_RESET = "reset_pending"
    }
}
