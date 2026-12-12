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

    /** The OTA version that failed last (download, check, install or refused at the TV) and when to retry. */
    var updateFailedCode: Long
        get() = sp.getLong(KEY_FAILED_CODE, 0)
        set(value) = sp.edit().putLong(KEY_FAILED_CODE, value).apply()
    var updateFailCount: Int
        get() = sp.getInt(KEY_FAIL_COUNT, 0)
        set(value) = sp.edit().putInt(KEY_FAIL_COUNT, value).apply()
    var updateRetryAt: Long
        get() = sp.getLong(KEY_RETRY_AT, 0)
        set(value) = sp.edit().putLong(KEY_RETRY_AT, value).apply()
    /** The version handed to the installer, so the result receiver knows what it was about. */
    var updatePendingCode: Long
        get() = sp.getLong(KEY_PENDING_CODE, 0)
        set(value) = sp.edit().putLong(KEY_PENDING_CODE, value).apply()

    fun recordUpdateFailure(code: Long, nowMs: Long) {
        val count = UpdatePolicy.nextFailureCount(updateFailedCode, updateFailCount, code)
        sp.edit()
            .putLong(KEY_FAILED_CODE, code)
            .putInt(KEY_FAIL_COUNT, count)
            .putLong(KEY_RETRY_AT, nowMs + UpdatePolicy.backoffMs(count))
            .apply()
    }

    fun clearUpdateFailure() {
        sp.edit().remove(KEY_FAILED_CODE).remove(KEY_FAIL_COUNT).remove(KEY_RETRY_AT).apply()
    }

    private companion object {
        const val KEY_FAILED_CODE = "update_failed_code"
        const val KEY_FAIL_COUNT = "update_fail_count"
        const val KEY_RETRY_AT = "update_retry_at"
        const val KEY_PENDING_CODE = "update_pending_code"
        const val KEY_URL = "player_url"
        const val KEY_RESET = "reset_pending"
    }
}
